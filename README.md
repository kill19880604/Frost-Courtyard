# 霜庭 · 本机酒馆（Frost-Courtyard）

**F11 · D 路线原生运行器 QA 候选，并非正式启用。** 原位数据不搬迁。B 路径采用独立的普通 Windows Programs 程序槽，开发仍在 Source；现用旧 S0 快捷方式在最终签收前不被替换。旧版本文档保留供追溯、原位资料兼容和回滚。

Windows 桌面聊天与创作工作区。新分发使用 Tauri 2/WebView2、霜庭自有 Web 界面、Node/Bridge 与受管模块（`native-no-st`）；**不安装、启动或依赖整套 SillyTavern 运行服务**。保留从固定 SillyTavern 1.19 原源码依法抽取的兼容算法与 AGPL-3.0 通知，及原 Frost 成熟的模型、绘图、记忆、QQ 与交互模块，不因脱离旧宿主重写成熟业务。

当前候选支持 Antigravity（AGY ACP）双额度与策略、Work/DeepSeek/明确兼容连接、原六档本机绘图配置（MossYume 5B、Anima 3.8B、Krea 2 Turbo/Raw、Anima 2B 精画/快速）、原位资料与素材、外部 OneBot v11 QQ、已核验 Windows 本机中文语音转写等入口。**真实外部账号、真实 GPU / GPT-SoVITS / FFmpeg 闭包须独立核验和授权**；不可用时明确报错，不自动改用其他服务。

B 正式程序目标位置为 Windows Known Folder 的 `Programs/Frost Courtyard/versions/<releaseId>/Frost Courtyard.exe`，由经核验程序槽及原日常桌面快捷方式指向；合成 QA 使用独立 `Frost Courtyard QA`，不能作正式账户使用。Data、Library、Models 与 Source 保持原位，用户配置、音色、聊天、凭据及模型权重不经公开 Git 分发。现用旧版本启动和最终切换的约束见下方指南。

## 文档与维护入口

所有正式文档均统一归口于 **`docs/`**，协作与更新规范以根目录 **`AGENTS.md`** 为准：

| 要做什么 | 文档 / 命令 |
| --- | --- |
| AI 助手与开发者的强制协作与文档更新规范 | [AGENTS.md](AGENTS.md) |
| 历史 S0 原位数据合同与迁移计划 | [存储布局与迁移计划](docs/STORAGE_MIGRATION.md) |
| D 路线历史计划及原有功能合同；F11 实际运行边界见最新架构篇首 | [D 路线](docs/D_RUNTIME_MIGRATION.md) |
| 历史 R1–R5 设计与验收依据 | [Antigravity 历史路线图](docs/ANTIGRAVITY_ROADMAP.md) |
| 历史专项 · 多核优化约束、分批实施、短测与回退 | [GEMINI_MULTICORE_PLAN.md](docs/GEMINI_MULTICORE_PLAN.md) |
| 历史规划 · 6.0 桌面重构与高刷优化，仅供追溯 | [ANTIGRAVITY_6.0_PLAN.md](docs/ANTIGRAVITY_6.0_PLAN.md) |
| 滚动维护与功能变更账本（每次维护必更） | [docs/PROJECT_LOG.md](docs/PROJECT_LOG.md) |
| 日常启动、聊天、绘图工作台、语音、搜索与 QQ 接入 | [docs/USER_GUIDE.md](docs/USER_GUIDE.md) |
| 系统架构、模块边界、UI/动效规范与维护命令 | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 历史功能与安全审查归档（01–40 项对照） | [docs/AUDIT_ARCHIVE.md](docs/AUDIT_ARCHIVE.md) |
| 一键体检（端口 / 便携 Python / AGY 额度 / MCP） | `npm --prefix tavern-kit run doctor` |
| 一键全量回归（构建 UI / 语法 / PS AST / 兼容 / 单测） | `npm --prefix tavern-kit run verify` |

原生界面位于 `extensions/courtyard-workspace/native-workspace`，由 `tavern-kit/native-workspace/server.mjs` 暴露固定同源入口；旧兼容扩展源码保存在上一级供追溯与合法模块复用，旧 ST 目录联接不属于新分发运行条件。新分发以 `tools/d6-native-projection.mjs` 正向清单与 Programs-B 安装合同为准，源码/合法锁依赖和真实用户资料分离；锁定回滚源码与正式运行数据不等同。
