# BiliNote 界面重构 + 持久化能力 — 完整增量 PRD

| 项目信息 | 内容 |
| --- | --- |
| 文档语言 | 中文 |
| 项目名 | `bilinote_ui_refactor` |
| 技术栈 | React 19 + TS + Vite 6 + Tailwind 4 + antd 5 + lucide-react + react-router-dom 7 + zustand/idb-keyval；后端 FastAPI + SQLAlchemy + SQLite（`backend/bili_note.db`） |
| 本轮范围 | **一次性交付完整能力**：左右结构布局 + 后端 SQLite 持久化 + 五大菜单区真实功能；不再分阶段 |
| 原始需求 | 电脑关机重启后，转写记录和完成后的笔记都不见了；需要新增转写记录管理与笔记管理功能；先重构前端界面：增加左右结构布局，左侧菜单，右侧主功能展示区。菜单含：在线转写区、离线转写区、转写历史记录查询区、笔记管理区、设置区。**补充：后端持久化以及相应功能需要一起做。** |

---

## 0. 范围声明（结论先行）

界面、持久化与全部功能一次性交付，不分期：

| 维度 | 本次交付要求 |
| --- | --- |
| 持久化 | 新增 3 张表 + CRUD API + 存量数据迁移，SQLite 成为权威数据源 |
| 离线转写 | 本地文件/目录选择 + 上传 + 批量提交 + 进度反馈，功能完整可用 |
| 历史/笔记区 | 后端真实查询、筛选、重试、删除；分类、编辑、删除、查询 |
| 状态写入 | 提交/完成/失败全链路写入 SQLite |
| 数据源 | 前端 store 以后端为准，IndexedDB 仅作离线缓存，启动时从后端回灌 |
| 布局路由 | 左菜单 + 右主区，5 个一级路由 |

**根治目标**：重启后从 SQLite 恢复全部转写记录与笔记，IndexedDB 降级为「进行中任务的临时缓存」，不再是唯一数据源。

---

## 1. 产品目标

**一句话**：交付一个重启不丢数据的 BiliNote，以「左菜单 + 右主区」承载在线转写、离线转写、转写历史、笔记管理、设置五大真实功能区。

- **数据不丢**：任务提交即落库，状态与笔记完成即落库，重启后可完整枚举与恢复。
- **功能完整**：五个菜单区全部可用，历史可检索/重试/删除，笔记可分类/编辑/删除。
- **存量兼容**：保留现有三栏转写工作流与全部设置子页，迁移存量 `note_results/*.json`。

---

## 2. 用户故事

**在线转写区**
- 作为常用用户，我希望默认进入在线转写区并沿用原有三栏工作流，以便无成本继续使用单个/批量转写。
- 作为用户，我希望任务完成或失败后自动写入后端记录，以便重启后还能在历史区找到它。

**离线转写区**
- 作为桌面端用户，我希望选择本地视频文件或整个文件夹一次性提交转写，以便批量处理已下载好的视频。
- 作为用户，我希望看到每个文件的上传/转写进度与失败原因，以便定位问题并重试。

**转写历史记录查询区**
- 作为回头查找的用户，我希望按关键词、状态、时间、来源筛选历史记录，以便快速定位目标。
- 作为用户，我希望能对失败任务直接重试、对废弃记录直接删除，以便无需回到转写页。

**笔记管理区**
- 作为笔记积累较多的用户，我希望按分类浏览、搜索并编辑笔记标题与正文，以便整理知识库。
- 作为用户，我希望删除笔记或调整其分类，以便保持分类结构清晰。

**设置区**
- 作为配置用户，我希望从左侧菜单进入设置区管理模型、转写、下载、监控配置，以便全局配置集中可达。
- 作为老用户，我希望旧 `/settings/*` 地址继续有效，以便收藏链接不失效。

---

## 3. 需求池（P0 / P1 / P2）

