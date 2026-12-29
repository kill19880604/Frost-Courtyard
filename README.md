# 霜庭 · 本机酒馆（Frost-Courtyard）

**已切换到 S0 新根。** 日常运行 `App`，开发只开 `Source`。交接从 [CURRENT](docs/CURRENT.md) 开始；[本轮详情](docs/acceptance-storage-s0/霜庭-S0存储搬迁与开发交接验收.md)。

Windows 桌面聊天与创作工作区，集成 SillyTavern、官方 Antigravity（AGY ACP）5h/周双额度熔断通道、Work/DeepSeek 连接、六档本机绘图配置（**MossYume 5B** / **Anima 3.8B** / **Krea 2 Turbo & Raw 白垩光长文** / **Anima 2B 精画与快速**）、GPT-SoVITS v5 Turbo 语音、Exa/Chrome 搜索、BM25 记忆召回、共享 MCP，以及基于外部 LuckyLilliaBot（OneBot v11 反向 WebSocket）的 QQ 接入。

双击桌面快捷方式 **「霜庭酒馆」** 或新安装根 **`App/Frost Courtyard.exe`** 启动。当前 6.0.0-beta.4 使用 Tauri 2 和 WebView2，极简加载页直接进入完整酒馆。保留托盘驻留、彻底退出时回收自管服务、`TAVERN_DATA_DIR` / `TAVERN_WEB_DATA_DIR` 数据隔离与动态端口覆盖。旧版浏览器启动脚本、SillyTavern 独立批处理脚本与浏览器直连网页版入口均已彻底取消清理。

## 文档与维护入口

所有正式文档均统一归口于 **`docs/`**，协作与更新规范以根目录 **`AGENTS.md`** 为准：

| 要做什么 | 文档 / 命令 |
| --- | --- |
| AI 助手与开发者的强制协作与文档更新规范 | [AGENTS.md](AGENTS.md) |
| **当前第一优先级 · Codex / Antigravity / 人工统一入口** · S0 存储整理，先读盘点与路径约束 | [存储布局与迁移计划](docs/STORAGE_MIGRATION.md) |
| 已完成 D1 与后续独立化计划 · 存储整理优先 | [D 路线](docs/D_RUNTIME_MIGRATION.md) |
| 历史 R1–R5 设计与验收依据 | [Antigravity 历史路线图](docs/ANTIGRAVITY_ROADMAP.md) |
| 历史专项 · 多核优化约束、分批实施、短测与回退 | [GEMINI_MULTICORE_PLAN.md](docs/GEMINI_MULTICORE_PLAN.md) |
| 历史规划 · 6.0 桌面重构与高刷优化，仅供追溯 | [ANTIGRAVITY_6.0_PLAN.md](docs/ANTIGRAVITY_6.0_PLAN.md) |
| 滚动维护与功能变更账本（每次维护必更） | [docs/PROJECT_LOG.md](docs/PROJECT_LOG.md) |
| 日常启动、聊天、绘图工作台、语音、搜索与 QQ 接入 | [docs/USER_GUIDE.md](docs/USER_GUIDE.md) |
| 系统架构、模块边界、UI/动效规范与维护命令 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 历史功能与安全审查归档（01–40 项对照） | [docs/AUDIT_ARCHIVE.md](docs/AUDIT_ARCHIVE.md) |
| 一键体检（端口 / 便携 Python / AGY 额度 / MCP） | `npm --prefix tavern-kit run doctor` |
| 一键全量回归（构建 UI / 语法 / PS AST / 兼容 / 单测） | `npm --prefix tavern-kit run verify` |

前端扩展源码位于 `extensions/courtyard-workspace`（通过目录联接挂载至 SillyTavern）。`.gitignore` 已严格隔离 `tavern-kit/data` 凭据与记忆、`qq/store`、`qq/backend.json`、个人语音参考、模型权重及第三方大目录，避免私密数据进入仓库。
