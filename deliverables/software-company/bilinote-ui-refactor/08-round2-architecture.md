# BiliNote 第二轮 UX 打磨 — 增量系统架构设计与任务分解

| 项目信息 | 内容 |
| --- | --- |
| 文档语言 | 中文 |
| 架构师 | 高见远（Gao） |
| 本文定位 | **增量架构**，只描述相对第一轮的变更；未提及部分沿用 `02-architecture.md` |
| 上游依据 | `07-round2-prd.md`（7 条 P0，§4~§10 约定）+ team-lead 已核实代码事实 |
| 代码根 | `/Users/raoxb/code/github/BiliNote-2.4.5` |
| 前端 | `BillNote_frontend/`（React 19 + TS + Vite 6 + Tailwind 4 + antd 5 + react-router-dom 7 + zustand 5） |
| 后端 | `backend/`（FastAPI + SQLAlchemy 2.0 + SQLite `bili_note.db`） |
| 运行基线 | 服务运行中：前端 3015 / 后端 8483 / 模型 11435 |
| **真实库基线** | `transcription_records` **28** 条 / `notes` **28** 条 / `note_categories` **0** 条 / 迁移版本 `2026.11.29_001` |
| 本文性质 | 架构设计 + 任务分解，**不修改任何源码** |

---

## 0. 与上一轮架构的继承关系

| 继承项 | 本轮处理 |
| --- | --- |
| 响应包装 `{code,msg,data}`、`code=0` 成功 | **原样沿用** |
| DB 为唯一权威源、`with SessionLocal() as db:` 自管会话 | **原样沿用** |
| 字段 snake_case、禁止 `task_id` 与 note `id` 混用 | **原样沿用** |
| `migrations` 表 + `MigrationRecord` + `MigrationDAO.has_version/mark_applied` 幂等闸门 | **原样沿用**，新增版本 `2026.11.29_002` |
| `init_db()` → `create_all()` → `run_migrations()` 启动顺序 | **原样沿用** |
| `create_all` 自动建表、不引入 Alembic | **原样沿用** |
| `useLibraryStore` 不持久化 / `useTaskStore` 存进行中任务 | **原样沿用** |
| 路由树（`ShellLayout` + `offline/history/notes/settings`） | **原样沿用**（本轮采用 query 参数，`App.tsx` 路由定义零改动） |

---

## 1. 实现方案与选型

### 1.1 六个核心技术难点与对策

| # | 难点 | 对策 |
| --- | --- | --- |
| C1 | **多对多建模与版本共存的冲突**：笔记有版本（`task_id` 多版本），分类若挂在版本行 `id` 上，每次 `upsert_version` 都要显式复制关联，漏一处即丢分类 | 关联表以 **`task_id`（逻辑笔记）** 为键，而非版本行 `id`；分类是逻辑笔记属性，版本切换天然继承，从根上消除「版本 upsert 丢分类」bug 类（见 §5.2 D1） |
| C2 | **存量单 `category_id` 零丢失升级**：28 条存量笔记、0 个分类，需可重复执行 | 新增迁移 `2026.11.29_002`：`MigrationDAO` 版本闸门 + 关联表 `(task_id,category_id)` 唯一约束双保险；同 task 多版本不同 `category_id` 取**并集**；基线上预期写入 0 条但仍打版本标记 |
| C3 | **旧客户端/旧字段兼容**：过渡期不能一刀切删 `category_id` | 权威源改关联表；`notes.category_id` 保留为**非权威单值镜像**（best-effort 双写 `category_ids[0]`）；入参用 Pydantic `model_fields_set` 区分「未传 / 传空 / 传值」三种语义（见 §3.6） |
| C4 | **覆盖式视图不破坏列表状态**：编辑/详情从 Modal 改为「覆盖管理界面」，返回要恢复筛选与滚动 | 用 **query 参数** `?view=edit/preview&note_id=xxx` 而非子路由：`NoteLibraryPage` 常驻不卸载，store 筛选与滚动 ref 天然保留；URL 负责刷新保持与前进后退（见 §5.2 D4/D5） |
| C5 | **两套 Markdown 渲染各自为政**：`MarkdownViewer` 有 `createMarkdownComponents(baseURL)`，`MarkdownPreview` 无；版本选取一处按 `created_at`、一处按 `is_current` | 抽取唯一 `SharedMarkdown`（吸收全部 components/插件/baseURL/图片缩放/代码高亮）+ `selectCurrentVersion()`；`Markdown` 类型补 `is_current` 并由 `buildTaskFromRecord` 透传，统一按 `is_current` 选版本（见 §5.4） |
| C6 | **删除入口散落 + 历史选中态多头维护**：4 处缺二次确认；`RecentHistory` 自建Task、不读 URL 不高亮 | 缺失 4 处统一 antd `Popconfirm`；历史「查看」全部收敛到 `navigate('/?task_id=xxx')`，`RecentHistory` 以 URL `task_id` / `currentTaskId` 为**唯一选中源**渲染高亮（见 §5.2 D7） |

### 1.2 选型结论：零新增依赖

| 层 | 选型 | 理由 / 状态 |
| --- | --- | --- |
| 后端 ORM + 建表 | SQLAlchemy 2.0 `Base.metadata.create_all` | 已在用；import 新模型即自动建关联表，无需 Alembic |
| 后端迁移 | 自建 `migrations` 轻量版本表 + `MigrationDAO` | 已在用；本轮仅加一个版本串，Alembic 收益为负 |
| 后端校验 | Pydantic v2 `BaseModel` + `model_fields_set` | 已在用；区分「未传 / 传空数组 / 传值」必需 |
| 后端分层 | Router → DAO → DB（不新增 Service） | 多分类逻辑内聚在 DAO，路由保持薄 |
| 前端视图状态 | react-router-dom `useSearchParams`（query 参数） | 已在用；零新增路由、刷新保持、前后退可用 |
| 前端多选分类 | antd `Select` `mode="multiple"` + `Popconfirm` | antd 已在用（`^5.24.8`） |
| 前端 Markdown | `react-markdown` + `remark-gfm/remark-math` + `rehype-katex/rehype-slug` + `react-syntax-highlighter` + `react-medium-image-zoom` | 全部已在用，仅需移动位置，不新增 |
| 前端样式 | `github-markdown-css` + Tailwind 4 | 已在用 |

### 1.3 架构模式

```
后端：Router(HTTP,薄)  →  DAO(SQLAlchemy: 笔记/分类/关联表)  →  SQLite
                       └─ 启动期 data_migration.run_migrations() 执行 001→002

前端：URL query(?view=..&note_id=..) → NoteLibraryPage(常驻容器)
                                        ├─ view=list    → 分类侧栏 + 卡片（原界面）
                                        ├─ view=edit    → NoteEditDrawer(覆盖视图) + 多选分类 + 现场建类
                                        └─ view=preview → NotePreviewView(覆盖视图)
       共享：SharedMarkdown(content,baseURL) ← MarkdownViewer / MarkdownPreview / NotePreviewView
       选中源：URL task_id → useTaskStore.currentTaskId → RecentHistory 高亮
```

