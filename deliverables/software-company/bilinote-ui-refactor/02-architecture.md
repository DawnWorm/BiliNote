# BiliNote 界面重构 + 后端持久化 — 系统架构设计

| 项目信息 | 内容 |
| --- | --- |
| 文档语言 | 中文 |
| 架构师 | 高见远（Gao） |
| 对应 PRD | `01-prd.md`（完整增量版，本轮 P0 一次性交付） |
| 代码根 | `/Users/raoxb/code/github/BiliNote-2.4.5` |
| 前端 | `BillNote_frontend/`（React 19 + TS + Vite 6 + Tailwind 4 + antd 5 + react-router-dom 7） |
| 后端 | `backend/`（FastAPI + SQLAlchemy 2.0 + SQLite `bili_note.db`） |
| 本文定位 | 数据模型、API 契约、调用流程、任务分解；不含源码改动 |

---

## 1. 实现方案与框架选型

### 1.1 七个核心技术难点与对策

| # | 难点 | 对策 |
| --- | --- | --- |
| C1 | **数据权威源迁移**：IndexedDB 是唯一数据源导致重启丢失 | 后端 SQLite 为唯一权威源；IndexedDB 降级为「进行中任务离线缓存 / 即时预览」；列表/详情一律走 API |
| C2 | **后台线程与请求级 Session 生命周期冲突**：串行执行器在 worker 线程运行，不能用 `get_db()` 的 request session | 所有状态回写/落库用 `with SessionLocal() as db:` 自管会话，写完即关；禁止跨线程复用 Session |
| C3 | **存量 `note_results/*.json` 零丢失迁移** | 启动期执行 `run_migrations()`；`migrations` 表记录版本；按 `task_id + (task_id,version)` 判重 upsert；失败只记日志不阻塞启动 |
| C4 | **离线转写复用现有转写引擎，不另起流水线** | 代码中 `SUPPORT_PLATFORM_MAP` **已注册 `'local': LocalDownloader()`**，`LocalDownloader.download()` 直接读 `/uploads/*`、ffmpeg 转 mp3、抽封面，天然无网络下载。`/local/generate` 只做「登记记录 + 复用 `run_note_task(..., platform='local')`」 |
| C5 | **外壳重构不破坏现有三栏工作流** | 新增 `ShellLayout` 作为 `/` 父布局；`HomeLayout` 下沉为纯内容组件（删 Logo / 设置 Link）；`SettingLayout` 降级为二级布局（删返回首页 Link）；`NoteForm/BatchBoard/MarkdownViewer` 不动 |
| C6 | **状态枚举与文件名对齐** | 统一使用后端 `TaskStatus` 的 9 个取值；DB 存 `.value` 字符串；`task_status` 返回结构保持 `{status,result,message,task_id}` 不破坏前端轮询 |
| C7 | **启动回灌与离线缓存覆盖顺序**（R-17） | 新增 `src/store/bootstrap.ts`：后端就绪后并发拉取记录/笔记/分类并以**后端结果覆盖** store；IndexedDB 残留只在回灌完成前用于「进行中任务即时预览」，回灌后不再作为历史数据源 |

### 1.2 框架选型（结论：不引入任何新框架/新依赖）

| 层 | 选型 | 理由 |
| --- | --- | --- |
| 后端 ORM | 沿用 **SQLAlchemy 2.0 + `Base.metadata.create_all`** | 已在用；`init_db()` 已被 lifespan 调用，import 新模型即自动建表 |
| 迁移 | **不引入 Alembic**，自建 `migrations` 轻量版本表 | PRD 明确；本轮只有一个迁移版本，Alembic 收益为负 |
| 后端校验 | **Pydantic v2 BaseModel** | 已在用；`VideoRequest` 的 `model_validator/field_validator` 模式直接沿用 |
| 后端分层 | Router → Service/DAO → DB + `note_results` 文件 | 与现有 `video_task_dao.py` 风格一致；DAO 只做数据存取 |
| 前端表格/表单 | **antd 5 已安装（^5.24.8）**：历史区用 `Table`（分页/排序/筛选开箱即用），笔记区用 `Drawer + Input.TextArea`，离线区用 `Upload` 的受控模式 | 零新增依赖；避免自造分页器 |
| 前端其余 UI | 在线区保留 shadcn/radix + Tailwind 原样；菜单/侧栏自绘 | 避免 antd 与 shadcn 两套样式在同一区域混用 |
| 图标 | `lucide-react`（已在用） | 零新增 |
| 前端状态 | zustand 5：`useLibraryStore`（**不持久化**）+ `useTaskStore`（保留 idb-keyval，仅进行中） | 权威数据在后端，library store 每次进页面重新拉取 |
| 路由 | `ShellLayout` 作 `/` 父路由；`settings` 子路由树原样保留；Tauri 用 `HashRouter`、Web 用 `BrowserRouter` 不变 | `/settings/*` 路径不变即兼容（Q8） |

### 1.3 架构模式

```
后端：Router(HTTP)  →  Service(编排/迁移/级联)  →  DAO(SQLAlchemy)  →  SQLite
                                  └─ 文件副作用：note_results/、uploads/（大字段不入库）
前端：bootstrap.ts(启动回灌) → useLibraryStore(后端数据镜像) → Page → UI
                  ↘ useTaskStore(仅进行中任务即时预览，idb-keyval 离线缓存)
```

---

## 2. 文件清单

> 全部为相对路径。`新增` / `修改` 标明动作；`保留` 用于强调不可动的关键文件。

### 2.1 后端新增

| 文件 | 职责 |
| --- | --- |
| `backend/app/db/models/transcription_records.py` | `TranscriptionRecord` ORM；三索引 + `task_id` 唯一约束 |
| `backend/app/db/models/notes.py` | `Note` ORM；`(task_id, version)` 唯一约束 + `is_current` |
| `backend/app/db/models/note_categories.py` | `NoteCategory` ORM；`name` 唯一、`parent_id` 预留 |
| `backend/app/db/models/migrations.py` | `MigrationRecord` ORM；迁移版本标记 |
| `backend/app/db/models/__init__.py` | 汇总导出 4 个模型，供 `init_db()` 一次 import |
| `backend/app/db/transcription_dao.py` | 记录 upsert / 分页筛选 / 状态批量更新 / 级联删除 |
| `backend/app/db/note_dao.py` | 笔记 CRUD / 版本 upsert / 当前版本切换 / 分类计数 |
| `backend/app/db/category_dao.py` | 分类 CRUD；删除分类时 `notes.category_id = NULL` |
| `backend/app/db/migration_dao.py` | 迁移版本读取/写入（幂等闸门） |
| `backend/app/schemas/__init__.py` | schema 汇总导出 |
| `backend/app/schemas/transcription.py` | `TranscriptionCreate/Patch/Out/Detail/ListQuery` |
| `backend/app/schemas/note.py` | `NoteCreate/Update/Out/VersionOut/ListQuery` |
| `backend/app/schemas/category.py` | `CategoryCreate/Update/Out` |
| `backend/app/schemas/local.py` | `LocalUploadOut/LocalGenerateRequest/BatchProgressOut` |
| `backend/app/schemas/common.py` | `PageResult[T]` 统一分页响应模型 |
| `backend/app/routers/transcriptions.py` | 记录 6 个 API |
| `backend/app/routers/notes.py` | 笔记 6 个 API |
| `backend/app/routers/note_categories.py` | 分类 4 个 API |
| `backend/app/routers/local.py` | `/local/upload`、`/local/generate`、`/local/batches/{id}` |
| `backend/app/services/library_service.py` | 跨 DAO 编排：级联删除、批次聚合、同任务重试一致性 |
| `backend/app/services/data_migration.py` | 存量 JSON 幂等迁移 + 重启中断任务标 FAILED + 版本清理 |