| 优先级 | 编号 | 需求 | 验收要点 |
| --- | --- | --- | --- |
| **P0** | R-01 | 新建 `transcription_records` 表 | 含 task_id 唯一约束、source_type/status/时间字段与索引；`init_db()` 自动建表 |
| **P0** | R-02 | 新建 `notes` 表 | 关联 task_id 与 category_id；支持标题/正文/版本/当前版本标记 |
| **P0** | R-03 | 新建 `note_categories` 表 | 分类名唯一、排序字段；删除分类时笔记转为未分类 |
| **P0** | R-04 | 转写记录 CRUD API | 列表（分页+筛选）、详情、创建、更新、删除、重试 |
| **P0** | R-05 | 笔记 CRUD API | 列表（分页+分类+关键词）、详情、创建、更新（标题/正文/分类）、删除 |
| **P0** | R-06 | 分类 CRUD API | 列表、创建、更新、删除 |
| **P0** | R-07 | 存量数据迁移 | 扫描 `note_results/*.json` 幂等导入；状态取自 `.status.json`，transcript 与 markdown 版本回灌；旧 `markdown` 字符串与 `Markdown[]` 统一为多版本行；`video_tasks` 表保留不覆盖 |
| **P0** | R-08 | 任务全链路落库改造 | `generate_note` 提交写 PENDING；`_update_status` 同步写库；完成写 notes；`delete_task` 删库 |
| **P0** | R-09 | 应用外壳左右布局 | 左固定菜单 + 右 Outlet；Logo 与全局状态指示保留 |
| **P0** | R-10 | 左侧一级菜单 5 项 | 当前项高亮；点击切换主区；路由驱动 |
| **P0** | R-11 | 在线转写区真实功能 | 原三栏（23/16/61）完整嵌入；单个+批量、轮询、预览可用；状态写库 |
| **P0** | R-12 | 离线转写区真实功能 | 文件/目录选择器 + 多文件上传 + 批量提交 + 进度/失败反馈 |
| **P0** | R-13 | 转写历史区真实功能 | 后端分页列表；关键词/状态/来源/时间筛选；详情、重试、删除 |
| **P0** | R-14 | 笔记管理区真实功能 | 分类侧栏 + 笔记列表；标题/正文编辑；分类调整；删除；搜索 |
| **P0** | R-15 | 设置区迁移 | 保留 model/download/transcriber/monitor/about 5 子页及嵌套路由 |
| **P0** | R-16 | 路由与状态保持 | 刷新后选中菜单不丢（URL 为状态源）；旧 `/settings/*` 路径不变即兼容 |
| **P0** | R-17 | 前端数据源切换与启动回灌 | 后端为准、IndexedDB 仅离线缓存；应用启动时从后端拉取记录/笔记/分类回灌 store，IndexedDB 残留仅用于进行中任务的即时预览 |
| **P1** | R-18 | 笔记版本列表与恢复 UI | 版本列表 + 恢复到历史版本（后端多版本已就绪） |
| **P1** | R-19 | 离线批次失败项批量重试 | 批次维度一键重试失败项 |
| **P1** | R-20 | 分类拖拽排序与层级 | 分类 sort_order 交互调整 |
| **P1** | R-21 | 左侧菜单折叠与响应式 | 窄屏折叠为图标栏 |
| **P2** | R-22 | 全文搜索加速 | SQLite FTS5 索引笔记正文 |
| **P2** | R-23 | 多用户与权限 | 预留 user_id 字段，当前为单用户形态 |

---

## 4. 数据模型设计（`backend/bili_note.db`）

采用 SQLAlchemy ORM，在 `app/db/models/` 新增 3 个模型，`init_db()` 中 `Base.metadata.create_all` 自动建表；**不引入 Alembic**，以轻量 `migrations` 表记录迁移版本。

### 4.1 表结构

**`transcription_records`（转写记录）**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PK | UUID，与 `task_id` 同值 |
| `task_id` | TEXT UNIQUE NOT NULL | 复用现有任务 ID，便于关联 |
| `source_type` | TEXT | `online` / `offline` / `local` |
| `platform` | TEXT | `bilibili` / `youtube` / `local` |
| `video_id` / `video_url` | TEXT | 站点视频 ID / 原始链接或上传后 URL |
| `title` / `cover_url` | TEXT | 展示用标题与封面 |
| `local_file_path` | TEXT | 离线源文件路径（可空） |
| `duration` | REAL | 时长（秒） |
| `status` | TEXT | PENDING / DOWNLOADING / TRANSCRIBING / SUCCESS / FAILED 等 |
| `error_message` | TEXT | 失败原因 |
| `config_snapshot` | TEXT(JSON) | 提交时的模型/风格/画质/格式快照，供一致重试 |
| `transcript_path` | TEXT | 指向 `note_results/<id>_transcript.json` |
| `batch_id` | TEXT | 离线批次 ID（可空） |
| `created_at` / `updated_at` / `finished_at` | DATETIME | 时间戳 |

