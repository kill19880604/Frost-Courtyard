# 霜庭酒馆 · 系统架构、设计规范与维护手册

> 本文由原《技术架构与维护.md》与《DESIGN.md》压缩合并并更新至 **2026-12-14** 最新实态。变更历史请见 [PROJECT_LOG.md](PROJECT_LOG.md)，协作红线见 [AGENTS.md](../AGENTS.md)。

---

## 一、运行拓扑与端口约定

所有服务仅监听本机 `127.0.0.1`，均支持 `TAVERN_*_PORT` 环境变量覆盖与 `TAVERN_DATA_DIR` / `TAVERN_WEB_DATA_DIR` 数据隔离（统一入口：`tavern-kit/config/endpoints.mjs`、`tavern-kit/config/paths.mjs`）。

```mermaid
flowchart TD
  Desktop["桌面监督进程 Run-Desktop.ps1 + Windows 作业对象"] --> UI["SillyTavern 主站 8000"]
  Desktop --> Bridge["协调器 + MCP + 绘图/记忆路由 9190"]
  Desktop --> GW["Work 订阅网关 9090"]
  Desktop --> Comfy["ComfyUI 8188 (--lowvram --enable-dynamic-vram)"]
  Desktop --> Voice["GPT-SoVITS v5 Turbo 9880"]
  UI --> GW
  UI --> Bridge
  UI --> Comfy
  UI --> Voice
  Bridge --> Worker["QQ 专用无头执行端 8001"]
  Bridge --> AGY["Antigravity CLI (agy acp) + 5h/周双熔断"]
  Bridge --> Search["Exa MCP / Chrome 扩展搜索"]
  Bridge <-->|"OneBot v11 反向 WS 9192"| LLBot["外部 LuckyLilliaBot v9.x (WebUI 3080)"]
```

| 服务 | 默认端口 | 环境变量覆盖 | 核心职责 |
| --- | --- | --- | --- |
| SillyTavern 主站 | `8000` | `TAVERN_WEB_PORT` | 网页聊天与工作台前端（挂载 `extensions/courtyard-workspace`） |
| QQ 专用执行端 | `8001` | `TAVERN_WORKER_PORT` | 独立无头浏览器执行端，仅导入 `qq-worker.js`，隔离运行目录 |
| ComfyUI | `8188` | `TAVERN_COMFY_PORT` | 本机绘图推理（Anima 2B/3.8B、MossYume 5B、Krea 2 Turbo/Raw） |
| Work 网关 | `9090` | `TAVERN_GATEWAY_PORT` | ChatGPT Work / Codex 订阅桥与 Responses API 协议转换 |
| 协调服务 | `9190` | `TAVERN_BRIDGE_PORT` | QQ 队列、AGY ACP、`/mcp` 工具层、绘图/K2/LoRA、BM25 记忆、SSE `/api/events`、TaskHub GPU FIFO |
| OneBot 反向 WS | `9192` | `TAVERN_ONEBOT_PORT` | 接收外部 LuckyLilliaBot 反向连接（令牌存于 `tavern-kit/data/qq-onebot.token`） |
| 语音服务 | `9880` | `TAVERN_VOICE_PORT` | 便携 `voice-python` + `voice-env`，艾维文娜 v5 Turbo（4 步快速 / 16 步高质量） |

---

## 二、核心子系统边界

### 1. 桌面生命周期与进程回收
- **桌面入口**：`Start-Tavern.cmd` → `Start-Services.ps1` → `tavern-kit/Run-Desktop.ps1` + `WindowsRun.cs`（Windows Job Object `KILL_ON_JOB_CLOSE`）。
- Chrome 独立主窗口绑定本轮运行编号；刷新、最小化或关副页保留服务，**关闭主窗口即触发有序关停**（先停接单、等待历史与绘图草稿落盘、限时回收作业内全部自建进程，退出摘要记入 `logs/last-exit.json`）。手动 `-NoBrowser` 模式仍需 `Stop-Tavern.cmd`。
- **进程交接**。运行状态文件标记 `starting / running / stopping`。已有主窗时发聚焦请求，退出期间再次启动会等待同一互斥锁，最长 30 秒。就绪文件与启动器退出交错时复查文件。订阅桥、SillyTavern、协调服务全部就绪才发信号。只对本轮启动且就绪前已退出的服务重试一次，绘图与语音失败可降级。外部 QQ 协议进程和借用的存量服务不参与自动重试。
- 桌面图标修复脚本：`Repair-TavernIcon.ps1`（将 `tavern-neko.ico` 按内容哈希复制到 `%LOCALAPPDATA%\FrostCourtyard\Icons` 并刷新快捷方式）。