### 2.2 后端修改

| 文件 | 改动点 |
| --- | --- |
| `backend/app/db/init_db.py` | import 4 个新模型；`create_all` 后调用 `run_migrations()` |
| `backend/app/__init__.py` | `include_router` 注册 4 个新 router（prefix `/api`） |
| `backend/main.py` | lifespan 由 5 步扩为 6 步：在 `init_db()` 后插入迁移步骤（编号改 `[startup n/6]`） |
| `backend/app/routers/note.py` | `generate_note` 登记 PENDING 记录；`task_status` 改为 DB 优先 + 文件回退；`delete_task` 实装；`save_note_to_file`（**本文件第 89 行，不在 services/note.py**）同步写 `notes` 表；`run_note_task` 增加 `source_type/batch_id` 可选参数 |
| `backend/app/services/note.py` | `_update_status`（第 314 行）写 `.status.json` 的同时 upsert `transcription_records.status`；成功时回写 `finished_at` / `transcript_path` |
| `backend/requirements.txt` | **仅核对，零改动**（`python-multipart==0.0.20` 与 `SQLAlchemy==2.0.41` 均已存在） |

### 2.3 后端保留（明确不动）

| 文件 | 理由 |
| --- | --- |
| `backend/app/db/video_task_dao.py` | `video_tasks` 表与其 `get_task_by_video` 语义保留；新表仅按 `task_id` 关联 |
| `backend/app/db/engine.py` | `Base/SessionLocal/get_db` 已满足需求 |
| `backend/app/services/task_serial_executor.py` | 串行执行器原样复用 |
| `backend/app/downloaders/local_downloader.py` | `platform='local'` 分支已可用，原样复用（Q10） |

### 2.4 前端新增

| 文件 | 职责 |
| --- | --- |
| `BillNote_frontend/src/layouts/ShellLayout.tsx` | 左固定菜单（宽 200px）+ 右 `<Outlet />`；承载 Logo 与 `BackendHealthIndicator` 之外的全局结构 |
| `BillNote_frontend/src/components/layout/SideMenu.tsx` | 5 项一级菜单（`NavLink` 高亮；Clapperboard/FolderOpen/History/NotebookPen/Settings） |
| `BillNote_frontend/src/types/library.ts` | 前后端对齐的 `TranscriptionRecord/Note/NoteCategory/BatchProgress/PageResult` 类型与查询参数 |
| `BillNote_frontend/src/services/transcription.ts` | `list/get/remove/retry` |
| `BillNote_frontend/src/services/category.ts` | `list/create/update/remove` |
| `BillNote_frontend/src/services/local.ts` | `upload/generate/getBatch` |
| `BillNote_frontend/src/store/useLibraryStore.ts` | `transcriptions/notes/categories/filters` + 加载与变更动作（**不持久化**） |
| `BillNote_frontend/src/store/bootstrap.ts` | **启动回灌（R-17）**：后端就绪后并发拉取记录/笔记/分类并覆盖 store；IDB 残留仅用于进行中任务即时预览，回灌完成后剔除终态项。导出 `bootstrapLibrary(): Promise<void>` 与 `isBootstrapped()` |
| `BillNote_frontend/src/hooks/useBatchProgress.ts` | 按 `batch_id` 轮询 `/local/batches/{id}`，间隔 2s，终态自停 |
| `BillNote_frontend/src/pages/OfflineTranscribePage.tsx` | 离线转写区容器 |
| `BillNote_frontend/src/pages/HistoryPage.tsx` | 转写历史区容器 |
| `BillNote_frontend/src/pages/NoteLibraryPage.tsx` | 笔记管理区容器 |
| `BillNote_frontend/src/components/offline/FilePicker.tsx` | 文件/目录选择（Web/Tauri 统一用 `<input type=file webkitdirectory>`，见 §5 决策 D6） |
| `BillNote_frontend/src/components/offline/UploadQueue.tsx` | 逐文件上传队列、大小/进度/失败原因 |
| `BillNote_frontend/src/components/offline/BatchProgressPanel.tsx` | 批次聚合进度表 + 失败项提示 |
| `BillNote_frontend/src/components/history/HistoryFilterBar.tsx` | 关键词/状态/来源/时间筛选 |
| `BillNote_frontend/src/components/history/HistoryTable.tsx` | antd `Table` + 分页 + 查看/重试/删除 |
| `BillNote_frontend/src/components/notes/CategorySidebar.tsx` | 全部分类/未分类/各分类 + 新建/重命名/删除 |
| `BillNote_frontend/src/components/notes/NoteCard.tsx` | 笔记卡片（标题/摘要/分类/更新时间） |
| `BillNote_frontend/src/components/notes/NoteEditDrawer.tsx` | antd `Drawer` 编辑标题/正文/分类 |
| `BillNote_frontend/src/components/history/RecentHistory.tsx` | 在线区内嵌「最近 10 条」快捷预览（Q6） |

### 2.5 前端修改

| 文件 | 改动点 |
| --- | --- |
| `BillNote_frontend/src/App.tsx` | 把 `ShellLayout` 挂为 `/` 的父 element；新增 `offline/history/notes` 三个一级路由；在 `initialized` 后、渲染路由前调用 `bootstrapLibrary()`（失败只降级不清空 IDB）；`settings` 子树与顶层 hooks/守卫保持不变 |
| `BillNote_frontend/src/layouts/HomeLayout.tsx` | 删除 header 内 Logo 与设置 Link；`History` prop 改传 `<RecentHistory />`；三栏 23/16/61 与拖拽折叠能力保留 |
| `BillNote_frontend/src/layouts/SettingLayout.tsx` | 删除自身 header（Logo + 返回首页 Link）；仅保留左 300px `Menu` + 右 `<Outlet />`，由 Shell 承载外壳 |
| `BillNote_frontend/src/pages/HomePage/Home.tsx` | 传给 `HomeLayout` 的 History 槽位替换为 `RecentHistory` |
| `BillNote_frontend/src/store/taskStore/index.ts` | 收缩：`tasks` 仅存非终态 + 当前预览；新增 `removeTaskLocal()`；`removeTask` 不再作为历史数据源；保留 `batches` 供在线批量提交使用 |
| `BillNote_frontend/src/hooks/useTaskPolling.ts` | 对齐收缩后的 store（现引用了 store 中不存在的 `updateTaskStatus`，顺带修正）；任务进入终态后从缓存移除并触发 library 刷新 |
| `BillNote_frontend/src/services/note.ts` | 在 `generateNote/delete_task/get_task_status` 之外追加笔记 CRUD 与版本接口 |
| `BillNote_frontend/package.json` | **仅核对，零改动**（antd/react-router-dom/zustand/idb-keyval/uuid 均已在依赖中） |

---

## 3. 数据结构与接口

### 3.1 ER 图

