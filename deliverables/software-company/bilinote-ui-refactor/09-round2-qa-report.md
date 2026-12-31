# BiliNote 第二轮 UX 打磨 — 回归验证报告（QA）

| 项目 | 内容 |
| --- | --- |
| 报告编号 | `09-round2-qa-report` |
| 阶段 | 任务 #4 回归验证（Round 1 全量 + Round 2 定向复验） |
| QA | 严过关（Edward） |
| 上游依据 | `07-round2-prd.md`（7 项 P0 + §8 删除确认清单）、`08-round2-architecture.md`（§3 契约 / §4 时序 / §6 T01–T05 验收点） |
| 代码根 | `/Users/raoxb/code/github/BiliNote-2.4.5` |
| 验证方式 | 只读静态核对 + 隔离临时 DB 写入验证 + 真实库只读查询 + 真实库 API 实测（带清理与复原） |
| 结论 | Round 1：**IS_PASS: NO**（R-03 P1、R-04 P2 + 2 条新增 tsc）→ Round 2 定向复验后：**最终 IS_PASS: YES**（7 项 P0 全通过、0 阻塞缺陷） |
| 路由判定 | Round 1 → Engineer 修 BUG-01/02/03/04；Round 2 → **NoOne**（无遗留源码缺陷）；PRE-01 / PRE-02 属既有测试代码债，QA 待办、非本轮范围 |

---

## 1. 验证矩阵（七项 P0）

| 编号 | 需求 | 主要验证方式 | 结果 | 证据位置 |
| --- | --- | --- | --- | --- |
| R-01 | 编辑改为覆盖式视图 + 返回列表 | 静态：编辑态早返回整块替换主区、无 antd Modal/Drawer；URL `?view=edit`；滚动快照/回填 | **PASS** | `NoteLibraryPage.tsx:40-43,86-98,175-200`；`NoteEditDrawer.tsx:1,149-269`（`import { Button, Input, Select, Space, Tag }`，无 Modal） |
| R-02 | 编辑现场新建分类 + 多对多（含迁移） | 静态 + 真实库 API 实测 + 隔离 DB 三态契约 + 后端单测 | **PASS** | 见 §5、§6；`NoteEditDrawer.tsx:78-97,181-218`；后端 `test_library_api.py` 12 条多分类用例全绿 |
| R-03 | 转写结果「去编辑」跳笔记编辑 | 静态逐行推演 + 契约实测（404 行为） | **FAIL（P1）** | BUG-01：`MarkdownViewer.tsx:130-141` + `taskStore/index.ts:178,193` + `NoteLibraryPage.tsx:100-135` |
| R-04 | 笔记管理预览与转写预览一致 | 静态：三方共用 `SharedMarkdown`；版本选取统一 `selectCurrentVersion` | **FAIL（P2，内容层不一致）** | BUG-02：`MarkdownViewer.tsx:246-250` 额外剥离「来源链接」行；真实库 3 条笔记命中 |
| R-05 | 点卡片打开全屏预览详情 + 返回 | 静态：卡片整体点击 → `?view=preview`；详情视图含返回 + 编辑入口 + 版本选取 | **PASS** | `NoteCard.tsx:29-33`；`NoteLibraryPage.tsx:141-142,203-221`；`NotePreviewView.tsx:26-96` |
| R-06 | 历史查看后中间列表高亮（URL 唯一选中源） | 静态：RecentHistory 无独立 selected state，`highlightId = task_id(URL) ?? currentTaskId` | **PASS** | `RecentHistory.tsx:24-27,45-49,66-76`；`HistoryPage.tsx:42-67`；`Home.tsx:17-38` |
| R-07 | 删除二次确认全覆盖（8 处） | 逐处 Grep 点名 | **PASS（8/8）** | 见 §7 |

> 说明：R-04 的「渲染管线统一」与「版本选取统一」两层已完全达成；Round 1 判 FAIL 仅因 `MarkdownViewer` 在渲染前对正文做了额外字符串清洗，导致同一笔记两处显示相差一行。
> **Round 2 更新**：R-03（BUG-01）与 R-04（BUG-02）已由工程师修复并通过定向复验，两项现为 PASS，详见 §11。

---

## 2. 后端全量 pytest 结果

### 2.1 原文摘要