---

## 2. 文件清单

> 全部相对路径。`新增` / `修改` / `保留` 标明动作。精确到文件名。

### 2.1 后端

| 动作 | 文件 | 职责 |
| --- | --- | --- |
| **新增** | `backend/app/db/models/note_category_links.py` | `NoteCategoryLink` ORM：关联表 `note_category_links`，`UNIQUE(task_id, category_id)` + 双索引 + 两个 FK（详见 §3.2） |
| 修改 | `backend/app/db/models/__init__.py` | 汇总导出新增的 `NoteCategoryLink`，供 `init_db()` 一次 import 建表 |
| 修改 | `backend/app/db/models/notes.py` | `Note.category_id` 加注释标记 **legacy 兼容镜像、非权威**；保留列不删（兼容期） |
| 修改 | `backend/app/schemas/note.py` | `NoteCreate/NoteUpdate/NoteOut/NoteListQuery` 增 `category_ids: List[str]`；保留 `category_id` 兼容字段；`NoteListQuery` 增多选与「未分类」编码 |
| 修改 | `backend/app/db/note_dao.py` | 新增 `sync_categories / category_ids_for_task / count_uncategorized / delete_links_by_category`；`list` 改多选 OR 筛选；`count_by_category` 改按关联表分组；`to_out` 输出 `category_ids` |
| 修改 | `backend/app/db/category_dao.py` | `delete_and_detach` 改为**删除关联表行**（不再把 `notes.category_id` 置 NULL）；同时清理 legacy 镜像列 |
| 修改 | `backend/app/db/init_db.py` | import `NoteCategoryLink`，使 `create_all` 建新表 |
| 修改 | `backend/app/services/data_migration.py` | 新增 `MIGRATION_VERSION_LINKS = "2026.11.29_002"` 与 `migrate_single_category_to_links()`；`run_migrations()` 串行执行 001→002，各自幂等闸门 |
| 修改 | `backend/app/routers/notes.py` | 透传 `model_fields_set` 给 DAO，使「未传/传空/传值」语义正确；错误分支保持 `{code,msg,data}` |
| 保留 | `backend/app/routers/note_categories.py` | **零改动**：`POST /api/note-categories` 直接复用于「编辑现场建分类」 |
| 保留 | `backend/app/routers/note.py` | 零改动：generate/status/delete 不涉及分类 |
| 保留 | `backend/app/db/migration_dao.py` | 零改动：`has_version/mark_applied` 已满足 002 幂等闸门 |
| 修改 | `backend/tests/test_library_api.py` | 覆盖多分类 CRUD、OR 筛选、未分类、删除分类语义、旧 `category_id` 兼容 |
| 修改 | `backend/tests/test_migration_and_restart.py` | 覆盖 002 迁移幂等、唯一约束、28 条基线、重复执行零重复行 |
| 保留 | `backend/tests/test_local_pipeline.py` | 回归验证，零改动 |

### 2.2 前端

| 动作 | 文件 | 职责 |
| --- | --- | --- |
| **新增** | `BillNote_frontend/src/components/markdown/SharedMarkdown.tsx` | **唯一 Markdown 渲染源**：吸收 `createMarkdownComponents(baseURL)` + remark/rehype 插件 + github-markdown-css + 代码高亮 + 图片缩放；API `<SharedMarkdown content={...} baseURL={...} className={...} />` |
| **新增** | `BillNote_frontend/src/utils/noteVersion.ts` | `selectCurrentVersion<T>(notes)`：按 `is_current` → 最高 `version` → 最新 `created_at` 统一选版本 |
| **新增** | `BillNote_frontend/src/components/notes/NotePreviewView.tsx` | 覆盖式预览详情视图（R-05）：顶部「返回笔记管理」+「编辑」入口 + `SharedMarkdown` 正文 |
| 修改 | `BillNote_frontend/src/pages/NoteLibraryPage.tsx` | 按 `?view` 切换 `list/edit/preview` 三态；返回按钮；筛选/滚动恢复；多分类筛选入口；`categoryName → categoryNames` |
| 修改 | `BillNote_frontend/src/components/notes/NoteEditDrawer.tsx` | **保留文件名/导出名**（兼容调用方）但由 `Modal` 改为覆盖视图；分类单 `Select` → 多选 + 现场新建并默认勾选；保存写 `category_ids` |
| 修改 | `BillNote_frontend/src/components/notes/MarkdownPreview.tsx` | 退化为 `SharedMarkdown` 的薄包装（或直接替换调用），不再自带渲染配置 |
| 修改 | `BillNote_frontend/src/pages/HomePage/components/MarkdownViewer.tsx` | 改用 `SharedMarkdown` + `selectCurrentVersion`（弃用 `created_at` 最新逻辑）；预览区新增「去编辑」按钮 |
| 修改 | `BillNote_frontend/src/components/notes/NoteCard.tsx` | 点击卡片 → `?view=preview&note_id=xxx`；编辑 → `?view=edit&note_id=xxx`；展示多个分类名；删除保留 Popconfirm |
| 修改 | `BillNote_frontend/src/components/notes/CategorySidebar.tsx` | 单选 `selectedId` → 多选 `selectedCategoryIds` + 「未分类」项；删除语义按新规则适配（保留 Popconfirm） |
| 修改 | `BillNote_frontend/src/pages/HomePage/Home.tsx` | 响应 `task_id` query 变化调用 `loadTaskFromBackend` 并 `setCurrentTaskId`；承载「去编辑」跳转落地后的选中态 |
| 修改 | `BillNote_frontend/src/pages/HistoryPage.tsx` | 「查看」统一 `navigate('/?task_id=xxx')`（与 RecentHistory 同源） |
| 修改 | `BillNote_frontend/src/components/history/RecentHistory.tsx` | `openRecord` 改为 navigate URL；读取 `currentTaskId` / URL `task_id` 渲染高亮选中态，不再自建独立选中 |
| 修改 | `BillNote_frontend/src/utils/taskFromRecord.ts` | `Markdown` 映射补 `is_current` 字段（预览一致性根因修复）；`buildTaskFromRecord` 排序仍以 `is_current` 优先 |
| 修改 | `BillNote_frontend/src/types/library.ts` | 本轮所有新类型由本文件统一承载：`Note.category_ids`、`NoteQuery.category_ids`、`NoteCreate/UpdatePayload.category_ids`、`Markdown.is_current` |
| 修改 | `BillNote_frontend/src/store/taskStore/index.ts` | `Markdown` 接口增 `is_current?: boolean` |
| 修改 | `BillNote_frontend/src/store/useLibraryStore.ts` | `selectedCategoryId` → `selectedCategoryIds: string[]`（含 `'uncategorized'`） |
| 修改 | `BillNote_frontend/src/services/note.ts` | `noteSearchParams` 支持数组：`params.append(key, v)` 多次写入（多选分类查询参数） |
| 修改 | `BillNote_frontend/src/pages/OfflineTranscribePage.tsx` | 「清空」补 `Popconfirm`（R-07 #5） |
| 修改 | `BillNote_frontend/src/components/offline/UploadQueue.tsx` | 单条删除补 `Popconfirm`（R-07 #6） |
| 修改 | `BillNote_frontend/src/pages/HomePage/components/NoteHistory.tsx` | 删除补 `Popconfirm`（R-07 #7） |
| 修改 | `BillNote_frontend/src/pages/SettingPage/transcriber.tsx` | 删除自定义模型补 `Popconfirm`（R-07 #8） |
| 保留 | `BillNote_frontend/src/App.tsx` | **零改动**：query 方案下路由树不变（关键结论） |
| 保留 | `BillNote_frontend/src/components/history/HistoryTable.tsx` | 已有 Popconfirm，回归验证 |
| 保留 | `BillNote_frontend/src/components/Form/modelForm/Form.tsx` | 已有 `window.confirm`，按 Q5 不强制改 |
| 保留 | `BillNote_frontend/package.json` | 零新增依赖，仅核对 |