```mermaid
erDiagram
  TRANSCRIPTION_RECORDS ||--o{ NOTES : "task_id"
  NOTE_CATEGORIES ||--o{ NOTES : "category_id"
  MIGRATIONS ||--o| TRANSCRIPTION_RECORDS : "marks"

  TRANSCRIPTION_RECORDS {
    text id PK
    text task_id UK
    text user_id
    text source_type
    text platform
    text video_id
    text video_url
    text title
    text cover_url
    text local_file_path
    real duration
    text status
    text error_message
    text config_snapshot
    text transcript_path
    text batch_id
    datetime created_at
    datetime updated_at
    datetime finished_at
  }
  NOTES {
    text id PK
    text task_id FK
    text category_id FK
    text user_id
    text title
    text content
    int version
    bool is_current
    text style
    text model_name
    datetime created_at
    datetime updated_at
  }
  NOTE_CATEGORIES {
    text id PK
    text name UK
    text parent_id
    int sort_order
    text user_id
    datetime created_at
    datetime updated_at
  }
  MIGRATIONS {
    text version PK
    datetime applied_at
  }
```

### 3.2 类图（ORM + DAO + Schema + 前端 Store/Service）

```mermaid
classDiagram
    class TranscriptionRecord {
        +str id
        +str task_id
        +str user_id
        +str source_type
        +str platform
        +str video_id
        +str video_url
        +str title
        +str cover_url
        +str local_file_path
        +float duration
        +str status
        +str error_message
        +str config_snapshot
        +str transcript_path
        +str batch_id
        +datetime created_at
        +datetime updated_at
        +datetime finished_at
    }
    class Note {
        +str id
        +str task_id
        +str category_id
        +str user_id
        +str title
        +str content
        +int version
        +bool is_current
        +str style
        +str model_name
        +datetime created_at
        +datetime updated_at
    }
    class NoteCategory {
        +str id
        +str name
        +str parent_id
        +int sort_order
        +str user_id
        +datetime created_at
        +datetime updated_at
    }
    class MigrationRecord {
        +str version
        +datetime applied_at
    }

    class TranscriptionDAO {
        +upsert(db, data) TranscriptionRecord
        +get_by_task_id(db, task_id) TranscriptionRecord
        +patch_status(db, task_id, status, message, finished_at) bool
        +list(db, query) PageResult
        +delete(db, task_id) int
        +mark_interrupted_failed(db, message) int
        +aggregate_batch(db, batch_id) BatchProgress
    }
    class NoteDAO {
        +upsert_version(db, task_id, content, style, model_name) Note
        +create(db, data) Note
        +update(db, note_id, patch) Note
        +delete_by_task(db, task_id) int
        +list(db, query) PageResult
        +versions(db, task_id) List~Note~
        +prune_versions(db, keep, days) int
    }
    class CategoryDAO {
        +list_with_count(db) List~CategoryOut~
        +create(db, data) NoteCategory
        +update(db, cat_id, patch) NoteCategory
        +delete_and_detach(db, cat_id) int
    }
    class LibraryService {
        +delete_task_cascade(task_id) bool
        +retry(task_id) str
        +migrate_legacy_json() void
    }
    class DataMigration {
        +run_migrations() void
        +migrate_legacy_json() dict
        +mark_stale_tasks_failed() int
    }

    class PageResult {
        +List~T~ items
        +int total
        +int page
        +int page_size
    }
    class TranscriptionOut {
        +str task_id
        +str source_type
        +str platform
        +str status
        +str title
        +str created_at
    }
    class NoteOut {
        +str id
        +str task_id
        +str category_id
        +str title
        +str content
        +int version
        +bool is_current
    }
    class BatchProgressOut {
        +str batch_id
        +int total
        +int success
        +int failed
        +int running
        +List~dict~ items
    }

    class useLibraryStore {
        +TranscriptionRecord[] transcriptions
        +Note[] notes
        +NoteCategory[] categories
        +object filters
        +int total
        +loadTranscriptions(q) Promise
        +loadNotes(q) Promise
        +loadCategories() Promise
        +retryTranscription(taskId) Promise
        +deleteTranscription(taskId) Promise
        +saveNote(id, patch) Promise
        +deleteNote(id) Promise
        +createCategory(name) Promise
        +deleteCategory(id) Promise
    }
    class useTaskStore {
        +Task[] tasks
        +str currentTaskId
        +Batch[] batches
        +addPendingTask(taskId, platform, formData, setAsCurrent) void
        +updateTaskContent(id, patch) void
        +removeTaskLocal(id) void
        +setCurrentTask(id) void
    }
    class transcriptionApi {
        +list(q) Promise~PageResult~
        +get(taskId) Promise~TranscriptionOut~
        +remove(taskId) Promise
        +retry(taskId) Promise~str~
    }
    class noteApi {
        +list(q) Promise~PageResult~
        +get(id) Promise~NoteOut~
        +create(data) Promise~NoteOut~
        +update(id, patch) Promise~NoteOut~
        +remove(id) Promise
        +versions(taskId) Promise~NoteOut[]~
    }
    class categoryApi {
        +list() Promise~NoteCategory[]~
        +create(data) Promise~NoteCategory~
        +update(id, patch) Promise~NoteCategory~
        +remove(id) Promise
    }
    class localApi {
        +upload(file) Promise~LocalUploadOut~
        +generate(files, config) Promise~BatchProgressOut~
        +getBatch(batchId) Promise~BatchProgressOut~
    }
    class bootstrapLibrary {
        +bootstrapLibrary() Promise~void~
        +isBootstrapped() bool
        +reconcileLocalTasks() void
    }

    bootstrapLibrary --> useLibraryStore : overwrites with backend data
    bootstrapLibrary --> useTaskStore : drops terminal cached tasks
    bootstrapLibrary --> transcriptionApi : calls
    bootstrapLibrary --> noteApi : calls
    bootstrapLibrary --> categoryApi : calls
    TranscriptionRecord "1" --> "0..*" Note : task_id
    NoteCategory "1" --> "0..*" Note : category_id
    MigrationRecord "1" --> "0..1" TranscriptionRecord : version gate
    TranscriptionDAO ..> TranscriptionRecord : manages
    NoteDAO ..> Note : manages
    CategoryDAO ..> NoteCategory : manages
    LibraryService --> TranscriptionDAO : uses
    LibraryService --> NoteDAO : uses
    LibraryService --> CategoryDAO : uses
    DataMigration --> LibraryService : uses
    useLibraryStore --> transcriptionApi : calls
    useLibraryStore --> noteApi : calls
    useLibraryStore --> categoryApi : calls
    useLibraryStore --> localApi : calls
    useTaskStore ..> noteApi : polling via get_task_status
    transcriptionApi ..> TranscriptionOut : returns
    noteApi ..> NoteOut : returns
    localApi ..> BatchProgressOut : returns
    TranscriptionDAO ..> PageResult : returns
```

### 3.3 表约束与索引明细

| 表 | 约束 / 索引 | 说明 |
| --- | --- | --- |
| `transcription_records` | PK `id`；UNIQUE `task_id`；INDEX `status`, `created_at`, `source_type`, `batch_id` | `id == task_id`（UUID），保留两列是为迁移与旧代码兼容 |
| `notes` | PK `id`；UNIQUE `(task_id, version)`；FK `task_id → transcription_records.task_id`；FK `category_id → note_categories.id`；INDEX `category_id`, `(task_id, is_current)` | 版本从 1 递增，仅一行 `is_current=1` |
| `note_categories` | PK `id`；UNIQUE `name`；INDEX `sort_order` | `parent_id` 预留列，**不加 FK / 不建索引 / UI 不展开** |
| `migrations` | PK `version` | 本轮版本串 `2026.11.29_001` |

