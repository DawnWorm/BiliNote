# BiliNote（DawnWorm 定制版）

本项目 fork 自 [JefferyHcool/BiliNote](https://github.com/JefferyHcool/BiliNote)，在原版基础上做了批量转写、笔记库持久化、主题切换和批量导出等改造。原项目使用 MIT 许可。

## 分支

- `master`：与上游 `master` 同步，不放本地改动
- `dev`：定制版代码，包含下面的扩展功能

## 功能

输入 B 站、YouTube、抖音等视频链接，自动转写并生成 Markdown 笔记，支持视频截图、原片跳转和笔记问答。

`dev` 分支新增：

- 批量转写：拉取 B 站合集或分P列表，勾选后批量生成笔记，带进度看板与失败重试
- 笔记库：SQLite 保存转写记录、笔记、分类和多个版本，支持历史数据迁移
- 预览与编辑：右侧常驻目录栏、Markdown 实时预览、大窗口分栏编辑
- 导出：关联打开或复制原视频，异步打包 ZIP（含截图），可查看导出历史
- 界面：浅色、深色、跟随系统三态主题

## 快速开始

源码运行需要 FFmpeg。先配置环境变量：

```bash
cp .env.example .env
```

启动后端（FastAPI，端口 8483）：

```bash
cd backend
pip install -r requirements.txt
python main.py
```

另开终端启动前端（Vite + React，端口 3015）：

```bash
cd BillNote_frontend
pnpm install
pnpm dev
```

访问 `http://localhost:3015`。

Docker 部署：

```bash
cp .env.example .env
docker-compose up --build -d
```

## 文档与许可

上游文档：https://docs.bilinote.app/

上游仓库：https://github.com/JefferyHcool/BiliNote

MIT License