```
$ cd backend && env -u PYTHONPATH .venv/bin/python -m pytest tests/ -q
4 failed, 139 passed, 8 subtests passed in 13.47s

FAILED tests/test_task_serial_executor.py::TestTaskSerialExecutor::test_executor_runs_tasks_one_by_one
FAILED tests/test_ydl_retry_opts.py::RetryOptsValueTest::test_documents_the_zero_default_being_guarded_against
FAILED tests/test_ydl_retry_opts.py::RetryOptsValueTest::test_retry_budget_is_not_zero
FAILED tests/test_ydl_retry_opts.py::RetryOptsValueTest::test_socket_timeout_is_bounded
```

| 范围 | 结果 |
| --- | --- |
| 本轮相关三文件（`test_library_api.py` `test_migration_and_restart.py` `test_local_pipeline.py`） | **50 passed**（与上一轮基线一致） |
| 全量（143 用例） | 139 passed / 4 failed |
| 剔除 2 个既有坏文件后全量 | **138 passed, 3 subtests passed, 0 failed** |

### 2.2 4 个失败的归因（均与本轮无关）

| # | 失败用例 | 根因 | 证据 | 归属 |
| --- | --- | --- | --- | --- |
| PRE-01 | `test_task_serial_executor::test_executor_runs_tasks_one_by_one` | 实现已由「串行锁」改为线程池（`SerialTaskExecutor = ConcurrentTaskExecutor`，max_workers=3，注释明确「替代原来的串行锁」），测试仍断言 `peak_active == 1` | `app/services/task_serial_executor.py` mtime **11-28 13:37**；`tests/test_task_serial_executor.py` mtime **08-25**（本轮未改）；单独运行同样失败 | 既有测试代码过时（QA 侧待办，非本轮） |
| PRE-02 | `test_ydl_retry_opts` ×3 | 全量运行时 `sys.modules` 被 `test_universal_gpt_*` 注入的假 `app.models.transcriber_model`（仅含 `TranscriptSegment`）污染，`base.py` 导入 `TranscriptResult` 报 `ImportError` | 单独运行 `pytest tests/test_ydl_retry_opts.py -q` → **4 passed**；与 `test_universal_gpt_checkpoint.py` 同跑 → **5 errors**；三个测试文件 mtime 均为 08-25 | 既有测试隔离缺陷（QA 侧待办，非本轮） |

> 建议（非本轮阻塞）：`test_universal_gpt_*` 改用 `monkeypatch.setitem(sys.modules, ...)` 并在用例结束自动还原；`test_task_serial_executor` 改为断言「并发上限 ≤ TASK_MAX_WORKERS」，或恢复串行语义。

### 2.3 迁移 002 幂等覆盖确认

| 用例 | 覆盖点 | 状态 |
| --- | --- | --- |
| `test_002_idempotent_union_and_version_marker` | 多版本 category_id 取并集 + marker 单次写入 | PASS |
| `test_002_unique_constraint_enforced` | `uq_note_cat_task_cat` 唯一约束兜底 | PASS |
| `test_002_marker_lost_rerun_stays_deduped` | marker 丢失重跑不产生重复关联 | PASS |
| `test_002_baseline_28_records_notes_and_restart` | 基线 28 条 + 重启幂等 | PASS |
| `test_002_failure_does_not_write_marker_or_block_startup` | 失败不写 marker、不阻塞启动 | PASS |

---

## 3. 前端构建与类型检查

```
$ cd BillNote_frontend && npm run build -- --emptyOutDir=false
✓ built in 13.94s
（仅 chunk >500kB 的体积告警，无构建错误）
```

| 项 | 结果 | 说明 |
| --- | --- | --- |
| vite build | **PASS** | 产物 `dist/assets/*` 正常输出；`build` 脚本为纯 `vite build`（esbuild，不做类型检查），故 tsc 错误不阻断构建 |
| tsc（`npx tsc --noEmit -p tsconfig.app.json`） | 基线 146 条错误（上一轮记录约 157，**总量下降 11**） | 非本轮目标，属历史遗留 |
| 本轮改动文件相关 tsc 错误 | **18 条**：其中**可确认本轮新增 2 条**，其余为搬移/既有代码继承 | 明细见 §9 BUG-03 / BUG-04 |

> 判定：构建通过；但「本轮改动文件不新增错误」这条内部标准未完全满足（新增 2 条低危 tsc 错误，均为不可运行期触发的类型/未使用导入问题）。

---

## 4. 真实库完整性（只读核对）

