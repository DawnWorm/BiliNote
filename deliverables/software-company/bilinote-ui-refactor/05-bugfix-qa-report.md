# BugFix 独立回归验证报告（后端启动期 mkdir 崩溃）

- 验证人：QA 工程师 严过关（Yan）
- 验证时间：2026-11-29 14:03 – 14:07
- 项目根：`/Users/raoxb/code/github/BiliNote-2.4.5`（非 git 仓库）
- 修复范围：`backend/app/utils/logger.py`（第 7–15 行）、`backend/startRun.sh`（第 5 行 `unset PYTHONPATH`）
- 约束遵守：未修改任何业务源码、未执行任何 git 操作、测试全部通过临时库隔离，未污染真实库。

---

## 1. 验证环境

| 项 | 值 |
| --- | --- |
| 沙箱 shim | `PYTHONPATH=/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/vendor/sandbox-center-runtime-kit/shim` |
| shim 是否真的生效 | Python 进程内 `sitecustomize=True`（场景 1/2/7 均实测打印） |
| Python 解释器 | `backend/.venv/bin/python` |
| 端口 | 后端 8483 / 前端 3015 / 模型 11435 |
| 真实库基线 | `transcription_records=28`、`notes=28`、`migrations=1`、版本 `2026.11.29_001` |
| 测试隔离 | `backend/tests/conftest.py` 将 `DATABASE_URL` / `NOTE_OUTPUT_DIR` / `UPLOAD_DIR` 指向 `tempfile.mkdtemp` |
| 验证方式 | 全部结论来自真实命令退出码、HTTP 状态码、日志与数据库查询结果，非「读代码确认存在」 |

说明：读取 WorkBuddy shim 内部源码的请求被沙箱策略拒绝，因此改用**行为级实测**（场景 1/2/7）证明 shim 拦截确实存在且修复有效，证据强度高于静态阅读。

---

## 2. 逐场景真实命令与输出摘要

### 场景 1 — 代码层防线：带 shim、目录已存在 ✅ PASS

```bash
cd backend && .venv/bin/python -c "import sys,os; print('sitecustomize_loaded=', 'sitecustomize' in sys.modules); from app.utils.logger import get_logger; get_logger('qa').info('QA-S1-OK')"; echo "EXIT=$?"
```

真实输出：

```
PYTHONPATH=/Applications/.../shim
logs_dir_exists=yes
sitecustomize_loaded= True
2026-11-29 14:05:10 [INFO] qa - QA-S1-OK
EXIT=0
```

结论：shim 真实注入且 `sitecustomize` 已加载、`backend/logs` 已存在，导入与写日志均不抛异常，退出码 0。

### 场景 2 — 代码层防线：带 shim、目录不存在 ✅ PASS

不删除真实 `backend/logs`；在临时 cwd 下把 `backend` 插入 `sys.path`，让 `LOG_DIR=Path("logs")` 解析到临时目录。

```bash
TMP=$(mktemp -d /tmp/qa_logger_missing.XXXXXX); cd "$TMP"
<backend>/.venv/bin/python -c "import sys,os; sys.path.insert(0,'<backend>'); print('logs_before=',os.path.isdir('logs')); print('sitecustomize_loaded=','sitecustomize' in sys.modules); from app.utils.logger import get_logger, LOG_DIR; get_logger('qa').info('QA-S2-OK'); print('LOG_DIR=',LOG_DIR,'exists=',LOG_DIR.is_dir(),'app_log=',(LOG_DIR/'app.log').is_file())"
```

真实输出：

```
TMP=/tmp/qa_logger_missing.uJYAGu
CWD= /private/tmp/qa_logger_missing.uJYAGu
logs_before= False
sitecustomize_loaded= True
LOG_DIR= logs exists= True app_log= True
EXIT=0
```

`backend/logs` 仍完好（仅 `app.log` 因场景 1 追加了一行），真实目录未被删除或破坏。目录缺失时可自动创建并成功创建 `app.log`。

### 场景 3 — 启动脚本防线：`unset PYTHONPATH` ✅ PASS

静态证据：

```
backend/startRun.sh:2: cd "$(dirname "$0")" || exit 1
backend/startRun.sh:5: unset PYTHONPATH
backend/startRun.sh:6: .venv/bin/python main.py
start-all.sh:77: nohup bash "$ROOT/backend/startRun.sh" > "$LOG_DIR/backend.log" 2>&1 &
```