索引：`task_id`、`status`、`created_at`、`source_type`、`batch_id`。

**`notes`（笔记）**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PK | UUID |
| `task_id` | TEXT FK | → `transcription_records.task_id` |
| `category_id` | TEXT FK nullable | → `note_categories.id` |
| `title` | TEXT | 笔记标题（可编辑） |
| `content` | TEXT | Markdown 正文（入库以便搜索/编辑） |
| `version` | INTEGER | 同一 task 的版本号，从 1 递增 |
| `is_current` | BOOLEAN | 当前版本标记 |
| `style` / `model_name` | TEXT | 生成配置 |
| `created_at` / `updated_at` | DATETIME | 时间戳 |

唯一约束：`(task_id, version)`。

**`note_categories`（笔记分类）**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | TEXT PK | UUID |
| `name` | TEXT UNIQUE NOT NULL | 分类名 |
| `sort_order` | INTEGER | 展示顺序 |
| `created_at` / `updated_at` | DATETIME | 时间戳 |

### 4.2 关系图

```mermaid
erDiagram
  TRANSCRIPTION_RECORDS ||--o{ NOTES : "task_id"
  NOTE_CATEGORIES ||--o{ NOTES : "category_id"
  TRANSCRIPTION_RECORDS {
    text task_id PK
    text source_type
    text status
    text transcript_path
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
  }
  NOTE_CATEGORIES {
    text id PK
    text name
    int sort_order
  }
```

---

## 5. 接口影响清单

> 后端路由统一注册于 `app/__init__.py`，前缀 `/api`；前端 `src/utils/request.ts` baseURL 默认 `/api`，service 中只写相对路径。

### 5.1 新增后端 API

| 方法 | 路径 | 说明 | 关键参数 |
| --- | --- | --- | --- |
| GET | `/transcriptions` | 转写记录分页列表 | `keyword,status,source_type,category_id,start_at,end_at,page,page_size,sort` |
| GET | `/transcriptions/{task_id}` | 记录详情（含关联笔记） | — |
| POST | `/transcriptions` | 登记/创建记录 | 由 `generate_note` 内部调用，前端一般不直接调 |
| PATCH | `/transcriptions/{task_id}` | 更新状态/元信息 | 内部状态回调用 |
| DELETE | `/transcriptions/{task_id}` | 删除记录（级联笔记与结果文件） | — |
| POST | `/transcriptions/{task_id}/retry` | 重试失败任务 | 复用现有 `task_id` 重试逻辑 |
| GET | `/notes` | 笔记分页列表 | `category_id,keyword,task_id,page,page_size` |
| GET | `/notes/{id}` | 笔记详情 | — |
| POST | `/notes` | 新建笔记 | `task_id,title,content,category_id` |
| PUT | `/notes/{id}` | 更新笔记（标题/正文/分类） | 同名+新版本入库 |
| DELETE | `/notes/{id}` | 删除笔记 | — |
| GET | `/notes/{id}/versions` | 版本列表 | P1 UI 使用 |
| GET | `/note-categories` | 分类列表（含笔记计数） | — |
| POST | `/note-categories` | 新建分类 | `name,sort_order` |
| PUT | `/note-categories/{id}` | 更新分类 | `name,sort_order` |
| DELETE | `/note-categories/{id}` | 删除分类（笔记转未分类） | — |
| POST | `/local/upload` | 本地视频单文件上传 | multipart，返回 `url/path` |
| POST | `/local/generate` | 本地文件批量提交转写 | `files[],config`，返回 `batch_id,task_ids[]` |
| GET | `/local/batches/{batch_id}` | 批次进度 | 聚合各 task 状态 |

### 5.2 修改现有 API / 服务