---

## 3. 数据结构与接口

### 3.1 ER 图

```mermaid
erDiagram
    TRANSCRIPTION_RECORDS ||--o{ NOTES : "task_id 多版本"
    TRANSCRIPTION_RECORDS ||--o{ NOTE_CATEGORY_LINKS : "task_id 逻辑笔记"
    NOTE_CATEGORIES ||--o{ NOTE_CATEGORY_LINKS : "category_id"
    MIGRATIONS ||--o| TRANSCRIPTION_RECORDS : "版本闸门"

    TRANSCRIPTION_RECORDS {
        text id PK
        text task_id UK
        text source_type
        text platform
        text status
        text title
        datetime created_at
    }
    NOTES {
        text id PK
        text task_id FK
        text category_id FK
        text title
        text content
        int version
        bool is_current
        datetime created_at
        datetime updated_at
    }
    NOTE_CATEGORY_LINKS {
        text id PK
        text task_id FK
        text category_id FK
        datetime created_at
    }
    NOTE_CATEGORIES {
        text id PK
        text name UK
        text parent_id
        int sort_order
        datetime created_at
    }
    MIGRATIONS {
        text version PK
        datetime applied_at
    }
```

> 变更点：`NOTE_CATEGORIES ||--o{ NOTES`（单字段）改为经 `NOTE_CATEGORY_LINKS` 的多对多；`NOTES.category_id` 降级为 legacy 镜像列。

### 3.2 关联表 DDL 与约束（`note_category_links`）

| 项 | 定义 | 说明 |
| --- | --- | --- |
| 表名 | `note_category_links` | 新增，由 `create_all` 建表 |
| `id` | `TEXT PRIMARY KEY`（UUID str） | 代理主键，与现有表风格一致 |
| `task_id` | `TEXT NOT NULL`, `FK → transcription_records.task_id ON DELETE CASCADE` | **逻辑笔记键**（非版本行 id），版本切换天然继承分类 |
| `category_id` | `TEXT NOT NULL`, `FK → note_categories.id ON DELETE CASCADE` | 删除分类时由 FK + DAO 双重保证关联清除 |
| `created_at` | `DATETIME NOT NULL`, default `utcnow_naive()` | 与现有表一致 |
| **唯一约束** | `UNIQUE(task_id, category_id)` name=`uq_note_cat_task_cat` | **迁移幂等的根本保证**：重复插入被约束拒绝 |
| 索引 | `ix_note_cat_task(task_id)`、`ix_note_cat_category(category_id)` | 列表筛选与删除分类走索引 |
| 不建 | `user_id` / `parent_id` | 沿用单用户、单层分类约定，不引入冗余 |

**为何按 `task_id` 而非 `note_id` 关联（核心决策 D1）**：

| 对比 | `note_id`（版本行） | `task_id`（逻辑笔记）✅ |
| --- | --- | --- |
| 版本 upsert 后分类 | 需显式从旧版本复制到新版本，4 条写入路径易漏 | 天然继承，零复制 |
| 迁移映射 | 逐版本行写，同一 task 多版本可能产生重复/冲突 | 按 task 去重，唯一约束兜底 |
| 「一条笔记」语义 | 与 UI 卡片（一 task 一当前版本）不完全对齐 | 完全对齐 |
| 删除笔记（按 task 全版本） | 需清理所有版本行的关联 | 按 task 一次清理 |

### 3.3 类图（ORM + DAO + Schema + 前端共享层）

```mermaid
classDiagram
    class TranscriptionRecord {
        +str id
        +str task_id
        +str source_type
        +str platform
        +str status
        +str title
        +datetime created_at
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
        +datetime created_at
        +datetime updated_at
    }
    class NoteCategoryLink {
        +str id
        +str task_id
        +str category_id
        +datetime created_at
    }
    class NoteCategory {
        +str id
        +str name
        +str parent_id
        +int sort_order
        +int note_count
    }
    class MigrationRecord {
        +str version
        +datetime applied_at
    }

    class NoteDAO {
        +to_out(note) NoteOut
        +upsert_version(db, task_id, ...) Note
        +create(db, data) Note
        +update(db, note_id, patch, fields_set) Note
        +sync_categories(db, task_id, category_ids) void
        +category_ids_for_task(db, task_id) List~str~
        +list(db, query) PageResult~NoteOut~
        +count_by_category(db) Dict
        +count_uncategorized(db) int
        +delete_links_by_category(db, category_id) int
    }
    class CategoryDAO {
        +list_with_count(db) List~CategoryOut~
        +create(db, data) NoteCategory
        +delete_and_detach(db, category_id) int
    }
    class DataMigration {
        +run_migrations() Dict
        +migrate_legacy_json() Dict
        +migrate_single_category_to_links() Dict
    }

    class NoteOut {
        +str id
        +str task_id
        +List~str~ category_ids
        +str category_id
        +int version
        +bool is_current
    }
    class NoteListQuery {
        +List~str~ category_ids
        +str category_id
        +str keyword
        +str task_id
        +int page
        +int page_size
        +str sort
    }
    class PageResult {
        +List~T~ items
        +int total
        +int page
        +int page_size
    }

    class SharedMarkdown {
        +render(content, baseURL) ReactNode
    }
    class selectCurrentVersion {
        +selectCurrentVersion(notes) Note
    }
    class NoteLibraryPage {
        +NoteView view
        +openEdit(note_id) void
        +openPreview(note_id) void
        +backToList() void
    }
    class NoteEditDrawer {
        +List~str~ categoryIds
        +createCategoryInline(name) str
        +save() void
    }
    class RecentHistory {
        +str currentTaskId
        +openRecord(record) void
        +isHighlighted(task_id) bool
    }

    TranscriptionRecord "1" --> "0..*" Note : task_id
    TranscriptionRecord "1" --> "0..*" NoteCategoryLink : task_id
    NoteCategory "1" --> "0..*" NoteCategoryLink : category_id
    NoteDAO ..> Note : manages
    NoteDAO ..> NoteCategoryLink : manages
    CategoryDAO ..> NoteCategory : manages
    CategoryDAO --> NoteDAO : delete_links_by_category
    DataMigration --> NoteDAO : migrate_single_category_to_links
    NoteDAO ..> NoteOut : returns
    NoteDAO ..> PageResult : returns
    NoteListQuery ..> NoteDAO : query
    NoteLibraryPage --> NoteEditDrawer : view=edit
    NoteLibraryPage --> SharedMarkdown : view=preview
    NoteEditDrawer --> SharedMarkdown : live preview
    SharedMarkdown ..> selectCurrentVersion : uses
    RecentHistory ..> NoteLibraryPage : navigate task_id
```