**字段补充结论（Q7 / Q9）**：PRD 4.1 原表结构未列 `parent_id` 与 `user_id`，但 Q7/Q9 已明确要求预留，本设计**均补上**：
- `note_categories.parent_id TEXT NULL` — 为 Q7 的默认建议落列，本轮单层不展开；
- 三张业务表 `user_id TEXT NOT NULL DEFAULT 'default'` — 为 Q9 预留，暂不加索引与过滤条件。

### 3.4 状态枚举（`app/enmus/task_status_enums.py`，原样复用）

`PENDING → PARSING → DOWNLOADING → TRANSCRIBING → SUMMARIZING → FORMATTING → SAVING → SUCCESS | FAILED`

- 终态集合：`{SUCCESS, FAILED}`；前端 store 只保留非终态任务。
- 重启清理：`status NOT IN (SUCCESS, FAILED)` → `FAILED`，`error_message='服务重启中断，请在历史区重试'`（Q3）。
- 前端旧数据兼容：`FAILD` / `RUNNING` 读入时归一化为 `FAILED` / `PARSING`。

### 3.5 Pydantic Schema 关键签名

```python
class TranscriptionCreate(BaseModel):
    task_id: str
    source_type: Literal["online", "offline", "local"] = "online"
    platform: str = "bilibili"
    video_id: Optional[str] = None
    video_url: Optional[str] = None
    title: Optional[str] = None
    cover_url: Optional[str] = None
    local_file_path: Optional[str] = None
    duration: float = 0
    config_snapshot: Optional[dict] = None
    batch_id: Optional[str] = None

class TranscriptionPatch(BaseModel):
    status: Optional[TaskStatus] = None
    error_message: Optional[str] = None
    title: Optional[str] = None
    transcript_path: Optional[str] = None
    finished_at: Optional[datetime] = None

class TranscriptionListQuery(BaseModel):
    keyword: Optional[str] = None
    status: Optional[str] = None
    source_type: Optional[str] = None
    category_id: Optional[str] = None
    start_at: Optional[datetime] = None
    end_at: Optional[datetime] = None
    page: int = Field(1, ge=1)
    page_size: int = Field(20, ge=1, le=200)
    sort: str = "-created_at"   # 前缀 - 表示倒序，白名单：created_at/updated_at/title/status

class NoteUpdate(BaseModel):
    title: Optional[str] = None
    content: Optional[str] = None
    category_id: Optional[str] = None   # 传 null 表示转为未分类

class LocalGenerateRequest(BaseModel):
    files: List[LocalFileItem]          # {url, path, name}
    config: dict                        # model_name/provider_id/quality/style/format...
    batch_id: Optional[str] = None      # 不传则后端生成 UUID
```

### 3.6 API 总表（19 个新增）

| # | 方法 | 路径 | 入参 | 返回 `data` |
| --- | --- | --- | --- | --- |
| 1 | GET | `/api/transcriptions` | `TranscriptionListQuery` | `PageResult<TranscriptionOut>` |
| 2 | GET | `/api/transcriptions/{task_id}` | path | `TranscriptionOut` + `notes[]` |
| 3 | POST | `/api/transcriptions` | `TranscriptionCreate` | `TranscriptionOut` |
| 4 | PATCH | `/api/transcriptions/{task_id}` | `TranscriptionPatch` | `TranscriptionOut` |
| 5 | DELETE | `/api/transcriptions/{task_id}` | path | `{deleted: int}` |
| 6 | POST | `/api/transcriptions/{task_id}/retry` | path | `{task_id}` |
| 7 | GET | `/api/notes` | `category_id,keyword,task_id,page,page_size` | `PageResult<NoteOut>` |
| 8 | GET | `/api/notes/{id}` | path | `NoteOut` |
| 9 | POST | `/api/notes` | `NoteCreate` | `NoteOut` |
| 10 | PUT | `/api/notes/{id}` | `NoteUpdate` | `NoteOut`（新版本） |
| 11 | DELETE | `/api/notes/{id}` | path | `{deleted: int}`（该 task 全部版本） |
| 12 | GET | `/api/notes/{id}/versions` | path | `NoteOut[]` |
| 13 | GET | `/api/note-categories` | — | `CategoryOut[]`（含 `note_count`） |
| 14 | POST | `/api/note-categories` | `{name,sort_order}` | `CategoryOut` |
| 15 | PUT | `/api/note-categories/{id}` | `{name,sort_order}` | `CategoryOut` |
| 16 | DELETE | `/api/note-categories/{id}` | path | `{detached: int}` |
| 17 | POST | `/api/local/upload` | multipart `file` | `{url:"/uploads/x", path:"x"}` |
| 18 | POST | `/api/local/generate` | `LocalGenerateRequest` | `{batch_id, task_ids[]}` |
| 19 | GET | `/api/local/batches/{batch_id}` | path | `BatchProgressOut` |

**修改的已有 API**：`POST /api/generate_note`、`GET /api/task_status/{task_id}`、`POST /api/delete_task`。
**保留不动**：`POST /api/upload`、`POST /api/collection_videos`、`GET /api/image_proxy`。

---

## 4. 程序调用流程

### 4.1 在线任务：提交 → 状态回写 → 完成落库 → 前端展示

```mermaid
sequenceDiagram
    participant FE as NoteForm/useTaskPolling
    participant API as routers/note.py
    participant EX as task_serial_executor
    participant NG as NoteGenerator
    participant DAO as transcription_dao/note_dao
    participant FS as note_results/

    FE->>API: POST /api/generate_note
    API->>API: 转写模型就绪门禁
    API->>DAO: upsert_transcription PENDING source_type=online config_snapshot
    API->>NG: _update_status PENDING
    NG->>FS: 写 task_id.status.json
    API->>EX: background_tasks.add_task run_note_task
    API-->>FE: code=0 data=task_id
    FE->>FE: useTaskStore.addPendingTask 启动 3s 轮询

    EX->>NG: generate 流水线
    loop 每个阶段
        NG->>NG: PARSING DOWNLOADING TRANSCRIBING SUMMARIZING SAVING
        NG->>FS: 写 status.json
        NG->>DAO: patch_status 同阶段写库
    end
    NG->>FS: 写 _transcript.json _markdown.md
    EX->>FS: save_note_to_file 写 task_id.json
    EX->>DAO: upsert_note version=1 is_current=True
    EX->>DAO: patch_status SUCCESS finished_at transcript_path
    NG->>DAO: _save_metadata 写 video_tasks 保留原逻辑

    loop 每 3 秒
        FE->>API: GET /api/task_status/task_id
        API->>DAO: 查 DB 状态 优先
        API->>FS: 成功时读取 task_id.json 作为 result
        API-->>FE: status result message task_id
    end
    FE->>FE: SUCCESS 则 useTaskStore.removeTaskLocal
    FE->>DAO: useLibraryStore.loadTranscriptions 与 loadNotes 刷新
```

### 4.2 重启后回灌恢复