### 2. 对话、AGY 与 MCP 工具层
- **多通道模型**：ChatGPT Work（9090）、DeepSeek API（原生 Chat Completion，保留工具推理与思考强度）、**Antigravity（`tavern-kit/agy/*`，官方 `agy acp` 通道 + 5h/周双额度熔断 + 桌面/酒馆共享 `tavern-memory` MCP）**。
- **连接检查**。原生渠道复用 SillyTavern 的连接处理器。AGY 手动检查通过 `POST /api/agy/select` 直接验证选择，返回可选的 `models` 供目录同步。被动获取目录只合并进行中的请求，前端成功后 60 秒内复用，失败后 3 秒允许重试。后端模型验证和会话绑定到 ACP 进程代次，旧进程迟到事件会被忽略。下一轮对话按已有历史创建新会话，不重放中断请求。
- **绘图探活**。网页向既有协调服务发 `GET /api/drawing/health`，只探测配置的 ComfyUI `/queue` 并返回 `online`。工作台加载、恢复连接和手动检查时走 `/api/drawing/encoders` 枚举节点。外部自定义绘图地址继续用 SillyTavern 的原生检测。
- **模型与档位**。前端 `model-catalog.js` 将 ACP 返回的完整模型 ID 拆成模型和可选档位，再按目录映射回上游 ID。`courtyardWorkspace.agyModel` 继续保存完整 ID；每个模型的偏好复用 `reasoningByModel['agy|基础ID']`，与原生模型隔离。`connections.js` 在 `/api/agy/select` 成功后才提交，聊天、QQ、预设复用同一目录。没有档位后缀的独立模型保留原名。失联时显示本地候选，重新打开模型菜单时可重试获取。
- **Agent 工具循环**：前端 `agent-tools.js` 复用 SillyTavern `ToolManager`；服务端 `tavern-kit/agent/`（`catalog.mjs` / `service.mjs` / `executors.mjs` / `routes.mjs`）统一承载 `/mcp`（`@modelcontextprotocol/server` 2.4.0）。按需先调 `tavern_plan` 再加载 `agent/skills/*/SKILL.md` 并执行 `tavern_search`、`tavern_image`（固定走 Anima 2B）、`tavern_speech`。
- **记忆与隔离**：`tavern-kit/workspace/`（`store.mjs` / `service.mjs` / `bm25.mjs`）采用零依赖 CJK Bigram Okapi BM25 召回与串行原子写入。网页按完整 `avatar/group/chat` 隔离，QQ 按 `account/binding` 隔离（普通好友私聊**不继承**主人共享记忆；群聊共享群内记忆并按发言者区分）。

### 3. 外部 QQ 协议与队列恢复
- **当前部署使用外部 OneBot**。外部 `LuckyLilliaBot v9.x`（启用 `@luckylillia-dev/plugin-nt-protocol` + `@luckylillia-dev/plugin-onebot11`）通过 OneBot v11 **反向 WebSocket** 连接 `ws://127.0.0.1:9192/onebot/v11/ws`（配置位于未跟踪的 `tavern-kit/qq/backend.json`，参考 `backend.example.json`）。旧本地分支 `llbot-local-fork` 已彻底退役删除。
- **队列与防重复发送**：`tavern-kit/qq/queue.mjs` 与 `history-journal.mjs` 实现增量日志 + 180 ms 合并快照，避免写入失败静默丢记录。基础分段阅读间隔 `1000 ms + 10 ms/字`（上限 `3000 ms`，群聊最小保护间隔 `3.2 s`，平台限频另计）。中断队首支持「继续处理」（默认 24h 有效）、送达不明时支持「已核实送达 / 核对后重发 / 跳过」，绝不盲目自动重发。

### 4. 多引擎本地绘图与白垩光词库（RTX 4070 8 GB + 32 GB RAM）