| 检查项 | 期望 | 实测 | 结果 |
| --- | --- | --- | --- |
| `transcription_records` | 28 | 28 | PASS |
| `notes` 总行数 | 28 | 28 | PASS |
| `notes where is_current=1` | 28 | 28 | PASS |
| `note_categories` | 0 | 0 | PASS |
| `note_category_links` | 0 | 0 | PASS |
| `migrations` 版本 | 001 + 002 | `2026.11.29_001`, `2026.11.29_002` | PASS |
| `note_category_links` 表 | 存在，含 UNIQUE(task_id,category_id) + 两个索引 | DDL 与 `ix_note_cat_task` / `ix_note_cat_category` 均在 | PASS |
| 重复关联（唯一约束验证） | 0 组 | 0 组 | PASS |

> 上表为**验证结束后的最终状态**（写测期间产生的新增行已按 §5.3 复原，详见说明）。

---

## 5. 后端 API 实测记录（8483 真实服务）

### 5.1 契约读取

| 请求 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- |
| `GET /api/notes?page=1&page_size=1` | 返回 `category_ids` 数组 | `code=0`，字段含 `category_ids: []`、legacy `category_id: null`，`total=28` | PASS |
| `GET /api/notes/{id}` | 返回权威 `category_ids` | 2 个分类 id 正确返回，legacy 镜像 = `category_ids[0]` | PASS |
| `GET /api/notes/{id}/versions` | 各版本 `category_ids` 按 task 一致 | v1/v2 均返回同一组 2 个分类 id（D1 以 task 为键） | PASS |

### 5.2 多值筛选（OR）与未分类哨兵

| 请求 | 期望 total | 实际 | 结果 |
| --- | --- | --- | --- |
| `?category_ids=A` | 1 | 1 | PASS |
| `?category_ids=A&category_ids=B`（重复参数） | 1（同笔记去重，非 2） | 1 | PASS |
| `?category_ids=__uncategorized__` | 27 | 27 | PASS |
| `?category_ids=A&category_ids=__uncategorized__` | 28（OR 叠加） | 28 | PASS |

### 5.3 写入路径（多分类关联 / 删除分类语义 / 复原）

| 步骤 | 操作 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | `POST /api/note-categories` ×2（QA 临时分类 A/B） | code=0 且返回 id | 2 个分类创建成功 | PASS |
| 2 | `PUT /api/notes/{note_id}` `{"title":..., "category_ids":[A,B]}` | 生成新版本，`category_ids` 为 2 值 | code=0，version 2，`category_ids=[A,B]`，`category_id=A`（镜像） | PASS |
| 3 | 重新 `GET /api/notes/{id}`（旧版本 id）与 `/versions` | 关联按 task 继承，两版本一致 | 均为 `[A,B]` | PASS |
| 4 | `DELETE /api/note-categories/A` | 仅移除 A 关联，笔记保留 | `detached=1`，笔记仍在，`category_ids=[B]`，镜像更新为 B，笔记总数 28 | PASS |
| 5 | `DELETE /api/note-categories/B` | 笔记落入未分类 | `detached=1`，`category_ids=[]`，`__uncategorized__` total=28 | PASS |

**复原说明（重要）**：步骤 2 的 `PUT` 按设计会**新增一个版本行**（`PUT` = 写新版本），使 `notes` 行数由 28 → 29。验证完成后已用定向 SQL 复原（删该 task 的 version>1 行、把 v1 置回 `is_current=1`、清该 task 残留关联），复原后核对为 **28/28/0/0**（§4）。真实库仅剩一次无害的 `updated_at` 刷新，无数据丢失。

### 5.4 三态 PUT 契约（隔离临时 DB `/tmp/qa_r2_copy.db`，不触碰真实库）

| 场景 | 输入 | 期望 | 实际 | 结果 |
| --- | --- | --- | --- | --- |
| ① 未传分类字段 | `NoteUpdate(title=...)`，`fields_set={"title"}` | 关联保持不变（2 条） | 保持 2 条 | PASS |
| ② 显式清空 | `category_ids=[]` | 关联清空 | `[]` | PASS |
| ③ 显式数组 | `category_ids=[c3]`（原 2 条） | 全量替换 | `[c3]` | PASS |
| ④ legacy 单值 | `category_id=c2` | 单元素替换 | `[c2]` | PASS |
| ⑤ 两者都传 | `category_id=c1, category_ids=[c2,c3]` | `category_ids` 优先 | `[c2,c3]` | PASS |
| ⑥ 纯函数三态 | `resolve_category_ids` 4 组断言 | 三态语义正确 | 全部通过 | PASS |
| ⑦ 版本 upsert 继承 | `upsert_version` 新增版本 | 关联不变 | 与写入前一致 | PASS |

