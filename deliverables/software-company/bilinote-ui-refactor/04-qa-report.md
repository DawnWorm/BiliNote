# BiliNote 界面重构 + 后端持久化 — QA 端到端验收报告（T05）

| 项目信息 | 内容 |
| --- | --- |
| 文档语言 | 中文 |
| 测试负责人 | 严过关（Yan，QA 工程师） |
| 对应设计 | `02-architecture.md`（§4 四条时序图、§6.6 T05、§8 共享约定）、`01-prd.md`（§3 需求池 P0） |
| 代码根 | `/Users/raoxb/code/github/BiliNote-2.4.5` |
| 验收结论 | **通过**：29/29 自动化测试通过，5 项真实联调符合预期，重启不丢失验证通过；路由判定 = **NoOne** |

---

## 1. 测试环境

| 项 | 值 |
| --- | --- |
| 后端 | FastAPI 0.116.2 + SQLAlchemy 2.0.41 + Pydantic 2.11.2 + SQLite（`backend/bili_note.db`） |
| 前端 | React 19 + Vite 6，`npm run build` 复核通过（9.47s，仅既有 chunk>500kB 警告） |
| pytest | 9.2.0（本轮新装入 `backend/.venv`，原环境未含 pytest） |
| Python | 3.13.12（`backend/.venv`）；命令统一加 `env -u PYTHONPATH` 规避 WorkBuddy shim 的 `logs` mkdir `FileExistsError` |
| 服务端口 | 后端 8483 / 前端 3015 / 模型 11435；三者均健康 |
| 测试隔离 | `backend/tests/conftest.py` 将 `DATABASE_URL`/`NOTE_OUTPUT_DIR`/`UPLOAD_DIR`指向 `tempfile.mkdtemp()` 临时目录；每个用例前后清空业务表。**测试不触碰真实 `bili_note.db` 与 `note_results/`** |
| 真实联调数据 | 用 `qa_restart_*` 前缀构造，验后删除；真实库计数始终维持基线 28 记录 / 28 笔记 |

---

## 2. 执行命令与真实输出摘要

### 2.1 自动化测试（两轮）

```bash
cd /Users/raoxb/code/github/BiliNote-2.4.5
env -u PYTHONPATH backend/.venv/bin/python -m pytest \
  backend/tests/test_library_api.py \
  backend/tests/test_migration_and_restart.py \
  backend/tests/test_local_pipeline.py -q
```

- **第 1 轮**：`2 failed, 27 passed in 1.90s`。两处失败均为测试代码断言错误（详见 §5 路由判定），源码行为正确。
- **第 2 轮（修复后回归）**：`............................. [100%] 29 passed in 1.87s`。
- 用例收集：`29 tests collected in 1.72s`，与通过数一致。

### 2.2 前后端真实联调（curl，后端已重启加载新代码）

重启前探活 `/api/note-categories` 返回 `{"detail":"Not Found"}`（证实旧进程 8887/8891 为改动前代码，无新 API）。终止旧进程后用 `env -u PYTHONPATH` 重新拉起，启动日志显示 6 步全部成功、迁移版本 `2026.11.29_001` 幂等执行、Application startup complete。

| # | 请求 | 真实输出摘要 | 判定 |
| --- | --- | --- | --- |
| 1 | `GET /openapi.json`（健康检查） | HTTP 200 | 通过 |
| 2 | `GET /api/transcriptions?page=1&page_size=5` | `code=0, total=28, page=1, page_size=5, 返回5条` | 通过 |
| 3 | `GET /api/note-categories` | `code=0, 分类数=0, msg=success` | 通过 |
| 4 | `GET /api/notes?page_size=2` | `code=0, total=28, page_size=2, 返回2条` | 通过 |
| 5a | `GET /api/task_status/qa_nonexist_999999` | `code=0, {status:PENDING, message:任务排队中, task_id:...}` | 通过（结构符合 §4.1） |
| 5b | `GET /api/transcriptions?sort=bogus` | `code=422, msg=请求参数校验失败, errors=[sort 仅支持...]` | 通过 |

### 2.3 重启不丢失（核心诉求）