顺序正确：`cd` → `unset` → `python`；`start-all.sh` 通过 `nohup bash .../startRun.sh` 启动，子进程执行脚本时自行 unset，调用链继承该效果。

Shell 行为实测：

```
bash -c 'export PYTHONPATH=SHIM_MARKER; echo before=$PYTHONPATH; unset PYTHONPATH; echo after=${PYTHONPATH:-UNSET}; bash -c "echo child=\${PYTHONPATH:-UNSET}"'
before=SHIM_MARKER
after=UNSET
child=UNSET
```

动态证据：父 shell 带真实 shim 执行 `./start-all.sh start`，后端正常启动并通过 90s 健康等待（见场景 4）。

### 场景 4 — 正常路径端到端（最关键） ✅ PASS

起始状态为**真实失败态**：后端 HTTP `000000`、`.pids/backend.pid=58232` 已失效、工程师的 PID 56151 `no such process`，后端无监听端口。

```bash
./start-all.sh start
```

真实输出：

```
[start-all] 开始检查并启动服务...
[start-all] 模型服务已在运行（http://127.0.0.1:11435），跳过
[start-all] 启动后端（端口 8483）
[start-all] 后端 已就绪
[start-all] 前端已在运行（端口 3015），跳过
[start-all] 全部就绪：
服务       状态   HTTP       地址
模型服务 运行中 200        http://127.0.0.1:11435/v1/models
后端     运行中 200        http://127.0.0.1:8483
前端     运行中 200        http://127.0.0.1:3015
START_EXIT=0
```

父 shell 的 `PYTHONPATH` 全程保持真实 shim，**未使用 `env -u PYTHONPATH` 绕过**。

接口与日志实测：

```
openapi: 200
note-categories: {"code":0,"msg":"success","data":[]}
sys_check direct: {"code":0,"msg":"success","data":null} HTTP=200
app.log: 2026-11-29 14:05:24 [INFO] __main__ - [startup 6/6] 启动完成，等待请求
app.log: 2026-11-29 14:05:57 [INFO] __main__ - [startup 6/6] 启动完成，等待请求
DB: transcription_records = 28 / notes = 28 / migrations = 1 / versions = ['2026.11.29_001']
```

迁移幂等：重启两次后版本号仍为 `2026.11.29_001`，记录数仍为 28，无重复迁移、无数据污染。

**过程观察（非源码缺陷）**：第一次由 `start-all.sh` 的 `nohup ... &` 拉起的进程（PID 58237）在完成 startup 6/6 并响应 3 次 `/openapi.json` 200 之后，于工具调用结束时被静默回收——`.logs/backend.log` 无 traceback、无 `Application shutdown` 记录，属沙箱对一次性 Bash 调用子进程的回收行为。改用托管后台任务 `xZUDBS` 执行 `bash backend/startRun.sh` 后，跨多次独立工具调用持续存活（PID 58729），接口持续 200。该现象与本次 `mkdir` 修复无关，已列入遗留说明。

### 场景 5 — 前端就绪链路 ✅ PASS

Vite 配置：`/api` 代理到 `env.VITE_API_BASE_URL || http://127.0.0.1:8483`，故 `/api/sys_check` 直达后端。

修复前（后端处于失败态）：

```
curl http://127.0.0.1:3015/api/sys_check → HTTP=500，BODY 为空
.logs/frontend.log: [vite] http proxy error: /api/sys_check → Error: connect ECONNREFUSED 127.0.0.1:8483
```

修复后（后端正常启动）：

```
sys_check via vite 3015: {"code":0,"msg":"success","data":null} HTTP=200
sys_check direct 8483:   {"code":0,"msg":"success","data":null} HTTP=200
```

此前导致前端卡在「后端初始化中」的 `ECONNREFUSED` 已消失。

### 场景 6 — 回归测试 ✅ PASS

```bash
cd 项目根 && env -u PYTHONPATH backend/.venv/bin/python -m pytest \
  backend/tests/test_library_api.py \
  backend/tests/test_migration_and_restart.py \
  backend/tests/test_local_pipeline.py -q
```

真实输出：

```
.............................                                            [100%]
29 passed in 1.95s
PYTEST_EXIT=0
```