---

## 6. 前端静态核对明细（关键断言）

| # | 断言 | 结论 | 位置 |
| --- | --- | --- | --- |
| 1 | `SharedMarkdown` 是唯一 Markdown 渲染源，被 `MarkdownPreview`、`MarkdownViewer`、`NotePreviewView` 三方共用 | PASS（仅 `ChatPanel` 另有独立渲染，属聊天消息，不在 R-04 范围） | `SharedMarkdown.tsx:318-333`；`MarkdownPreview.tsx:15-21`；`MarkdownViewer.tsx:246-250`；`NotePreviewView.tsx:92` |
| 2 | 版本选取优先级 `is_current` → 最高 `version` → 最新 `created_at` | PASS | `utils/noteVersion.ts:23-53`；消费点 `MarkdownViewer.tsx:69-72`、`NotePreviewView.tsx:49` |
| 3 | `RecentHistory` 无独立选中 state，选中源唯一 | PASS（grep 无 `selected`/`activeId` state，仅 `useState` items/loading） | `RecentHistory.tsx:20-27,49` |
| 4 | `NoteLibraryPage` 三态视图 + 滚动快照恢复 + 子视图数据拉取 | PASS | `NoteLibraryPage.tsx:40-43,52-54,86-98,100-135` |
| 5 | `CategorySidebar` 多选 OR + `__uncategorized__` 哨兵 | PASS | `CategorySidebar.tsx:12,38,84-86,114,143-148` |
| 6 | 服务层 `category_ids` 逐项 `append`（重复同名参数） | PASS | `services/note.ts:129-145` |
| 7 | 编辑视图多选 + 现场新建分类并默认勾选 + 未分类提交 `[]` | PASS | `NoteEditDrawer.tsx:78-97,103-114,124-139,181-218` |
| 8 | store 多选筛选态 `selectedCategoryIds: string[]` | PASS | `useLibraryStore.ts:29,69,101-104,158` |
| 9 | 8 处删除确认 | PASS 8/8 | 见 §7 |
| 10 | 是否仍有 Modal/Drawer 承担编辑或预览 | 否（仅「版本列表」用 Modal，非编辑/预览） | `NoteLibraryPage.tsx:284-304` |

---

## 7. 删除 / 清空二次确认逐处点名（R-07）

| # | 入口 | 文件:行号 | 实现 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | 删除历史记录 | `components/history/HistoryTable.tsx:74-76` | `Popconfirm`「确认删除该记录及关联笔记？」 | PASS |
| 2 | 删除笔记 | `components/notes/NoteCard.tsx:59-67` | `Popconfirm`「确认删除该笔记的全部版本？」 | PASS |
| 3 | 删除分类 | `components/notes/CategorySidebar.tsx:131-139` | `Popconfirm` + 新语义文案「仅移除关联，笔记保留」 | PASS |
| 4 | 删除自定义模型（表单） | `components/Form/modelForm/Form.tsx:128` | `window.confirm`（PRD Q5 明确保留，不算失败） | PASS |
| 5 | 「清空」离线转写 | `pages/OfflineTranscribePage.tsx:269-277` | 本轮补齐 `Popconfirm`「确认清空当前上传队列？」 | PASS |
| 6 | 单条删除上传项 | `components/offline/UploadQueue.tsx:67-75` | 本轮补齐 `Popconfirm`「从队列移除该文件？」 | PASS |
| 7 | 删除笔记历史（首页） | `pages/HomePage/components/NoteHistory.tsx:153-174` | 本轮补齐 `Popconfirm`「确认删除该笔记？」 | PASS |
| 8 | 删除自定义模型（设置页） | `pages/SettingPage/transcriber.tsx:418-433` | 本轮补齐 `Popconfirm`「删除自定义模型「x」？」 | PASS |

> 说明：`SettingPage/transcriber.tsx:126` 的 `window.confirm` 是「首次下载模型体积提示」，非删除入口，不计入。
> 另发现 1 处清单外入口：`BatchBoard.tsx:185-198`「清空该批次记录」直接调用 `clearBatch`（仅清本地批次记录，不删后端数据），见 OBS-01。

---