| 引擎 ID | 定位与入口 | 核心权重与显存策略 | 默认参数与提示词范式 |
| --- | --- | --- | --- |
| `mossyume` | 工作台默认精绘 | `MossYume_v01_int8_convrot` (5.0 GB) + `qwen3.5_9b_bf16` (**CPU 内存**) + `flux2-vae` | 30 步 / CFG 4 / `er_sde + beta`；D 图半厚涂 `@artist` + 3 段自然语言（130–190 词） |
| `anima-3.8b` | 工作台多角色精绘 | `Anima-3.8B-v1.1` (8.2 GB) + `qwen35_4b` + `qwen_3_06b_base` + `qwen_image_vae`（`comfyui-anima-3-8B` 节点） | 32 步 / CFG 4 / `er_sde + beta`；D 图画师标签 + 2–3 句自然语言（110–190 词） |
| `krea2-turbo` | 工作台白垩光长文极速 | `krea2_turbo_int8_convrot` (12.57 GB，内存卸载) + `qwen3vl_4b_fp8_scaled` (**CPU 内存**) + `qwen_image_vae`（**ComfyUI 原生节点**） | 8 步 / CFG 1 / `euler + simple` / `ConditioningZeroOut`；**纯自然英语视觉散文（最高 24,000 字符）**，禁 `@artist`/`score_*` |
| `krea2-raw` | 工作台精绘可调 | `krea2_raw_int8_convrot` (12.57 GB，内存卸载) + `qwen3vl_4b_fp8_scaled` (**CPU 内存**) + `qwen_image_vae` | 28 步 / CFG 4 / `euler + simple` / 支持负词与高清精修；纯自然英语长文 |
| `anima-aesthetic` / `anima-turbo` | 工作台 + **聊天/QQ 共用** | `anima-aesthetic-v1.1` / `anima-turbo-v1.1` + `qwen_3_06b_base` + `qwen_image_vae` | 精画 32 步 CFG 4 `er_sde+beta`；快速 10 步 CFG 1 `euler+simple` |

- **GPU 互斥与草稿保护**：`TaskHub` 独占 GPU FIFO（15 s 心跳 / 120 s 过期）；开跑前自动 `/unload` 语音模型；未保存成图原子落盘至 `tavern-kit/drawing/drafts.mjs`（多张草稿缩略图可切换、确认保存或舍弃，受清理保护）；闲置 10 分钟 `/free` 释放显存。
- **本地白垩光词库与长文装配**：`tavern-kit/drawing/k2-library.mjs` 读取 `tavern-kit/data/k2-editorial/`（560 母题 / 2,432 角色 / 113 换装，保留 `LICENSE` 与 `NOTICE.md`，仅个人非商业自用）。对 MossYume/Anima 提供压缩摘要与 6 槽外貌锚定；对 Krea 2 新增 `POST /api/drawing/k2/assemble` 纯本地 0 Token 自动装配（`full / editorial / compact` 三档，智能替换占位角色与服装、同步画幅并加无字收尾防乱码）。
- **多 LoRA 生态**：`tavern-kit/drawing/loras.mjs` 仅读 `.safetensors` 头识别 `moss` / `anima` / `krea2` 底模与触发词（含 9 枚 Krea 2 官方风格 LoRA 默认触发词），支持最多 3 枚串联（`LoraLoaderModelOnly` 482–484）及魔搭零代理直连导入（`/api/drawing/loras/import`）。

---

## 三、UI 设计与动效规范（原 `DESIGN.md` 精华）