```mermaid
sequenceDiagram
    participant BOOT as backend/main.py lifespan
    participant INIT as db/init_db.py
    participant MIG as services/data_migration.py
    participant DAO as transcription_dao/note_dao
    participant FS as note_results/
    participant APP as App.tsx
    participant BS as store/bootstrap.ts
    participant STORE as useLibraryStore/useTaskStore
    participant API as routers/note.py

    BOOT->>INIT: startup 2/6 init_db
    INIT->>INIT: create_all 建 4 张新表
    BOOT->>MIG: startup 3/6 run_migrations 同步执行 HTTP 就绪前完成
    MIG->>DAO: 查 migrations 版本
    alt 版本 2026.11.29_001 不存在
        MIG->>FS: 扫描 task_id.json 排除 status audio transcript markdown
        loop 每个结果文件
            MIG->>FS: 读 json 与同名 status.json
            MIG->>DAO: upsert_transcription 元信息来自 audio_meta 状态来自 status.json
            MIG->>DAO: upsert_transcript transcript 回灌 transcript_path 指向缓存
            MIG->>DAO: upsert_note 旧字符串与 Markdown 数组统一展开多版本
        end
        MIG->>DAO: mark_stale_tasks_failed 非终态改 FAILED 提供一键重试
        MIG->>DAO: prune_versions 留最近 20 版且 90 天内
        MIG->>DAO: 写 migrations 版本
    else 已迁移
        MIG->>MIG: 仅执行 stale 状态清理 幂等
    end
    MIG-->>BOOT: 失败仅日志 不阻塞启动

    APP->>APP: useCheckBackend 就绪
    APP->>BS: await bootstrapLibrary
    BS->>STORE: 先装载 idb-keyval 进行中任务用于即时预览
    par 并发回灌
        BS->>DAO: loadTranscriptions
        BS->>DAO: loadNotes
        BS->>DAO: loadCategories
    end
    DAO-->>BS: SQLite 全量数据 重启不丢
    BS->>STORE: 后端结果覆盖 useLibraryStore 残留
    loop 每个进行中缓存任务
        BS->>API: GET /task_status 二次核对
        API-->>BS: 当前状态
        BS->>STORE: 已终态项从 IDB 缓存剔除
    end
    BS-->>APP: 回灌完成 isBootstrapped=true
    APP->>APP: 渲染路由 页面只读后端镜像
```

### 4.3 离线文件/目录上传 → 批量提交 → 批次进度

```mermaid
sequenceDiagram
    participant FE as OfflineTranscribePage
    participant PICK as FilePicker
    participant UP as routers/local.py
    participant GEN as routers/note.py
    participant EX as task_serial_executor
    participant NG as LocalDownloader + NoteGenerator
    participant DAO as transcription_dao

    FE->>PICK: 选择文件 或 目录 webkitdirectory
    PICK-->>FE: File 列表
    loop 每个文件
        FE->>UP: POST /api/local/upload multipart
        UP->>UP: 保存到 uploads/ 安全文件名
        UP-->>FE: url /uploads/x 与 path
    end
    FE->>GEN: POST /api/local/generate files config
    GEN->>GEN: batch_id = UUID
    loop 每个文件
        GEN->>DAO: upsert_transcription source_type=offline platform=local batch_id
        GEN->>NG: _update_status PENDING
        GEN->>EX: add_task run_note_task task_id /uploads/x local
    end
    GEN-->>FE: batch_id task_ids
    FE->>FE: useBatchProgress 每 2 秒轮询

    loop 各任务串行执行
        EX->>NG: generate platform=local
        NG->>NG: LocalDownloader 读本地文件 转 mp3 抽封面 无网络下载
        NG->>NG: 转写缓存优先 复用现有引擎
        NG->>DAO: patch_status 各阶段
        NG->>DAO: 完成写 notes 与 SUCCESS
    end

    loop 每 2 秒
        FE->>UP: GET /api/local/batches/batch_id
        UP->>DAO: aggregate_batch 按 batch_id 聚合
        UP-->>FE: total success failed running items
    end
    FE->>FE: 全终态停止轮询 失败项显示原因
```

### 4.4 笔记编辑 / 分类 / 删除

```mermaid
sequenceDiagram
    participant FE as NoteLibraryPage
    participant NAPI as routers/notes.py
    participant CAPI as routers/note_categories.py
    participant TAPI as routers/transcriptions.py
    participant ND as note_dao
    participant CD as category_dao
    participant TD as transcription_dao

    FE->>CD: GET /api/note-categories
    FE->>ND: GET /api/notes 按分类与关键词
    ND-->>FE: PageResult NoteOut

    FE->>NAPI: PUT /api/notes/id title content category_id
    NAPI->>ND: 当前版本 is_current=False
    NAPI->>ND: 插入 version+1 is_current=True
    NAPI-->>FE: 新 NoteOut

    FE->>CAPI: POST 或 PUT /api/note-categories
    CAPI->>CD: 新建或改名改排序
    FE->>CAPI: DELETE /api/note-categories/id
    CAPI->>CD: 删除分类
    CD->>ND: 关联笔记 category_id 置 NULL 笔记不删

    FE->>NAPI: DELETE /api/notes/id
    NAPI->>ND: 按 task_id 删除全部版本
    NAPI-->>FE: deleted 条数

    FE->>TAPI: DELETE /api/transcriptions/task_id
    TAPI->>TD: 删除记录
    TAPI->>ND: 级联删除全部笔记版本
    TAPI->>TAPI: 尽力删除 note_results 五个结果文件与本地上传文件
    TAPI-->>FE: deleted
    FE->>FE: 刷新列表与分类计数
```

---

## 5. 关键设计决策

### 5.1 PRD Q1–Q10 全部采纳（无未决项）

> 已按 388 行版 PRD 的**新编号**重排；与旧版 330 行相比，Q4 变为「迁移时机」，`note_results` 保留移为 Q5，新增 Q10。

| # | 决策（直接采纳默认建议） | 落地位置 |
| --- | --- | --- |
| Q1 | 离线文件**统一走后端 multipart 上传**，后端不直读客户端路径 | `routers/local.py::upload` + `FilePicker` |
| Q2 | 笔记保留**最近 20 个版本且不超过 90 天**，当前版本永不清理；迁移时 `Markdown[]` 展开为多版本行 | `note_dao.prune_versions` + `data_migration` |
| Q3 | 重启中断任务**标 FAILED + 一键重试**，不做断点续跑 | `data_migration.mark_stale_tasks_failed` + `HistoryTable` 重试按钮 |
| Q4 | `note_results/*.json` 迁移在**后端启动时同步执行全量迁移**（`init_db()` 之后、HTTP 就绪之前）；`migrations` 表保证幂等；失败记日志不阻塞启动；前端首次拉列表即为全量数据 | `init_db()` 末尾 → `data_migration.run_migrations()` |
| Q5 | 存量文件**保留不删除**，DB 只存 `transcript_path` 引用，避免大 JSON 入 SQLite | `transcriptions` 表 + 删除逻辑 best-effort |
| Q6 | 在线区内嵌 History 改为**最近 10 条快捷预览**，统一读后端 API；完整查询走历史区 | `RecentHistory.tsx` + `HomeLayout` |
| Q7 | 单层分类，`note_categories` **预留 `parent_id` 字段**，UI 不展开（PRD 已明确，字段矛盾消解） | ORM 加列（见 §3.3 结论） |
| Q8 | `/settings/*` **路径原样保留**，不做重定向 | `App.tsx` 子路由树不动 |
| Q9 | 单用户，三表预留 `user_id` 默认 `default` | ORM 加列（见 §3.3 结论） |
| Q10 | 本地上传后**跳过下载阶段**，以 `platform='local'` 走「本地文件路径 → 转写」分支，复用现有引擎与缓存 | `routers/local.py::generate` → `run_note_task(platform='local')` |