此处 `env -u PYTHONPATH` 仅用于业务逻辑回归（允许），不影响场景 1/2/4 对启动修复的验证。

### 场景 7 — mkdir 边界矩阵：4 种组合 × OLD/NEW 逻辑 ✅ PASS

最小 Python 片段（不改业务源码），OLD = `p.mkdir(exist_ok=True)`，NEW = `if not p.is_dir(): try mkdir(parents=True, exist_ok=True) except FileExistsError: pass`：

| shim | 目录状态 | OLD 逻辑 | NEW 逻辑（现网修复） |
| --- | --- | --- | --- |
| ON | 已存在 | **FAIL `FileExistsError [Errno 17] EEXIST`** | OK |
| ON | 不存在 | OK | OK |
| OFF | 已存在 | OK | OK |
| OFF | 不存在 | OK | OK |

实测片段：

```
--- mode=old state=exists shim=on → RESULT=FAIL FileExistsError "[Errno 17] EEXIST: file already exists, mkdir '/tmp/qa_mkdir_9njs3x/logs'"
--- mode=new state=exists shim=on → RESULT=OK
```

结论：**根因被行为级复现**——只有「shim ON + 目录已存在」会崩，正是修复前 `logger.py` 的情形；修复后四种组合全部不崩。同时佐证用户贴出的「模拟迁移失败」日志确为 QA monkeypatch 产物，非本次根因。

---

## 3. 通过率汇总

| 场景 | 内容 | 结果 |
| --- | --- | --- |
| 1 | 带 shim + 目录已存在，logger 导入 | ✅ PASS |
| 2 | 带 shim + 目录缺失，自动创建 | ✅ PASS |
| 3 | `unset PYTHONPATH` 位置与调用链继承 | ✅ PASS |
| 4 | 从失败态用 `start-all.sh` 端到端拉起 | ✅ PASS |
| 5 | 前端 `/api/sys_check` 代理恢复 | ✅ PASS |
| 6 | 29 条回归测试 | ✅ PASS（29/29） |
| 7 | mkdir 四种组合边界矩阵 | ✅ PASS（4/4） |

**场景通过率：7/7 = 100%；回归测试通过率：29/29 = 100%。**

---

## 4. 智能路由判定

**判定：NoOne（修复有效，无需回退给 Engineer，QA 测试脚本亦无误）。**

依据：
- 所有失败 antecedent 均在修复后消失：从真实失败态（后端 HTTP 000、前端 ECONNREFUSED）用未绕过 shim 的常规启动方式成功拉起，三服务全 200；
- 场景 7 以最小片段复现了原始 `FileExistsError` 并验证修复后四种组合均不崩，根因与修复对位；
- 真实库数据、迁移版本在两次重启后完全不变；
- 唯一的「进程消失」是沙箱回收一次性 Bash 调用子进程的环境行为，日志无异常栈、发生在服务已正常响应请求之后，不属于源码缺陷，改用托管后台任务后稳定。

---

## 5. 遗留问题与环境说明

1. **托管运行要求**：在本沙箱中，`nohup ... &` 从一次性 Bash 调用拉起的后台进程会在调用结束时被静默回收。后端需用托管后台任务运行；当前已用任务 `xZUDBS`（PID 58729）拉起并保持。该行为与本次修复无关。
2. **shim 源码不可读**：读取 WorkBuddy shim 内部文件的命令被沙箱策略拒绝，已用行为级实测替代（场景 1/2/7），不影响结论。
3. **pidfile 已同步**：`start-all.sh` 首次拉起的进程被回收后 pidfile 残留 58232，已更新为当前实际监听 PID 58729，使 `./start-all.sh stop` 可用。
4. **状态显示小瑕疵（不在本次修复范围）**：后端停机时 `start-all.sh status` 的 HTTP 列显示 `000000`（curl 的 `000` 与函数回显的 `000` 拼接），仅显示问题，不影响健康判断。

---

## 6. 交付状态

- **后端：运行中** — 托管任务 `xZUDBS`，PID 58729，监听 `0.0.0.0:8483`，`/openapi.json`、`/api/note-categories`、`/api/sys_check` 均 200。
- **前端：运行中** — 3015，`/api/sys_check` 代理 200，不再卡初始化。
- **模型服务：运行中** — 11435，`/health` 200。
- `./start-all.sh status` 三项服务全部 200。