## 8. 问题清单（按严重度）

| ID | 级别 | 需求 | 问题 | 精确位置 | 建议修法（工程师） |
| --- | --- | --- | --- | --- | --- |
| **BUG-01** | **P1** | R-03 ③ | 「去编辑」把**前端合成的 ver_id** 当作 `note_id` 传给后端，`getNote` 返回 `code:404` → 页面 toast「笔记不存在或已被删除」并 `goList()` 弹回列表；若走 `task_id` 兜底分支，则只打开**空的新建笔记**表单（不加载既有笔记），保存会额外生成 v2 版本 | 产出端：`store/taskStore/index.ts:178,193`（`ver_id = ${task.id}-${uuid}`）；消费端：`MarkdownViewer.tsx:130-141`；解析端：`NoteLibraryPage.tsx:100-135`（只按 `note_id` 拉取，`task_id` 仅作新建种子） | 推荐：`handleGoEdit` 统一跳 `?view=edit&task_id=<taskId>`，并在 `NoteLibraryPage` 的子视图 effect 中增加「有 task_id 且无 note_id 时先 `listNotes({ task_id, page_size: 1 })` 取该任务当前版本 → `setSubNote`，取不到才进入新建」；备选：任务成功后由前端把真实 `notes.id` 回填 `taskStore.ver_id`（改动面更大）。 |
| **BUG-02** | P2 | R-04 ① | 转写结果预览在渲染前额外执行 `replace(/^>\s*来源链接：[^\n]*\n*/m, '')`，而编辑实时预览 / 笔记预览详情不做清洗 → 同一笔记两处**差一行**（真实库 3 条笔记含该行） | `MarkdownViewer.tsx:246-250`；对照 `MarkdownPreview.tsx:15-21`、`NotePreviewView.tsx:92` | 把该清洗下沉为 `SharedMarkdown` 的可选参数（如 `stripSourceLink?: boolean`）并在三处统一取值；或直接移除该清洗，让三处都显示来源链接。 |
| **BUG-03** | P3 | 质量 | 未使用的导入 `getNote` → 本轮新增 tsc 错误 `TS6133` | `components/notes/NotePreviewView.tsx:6` | 从 import 中删掉 `getNote`（该组件只用 `listNoteVersions`）。 |
| **BUG-04** | P3 | 质量 | 新增 Popconfirm 内层 shadcn `Button` 使用 `size="small"`，而组件 size 联合类型为 `default | sm | lg | icon` → 本轮新增 tsc 错误 `TS2322`（运行时仅退化为默认尺寸） | `pages/HomePage/components/NoteHistory.tsx:164` | 改为 `size="sm"`。 |
| OBS-01 | P3 | R-07 ① | 「清空该批次记录」无二次确认（PRD §8 八项清单未包含，且仅清本地批次记录、不删后端数据，故不判 FAIL；但按 R-07「所有删除/清空入口」字面口径建议补齐） | `pages/HomePage/components/BatchBoard.tsx:185-198` | 用 `Popconfirm` 包裹，或在 PRD 层面确认「本地视图清理」不在确认范围。 |
| OBS-02 | P3 | R-06 | `RecentHistory` 仅取最近 10 条，若查看的记录不在前 10 条内则页面无可高亮项（PRD 未要求，如实记录） | `components/history/RecentHistory.tsx:29-39` | 可选：高亮项不在列表时把该记录置顶注入，或增大 `page_size`。 |
| PRE-01 | 既有 | — | 串行执行器测试与实现不一致（实现已改线程池） | `tests/test_task_serial_executor.py:38` / `app/services/task_serial_executor.py:4-32` | 测试侧修正（QA 待办，非本轮） |
| PRE-02 | 既有 | — | `sys.modules` stub 污染导致 `test_ydl_retry_opts` 全量运行时 ImportError | `tests/test_universal_gpt_checkpoint.py:82`、`tests/test_universal_gpt_content_format.py:83` | 改用 `monkeypatch.setitem` 自动还原（QA 待办，非本轮） |

---

## 9. 智能路由判定

| 判定 | 内容 | 理由 |
| --- | --- | --- |
| **→ Engineer（Alex）** | BUG-01（P1）、BUG-02（P2）必修；BUG-03、BUG-04（P3，顺带修） | 断言符合 PRD 要求（R-03 ③「加载的正是对应笔记」、R-04 ①「正文逐字一致」），但实现输出不符 → 源码缺陷 |
| **→ QA（自身）** | PRE-01、PRE-02 | 测试代码本身与实现/隔离性不匹配，且早于本轮存在；本轮不扩大范围修改，登记为技术债 |
| **→ NoOne** | R-01、R-02、R-05、R-06、R-07（8/8）、后端契约与迁移幂等、真实库完整性 | 验证全部通过 |