### 5.2 补充设计决策（代码核查后新增）

| # | 决策 | 理由 |
| --- | --- | --- |
| D1 | **DB 状态为准，文件回退**：`task_status` 先查 `transcription_records.status`；仅当 DB 无记录时读 `.status.json` / `.json`。返回结构不变 | 兼容老任务与迁移空窗，同时确立 DB 权威 |
| D2 | **`save_note_to_file` 实际位于 `backend/app/routers/note.py` 第 89 行**（非 `services/note.py`）。笔记落库钩子加在该函数的调用点 `run_note_task._execute_and_finalize` | 纠正上游描述，避免工程师改错文件 |
| D3 | **`_update_status` 位于 `services/note.py` 第 314 行**，在写 `.status.json` 成功后同事务 upsert DB；文件写失败仍继续写 DB | 状态双写，任一侧失败不影响另一侧 |
| D4 | **响应包装是 `{code, msg, data}`，`code=0` 成功**（`app/utils/response.py`），不是 `message` | 与前端 `request.ts` 拦截器一致 |
| D5 | **`/local/generate` 用 `source_type='offline'` + `platform='local'`**；读侧兼容 `source_type='local'` 的历史值，但新写入统一 `offline` | 区分「来自哪个菜单区」与「用哪个转写分支」，避免语义混淆 |
| D6 | **Tauri 与 Web 统一用 `<input type="file" webkitdirectory>`**，不上 `@tauri-apps/plugin-dialog` | 核查发现 `src-tauri/Cargo.toml` 与 capabilities **均未配置 dialog 插件**；用标准 HTML input 可零新增依赖且 WebView 均支持。若后续要原生体验，作为 P1 单独引入 |
| D7 | **迁移实现放在 `app/services/data_migration.py`，由 `init_db()` 末尾同步调用**；`main.py` lifespan 仅把步骤编号 5 改 6 并加日志 | 落实 Q4：保证 `create_all` 先于迁移、迁移在 HTTP 就绪前完成；失败只记日志不阻塞启动 |
| D8 | **删除 API 的幂等语义**：`DELETE /transcriptions/{task_id}` 级联删笔记与结果文件；`DELETE /notes/{id}` 按 `task_id` 删除该笔记**全部版本** | 版本行共享 task_id，按 id 删会留孤儿版本 |
| D9 | **前端字段命名与后端一致用 snake_case**（`source_type`、`task_id`、`created_at`），仅 UI 局部状态用 camelCase | 省去映射层，减少不一致 bug |
| D10 | **后台写库一律 `with SessionLocal() as db:`**，不复用请求 session | 串行执行器跨线程，request session 已失效 |
| D11 | **`useLibraryStore` 不做 zustand persist**；只有 `useTaskStore` 继续 idb-keyval | 权威数据在后端，前端缓存历史数据是本次要根治的根因 |
| D12 | **启动回灌统一收敛到 `src/store/bootstrap.ts`**：`App.tsx` 在 `initialized===true` 后 `await bootstrapLibrary()` 再渲染路由；三个 API 并发拉取后整体覆盖 `useLibraryStore`；IDB 残留仅在进行中任务的即时预览阶段使用，随后按 `task_status` 核对并剔除终态项；回灌失败只降级不清空 IDB | 落实 R-17；避免每个页面各自拉取造成覆盖竞态；后端为唯一权威源 |

### 5.3 三大功能区控件映射（对齐 PRD §7.2 草图）

| 区域 | 草图控件 | 承载组件 | 数据来源 / 动作 API |
| --- | --- | --- | --- |
| 离线 `/offline` | 选择文件 / 选择文件夹 | `FilePicker` | HTML file input（`webkitdirectory`），产出 `File[]` |
| 离线 | 模型 / 风格 / 格式下拉 | `OfflineTranscribePage` 顶部 `Select` | 复用 `modelStore` / `configStore`，不新增 store |
| 离线 | 文件列表：勾选框 / 名称 / 大小 / 状态 / 进度条 / 失败原因 | `UploadQueue` + `BatchProgressPanel` | `POST /local/upload` 上传进度 + `GET /local/batches/{id}` 聚合状态 |
| 离线 | 底部「已选 N 项」「全部重试」「清空」「开始批量转写」 | `OfflineTranscribePage` 底部操作栏 | `POST /local/generate`；「全部重试」为 P1（R-19），本轮仅单项失败提示 |
| 历史 `/history` | 关键词 / 状态 / 来源 / 时间范围 + 查询 / 重置 | `HistoryFilterBar` | 写入 `useLibraryStore.filters`，触发 `GET /transcriptions` |
| 历史 | 表格：标题 / 来源 / 状态 / 创建时间 / 操作（查看·重试·删除） | `HistoryTable`（antd `Table`） | `GET /transcriptions/{id}`、`POST /transcriptions/{id}/retry`、`DELETE /transcriptions/{id}` |
| 历史 | 分页 `[<] 1 2 3 [>] 共 N 条` | antd `Table` 内置 `pagination` | `PageResult` 的 `total/page/page_size` |
| 笔记 `/notes` | 分类侧栏：全部分类 N / 未分类 N / 各分类 / 新建分类 | `CategorySidebar` | `GET /note-categories`（含 `note_count`）、`POST /note-categories` |
| 笔记 | 顶部关键词 + 查询 + 新建笔记 | `NoteLibraryPage` + `NoteCard` | `GET /notes`、`POST /notes` |
| 笔记 | 卡片：标题 / 摘要 / 分类 / 更新时间 + 编辑 / 移动分类 / 删除 / 查看版本 | `NoteCard` | `PUT /notes/{id}`、`DELETE /notes/{id}`；「查看版本」为 P1（R-18），本轮只保留 API |
| 笔记 | 编辑抽屉：标题、分类下拉、Markdown 编辑器、取消 / 保存版本 | `NoteEditDrawer` | `PUT /notes/{id}` → 后端写 `version+1` 并切换 `is_current` |

---

## 6. 任务列表（T01–T05，按可实施顺序）

### 6.1 总览

| 任务 | 名称 | 依赖 | 优先级 | 可与谁并行 |
| --- | --- | --- | --- | --- |
| T01 | 项目基础设施与后端持久化底座 | — | P0 | 无（先行） |
| T02 | 后端 19 个 API 与任务全链路落库改造 | T01 | P0 | **与 T03/T04 并行** |
| T03 | 前端外壳、路由、契约类型与数据层 | T01（仅契约） | P0 | **与 T02 并行** |
| T04 | 五大业务区页面与组件 | T03 | P0 | **与 T02 并行** |
| T05 | 端到端联调、迁移与重启恢复验收 | T02, T04 | P0 | 无（收尾） |

> 说明：本轮**零新增依赖**，无 `package.json` / `requirements.txt` 实质变更。T01 承担"基础设施"角色——DB 初始化入口、模型注册、迁移版本表与共享 schema，全部集中在一个任务内，不分散到后续任务。

### 6.2 T01 — 项目基础设施与后端持久化底座