### 3.4 Schema 契约（`category_ids` 权威 + 旧字段兼容）

```python
# backend/app/schemas/note.py（增量示意）
class NoteOut(BaseModel):
    id: str
    task_id: str
    category_ids: List[str] = Field(default_factory=list)   # 权威：来自关联表
    category_id: Optional[str] = None                       # legacy 镜像：category_ids[0]
    title / content / version / is_current / style / model_name / created_at / updated_at ...

class NoteCreate(BaseModel):
    task_id: str
    title / content / style / model_name ...
    category_ids: Optional[List[str]] = None    # 权威
    category_id: Optional[str] = None           # legacy 兼容

class NoteUpdate(BaseModel):
    title / content / style / model_name ...
    category_ids: Optional[List[str]] = None    # None=不改；[]=清空（转未分类）
    category_id: Optional[str] = None           # legacy：None=转未分类

class NoteListQuery(BaseModel):
    category_ids: List[str] = Field(default_factory=list)  # 重复 query 参数，OR 命中
    category_id: Optional[str] = None                      # legacy 单值
    keyword / task_id / page / page_size / sort / include_all_versions ...
```

**`model_fields_set` 三态解析（关键）**：Pydantic `model_dump()` 会把未传字段也带 `None`，必须用 `model_fields_set` 判定客户端到底传了什么。

| 客户端入参 | `model_fields_set` | DAO 行为 |
| --- | --- | --- |
| 未传任何分类字段 | 都不含 | **不改分类**（保留现有关联） |
| `category_ids: []` | 含 `category_ids` | **清空全部关联** → 未分类 |
| `category_ids: ["a","b"]` | 含 `category_ids` | `sync_categories` 全量替换为 a、b |
| 仅 `category_id: "a"`（旧客户端） | 仅含 `category_id` | 映射为 `category_ids=["a"]` |
| 仅 `category_id: null`（旧客户端） | 仅含 `category_id` | 映射为 `category_ids=[]` → 未分类 |
| 两者都传 | 都含 | **`category_ids` 优先**，`category_id` 忽略 |

### 3.5 分页筛选契约

| 参数 | 形态 | 语义 |
| --- | --- | --- |
| `category_ids` | 重复 query 参数：`?category_ids=a&category_ids=b` | **OR（命中任一即显示）**；Q1 采纳；需 `noteSearchParams` 改 `append` |
| `category_id` | 单值（legacy） | 映射为 `category_ids=[category_id]`；仍接受 `none/null/uncategorized/未分类` 哨兵 |
| 「未分类」编码 | 哨兵 `__uncategorized__` | 置于 `category_ids` 数组中；**兼容旧哨兵** `none/null/uncategorized/未分类`；命中条件 = 该 task 无任何 link |
| 混合筛选 | `category_ids=a&category_ids=__uncategorized__` | 命中 a **或** 无分类；SQL 用 OR 组合，`SELECT DISTINCT` 去重 |
| 默认版本 | `include_all_versions=false` | 仅 `is_current=1`；与预览一致性统一 |
| 分页 / 排序 | `page`（从 1）、`page_size`（20，≤200）、`sort` 白名单 `-updated_at` 等 | 沿用上一轮，零改动 |

> **无需新增 API**：未分类计数继续用 `listNotes({ category_ids: ['__uncategorized__'], page_size: 1 }).total`。

### 3.6 旧 `category_id` 兼容读写策略（双写 / 废弃时点）

| 场景 | 权威源 | `category_id` 列行为 | 结论 |
| --- | --- | --- | --- |
| 读 `NoteOut.category_ids` | 关联表 `category_ids_for_task(task_id)` | — | 前端本轮起只读 `category_ids` |
| 读 `NoteOut.category_id` | 镜像列原值 | 保留输出 | 仅供旧客户端 |
| 写（前端新客户端） | `sync_categories` 写关联表 | **best-effort 镜像** `= category_ids[0] or None` | **是，做非权威单值双写** |
| 写（旧客户端仅传 `category_id`） | 映射为单元素数组写关联表 | 同步镜像 | 过渡期兼容 |
| 删除分类 | 删关联表行 | 同步清理 `WHERE category_id = :cid` 的镜像列 | 不产生「指向已删分类」的脏镜像 |
| **废弃时点** | — | — | **本轮不删列**；待所有调用方确认只读写 `category_ids` 后，在下一大版本 drop `notes.category_id` 列与 schema 字段（-Q2 交架构师定的结论） |

### 3.7 API 变更清单

| # | 方法 | 路径 | 变更 |
| --- | --- | --- | --- |
| 1 | GET | `/api/notes` | 查询参数增 `category_ids[]` 与未分类哨兵；返回 `NoteOut.category_ids` |
| 2 | GET | `/api/notes/{id}` | 返回增 `category_ids` |
| 3 | POST | `/api/notes` | 入参增 `category_ids`；落关联表 + 镜像列 |
| 4 | PUT | `/api/notes/{id}` | 入参增 `category_ids`；新版本继承并按需替换关联 |
| 5 | GET | `/api/notes/{id}/versions` | 每版本返回 `category_ids`（按 task 解析，各版本一致） |
| 6 | DELETE | `/api/notes/{id}` | 按 task 删全部版本 + 删该 task 全部关联 |
| 7 | DELETE | `/api/note-categories/{id}` | 语义变更：删关联表行（非置 NULL），笔记不删 |
| 8 | POST | `/api/note-categories` | **零改动**，复用于编辑现场建分类 |
| 9 | GET | `/api/note-categories` | `note_count` 改按关联表统计（数值语义不变） |

