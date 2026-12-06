# 霜庭 · 本机酒馆

Windows 桌面聊天工作区，包含 SillyTavern、官方 Antigravity（AGY ACP）5h/周双额度熔断通道、Work/DeepSeek 连接、两档本机绘图（MossYume 5B / Anima 3.8B）、GPT-SoVITS v5 Turbo 语音、Exa/Chrome 搜索、BM25 记忆召回、桌面 AGY 共享 MCP，以及基于 OneBot v11 反向 WebSocket（LuckyLilliaBot）的 QQ 接入。

双击 **Start-Tavern.cmd** 启动（支持 `TAVERN_DATA_DIR` 数据目录隔离、ACL 权限自愈、日志自动轮转与可选模块优雅降级）。聊天服务就绪后，启动器会用 Google Chrome 打开本机酒馆 http://127.0.0.1:8000/ 。双击 **Stop-Tavern.cmd** 正常停止。

| 要做什么 | 阅读 / 命令 |
| --- | --- |
| 日常聊天、绘图、语音与搜索 | [使用说明](使用说明.md)、[聊天与配图详细教程](聊天与配图详细教程.md) |
| LuckyLilliaBot 反向 WS、AGY 双熔断与 QQ 队列 | [QQ 接入说明](QQ-接入说明.md) |
| 维护、版本检查与架构边界 | [技术架构与维护](技术架构与维护.md)、[DESIGN.md](DESIGN.md) |
| 一键体检（端口 / 便携 Python / AGY 额度 / MCP） | `npm --prefix tavern-kit run doctor` |
| 一键全量回归（构建 UI / 语法 / 兼容 / 单测） | `npm --prefix tavern-kit run verify` |

前端扩展源码位于 `extensions/courtyard-workspace`（通过目录联接挂载至 SillyTavern）。`.gitignore` 已严格隔离 `tavern-kit/data` 凭据与记忆、`qq/store`、`qq/backend.json`、模型权重及第三方大目录，避免私密数据进入仓库。