- **依赖**：无
- **源文件**（14）：`backend/app/db/models/transcription_records.py`（新）、`models/notes.py`（新）、`models/note_categories.py`（新）、`models/migrations.py`（新）、`models/__init__.py`（新）、`backend/app/db/init_db.py`（改）、`backend/app/db/migration_dao.py`（新）、`backend/app/db/transcription_dao.py`（新）、`backend/app/db/note_dao.py`（新）、`backend/app/db/category_dao.py`（新）、`backend/app/schemas/__init__.py`（新）、`schemas/transcription.py`（新）、`schemas/note.py`（新）、`schemas/category.py`（新）、`schemas/local.py`（新）、`schemas/common.py`（新）
- **做什么**：按 §3.3 建 4 个 ORM（含 parent_id/user_id/全部索引与唯一约束）；`init_db.py` import 全部模型；实现三个 DAO 与 `PageResult`、全部 Pydantic schema；核对两个依赖清单确认零新增。
- **验收点**：启动后端后 SQLite 中出现 4 张新表且索引/唯一约束齐全；`python -c "from app.db.init_db import init_db; init_db()"` 可重复执行不报错；DAO 单测 upsert 幂等。

### 6.3 T02 — 后端 19 个 API 与任务全链路落库改造

- **依赖**：T01
- **源文件**（10）：`backend/app/routers/transcriptions.py`（新）、`routers/notes.py`（新）、`routers/note_categories.py`（新）、`routers/local.py`（新）、`backend/app/services/library_service.py`（新）、`backend/app/services/data_migration.py`（新）、`backend/app/__init__.py`（改）、`backend/main.py`（改）、`backend/app/routers/note.py`（改）、`backend/app/services/note.py`（改）
- **做什么**：新增 19 个 API；注册 4 个 router；lifespan 改 6 步并插入迁移；改造 `generate_note`（登记 PENDING）、`task_status`（DB 优先）、`delete_task`（级联）、`save_note_to_file`（写 notes 版本）、`_update_status`（同步状态）；实现存量 JSON 幂等迁移与中断任务标 FAILED；`/local/*` 复用 `platform='local'` 分支。
- **验收点**：19 个 API 全部返回 `{code,msg,data}` 且 `code=0`；提交任务后 DB 立即有 PENDING 记录，完成后有 SUCCESS + notes 版本；`task_status` 返回结构不变；重启后非终态变 FAILED；`note_results` 原文件仍在。

### 6.4 T03 — 前端外壳、路由、契约类型与数据层

- **依赖**：T01（仅字段名契约；可与 T02 并行开发，用 mock 数据）
- **源文件**（13）：`BillNote_frontend/src/types/library.ts`（新）、`services/transcription.ts`（新）、`services/category.ts`（新）、`services/local.ts`（新）、`services/note.ts`（改）、`store/useLibraryStore.ts`（新）、`store/taskStore/index.ts`（改）、`store/bootstrap.ts`（新，R-17 启动回灌）、`hooks/useTaskPolling.ts`（改）、`hooks/useBatchProgress.ts`（新）、`layouts/ShellLayout.tsx`（新）、`components/layout/SideMenu.tsx`（新）、`src/App.tsx`（改）
- **做什么**：按 §3.5/3.6 写 4 个 service；`useLibraryStore` 不持久化；`useTaskStore` 收缩并修 `updateTaskStatus` 引用错误；**实现 `bootstrapLibrary()`：后端就绪后并发拉取三域数据并覆盖 store，IDB 残留只用于进行中即时预览，逐项核对状态后剔除终态项，失败降级不清空**；顶层挂 `ShellLayout` 与 3 个新路由并在渲染前 await 回灌，`settings` 子树不动；左侧 5 项菜单用 `NavLink` 高亮。
- **验收点**：`npm run build` 通过；5 个一级路由可切换且刷新后 URL 保持选中；`/settings/model` 等旧地址仍可直达；**刷新页面后历史/笔记数据由后端返回而非 IDB（造一条 IDB 假数据验证被覆盖）**；`useTaskStore` 不再作为历史数据源（无历史查询逻辑残留）。

### 6.5 T04 — 五大业务区页面与组件

- **依赖**：T03
- **源文件**（15）：`BillNote_frontend/src/layouts/HomeLayout.tsx`（改）、`SettingLayout.tsx`（改）、`pages/HomePage/Home.tsx`（改）、`components/history/RecentHistory.tsx`（新）、`pages/OfflineTranscribePage.tsx`（新）、`pages/HistoryPage.tsx`（新）、`pages/NoteLibraryPage.tsx`（新）、`components/offline/FilePicker.tsx`（新）、`components/offline/UploadQueue.tsx`（新）、`components/offline/BatchProgressPanel.tsx`（新）、`components/history/HistoryFilterBar.tsx`（新）、`components/history/HistoryTable.tsx`（新）、`components/notes/CategorySidebar.tsx`（新）、`components/notes/NoteCard.tsx`（新）、`components/notes/NoteEditDrawer.tsx`（新）
- **做什么**：严格按 §5.3 控件映射实现——在线区三栏原样嵌入并换 `RecentHistory`（10 条）；离线区「选择文件/选择文件夹」+ 模型/风格/格式下拉 + 文件列表（勾选/名称/大小/状态/进度条/失败原因）+ 底部「已选 N 项/全部重试/清空/开始批量转写」；历史区筛选行 + antd Table 5 列 + 分页 + 查看/重试/删除；笔记区分类侧栏（计数）+ 卡片 + 编辑抽屉（标题/分类/Markdown 编辑器/保存版本）；设置区降级为二级布局。
- **验收点**：在线区原有单条/批量转写、轮询、预览、拖拽折叠全部可用；离线区可批量上传并看到逐文件进度与失败原因；历史区筛选/分页/重试/删除生效；笔记区编辑产生新版本、删除分类后笔记转未分类；设置 5 子页与嵌套表单路由正常。

### 6.6 T05 — 端到端联调、迁移与重启恢复验收

- **依赖**：T02, T04
- **源文件**（4）：`backend/tests/test_library_api.py`（新）、`backend/tests/test_migration_and_restart.py`（新）、`backend/tests/test_local_pipeline.py`（新）、`BillNote_frontend/src/types/library.ts`（复核与字段对齐修订）
- **做什么**：跑通 4 条时序图场景；构造存量 `note_results/*.json`（含旧字符串 markdown 与 `Markdown[]` 两种）验证幂等迁移两次执行结果一致、状态来自 `.status.json`、transcript 已回灌；模拟重启验证非终态标 FAILED 且可一键重试；**验证 `bootstrapLibrary()` 以后端数据覆盖 IDB 残留、HTTP 就绪前迁移已完成**；验证本地文件转写复用 `platform='local'`、不产生网络下载；前后端字段对齐复核。
- **验收点**：4 条场景全部通过；迁移重复执行不产生重复记录；重启后历史区/笔记区数据完整且非终态项出现在重试入口；零新增依赖；`npm run build` 与后端启动均无错误。

### 6.7 任务依赖图

```mermaid
graph LR
    T01[T01 后端底座与契约] --> T02[T02 后端19 API与落库改造]
    T01 --> T03[T03 前端外壳路由与数据层]
    T03 --> T04[T04 五大业务区页面]
    T02 --> T05[T05 联调迁移重启验收]
    T04 --> T05
    T02 -.并行.-> T03
    T02 -.并行.-> T04
```

---

## 7. 依赖包列表

### 7.1 后端 `backend/requirements.txt`（已核对，零新增）