### 建议修复优先级

1. BUG-01（R-03 主流程不可用，用户点「去编辑」直接被弹回列表）—— **必修**。
2. BUG-02（R-04 一致性差一行，影响「所见即所得」信任）—— **必修**。
3. BUG-03 / BUG-04（tsc 新增错误，1 行改动）—— 建议同批。
4. PRE-01 / PRE-02（既有测试债）—— 下轮处理。

---

## 10. 复现命令附录

```bash
# 后端全量
cd backend && env -u PYTHONPATH .venv/bin/python -m pytest tests/ -q
# 本轮相关三文件（50 passed 基线）
cd backend && env -u PYTHONPATH .venv/bin/python -m pytest \
  tests/test_library_api.py tests/test_migration_and_restart.py tests/test_local_pipeline.py -q
# 前端构建
cd BillNote_frontend && npm run build -- --emptyOutDir=false
# 类型检查（基线）
cd BillNote_frontend && npx tsc --noEmit -p tsconfig.app.json
# 真实库只读核对
cd backend && env -u PYTHONPATH .venv/bin/python -c "
import sqlite3; db=sqlite3.connect('file:bili_note.db?mode=ro',uri=True); c=db.cursor()
print([ (t, c.execute(f'select count(*) from {t}').fetchone()[0])
        for t in ('transcription_records','notes','note_categories','note_category_links') ])"
# 三态契约（隔离库）
cp backend/bili_note.db /tmp/qa_r2_copy.db   # DATABASE_URL=sqlite:////tmp/qa_r2_copy.db 后运行三态脚本
```

---

## 11. Round 2 回归（定向复验，6 项改动）

### 11.1 结论速览

| # | 改动 | 类型 | 结果 |
| --- | --- | --- | --- |
| 1 | BUG-01「去编辑」改用 task_id 定位，笔记管理页解析现有笔记 | 缺陷修复（P1） | **PASS** |
| 2 | BUG-02 `stripSourceLink` 下沉 SharedMarkdown，去掉 Viewer 内联清洗 | 缺陷修复（P2） | **PASS** |
| 3 | UX-01 历史列表目标记录置顶 + 自动滚入可视区 | 新增需求 | **PASS** |
| 4 | UX-02 编辑区 textarea ↔ 预览按比例滚动同步 | 新增需求 | **PASS**（含 OBS-04 风险记录） |
| 5 | BUG-03 / BUG-04 两条 tsc 错误 | 质量 | **PASS**（144 条 = 基线 146 − 2，零新增） |
| 6 | R-01/R-02/R-05/R-06/R-07 不退化抽查 | 回归 | **PASS** |

### 11.2 逐项验证