1. `POST /api/transcriptions` 建记录 `qa_restart_1795931315`（`code=0, status=SUCCESS`）→ `POST /api/note-categories` 建分类 → `POST /api/notes` 建笔记正文 `# 重启不丢失正文 v1`。
2. **重启前**：详情 API `notes数=1`；直查 SQLite `DB记录存在=True, status=SUCCESS, 笔记版本数=1, 笔记内容=# 重启不丢失正文 v1`。
3. **模拟关机**：`kill` 监听 8483 的 pid 43705，`8483 已释放`。
4. **模拟开机**：重新拉起后端，第 1 次探测即 HTTP 200。
5. **重启后**：详情 API `code=0, 标题=重启不丢失验证, status=SUCCESS, 笔记版本数=1, 笔记正文=# 重启不丢失正文 v1, 分类ID保留=57027736-...`；列表 `keyword=qa_restart` 命中 `total=1`。
6. **清理**：`DELETE` 记录与分类成功；真实库回到基线 28/28。

> 关于「前端 IndexedDB 清空」：本轮根治点是**后端为唯一权威源**。已在 API 侧证明——记录/笔记/分类均由 SQLite 持久化，前端缓存（IndexedDB）清空后，启动时 `bootstrapLibrary()` 从后端三域 API 全量回灌即可完整恢复（见 §4 场景二静态核验）。因此数据存活不依赖前端缓存。

---

## 3. 通过率表

| 测试文件 | 覆盖范围 | 用例数 | 第1轮 | 第2轮 |
| --- | --- | --- | --- | --- |
| `test_library_api.py` | 19 API：记录6 / 笔记6 / 分类4 / 本地3；分页、sort 白名单与边界422、详情带全版本、删除幂等、分类删除转未分类 | 16 | 15 通过 / 1 失败 | **16/16 通过** |
| `test_migration_and_restart.py` | 存量字符串与 Markdown[] 双形态幂等迁移、状态取自 status.json、transcript 回灌、重复 init_db 计数不变、非终态标 FAILED 可重试、迁移失败不阻塞启动 | 4 | 3 通过 / 1 失败 | **4/4 通过** |
| `test_local_pipeline.py` | multipart 上传与安全文件名、platform='local' 分支复用、批次进度聚合、参数校验 | 9 | 9 通过 | **9/9 通过** |
| **合计** | — | **29** | 27 通过 / 2 失败（均为测试代码问题） | **29/29（100%）** |

> 说明：19 个 API 均以「正常返回 code=0」被覆盖，非法参数以 `code=422` 覆盖；测试数据自建自清理，可独立重复运行。真实转写引擎/LLM 未运行，离线分支通过 monkeypatch `run_note_task` 验证，`platform='local'` 分支复用由源码静态复核 + 调用参数断言共同确认。

---

## 4. 四条时序图场景验收结果

| 场景 | 设计依据 | 验证方式 | 结果 |
| --- | --- | --- | --- |
| **4.1 在线任务全链路** | 提交即落 PENDING → 阶段写库 → 完成落 notes → task_status 返回 `{status,result,message,task_id}` | 源码复核 `generate_note`（提交 upsert PENDING）、`save_note_to_file`（upsert_version + patch_status SUCCESS）、`_update_status` 双写；curl 验证 `task_status` 结构与轮询字段；自动化验证详情带全版本 | **通过**（未跑真实模型，引擎流水线以源码+契约核验） |
| **4.2 重启后回灌恢复** | HTTP 就绪前迁移完成；bootstrap 三域 API 覆盖 IDB；终态项剔除 | 启动日志确认迁移在 startup 2/3 完成、HTTP 就绪前执行；§2.3 重启实测数据完整；静态核验 `bootstrap.ts` 的 IDB 预览→三域覆盖→终态剔除→失败降级逻辑 | **通过** |
| **4.3 离线上传→批量提交→批次进度** | multipart 上传安全文件名；platform='local' 复用引擎无网络下载；批次聚合 | 自动化测试：上传落盘与路径穿越防护、`generate` 的 `run_note_task` 第3参数为 `'local'`、记录 `source_type=offline/platform=local/PENDING`、批次 `total/success/failed/running/items` 聚合；源码确认 SUPPORT_PLATFORM_MAP 已注册 local | **通过**（FakeGenerator 替身，未跑真模型） |
| **4.4 笔记编辑/分类/删除** | 编辑生成新版本；删分类笔记转未分类且保留；删记录级联笔记与文件 | 自动化覆盖 PUT 生成 version+1 且 is_current 切换、删分类 `detached=1` 且笔记 category_id 置 NULL 仍存在、删记录级联笔记且二次删除幂等 | **通过** |