| 包 | 版本 | 用途 | 状态 |
| --- | --- | --- | --- |
| `fastapi` | 0.116.2 | Router / BackgroundTasks / UploadFile | 已有 |
| `SQLAlchemy` | 2.0.41 | ORM + `create_all` + `SessionLocal` | 已有 |
| `pydantic` | 2.11.2 | Schema 校验 | 已有 |
| `python-multipart` | 0.0.20 | **`/local/upload` multipart 上传必需** | 已有（无需新增） |
| `uvicorn` | 0.34.0 | 启动 | 已有 |

### 7.2 前端 `BillNote_frontend/package.json`（已核对，零新增）

| 包 | 版本 | 用途 | 状态 |
| --- | --- | --- | --- |
| `antd` | ^5.24.8 | 历史区 Table、笔记 Drawer/表单 | 已有 |
| `react-router-dom` | ^7.5.1 | 路由与 NavLink | 已有 |
| `zustand` | ^5.0.3 | 两个 store | 已有 |
| `idb-keyval` | ^6.2.2 | 仅进行中任务缓存 | 已有 |
| `lucide-react` | ^0.487.0 | 5 项菜单图标 | 已有 |
| `uuid` | ^11.1.0 | task_id / batch_id / note id | 已有 |
| `axios` | ^1.8.4 | 请求封装 | 已有 |
| `@tauri-apps/plugin-dialog` | — | **不引入**，改用 HTML file input（D6） | 不新增 |

**结论：本轮零新增依赖。** 若后续要恢复 Tauri 原生目录选择，需同时增加 npm 包、Rust `tauri-plugin-dialog` 与 capabilities 权限，属 P1 独立事项。

---

## 8. 共享知识 / 跨文件约定

| 主题 | 约定 |
| --- | --- |
| **响应包装** | 所有后端 API 返回 `R.success(data)` / `R.error(msg, code)`，结构 `{code:int, msg:str, data:any}`，**`code=0` 为成功**。前端 `request.ts` 在 `code===0` 时直接返回 `data`，service 不再判 code |
| **API 前缀** | 统一 `/api`，在 `app/__init__.py` 的 `include_router(..., prefix="/api")` 设置；前端 service 只写相对路径 |
| **命名规范** | 后端与前端交互字段一律 snake_case：`task_id`（任务/记录主键，复用生成侧 UUID）、`id`（note / category 自有 UUID）、`batch_id`。**禁止把 `task_id` 与 note 的 `id` 混用**；`transcription_records.id == task_id` |
| **状态枚举** | 只用 `TaskStatus` 9 个值的大写串；终态 `SUCCESS/FAILED`；旧数据 `FAILD/RUNNING` 前端归一化；DB 存 `.value` |
| **时间格式** | DB 存 UTC naive `datetime`；API 序列化为 ISO 8601（UTC 带 `Z`）；前端按浏览器本地时区展示。筛选参数 `start_at/end_at` 同为 ISO 8601 |
| **分页** | 入参 `page`（从 1 起）、`page_size`（默认 20，上限 200）；返回 `{items, total, page, page_size}`；排序 `sort` 用 `-field` 表示倒序，字段走白名单 |
| **删除语义** | DELETE 一律幂等：记录不存在返回成功 + `deleted:0`；删除记录在 DB 层是物理删除，结果文件删除为 best-effort（失败只记日志） |
| **DB 会话** | 请求内用 `Depends(get_db)`；后台/启动期用 `with SessionLocal() as db:`；**任何情况下不跨线程持有 Session** |
| **文件命名** | `note_results/{task_id}.json`、`.status.json`、`_audio.json`、`_transcript.json`、`_markdown.md`；迁移扫描只认 `{task_id}.json`，用 `.status.json` / `_` 后缀排除 |
| **前后端同步原则** | 权威数据只在 SQLite；**启动统一走 `bootstrap.ts::bootstrapLibrary()` 并发回灌三域数据并覆盖 store**，之后 `useLibraryStore` 每次进入页面/变更操作后重新拉取；`useTaskStore` 只缓存非终态任务用于即时预览，任务转终态即从缓存移除；IndexedDB 仅离线缓存，禁止作为历史数据源 |
| **回灌顺序** | 后端就绪 → 读 IDB 进行中项渲染即时预览 → 并发拉三域 API → 后端数据覆盖 `useLibraryStore` → 逐项核对 `task_status` 剔除终态缓存 → `isBootstrapped=true` 再渲染路由；失败只降级不清空 IDB |
| **错误码** | 复用现有 `code=0` 成功、`code!=0` 失败；转写模型未就绪沿用 `300102`，前端按 `data.reason='transcriber_model_not_ready'` 做特殊提示 |
| **local 分支** | 上传后 `video_url` 传 `/uploads/{filename}`，`platform` 传 `'local'`，`source_type` 写 `'offline'`；`LocalDownloader` 自身把 `/uploads` 转成磁盘路径，勿在 router 里二次拼接 |

---

## 9. 待明确事项

### 9.1 真正阻塞实现的问题

**无。** 更新版 PRD（388 行）的 Q1–Q10 与 R-01～R-17 已全部转成设计决策，工程师可按 T01 → T05 直接实施。

### 9.2 已由架构师决策、不再讨论的事项

| 事项 | 采用决策 |
| --- | --- |
| `parent_id`（Q7，PRD 已明确预留） | **加字段**，`note_categories.parent_id TEXT NULL`，不加 FK/索引，UI 本轮不展开；原先 4.1 表结构未列的矛盾已消解 |
| `user_id`（Q9） | **加字段**，三表默认 `'default'`，不建索引/不过滤 |
| `save_note_to_file` 位置 | 实际在 `routers/note.py`（非 `services/note.py`），按实际代码改 |
| 响应字段名 | 用 `msg`（非 `message`），结构 `{code,msg,data}` |
| 离线区 source_type | 新写 `'offline'`，读侧兼容 `'local'` |
| Tauri 目录选择 | 用 HTML `webkitdirectory`，不装 plugin-dialog；原生 dialog 提法见 PRD Q1/§7.4，此处因插件缺失做零新增替代，原生体验列为 P1 |
| 迁移时机（Q4） | `init_db()` 之后、**HTTP 就绪之前同步执行**全量迁移；`migrations` 表幂等；失败只记日志不阻塞启动 |
| 启动回灌（R-17） | 收敛到 `src/store/bootstrap.ts`；后端数据覆盖 IDB 残留；IDB 仅供进行中任务即时预览 |

### 9.3 非阻塞的后续增强（本轮明确不做）

- 笔记版本列表与恢复 UI（R-18）：后端已提供 `GET /notes/{id}/versions`，本轮只做数据层，UI 留 P1。
- 离线批次失败项批量重试（R-19）、分类拖拽排序与层级 UI（R-20）、菜单折叠响应式（R-21）。
- SQLite FTS5 全文搜索加速（R-22）、多用户与权限（R-23）。
- 断点续跑：重启中断任务标 FAILED + 历史区一键重试即可，不做状态机续跑（Q3）。

---

## 10. 附：Mermaid 源文件

- 类图：`deliverables/software-company/bilinote-ui-refactor/03-class-diagram.mermaid`
- 主时序图（在线任务全链路）：`deliverables/software-company/bilinote-ui-refactor/04-sequence-diagram.mermaid`
- 其余 3 条时序图见本文 §4.2 / §4.3 / §4.4，可直接复制使用。

> 本文为架构设计文档，未修改任何源码文件。