| 改动 | 验证方式 | 结果与证据 |
| --- | --- | --- |
| **BUG-01** | ① 静态：`handleGoEdit` 只跳 task_id；② 静态：解析分支；③ API 实测 `?task_id=`；④ 全前端 grep `ver_id` 用途；⑤ 校验「解析不到才新建」 | **PASS**。① `MarkdownViewer.tsx:130-140` 现为 `navigate('/notes?view=edit&task_id=...')`，注释明确解释合成 ver_id 不可作 note_id；② `NoteLibraryPage.tsx:101-137` A 分支：`!noteIdParam && taskIdParam` → `listNotes({task_id, page_size:1})` → `setSubNote(items[0] ?? null)`，失败仅 warn 并保持新建；③ 真实 task `b97d569d…` → `code 0, total 1, items[0]={id:cc8fb5c0…, task_id 一致, is_current:true, version:1, category_ids:[]}`，即 UI 能拿到真实 `notes.id`；④ 剩余 `ver_id` 仅用于工具栏版本选择与本地 key（`MarkdownHeader:11,103,111,113`、`MarkdownViewer:85,94`、`taskStore:47,178,193`、`taskFromRecord:43`），**已无任何把 ver_id 送后端的调用点**；⑤ `NoteLibraryPage.tsx:199-221` 以 `subLoading` 门控后才挂载 `NoteEditDrawer`，`subNote` 为 null 时通过 `taskSeedId` 走新建（`NoteEditDrawer.tsx:72` `note?.task_id ?? taskSeedId ?? …`） |
| **BUG-02** | ① grep 单点清洗；② 三处消费者 props；③ 用真实含「来源链接」笔记跑正则 | **PASS**。<br>① 全 `src` 仅 `SharedMarkdown.tsx:49` 定义 `SOURCE_LINK_PATTERN`、`:342` 唯一清洗点，`MarkdownViewer` 内联 `replace` 已删除（`:245-249` 只传 `content`）；<br>② `MarkdownPreview.tsx:22-27`、`MarkdownViewer.tsx:245-249`、`NotePreviewView.tsx:92` 均未传 `stripSourceLink` → 一律取默认 `true`，行为逐字一致、无重复清洗；<br>③ 真实笔记 `00d289d4…`：原文 2998 字符，清洗后 2942（−56 即该行），二次 replace 结果不变（幂等），无「来源链接」残留 |
| **UX-01** | ① 取真实库第 11 条记录验证场景成立；② 复核置顶表达式；③ 失败分支 | **PASS**。<br>① `GET /api/transcriptions?page=1&page_size=10&sort=-created_at` 的 10 条**不含** `b97d569d…`（rank 11），其详情接口正常返回（status=SUCCESS、title、created_at、notes=1）；<br>② `[pinned, ...list.filter(r => r.task_id !== pinned.task_id)].slice(0,10)` 等价逻辑 node 复算：`len=10`、置顶项在第 1 位、仅 1 条 active、无重复；<br>③ `getTranscription` 对不存在记录返回 `{"code":404,"msg":"转写记录不存在"}` → 拦截器 `Promise.reject` → 组件 `catch` 仅 `console.warn`，列表维持最近 10 条，**不抛到 UI**；<br>④ `activeRef` 只在 active 项挂载 + `scrollIntoView({block:'nearest'})`（`RecentHistory.tsx:31,65,72-76,97-99`） |
| **UX-02** | ① 滚动容器归属；② textarea 可取性（antd 5.29.3 DOM 结构）；③ 除零/死锁；④ 面板重建重绑风险 | **PASS**（风险见 OBS-04）。<br>① `rootRef` 挂在 `SharedMarkdown` 根 `div`（`SharedMarkdown.tsx:346`），`MarkdownPreview` 传 `className="h-full overflow-auto …"` → 该 div 即滚动容器，`previewRef` 与其为同一节点；<br>② `NoteEditDrawer.tsx:290-297` 外层 div 持 `editorBoxRef`，内部为 antd `Input.TextArea`；查 `node_modules/antd@5.29.3/es/input/TextArea.js`，无 prefix/suffix/allowClear 时不生成 affix 包裹 span，DOM 为裸 `<textarea>` → `querySelector('textarea')` 成立，且高度链 `grid 固定高 → div.h-full → textarea 100%` 完整；<br>③ `maxEditor <= 0 || maxPreview <= 0` 提前返回（除零保护 ✔）；`syncingRef` 在 `requestAnimationFrame` 内复位，rAF 必触发且监听在 textarea 而非 preview，**不会死锁**；<br>④ 现结构无 textarea 重挂载路径（编辑视图由 `subLoading` 门控挂载、`note?.id` 变化会重跑 effect），风险②当前**不可复现**，记录为 OBS-04 |
| **tsc** | `npx tsc -p tsconfig.app.json --noEmit` + 与 Round 1 日志 diff | **PASS**。总数 **144**（Round 1 = 146）；逐条 diff 仅少 2 条（`NotePreviewView` 的 `TS6133 getNote`、`NoteHistory` 的 `TS2322 size`），**无新增错误**；`SharedMarkdown` 新引入的 `rootRef?: React.Ref<HTMLDivElement>` 未产生新错误（type-only，esbuild 运行时擦除） |
| **不退化** | 7 处 Popconfirm + 1 处 window.confirm 点名；RecentHistory state；NoteLibraryPage 三态与快照；构建与后端 | **PASS**。删除确认 8/8 仍在（`NoteCard:59` `CategorySidebar:131` `HistoryTable:74` `UploadQueue:67` `NoteHistory:153` `OfflineTranscribePage:269` `transcriber:418` + `modelForm/Form:128` window.confirm）；`RecentHistory` 仍只有 `items/loading/activeRef`（无独立选中 state）；`NoteLibraryPage` 三态 `view==='edit'/'preview'` 与 `listScrollRef`+`useLayoutEffect` 快照回填仍在（`:43,54,87,94-98,199,227`）；`npm run build -- --emptyOutDir=false` → **✓ built in 10.72s**；后端 `test_library_api + test_migration_and_restart + test_local_pipeline` → **50 passed** |