> 19 个既有 API 路径不变；响应包装统一 `{code,msg,data}`，`code=0` 成功。

---

## 4. 调用流程

### 4.1 编辑视图多分类保存（含现场建分类）

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as NoteLibraryPage
    participant E as NoteEditDrawer(view=edit)
    participant C as CategoryDAO/router
    participant N as NoteDAO/router
    participant DB as SQLite

    U->>P: 点击笔记「编辑」
    P->>P: navigate('/notes?view=edit&note_id=xxx')
    P->>N: GET /notes/xxx + GET /note-categories
    N-->>P: NoteOut(category_ids[]) + 分类列表
    P->>E: 渲染覆盖式编辑视图(多选已勾选)
    U->>E: 点「新建分类」输入「测试分类」
    E->>C: POST /api/note-categories {name}
    C->>DB: 插入分类(唯一约束校验)
    C-->>E: CategoryOut(id) → 追加到列表并默认勾选
    U->>E: 勾选 a/b/新分类，点保存
    E->>N: PUT /notes/xxx {title,content,category_ids:[a,b,new]}
    N->>N: 读 model_fields_set → 含 category_ids
    N->>DB: 旧版本 is_current=False；插入 version+1 is_current=True
    N->>DB: sync_categories(task_id,[a,b,new]) 删旧关联+插新关联
    N->>DB: 镜像 notes.category_id = a
    N-->>E: 新 NoteOut(code=0)
    E->>P: onSaved → 返回列表 + refreshAll
    P->>DB: GET /notes + /note-categories + 未分类计数
    P-->>U: 新版本/分类勾选态/侧栏计数均更新
```

### 4.2 转写结果「去编辑」跨页跳转

```mermaid
sequenceDiagram
    participant U as 用户
    participant MV as MarkdownViewer(Home)
    participant TS as useTaskStore
    participant R as react-router
    participant LP as NoteLibraryPage
    participant N as NoteDAO/router

    U->>MV: 转写完成，预览区点「去编辑」
    MV->>MV: selectCurrentVersion(task.markdown) 定位当前版本
    alt 当前版本有 ver_id(=note.id)
        MV->>R: navigate('/notes?view=edit&note_id=ver_id')
    else 该任务尚无笔记
        MV->>R: navigate('/notes?view=edit&task_id=task_id')
    end
    R->>LP: 挂载/复用 NoteLibraryPage 读取 ?view=edit
    LP->>N: note_id → GET /notes/{id}（或 task_id → GET /notes?task_id=）
    N-->>LP: 对应笔记(内容/版本一致)
    LP->>LP: 渲染覆盖式编辑视图(非弹窗)
    U->>LP: 点「返回笔记管理」
    LP->>R: navigate('/notes') 清 view 参数，恢复筛选/滚动
```

### 4.3 笔记卡片 → 预览详情 → 返回（→ 编辑）

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as NoteCard
    participant P as NoteLibraryPage
    participant PV as NotePreviewView
    participant SM as SharedMarkdown
    participant N as NoteDAO/router

    U->>C: 点击卡片
    C->>P: onPreview(note.id)
    P->>P: 保存 scrollTop 到 ref；navigate('/notes?view=preview&note_id=id')
    P->>N: GET /notes/{id} + GET /notes/{id}/versions
    N-->>P: 当前版本正文 + 版本列表
    P->>PV: 渲染覆盖视图(顶部返回 + 编辑入口)
    PV->>SM: SharedMarkdown(content=selectCurrentVersion(versions).content)
    SM-->>PV: 与转写结果页逐字一致的渲染
    U->>PV: 点「编辑」
    PV->>P: navigate('/notes?view=edit&note_id=id')
    U->>PV: 或点「返回笔记管理」
    PV->>P: navigate('/notes') 清 view
    P->>P: useLayoutEffect 恢复 scrollTop + store 筛选态
```

### 4.4 历史查看后 RecentHistory 高亮联动

```mermaid
sequenceDiagram
    participant U as 用户
    participant H as HistoryPage/RecentHistory
    participant R as react-router
    participant HM as Home.tsx
    participant TF as taskFromRecord
    participant TS as useTaskStore
    participant RH as RecentHistory

    U->>H: 点历史记录「查看」(在线/离线统一)
    H->>R: navigate('/?task_id=xxx')
    R->>HM: Home 读取 useSearchParams.task_id
    HM->>TF: await loadTaskFromBackend(task_id)
    TF->>TF: buildTaskFromRecord(notes 映射 Markdown 含 is_current)
    TF-->>HM: Task
    HM->>TS: setCurrentTask(task) → currentTaskId=task_id
    HM->>RH: 渲染(订阅 currentTaskId)
    RH->>RH: items.map(item => isHighlighted = (item.task_id===currentTaskId))
    RH-->>U: 对应记录高亮+选中(aria-selected)
    Note over R,RH: 刷新后 URL 仍带 task_id → 重放本流程，高亮保持
```

---

## 5. 关键设计决策

### 5.1 PRD Q1–Q9 逐条采纳（全部有默认建议，无阻塞）

| # | 问题 | **采纳的决策** | 落地位置 |
| --- | --- | --- | --- |
| Q1 | 多分类筛选 OR / AND | **OR（命中任一）**；「未分类」单独筛选项 | `NoteDAO.list` + `CategorySidebar` |
| Q2 | 旧 `category_id` 是否废弃 | 过渡期保留为**非权威单值镜像 + best-effort 双写**，写入以关联表为准；**下个大版本** drop 列 | §3.6 |
| Q3 | 子视图 URL 方式 | **query**：`?view=edit&note_id=xxx` / `?view=preview&note_id=xxx`；`App.tsx` 零改动 | §5.2 D4 |
| Q4 | 「去编辑」定位笔记 | 优先 `note_id`（=当前版本 `ver_id`），无则 `task_id`(+可选 `version`) | 时序图 4.2 |
| Q5 | 删除确认组件统一 | 新增 4 处统一 **antd Popconfirm**；已有 `window.confirm`(modelForm) 保留不强制改 | R-07 #5~#8 |
| Q6 | 详情视图提供编辑入口 | **提供**：预览详情顶部「编辑」→ `?view=edit&note_id=xxx` | `NotePreviewView` |
| Q7 | 返回是否恢复筛选/滚动 | **恢复**：组件常驻 + store 筛选 + scrollTop ref（`useLayoutEffect` 回填） | §5.2 D5 |
| Q8 | 多版本默认选取规则 | 统一按 **`is_current`**，弃用 `created_at` 最新 | `selectCurrentVersion` |
| Q9 | 高亮是否覆盖在线/离线 | **两区「查看」统一 `navigate('/?task_id=xxx')`**，落地 Home 后 RecentHistory 高亮；离线区无独立「生成历史列表」，故不另建高亮组件 | §5.2 D7 |