---

## 5. 路由判定结论

### 第 1 轮发现（均为测试代码 Bug，QA 自行修复）

1. `test_create_list_get_update_versions_delete`：断言 PUT 后 `version==2`，实际为 3。
   - 根因：测试在 `_seed_note()` 已建 v1 后，又对**同一 task_id** 调 `POST /api/notes` 追加为 v2，再 PUT 成 v3。源码「新建笔记同 task 追加版本」行为正确。
   - 修复：POST 改用独立 task_id，不干扰后续版本链断言。
2. `test_migration_is_idempotent`：断言第二版本 `content=="兼容 markdown 字段"`，实际为 `"第二版"`。
   - 根因：测试数据同时给了 `content` 与 `markdown` 字段，而源码 `_extract_markdown_versions` 的取值优先级为 `content > markdown > text`，行为正确。
   - 修复：第二个数组元素只保留 `markdown` 字段，贴合「兼容 markdown 字段」场景。

两处均**非源码缺陷**，按判定规则由 QA 自行修复后重跑，第 2 轮全绿。顺带将 `_counts()` 中 `NoteDAO._ensure_record.__globals__["Note"]` 的脆弱写法改为直接 `from app.db.models.notes import Note`（可读性改进，不改变断言）。

### 最终判定

- **源码 Bug**：未发现。
- **测试代码 Bug**：2 处，已自行修复并回归通过。
- **路由决策：NoOne** — 29/29 通过，5 项真实联调与重启不丢失均符合预期，无需回退工程师。

---

## 6. 遗留问题清单

**本批次无遗留功能缺陷。** 以下为环境/基线说明，非本批次引入、不需修复：

1. 全项目 `npx tsc --noEmit` 约 157 个既有 TS 错误、`npm run lint` 约 141 problems，均集中在旧文件；本轮新增/改造文件抽查为 **0 处 TS 错误 / 0 problems**（与任务基线一致）。
2. 前端 `npm run build` 存在 chunk>500kB 警告（markdown/markmap 等大依赖既有问题），构建成功。
3. **未做浏览器 UI 点按**：当前环境无系统浏览器 CLI 或 Playwright 等自动化工具，无法执行页面级点按验证。已以「前端 build 通过 + 服务 HTTP 200 + 关键文件存在性 + bootstrap/拦截器静态核验 + 后端 API 真实联调」替代；UI 交互层（布局渲染、菜单高亮、抽屉编辑等）建议在有浏览器环境时补充人工验收。此项为验证手段限制，**不代表功能失败**。
4. 后端进程需以 `env -u PYTHONPATH` 启动：WorkBuddy 的 PYTHONPATH shim 会让 `logger.py` 的 `logs` mkdir 抛 `FileExistsError`（启动脚本 `startRun.sh` 未清理该变量）。这是启动环境兼容问题，非业务源码缺陷；本轮验收通过受管后台任务 + 清理环境变量启动规避。

---

## 7. 交付物清单

| 文件 | 说明 |
| --- | --- |
| `backend/tests/conftest.py` | 测试基建：临时 DB/目录隔离、session client、用例级清表 |
| `backend/tests/test_library_api.py` | 19 API 端到端测试（16 用例） |
| `backend/tests/test_migration_and_restart.py` | 迁移幂等与重启恢复测试（4 用例） |
| `backend/tests/test_local_pipeline.py` | 本地上传/分支/批次聚合测试（9 用例） |
| `deliverables/software-company/bilinote-ui-refactor/04-qa-report.md` | 本报告 |