- **色彩与材质**。4.8.0 通过 `provider-theme.css` 维护厂商色、文本与阅读底色。Gemini 沿用藤紫与杏黄。OpenAI 为 `#509296 / #FFFBF8`，Claude 为 `#FB9966 / #606DA1`，DeepSeek 为 `#B8DED0 / #E6E3C5`。状态色独立。导航、页头与输入框由 `glass-optics.js` 在尺寸稳定后生成圆角边缘折射贴图，指针移动只更新高光坐标。阅读面用高覆盖率半透明底色，快速界面下浮层用实底。
- **厂商切换**。`connections.js` 读取网页主连接的已提交值，由 `model-catalog.js` 判定厂商。`provider-theme.js` 对同厂商去重，对连续切换只保留最后的目标。支持 View Transitions 时，新旧快照使用 690 ms 的互补渐变遮罩，立绘、背景和文字一起切换。首次显示、后台文档、强制色与减少动画直接应用。缺少页面过渡能力时切换配色并使用轻量立绘动画。主题由当前主模型推导，不增加独立主题存储。
- **液态控件**。桌面工作区在空闲时从 `motion.js` 加载 `liquid-controls.js`，QQ 后台工作页不加载这条路径。高频操作按钮、模型检查、当前页和分段选中项共用一个 WebGL2 渲染器。启用前及降级时由 `liquid-controls.css` 显示真实控件。每个画布均忽略点击并从无障碍树中隐藏。主导航使用深色镜面，二级导航和分段选中项使用浅色镜面。`motion.js` 移动主导航和设置指示器后发出 `cw:pill-mounted`。每组分段只移动一个 `.cw-segment-lens`，拖动时隐藏静态层，仅将该组文字送入临时折射画布，停止后移除临时画布。指示器不参与相邻按钮融合。列表枚举只选 `button`，不可将画布计入模型或联系人筛选项。界面只读 `aria-pressed`、`aria-expanded`、`aria-busy` 等状态，松手通过现有控件提交一次选择。普通点击、键盘及拖动共享原有保存逻辑。
- **上游与升级**。本地 `vendor/liquid-glass.js` 来自 [bilalgursen/liquid-glass 的 engine.ts](https://github.com/bilalgursen/liquid-glass/blob/main/src/components/liquid-glass/engine.ts)，Git blob `c2ce33a4d0cd8c2f3ffbc2048888c16dba810118`，通过 Node 的 `stripTypeScriptTypes` 移除类型，保留同目录 `LICENSE-LIQUID-GLASS.txt`。升级时先核对来源、许可和 `GlassView` 接口，业务适配留在 `liquid-controls.js`。无需安装 React 或访问远程 CDN。验证渲染开关、拖出取消、重复切换、连接重试与页面重建。WebGL2 不可用、快速界面或减少动效下保留静态控件。开关、原生菜单、对话框和通知使用 DOM 与 CSS 动效。
- **选择控件**。`choices.css` 共用原生单选、Select2 和折叠栏样式。保留原来的值、事件和多选行为。浏览器缺少 `base-select` 时沿用系统下拉。原生列表展开时，`layers.js` 阻止 Esc 的 keydown 继续传至上游抽屉，保留浏览器收起列表的默认行为。Select2 继续接收按键。旧主题与色盘容器移出设置搜索并设为隐藏和不可交互，保留上游初始化挂点。
- **滑块和表单**。`motion.js` 中的 `bindRanges` 读取原有滑块的 min、max 和当前值，通过 `--cw-fraction` 更新轨道。输入框和预设沿用 SillyTavern 的事件，控件不二次写回。滑块、下拉、开关、折叠栏与次要操作复用 `liquid-controls.css` 的底槽、亮边和镜面变量，不为每个表单字段创建画布。Windows 强制颜色模式使用系统外观。
- **字体与字级**：纯本机字体（中文 `小米兰亭 Pro`，英文/数字 `Segoe UI Variable Text`），不引入远程字体。四级字号 `22 / 18 / 16 / 14 px`（尊重阅读字号缩放）。
- **布局与短窗口约束**：左栏整页导航（216 px 窄屏收图标列）、中区主工作区、右栏统一工具容器（配图/语音/记忆只替换内容不重建播放器，`<1100 px` 覆盖阅读区让出输入区）；绘图工作台右栏按容器高度分配三行，保证 `1024×600` 至 `1366×768` 视口下「确认生成」等主按钮完整可见（44 px 点击目标）。
- **动效与无障碍**。导航选中块使用 340 ms 位移动画，浮层从触发端展开。模型菜单向下展开，剧情工具向上展开，表单使用遮挡底字的实色衬底。普通按钮、通知、开关和弹层分别由 `motion.css`、`motion.js`、`layers.js` 等维护。流式消息每帧至多绘制一次，保留手动上滚阅读位。Esc 逐层关闭并归还焦点。系统与酒馆的「减少动态效果」可以停用玻璃弹性动画。
- **立绘和左栏**。主模型使用 `body[data-cw-provider]` 选择 `portraits/*.webp`，所有装饰位读 `--cw-portrait`。新增厂商时同步修改映射、样式和 `model-catalog.test.mjs`。不替换角色文件。左栏显式从顶部排布，标题与菜单共用滚动区，禁止继承原始横排工具栏的居中对齐。回归时须展开二级菜单并带最近会话测试。
- **样式构建**：源码位于 `extensions/courtyard-workspace/`（通过目录联接挂入 SillyTavern）；修改任意 `.css` 后必须执行 `npm --prefix tavern-kit run build:ui` 重建 `bundle.css`。

---

## 四、升级时先看哪些文件

| 更换对象 | 修改边界 | 升级后检查 |
| --- | --- | --- |
| SillyTavern 主体 | 以仓库内 `extensions/courtyard-workspace` 为扩展源码。构建、共享逻辑和测试直接从此目录加载。主站与 QQ 工作端继续按启动脚本挂载。保留用户数据与目录联接。 | 核对 `getContext()`、原生模型事件、`workspace.js` 移动的控件和各原生菜单选择器。打开主站和独立工作端，各做一次界面烟测。 |
| 文字模型与思考档位 | `model-catalog.js` 维护模型 ID、变体与厂商映射。QQ 和预设按来源 ID 过滤选项，分组标题只用于展示。`drawing-model.js` 对原生连接复用酒馆生成接口，对 AGY 使用 `POST /api/agy/drawing`。 | 模拟选择失败、同厂商换档、刷新和预设恢复。AGY 绘图交流与改词用完整 ID 和档位创建独立会话，沿用额度检查，禁止工具执行，不挂 MCP。 |
| 工作台绘图 | `drawing-catalog.js` 集中维护权重、配套组件、默认配置和采样器列表，`tavern-kit/drawing/workflow.mjs` 保留旧导出并负责参数校验、工作流节点。`service.mjs` 负责本机清单。 | 同架构换权重先核对文件匹配规则。新增架构需增加节点和匹配规则、前端说明与提示词，验证未安装、错档、旧配方和负词。保留已有引擎 ID。 |
| 聊天与 QQ 配图 | `media-profiles.js` 的 `CHAT_IMAGES` 将 preview、quality 对应到轻量工作流文件。网页、预设、素材库、Agent 共用。 | 同时核对实际 ComfyUI 工作流文件、文字说明、采样节点和服务端模板占位符。不得自动借用工作台重模型。 |
| 语音 | `tavern-kit/voice/profile.json` 维护模型版本、显示名、相对文件名、精确字节数和两个档位。权重放在 `voice/models/`，参考音与原文单独保管。 | 修改后重启语音与桥。确认 `/health` 返回 models、engine_label、voice_name、presets 和参考音状态，`GET /api/presets` 返回 voiceName。更换合成架构时适配 `server.py` 的合成与卸载，核对预览、成品格式及 QQ 音频转换。 |
| QQ 适配器 | `qq/backend.mjs` 解析配置和外部登录状态，`qq/onebot.mjs` 负责传输，`qq-provider.js` 维护呈现。未知外部实现须显式指定 provider 与实际控制页地址。 | 分别检查正向、反向 WS、令牌配置状态、登录归属、隔离队列与语音和图片回执。页面只显示令牌是否配置。更换客户端先做只读兼容检查，使用隔离账号完成真实联调后再开自动回复。 |

以上边界减少换版涉及的文件。上游若变更 DOM、协议、节点或权重结构，仍需在对应适配层完成修改和回归。

## 五、常用维护与校验命令

在项目根目录 `AI-Tavern` 执行：

| 目标 | 命令 |
| --- | --- |
| 一键全量回归（CSS 构建 + 语法 + PS AST + 兼容 + 单测） | `npm --prefix tavern-kit run verify` |
| 运行环境与在线服务体检（Node / 便携语音 / AGY 额度 / MCP / 端口） | `npm --prefix tavern-kit run doctor` |
| 仅重建前端样式包 `bundle.css` | `npm --prefix tavern-kit run build:ui` |
| 仅跑单元测试 | `npm --prefix tavern-kit test` |
| 大陆零代理直连下载/校验模型权重（示例：Krea 2 双档） | `powershell -ExecutionPolicy Bypass -File .\tavern-kit\drawing\install-models.ps1 -Asset krea2All` |
| 修复桌面快捷方式图标 | `powershell -ExecutionPolicy Bypass -File .\Repair-TavernIcon.ps1` |
| 只读校验 OneBot 接口形状 | `npm --prefix tavern-kit run check:onebot` |
| Agent 意图与工具链路检查 | `npm --prefix tavern-kit run check:agent -- --intent` |