| 位置 | 变更 | 说明 |
| --- | --- | --- |
| `POST /api/generate_note` | 改造 | 提交时同步 `insert_transcription(source_type='online', status='PENDING')`；重试沿用 `task_id` 分支 |
| `GET /api/task_status/{task_id}` | 改造 | **以 DB 状态为准**，文件仅作回退/兼容；返回结构保持 `{status,result,message,task_id}` 不破坏前端轮询 |
| `POST /api/delete_task` | 改造 | 由空实现改为按 `task_id` 删除 DB 记录 + 关联笔记 + `note_results` 文件；兼容旧 `video_id+platform` 入参 |
| `POST /api/upload` | 保留 | 原接口不动，离线区走新增 `/local/upload` |
| `app/services/note.py::_update_status` | 改造 | 写 `.status.json` 的同时 upsert `transcription_records.status` |
| `app/services/note.py::save_note_to_file` | 改造 | 写 `.json` 的同时 upsert `notes`（新版本，`is_current` 切换） |
| `app/db/video_task_dao.py` | 保留 | `video_tasks` 表不动；新表通过 `task_id` 关联，避免破坏现有 `get_task_by_video` |

### 5.3 前端 service / store 变更

| 文件 | 动作 | 说明 |
| --- | --- | --- |
| `src/services/transcription.ts` | 新增 | 记录列表/详情/删除/重试 |
| `src/services/category.ts` | 新增 | 分类 CRUD |
| `src/services/local.ts` | 新增 | 文件上传、批量提交、批次进度 |
| `src/services/note.ts` | 扩展 | 在原 `generateNote/delete_task/get_task_status` 上增加笔记 CRUD 与版本接口 |
| `src/store/useTaskStore.ts` | 收缩 | 仅保留「进行中任务」与当前预览状态，不再作为历史数据源 |
| `src/store/useLibraryStore.ts` | 新增 | 管理 `transcriptions / notes / categories / filters`（可按域拆 3 个 store） |
| `src/store/bootstrap.ts`（或 App 初始化 hook） | 新增 | 应用启动时拉取后端记录/笔记/分类并回灌 store；IndexedDB 数据仅作离线缓存与进行中任务即时预览，后端返回后以其为准覆盖 |
| `src/pages/HistoryPage.tsx` | 新增 | 转写历史区：从后端分页加载，支持筛选/重试/删除，操作后同步刷新 store |
| `src/pages/NoteLibraryPage.tsx` | 新增 | 笔记管理区 |
| `src/pages/OfflineTranscribePage.tsx` | 新增 | 离线转写区 |
| `src/layouts/ShellLayout.tsx` | 新增 | 统一左右外壳 |
| `src/App.tsx` | 改造 | 路由挂载新页面；逻辑保持 `useTaskPolling/useCheckBackend/BackendInitDialog/StartupBanner` 在顶层 |

---

## 6. 兼容与迁移策略

### 6.1 存量 `note_results/*.json` 迁移

- 扫描 `note_results/` 下 `<task_id>.json`（排除 `.status.json`、`_audio.json`、`_transcript.json`、`_markdown.md`）。
- 读取 `markdown` / `transcript` / `audio_meta`，按 `task_id` 判重 upsert：
  - `transcription_records`：从 `audio_meta` 填 title/cover/video_id/platform/duration，`status` 取同名 `.status.json`；`transcript_path` 指向 `*_transcript.json`。
  - `notes`：markdown 正文写入 `content`（兼容字符串或 `Markdown[]`，数组则展开为多版本，`is_current` 标记最新）。
- 迁移在后端启动时执行一次，`migrations` 表记录版本标记，保证幂等；迁移失败仅记日志，不阻塞启动。
- 原文件**保留不删除**，DB 存路径引用；`video_tasks` 表保留不动。

### 6.2 重启丢失根因与根治

| 环节 | 现状（根因） | 根治方式 |
| --- | --- | --- |
| 前端 | 任务/笔记只在 IndexedDB（`task-storage`），重启后无法作为权威数据源 | 列表/详情改为请求后端 API |
| 后端 | 结果只写 `note_results` 文件，无 DB 索引、无枚举接口 | 三表落库 + CRUD API |
| 关联 | `video_task_dao` 只存 `video_id+platform → task_id`，无法列出全部任务 | 新表以 `task_id` 为主键全量记录 |
| 状态 | 状态只在 `.status.json`，前端轮询依赖 task_id | DB 状态为准，文件回退 |

**边界**：重启时处于进行中（PENDING/TRANSCRIBING 等）的任务按失败处理并提供一键重试入口（见 Q3）。

---

## 7. UI 设计稿