### 5.2 补充设计决策（代码核查后新增）

| # | 决策 | 理由 |
| --- | --- | --- |
| D1 | 关联表以 **`task_id`** 为键，非版本行 `id` | 分类是逻辑笔记属性；版本切换天然继承，消除「upsert 丢分类」（见 §3.2 对比表） |
| D2 | 迁移版本 **`2026.11.29_002`**，与 001 串行、各自版本闸门 + 唯一约束双保险 | 幂等；当前基线 0 分类预期写 0 条但仍打标记 |
| D3 | 删除分类 = 删关联表行 + 清 legacy 镜像列；**不删笔记、不改写为其他分类**；无其他关联则自然落入「未分类」 | PRD §4.2 明确语义 |
| D4 | 子视图用 **query 参数**，不是子路由：`view=list\|edit\|preview`，`note_id`/`task_id`/`version` | `NoteLibraryPage` 常驻不卸载，天然保状态；刷新与前进后退可用；零路由改动 |
| D5 | 进入子视图前 `scrollTop` 存 `useRef`，返回时 `useLayoutEffect` 回填；筛选态在 `useLibraryStore` 内存保留 | 满足 R-01⑤/R-05；query 切换不卸载使方案极简 |
| D6 | 「未分类」统一编码 `__uncategorized__`，**兼容旧哨兵** `none/null/uncategorized/未分类` | 与现有 `NoteDAO.list` 白名单一致，前端改动最小 |
| D7 | 历史「查看」唯一入口 `navigate('/?task_id=xxx')`；`RecentHistory` 以 `currentTaskId`/URL 为**唯一选中源**，不维护独立 selected state | 根治「中间列表不高亮」；刷新保持 |
| D8 | 共享渲染 API：`<SharedMarkdown content={string} baseURL={string} className?={string} />` + `selectCurrentVersion(notes)` 工具函数 | 单一来源；`createMarkdownComponents` 从 MarkdownViewer 迁入，两预览引用同一实现 |
| D9 | 为 `Markdown` 类型补 `is_current`，`buildTaskFromRecord` 透传 | 不补则预览区拿不到 `is_current`，只能退回 `created_at`，R-04 无法达成 |
| D10 | `NoteEditDrawer` **保留文件名与导出名**，内部由 Modal 改覆盖视图 | 兼容调用方，减少无关改动 |

### 5.3 迁移 `2026.11.29_002` 明细（幂等）

| 项 | 内容 |
| --- | --- |
| 版本串 | `MIGRATION_VERSION_LINKS = "2026.11.29_002"` |
| 触发 | `init_db()` 的 `create_all()` 之后，`run_migrations()` 内 **001 完成后**执行；HTTP 就绪前同步完成 |
| 幂等闸门 1 | `MigrationDAO.has_version(db, "2026.11.29_002")` 为 True 则跳过（与 001 同机制） |
| 幂等闸门 2 | 关联表 `UNIQUE(task_id, category_id)`；插入用 `INSERT ... WHERE NOT EXISTS` / `get_or_create`，marker 丢失重跑也不重复 |
| 步骤 1 | 遍历 `notes` 中 `category_id IS NOT NULL` 的行，按 `task_id` 去重，写入 `(task_id, category_id)` 关联 |
| 步骤 2 | 同 `task_id` 多版本有不同 `category_id` → **取并集**（符合多分类语义），唯一约束去重 |
| 步骤 3 | `notes.category_id` 保留原值作为 legacy 镜像，不在迁移中改写 |
| 步骤 4 | `MigrationDAO.mark_applied(db, "2026.11.29_002")` |
| **基线预期** | 当前 28 notes / 0 categories → **写入 0 条关联**，但仍打版本标记；不报错即通过 |
| **幂等校验 SQL** | `SELECT task_id, category_id, COUNT(*) FROM note_category_links GROUP BY 1,2 HAVING COUNT(*)>1` → 必须返回 0 行 |
| 失败策略 | 只记日志不阻塞启动（沿用 001）；失败不写 marker，下次重启重试 |

### 5.4 共享渲染抽取边界

| 归属 | 内容 |
| --- | --- |
| **迁入 `SharedMarkdown`**（唯一副本） | `ReactMarkdown` + `remarkPlugins=[gfm,remarkMath]` + `rehypePlugins=[rehypeKatex,rehypeSlug]` + `createMarkdownComponents(baseURL)`（h1~h4/p/a/img/code）+ `react-syntax-highlighter(atomDark)` + `react-medium-image-zoom(Zoom)` + `github-markdown-css` import |
| `SharedMarkdown` 之外（留在调用方） | 工具栏（复制/下载/版本切换 MarkdownHeader）、转写/问答面板、布局与滚动容器 |
| 调用方传参 | `content`（字符串）；`baseURL`（图片相对路径修补，MarkdownViewer 传现值，编辑/详情传一致值或 `''`） |
| 消费方 | `MarkdownViewer`（转写结果）、`MarkdownPreview`（编辑实时）、`NotePreviewView`（预览详情）——三处同一渲染 |
| 版本选取 | 统一 `selectCurrentVersion(notes)`：`is_current` → 最高 `version` → 最新 `created_at` |

---

## 6. 任务列表（T01–T05，按可实施顺序）

> **任务数 5（硬上限内）**，已将 team-lead 建议的 6 个关注面合并为 5 个任务：历史高亮+删除确认+联调合并入 T05，与上轮 T01–T05 粒度一致。零新增依赖，无配置文件分散问题。

### 6.1 总览

| 任务 | 名称 | 依赖 | 优先级 | 可并行 |
| --- | --- | --- | --- | --- |
| T01 | 后端多对多底座 + 迁移 `002` | — | P0 | 先行；**与 T03 并行** |
| T02 | 后端笔记/分类 API 契约改造 + 测试 | T01 | P0 | **与 T03/T04 并行**（T04 用 mock） |
| T03 | 前端共享渲染 + 预览一致性 | T01（仅类型契约） | P0 | **与 T01/T02 并行** |
| T04 | 前端视图覆盖导航 + 多分类编辑 + 去编辑 | T01, T03 | P0 | 与 T02 并行 |
| T05 | 历史高亮 + 删除确认 + 联调验收 | T02, T04 | P0 | 无（收尾） |

### 6.2 T01 — 后端多对多底座 + 迁移 `002`