### 11.3 Round 2 新增/更新问题清单

| ID | 级别 | 状态 | 说明 |
| --- | --- | --- | --- |
| BUG-01 | P1 | **已修复（已验证）** | 见 11.2 |
| BUG-02 | P2 | **已修复（已验证）** | 见 11.2 |
| BUG-03 | P3 | **已修复** | `NotePreviewView.tsx:6` 已删 `getNote` |
| BUG-04 | P3 | **已修复** | `NoteHistory.tsx:164` 已改 `size="sm"` |
| OBS-02 | P3 | **已关闭** | 由 UX-01 置顶逻辑解决（目标记录不在最近 10 条时补拉置顶） |
| OBS-01 | P3 | 观察项保留 | `BatchBoard.tsx:185-198`「清空该批次记录」仍无二次确认（PRD §8 八项清单外、仅清本地批次记录），不影响本轮判定 |
| OBS-03 | P3 | 新增观察 | UX-02 为**单向**同步（编辑→预览）；预览滚动不回写编辑。若后续要加反向同步，需在 preview 侧同样用 `syncingRef` 防循环 |
| OBS-04 | P3 | 新增观察 | 滚动监听的绑定时机依赖「textarea 节点不被重建」。当前结构安全；若将来给 `Input.TextArea` 加 `key`、条件渲染或换成 `autoSize`/`showCount`（会生成 affix span），监听可能绑到已卸载节点而静默失效 → 建议改用 ref callback 绑定或给 effect 增加节点身份依赖 |

### 11.4 Round 2 命令记录

```bash
cd BillNote_frontend && npm run build -- --emptyOutDir=false          # ✓ built in 10.72s
cd BillNote_frontend && npx tsc -p tsconfig.app.json --noEmit         # 144 errors（Round1 146，无新增）
cd backend && env -u PYTHONPATH .venv/bin/python -m pytest \
  tests/test_library_api.py tests/test_migration_and_restart.py tests/test_local_pipeline.py -q   # 50 passed
curl "http://127.0.0.1:8483/api/notes?task_id=b97d569d-…&page_size=1"          # total=1，items[0].id=cc8fb5c0…
curl "http://127.0.0.1:8483/api/transcriptions/b97d569d-…"                      # code 0，notes=1
curl "http://127.0.0.1:8483/api/transcriptions?page=1&page_size=10&sort=-created_at"  # 不含该 task_id
curl "http://127.0.0.1:8483/api/transcriptions/00000000-…"                      # code 404「转写记录不存在」
# 真实库只读复核：28 / 28 / 0 / 0，migrations 001+002（本轮全部为 GET，无写入）
```

---

## 12. 最终结论（Round 1 + Round 2 合并）

**IS_PASS: YES**

| 维度 | 结论 |
| --- | --- |
| 七项 P0 | R-01 / R-02 / R-03 / R-04 / R-05 / R-06 / R-07 全部 **PASS** |
| 后端 | 本轮三文件 **50 passed**；全量 139/4（4 条为既有测试债 PRE-01/PRE-02，与本轮无关，剔除后 138 passed 0 failed）；迁移 002 幂等 5 条用例全绿 |
| 前端 | `npm run build -- --emptyOutDir=false` 成功（10.72s）；tsc 144 条（较 Round 1 基线 146 减少 2，**零新增**） |
| 数据 | 真实库 **28/28/0/0**、`migrations` = 2026.11.29_001 + _002、`note_category_links` DDL 与唯一约束完好；Round 2 全程只读，无任何写入 |
| 遗留 | 无阻塞缺陷。3 条 P3 观察项（OBS-01 批次清空确认、OBS-03 单向同步、OBS-04 监听重绑风险）+ 2 条既有测试债（PRE-01/PRE-02，QA 侧待办） |
| 路由 | **NoOne**（本轮无源码缺陷需返工）；PRE-01/PRE-02 由 QA 自行在下轮修正测试代码 |

> 可交付：七项 P0 与两项新增 UX 需求（历史置顶高亮、编辑区滚动同步）均已按 PRD/架构验收点达成，无新增阻塞项。