### 7.1 新布局（ASCII）

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ StartupBanner / BackendHealthIndicator（App 顶层，位置不变）                   │
├────────────┬─────────────────────────────────────────────────────────────────┤
│  Logo      │ 右侧主区（Outlet，按左侧菜单切换）                                 │
│            │                                                                 │
│ ① 在线转写 │ 【在线转写】原三栏原样嵌入                                         │
│ ② 离线转写 │  ┌──────────┬──────────┬───────────────────────────────┐        │
│ ③ 转写历史 │  │ NoteForm │ History  │ MarkdownViewer                │        │
│ ④ 笔记管理 │  │  23%     │  16%     │  61%                          │        │
│ ⑤ 设置    │  └──────────┴──────────┴───────────────────────────────┘        │
│            │                                                                 │
│            │ 【离线转写】文件/目录选择器 + 上传队列 + 进度列表                   │
│            │ 【转写历史】筛选栏 + 分页表格（重试/删除/查看详情）                  │
│            │ 【笔记管理】左分类侧栏 + 右笔记列表/编辑区                          │
│            │ 【设置】二级菜单 + 原 5 个子页                                     │
└────────────┴─────────────────────────────────────────────────────────────────┘
```

### 7.2 三大功能区真实控件草图

**离线转写区 `/offline`**

```
┌───────────────────────────────────────────────────────────────┐
│ 离线转写                                                       │
│ [ 选择文件 ] [ 选择文件夹 ]    模型: [▾] 风格: [▾] 格式: [▾]    │
├───────────────────────────────────────────────────────────────┤
│ 文件列表（勾选框 / 名称 / 大小 / 状态 / 进度条 / 失败原因）      │
│ ☑ local-a.mp4     120MB  上传中  ▓▓▓░░ 60%                    │
│ ☑ local-b.mp4      84MB  转写中  ▓▓░░░ 35%                    │
│ ☑ local-c.mp4     210MB  失败    转写引擎未就绪 [重试]         │
├───────────────────────────────────────────────────────────────┤
│ 已选 3 项          [ 全部重试 ] [ 清空 ] [ 开始批量转写 ]       │
└───────────────────────────────────────────────────────────────┘
```

**转写历史区 `/history`**

```
┌───────────────────────────────────────────────────────────────┐
│ 转写历史                                                       │
│ 关键词[____] 状态[▾] 来源[▾] 时间[____~____] [查询] [重置]       │
├───────────────────────────────────────────────────────────────┤
│ 标题        来源   状态     创建时间      操作                  │
│ AI 指南     B站    SUCCESS  2026-11-28   [查看][重试][删除]    │
│ 本地讲座     本地   FAILED   2026-11-27   [查看][重试][删除]    │
│ ...                                                            │
├───────────────────────────────────────────────────────────────┤
│                                     [<] 1 2 3 [>] 共 128 条     │
└───────────────────────────────────────────────────────────────┘
```

**笔记管理区 `/notes`**

```
┌──────────────┬────────────────────────────────────────────────┐
│ 分类侧栏      │ 笔记管理          关键词[____] [查询] [新建笔记] │
│ ▸ 全部分类 12 │ ┌────────────────────────────────────────────┐ │
│ ▸ 未分类   3  │ │ 笔记卡片：标题 / 摘要 / 分类 / 更新时间       │ │
│ ▸ 技术     5  │ │ [编辑] [移动分类] [删除]    [查看版本]       │ │
│ ▸ 产品     4  │ └────────────────────────────────────────────┘ │
│ [+ 新建分类]  │                                                │
│              │ 编辑抽屉：标题[______] 分类[▾]                   │
│              │ ┌── Markdown 编辑器 ──────────────────────────┐ │
│              │ │ # 笔记正文                                  │ │
│              │ └────────────────────────────────────────────┘ │
│              │                          [取消] [保存版本]     │
└──────────────┴────────────────────────────────────────────────┘
```

### 7.3 菜单项图标与文案（lucide-react）

| 顺序 | 文案 | 图标 | 路由 | 主区内容 |
| --- | --- | --- | --- | --- |
| ① | 在线转写 | `Clapperboard` | `/`（index） | 原 HomePage 三栏 |
| ② | 离线转写 | `FolderOpen` | `/offline` | 文件/目录选择 + 批量进度 |
| ③ | 转写历史 | `History` | `/history` | 分页表格 + 筛选 |
| ④ | 笔记管理 | `NotebookPen` | `/notes` | 分类 + 列表 + 编辑 |
| ⑤ | 设置 | `Settings` | `/settings/*` | 二级菜单 + 5 子页 |

### 7.4 页面内部要点

- **在线转写区**：`HomeLayout` 下沉为主区内容，删除其 header 中的 Logo 与设置 Link；保留三栏拖拽/折叠与批量看板。
- **离线转写区**：顶部「选择文件 / 选择文件夹」按钮（Tauri 用原生 dialog，Web 用 `<input webkitdirectory>`）；文件列表展示名称/大小/状态/进度/失败原因；底部「开始批量转写」。
- **转写历史区**：顶部筛选行（关键词、状态、来源、时间范围）；表格列含标题/来源/状态/创建时间/操作（查看、重试、删除）；分页。
- **笔记管理区**：左侧分类树（全部分类/未分类/各分类 + 新建分类），右侧笔记卡片列表（标题、摘要、分类、更新时间）+ 编辑抽屉（标题/正文 Markdown 编辑器/分类选择/保存）。
- **设置区**：原 `SettingLayout` 降级为右侧二级布局，复用 `Menu.tsx`；删除「返回首页」Link。

### 7.5 路由结构（Mermaid）

```mermaid
flowchart LR
  Shell[应用外壳 Shell] --> A[在线转写 /]
  Shell --> B[离线转写 /offline]
  Shell --> C[转写历史 /history]
  Shell --> D[笔记管理 /notes]
  Shell --> E[设置 /settings]
  A --> A1[NoteForm + History + MarkdownViewer]
  B --> B1[文件选择 + 上传队列 + 批次进度]
  C --> C1[筛选 + 分页 + 重试/删除]
  D --> D1[分类侧栏 + 笔记编辑]
  E --> E1[model / download / transcriber / monitor / about]
```

---

## 8. 待确认问题（含默认建议）

| # | 问题 | 默认建议 |
| --- | --- | --- |
| Q1 | 离线转写走 Tauri 本地路径直读还是 multipart 上传？ | **统一走 multipart 上传**：前端选择文件/目录后逐个上传（Tauri 用 dialog 取路径再读为 File），后端只处理收到的文件；避免后端直读客户端路径带来的安全与跨平台问题。若坚持直读，需为 Tauri 单独开 `invoke` 桥接并做路径白名单。 |
| Q2 | 笔记版本保留策略？ | **保留最近 20 个版本且不超过 90 天**，当前版本永不清理；迁移时把旧 `Markdown[]` 展开为多版本行。 |
| Q3 | 重启后进行中的任务如何处理？ | **标记失败 + 一键重试**：启动时将非终态记录标记为 FAILED，用户可在历史区重试；不做断点续跑。 |
| Q4 | 旧数据迁移时机？ | **后端启动时同步执行一次全量迁移**（`init_db()` 之后、HTTP 服务就绪之前），`migrations` 表记录版本标记保证幂等；迁移失败记日志不阻塞启动，前端首次拉列表即为全量数据。 |
| Q5 | `note_results/*.json` 是否清理？ | **保留不删除**，作为转写原文/大字段存储；DB 存 `transcript_path` 引用，避免大 JSON 入 SQLite。 |
| Q6 | 在线区内嵌 History 与新历史区是否重复？ | **统一数据源**：两者都读后端 API；在线区内嵌改为「最近 10 条」快捷预览，完整查询走历史区。 |
| Q7 | 分类是否需要层级？ | **采用单层分类**，`note_categories` 预留 `parent_id` 字段但 UI 不展开。 |
| Q8 | 旧 `/settings/*` 是否保留重定向？ | **路径不变即兼容**，无需重定向；仅将设置页外壳改为统一外壳承载。 |
| Q9 | 是否需要多用户隔离？ | **按单用户设计**，表中预留 `user_id` 字段（默认 `default`），需要时开启无需改表结构。 |
| Q10 | 本地视频转写是否需要下载阶段？ | **跳过下载**：`/local/upload` 上传后以 `platform='local'` 走「本地文件路径 → 转写」分支，复用现有转写引擎与缓存机制。 |

---

> 交付说明：本 PRD 为完整增量版，供架构师进行数据模型/API/任务分解设计；未修改任何源码文件。