- **依赖**：无
- **源文件**（8）：`backend/app/db/models/note_category_links.py`（新）、`backend/app/db/models/__init__.py`（改）、`backend/app/db/models/notes.py`（改）、`backend/app/schemas/note.py`（改）、`backend/app/db/note_dao.py`（改）、`backend/app/db/category_dao.py`（改）、`backend/app/db/init_db.py`（改）、`backend/app/services/data_migration.py`（改）
- **做什么**：按 §3.2 建关联表（唯一约束 + 双索引 + 双 FK）；schema 增 `category_ids` 与三态解析工具；DAO 实现 `sync_categories/category_ids_for_task/count_uncategorized/delete_links_by_category`，`list` 改 OR 筛选、`count_by_category` 改分组；`delete_and_detach` 改删关联行；迁移 `002` 按 §5.3 实现
- **验收点**：启动后 SQLite 有 `note_category_links` 表且唯一约束/索引齐全；`python -c "from app.db.init_db import init_db; init_db()"` 可重复执行不报错；在 28/0 基线上执行迁移写入 0 关联并标记 `2026.11.29_002`；重复执行幂等校验 SQL 返回 0 行

### 6.3 T02 — 后端笔记/分类 API 契约改造 + 测试

- **依赖**：T01
- **源文件**（4）：`backend/app/routers/notes.py`（改）、`backend/tests/test_library_api.py`（改）、`backend/tests/test_migration_and_restart.py`（改）、`backend/app/routers/note_categories.py`（保留复核）
- **做什么**：路由透传 `model_fields_set`；按 §3.7 调整 9 个 API 的出入参；测试覆盖多分类 CRUD / OR 筛选 / 未分类哨兵 / 删除分类语义 / 旧字段兼容 / 迁移 002 幂等与重启
- **验收点**：9 个 API 均返回 `{code,msg,data}` 且 `code=0`；勾选 3 分类保存后重开仍 3 个勾选；删分类后笔记数量内容不变、仅该关联消失；旧 `category_id` 入参/出参不报错；重启后数据完整

### 6.4 T03 — 前端共享渲染 + 预览一致性

- **依赖**：T01（仅字段/类型契约，可与 T01/T02 并行用 mock）
- **源文件**（6）：`BillNote_frontend/src/components/markdown/SharedMarkdown.tsx`（新）、`BillNote_frontend/src/utils/noteVersion.ts`（新）、`BillNote_frontend/src/components/notes/MarkdownPreview.tsx`（改）、`BillNote_frontend/src/pages/HomePage/components/MarkdownViewer.tsx`（改）、`BillNote_frontend/src/utils/taskFromRecord.ts`（改）、`BillNote_frontend/src/types/library.ts`（改，承载本轮全部新类型）
- **做什么**：按 §5.4 抽取 `SharedMarkdown`，三处预览统一引用；`selectCurrentVersion` 统一选版本；`Markdown` 补 `is_current` 并透传；MarkdownViewer 移除本地 `created_at` 排序逻辑
- **验收点**：`npm run build` 通过；同一笔记在编辑实时预览 / 转写结果预览 / 详情视图**正文逐字一致**；多版本时三处均选 `is_current`；图片 baseURL 与代码块高亮一致

### 6.5 T04 — 前端视图覆盖导航 + 多分类编辑 + 去编辑

- **依赖**：T01, T03
- **源文件**（8）：`BillNote_frontend/src/pages/NoteLibraryPage.tsx`（改）、`BillNote_frontend/src/components/notes/NoteEditDrawer.tsx`（改）、`BillNote_frontend/src/components/notes/NotePreviewView.tsx`（新）、`BillNote_frontend/src/components/notes/NoteCard.tsx`（改）、`BillNote_frontend/src/components/notes/CategorySidebar.tsx`（改）、`BillNote_frontend/src/store/useLibraryStore.ts`（改）、`BillNote_frontend/src/services/note.ts`（改）、`BillNote_frontend/src/pages/HomePage/Home.tsx`（改）
- **做什么**：`?view` 三态切换 + 返回 + 筛选/滚动恢复；编辑视图改覆盖式 + 多选分类 + 现场建类（默认勾选）；卡片进详情视图；侧栏多选 + 未分类；`noteSearchParams` 数组 append；MarkdownViewer「去编辑」按钮 + Home 落地；`App.tsx` 路由零改动
- **验收点**：点编辑/卡片**无 Modal 遮罩**、整体覆盖；刷新停留子视图；返回恢复筛选与滚动；编辑现场建类并勾选保存后侧栏出现且命中；转写结果「去编辑」加载到对应笔记；`npm run build` 通过

### 6.6 T05 — 历史高亮 + 删除确认 + 联调验收

- **依赖**：T02, T04
- **源文件**（6）：`BillNote_frontend/src/components/history/RecentHistory.tsx`（改）、`BillNote_frontend/src/pages/HistoryPage.tsx`（改）、`BillNote_frontend/src/pages/OfflineTranscribePage.tsx`（改）、`BillNote_frontend/src/components/offline/UploadQueue.tsx`（改）、`BillNote_frontend/src/pages/HomePage/components/NoteHistory.tsx`（改）、`BillNote_frontend/src/pages/SettingPage/transcriber.tsx`（改）
- **做什么**：历史查看统一 `navigate('/?task_id=xxx')`，RecentHistory 以 URL/currentTaskId 为唯一选中源高亮（在线/离线均生效）；R-07 缺失 4 处补 Popconfirm，已有 4 处回归；跑通 §4 全部 4 条时序，前后端字段联调复核
- **验收点**：历史查看后中间列表高亮且刷新保持，与预览笔记同一 `task_id`；8 个删除/清空入口逐项弹出二次确认、取消不删/确认才删；4 条时序全通；零新增依赖

### 6.7 任务依赖图

```mermaid
graph LR
    T01[T01 后端底座+迁移002] --> T02[T02 后端API契约+测试]
    T01 -.仅类型契约.-> T03[T03 前端共享渲染+预览一致]
    T01 --> T04[T04 前端覆盖导航+多分类+去编辑]
    T03 --> T04
    T02 --> T05[T05 历史高亮+删除确认+联调]
    T04 --> T05
    T01 -.并行.-> T03
    T02 -.并行.-> T04
```

---

## 7. 依赖包列表

### 7.1 后端 `backend/requirements.txt`（已核对，零新增）

| 包 | 版本 | 本轮用途 | 状态 |
| --- | --- | --- | --- |
| `fastapi` | 0.116.2 | Router / Depends 查询参数 | 已有 |
| `SQLAlchemy` | 2.0.41 | 关联表 ORM + `create_all` + `SessionLocal` | 已有 |
| `pydantic` | 2.11.2 | `category_ids` schema + `model_fields_set` | 已有 |

### 7.2 前端 `BillNote_frontend/package.json`（已核对，零新增）

| 包 | 版本 | 本轮用途 | 状态 |
| --- | --- | --- | --- |
| `antd` | ^5.24.8 | `Select mode="multiple"`、`Popconfirm` | 已有 |
| `react-router-dom` | ^7.5.1 | `useSearchParams` / `useNavigate` | 已有 |
| `react-markdown` | 已在用 | `SharedMarkdown` 核心 | 已有 |
| `remark-gfm` / `remark-math` | 已在用 | Markdown 插件 | 已有 |
| `rehype-katex` / `rehype-slug` | 已在用 | Markdown 插件 | 已有 |
| `react-syntax-highlighter` | 已在用 | 代码块高亮（迁入 SharedMarkdown） | 已有 |
| `react-medium-image-zoom` | 已在用 | 图片缩放（迁入 SharedMarkdown） | 已有 |
| `github-markdown-css` | 已在用 | 统一样式 | 已有 |
| `zustand` | ^5.0.3 | store 多选筛选态 | 已有 |

**结论：本轮零新增依赖**，无需改动 `package.json` / `requirements.txt`。

---

## 8. 共享知识 / 跨文件约定

| 主题 | 约定 |
| --- | --- |
| **响应包装** | `{code:int, msg:str, data:any}`，`code=0` 成功；`R.success/error`；前端 `request.ts` 在 `code===0` 时解包返回 `data`，service 不再判 code |
| **命名规范** | 前后端字段一律 snake_case：`task_id`（逻辑笔记/记录主键）、`id`（note/category 自有 UUID）、`category_ids`。**禁止把 `task_id` 与 note `id` 混用**；`transcription_records.id == task_id` |
| **分类关联键** | 关联表以 `task_id` 为键；`note_id` 不出现在关联表；按 note id 操作时先 `get_by_id` 取 `task_id` 再操作关联 |
| **ID 不混用** | `note_id`（版本行 id，用于 `GET /notes/{id}`）≠ `category_id`（分类 id）≠ `task_id`（任务 id）；URL `note_id` 参数指版本行 id |
| **URL 参数命名** | `/notes?view=list\|edit\|preview&note_id=xxx`；新建/无笔记时 `?view=edit&task_id=xxx`（可选 `version`）；历史定位 `/?task_id=xxx`；分类筛选由 store 管理、不入 URL |
| **视图状态枚举** | `type NoteView = 'list' \| 'edit' \| 'preview'`；edit/preview 互斥；无 `view` 参数即 list |
| **分类三态** | 未传=不改；`[]`=清空转未分类；`["a"]`=替换；统一用 `model_fields_set` 判定，勿用 `model_dump()` 的 None 直接判定 |
| **未分类编码** | 权威哨兵 `__uncategorized__`；兼容 `none/null/uncategorized/未分类`；条件为该 task 无任何 link |
| **双写镜像** | `notes.category_id = category_ids[0] or None`（best-effort，非权威）；权威始终为关联表；删除分类同步清镜像列 |
| **状态枚举** | 沿用 `TaskStatus` 9 大写串；终态 `SUCCESS/FAILED`；DB 存 `.value`；旧值 `FAILD/RUNNING` 前端归一化 |
| **时间格式** | DB 存 UTC naive `datetime`；API 序列化 ISO 8601（UTC 带 Z）；前端本地时区展示 |
| **DB 会话** | 请求内 `with SessionLocal() as db:`；后台/启动期同；**任何情况不跨线程持有 Session** |
| **迁移机制** | `migrations` 表 + `MigrationDAO.has_version/mark_applied`；001→002 串行；失败只记日志不阻塞启动、不写 marker |
| **历史选中唯一源** | `currentTaskId`（来自 URL `task_id`）为唯一选中源；`RecentHistory` 不维护独立 selected state；刷新靠 URL 重建 |
| **删除幂等** | DELETE 记录不存在返回成功 + `deleted:0` / `detached:0`；DB 物理删除；结果文件 best-effort |
| **错误码** | 沿用 `code=0` 成功 / `code!=0` 失败；转写模型未就绪沿用 `300102` + `data.reason='transcriber_model_not_ready'` |
| **构建校验** | 前端 `npm run build`；后端启动无异常；三服务（3015/8483/11435）保持可用 |

---

## 9. 待明确事项

### 9.1 真正阻塞实现的问题

**无。** PRD §10 的 Q1–Q9 均已按默认建议转为设计决策（§5.1），补充决策 D1–D10（§5.2）已定稿，工程师可按 T01 → T05 直接实施。

### 9.2 已由架构师决策、不再讨论的事项

| 事项 | 采用决策 |
| --- | --- |
| 关联表键（`note_id` vs `task_id`） | **`task_id`**，版本天然继承分类（D1） |
| 迁移版本与内容 | **`2026.11.29_002`**，搬 `notes.category_id` → 关联表，双幂等闸门（§5.3） |
| 旧 `category_id` 废弃时点 | 本轮保留 + 非权威双写；下个大版本 drop 列（§3.6） |
| 删除分类语义 | 删关联行 + 清镜像，笔记不删、不改写（D3） |
| 未分类编码 | `__uncategorized__` + 兼容旧哨兵（D6） |
| 子视图 URL | query，非子路由；`App.tsx` 零改动（D4） |
| 共享渲染 API | `<SharedMarkdown content baseURL className? />` + `selectCurrentVersion()`（D8） |
| 历史高亮范围 | 在线/离线查看统一 URL，RecentHistory 唯一选中源（D7/Q9） |
| `NoteEditDrawer` 文件名 | 保留文件名与导出名，内部改覆盖视图（D10） |
| 任务数 | 5 个（合并 team-lead 建议的 T05+T06 关注面入 T05） |

### 9.3 非阻塞的后续增强（本轮明确不做）

- 分类拖拽排序、层级（parent_id）UI 展开；SQLite FTS5 全文搜索；多用户权限。
- 预览详情的「下载/复制」工具栏增强（沿用 MarkdownViewer 现有能力即可）。
- 将 `window.confirm`（modelForm）统一为 Popconfirm（Q5 非阻塞，保留）。
- 移除 `notes.category_id` 列（下个大版本，待所有调用方迁移完成）。

---

## 10. 附：Mermaid 源文件

- 类图：`deliverables/software-company/bilinote-ui-refactor/08-round2-class-diagram.mermaid`
- 时序图（4 条）：`deliverables/software-company/bilinote-ui-refactor/08-round2-sequence-diagram.mermaid`
- 本文 §3.1 ER 图、§3.3 类图、§4.1~§4.4 时序图、§6.7 依赖图可直接复制使用。

> 本文为架构设计文档，未修改任何源码文件。
