# 霜庭酒馆 · 系统架构、设计规范与维护手册

## F11 原生运行器候选（2026-12-30，未正式签收）

实际分发拓扑为 `native-no-st`：Tauri/WebView2 宿主管理霜庭原生 Node Web、Bridge、授权的 Work/ACP 网关及可独立批准的媒体服务；不启动 ST Web 或独立 ST QQ Worker。QQ 使用同一原位会话合同和外部 OneBot v11 连接器。浏览器仅可调用当前本机启动会话的明确同源接口，跨进程服务通过宿主授予的启动代次与窄 backplane 管理。

```mermaid
flowchart TD
  Host["Frost Courtyard · Tauri/WebView2"] --> Web["Native Web（同源会话）"]
  Host --> Bridge["本机协调器 / 任务与状态所有者"]
  Host --> GW["已授权 Work / ACP / 连接模块"]
  Host --> Media["已核验 Comfy / Voice；不批准即禁用"]
  Web --> Bridge
  Bridge --> QQ["外部 OneBot v11"]
  Web --> Data["原位角色 / 历史 / 世界书（固定账号与CAS）"]
  Bridge --> Data
```

B 程序使用普通 Known Folder Programs 下独立版本槽，与可写 Data/Library/Models/Source 分开。禁止从用户可写资料目录加载执行代码，不通过关闭防护或为未知依赖解除安全标记解决 Windows 启动问题。冻结程序、原位仓、媒体注册/任务与通信适配器各有单一状态所有者。源码图、锁依赖、版本清单、双构建、独立普通桌面、GitHub 清洁恢复及删除冗余程序各有签收门；合成、真实授权、正式上线不得混计。

**本机端口是跨运行器的明确合同。** Windows 的自动客户端端口范围可由系统或用户调整，不能假定 bind(127.0.0.1:0) 一定返回浏览器允许的 HTTP 端口。实际开发机的旧合成业务请求在 HTTP 处理之前被 Node Fetch 拒绝为 bad port；同一台机器的独立 Node 与 Edge 试验也证实：真实监听的受限端口无法被正常浏览器/Fetch访问，合法高端口同样服务可正常返回。原生宿主、Supervisor 和本机合成 Work/ACP 统一从 IANA 动态/私有范围 49152–65535 显式选择真实空闲的 IPv4 环回监听；有限选择/占用重试，保留原来逐次启动证明、归属 PID、令牌与交接验证。历史兼容的有效默认端口及明确合法覆盖不变，已知 HTTP 受限覆盖在启动前明确拒绝。程序不修改 Windows 动态端口范围、不关闭浏览器端口防护、不授权外部服务；未知未来浏览器规则不能仅凭静态表假定兼容。测试专用 Web/HTTP/跨子进程夹具显式调用同等级安全选择器，不用全局网络 monkeypatch、不增大任意超时、不删除旧业务断言；刻意测试原始 TCP 归属和拒绝边界的用例仍按其真实协议运行。参考：[Fetch §2.9](https://fetch.spec.whatwg.org/#port-blocking)、[Chromium 端口约束](https://chromium.googlesource.com/chromium/src/+/master/net/base/port_util.cc)、[IANA](https://www.iana.org/assignments/service-names-port-numbers)、[Winsock bind](https://learn.microsoft.com/windows/win32/api/winsock2/nf-winsock2-bind)。
用户要求的旧行为优先复用原代码：首次启动、新聊天、命令板、材质动效、四主题、固定 ST 1.19 合法提示/世界书/格式兼容、旧 Frost 绘图画幅/模式/K2 组装/LoRA/诊断、语音交互和 QQ 队列/绑定。新写入层负责原字节版本、明确作用域、失败保留和可恢复操作。K2 本机素材及私有音色不随公开仓发布。Windows 中文 STT 使用经实际 Authenticode 核验的本机系统组件和明示 PCM 采集，用户可在送出前编辑；真实麦克风、GPU、外部模型、QQ 外发和第三方媒体实际执行须独立许可和验收。开发态合成验收不代表这些真实门通过。

以下 F9、F8、F7、D1/D2 和 ST 拓扑均为历史实施记录，非 F11 的生产拓扑或可用性声明。

**F9（待完整冻结）：** 受管语音和绘图采用已批准的独立入口与引擎闭包，保护源码与可写资料分离。原模型目录、LoRA、合成输入/素材输出/状态和回执固定由宿主核准，不信任浏览器提供的路径、插件或下载；未核准真实引擎明确禁用。公开源码投影仅使用固定中性音色fixture，真正原位私配置不进入分发。历史S0回滚源码另公开QA、官方ST固定源/合法依赖和授权资产，原用户数据、历史私PE不上传；旧完整功能尚未放行。

**F8（开发）：** 原生图片、Agent 工具、独立绘图写词与 LoRA 统一使用本窗账号/业务 scope 和设置版本。明确用户选图传已批准模型；不将未经确认的模型结果或素材写入 JSONL。LoRA 只读固定数据根的安全普通相对模型权重、检查 tensor header 和模型族，原选择未核验不自动删除。写词任务持久化单次标记、明确应用和取消，不自动外部检索或替代模型。QQ 原位历史及原绑定保留，外部组件登录控制页仅明确操作核准。F7 已真实双云与双本机四清单一致，B F6 正常 QA 已实际 stage-qa，未正式启用；详 [当前接续台账](acceptance-resume-1229/README.md)。

**后续 F7（开发）：** Native Web 通过本次被批准的宿主/桥专用票据访问 QQ管理、Work 与 ACP 账号管理、共享绘图和语音，不把宿主凭据交给页面。旧兼容连接数据保留；Native 的 Work 选择有独立来源标签，不经旧 custom 地址静默降级。独立的 Gateway、ComfyUI、Voice 端口及只由受管宿主请求的按需启停，只有账号、组件、PID 环回归属和运行代次实际一致才可用。合成配置全程禁止真实外部登录和引擎。前一件 F6 已公开为 QA 恢复标签而非正式发布，F7 的 Rust 与执行闭包须重新冻结/验收。

**开发候选（2026-12-29）：** [原生闭包及实测](acceptance-resume-1229/README.md)。源码图由 `tools/d6-native-projection.mjs` 用 Node VM 只解析入口及直接依赖；正式产品仅可由真实冻结的自有程序、已锁 npm/WASM 与双独立构建的宿主组成。B 将 `native-no-st` 与旧 `st-compat` 区分，受托管的数据是资料，不是加载代码的目录。

**D6 合成首条候选：** 同一桌面宿主可在仅 synthetic 的 QA flag 下走独立 Node 原位只读工作区，无 ST/QQ/网关/GPU；使用独立启动 fragment 兑换同源会话、现有 profile 固定目录、复用卡片 parser 和历史 window。普通与正式路径不变，当前仅角色/历史/Persona/主世界书只读；六项真实边界见[验收](acceptance-d6-native-readonly/README.md)。

**B / D2-P02 候选：** 世界书自有日常编辑从真实绑定读取，当前认证账号注入原位世界书目录；core/worldbook-repository.mjs 原字节 CAS、所有参与写者共用跨进程目录锁，保留未知 JSON/原角色镜像。worldbook-bindings.mjs 将同目录版本一致的已绑定条目直接交独立 frozen scanner（旧优先级/装饰器/hash）。三条 legacy mutation 和 seed 同仓，未参与的老全量写明确拒绝。兼容整库与高级规则仍保留。见[专项](acceptance-d2-worldbook/README.md)。

**D2 独立候选（待合并验证）：** 我的设定日常入口由 persona-profile-panel.js 管表单草稿，由 persona-profile-bridge.js 适配当前 ST 登录账号、运行镜像和回执。/api/settings/courtyard-persona/read、/write 以账号目录和修订 CAS 局部更新；旧整份 /save 本窗排队，首次 D2 写后以 epoch 拦截旧快照，防止已确认资料被覆盖。保留原头像文件标识、世界书和绑定，改名、切换、关联、头像原件管理仍明确兼容。尚未脱离 ST，详见[专项验收](acceptance-d2-persona/README.md)。

**12-28 候选边界：** 会话版本/群索引、QQ 收件/回执、模型身份与流式终态、媒体目录与草稿分别有状态所有者。隔离账号供 QA；临时 web/QQ/AGY/K2 不再倒读正式数据。发布端必须确认整个执行依赖链而非单个 EXE，程序与用户可写资料分开。见[本轮分工、实测与仍使用 ST 的具体位置](acceptance-d11-integrated-1228/README.md)。

> 开发候选 D1.1-A1 在角色与群聊 JSONL 读写边界增加 `X-Frost-Revision`。`tavern-kit/core/session-repository.mjs` 以原始字节 SHA-256 标记版本，以父目录独占锁串行化参与协议的同步写者。读取失败、陈旧提交和忙锁停止写入。`integrity` 仍代表身份。摘要和分支使用保存回执。旧插件更新现有文件需适配版本。群组索引事务和 QQ 记录尚未纳入这一协议。

### 2026-12-27 · 首要规划，存储布局 S0

[存储布局与迁移计划](STORAGE_MIGRATION.md) 定义安装根、可替换程序、持久资料、模型和外部依赖的归属。S0 现已切换到新根。正式程序在 App；Source 的开发依赖、测试素材与线上 Data/Runtime 分离。路径权威清单为 `deployment/Operations/layout-v1.contract.json`，经修复工具挂载到正式 App；发布/回滚只更换已验收程序槽。详见 [S0 实施、清理与验收](acceptance-storage-s0/霜庭-S0存储搬迁与开发交接验收.md)。

### 2026-12-27 · D 路线自主运行时迁移（第 1 阶段）

- [实施结果与合并规划](D_RUNTIME_MIGRATION.md)，[本阶段隔离正式 EXE 测试数据](acceptance-d-phase1/measurements.json)。冻结当前 ST 1.19.0 霜庭 fork，不跟随一般上游功能版；逐步接管原生业务边界，目标最终无需完整 ST，不因此重画既有界面。AGPL 来源、兼容合同和原审计 22 包仍保留。
- 仅 Frost 桌面 early index 登记首启 v1 view：first-run.js 负责称呼/语言、失败重试；旧 ST 在 APP_READY 前调用该视图，POST /api/settings/courtyard-first-run 通过旧认证、CSRF 和资料路径以 firstRun compare-and-set 原子提交；不会写入任意客户端文件/配置，不覆盖旧 persona。成功才放行，回执丢失重读权威资料。Worker/非桌面/无扩展保留明确兼容。
- conversation-commands.js 是表头新聊天的 UI/命令所有者，st-conversation-adapter.js 狭窄负责原生角色/群组、chatId、保存/打开/明确删除适配。默认保留，验证新存盘后才允许明确选定的旧会话删除；并发与失回执保守处理，错误在当前 sheet 可见。不通过全局 CSS 隐藏旧 UI。历史、原生编辑、其他配置页仍保留兼容入口。后续统一 repository、PromptCompiler 和 provider 后再退役 ST。
- release-manifest 与 stage-release 精确纳入 ST 新 helper 的 SHA，允许嵌套 ST 未提交文件按清单装配，避免 tracked loop 二次复制；没有放宽隐私数据排除。整体干净 CI B01 未结案。


### 2026-12-27 · 本机启动与工具可用性复验

- QQ 状态启动读取只允许文件确实不存在（ENOENT）时新建默认状态；已有文件不可读或 JSON 错误需显式失败，不得把已有绑定、历史清空重建。修复权限优先恢复当前账户对原私有目录继承，不授予 Everyone 权限。
- Agent MCP 初始化单飞，首屏失败可在桥接恢复事件及延时再次发现。连接页检查与额度刷新分离；失败后的重新检查入口保持可用。Codex 仅识别订阅 5 小时/7 天时间窗，不以普通每分钟请求计数冒充额度；本机参考值保留参考属性。AGY Gemini/第三方分组独立，缺桶不复制、不置零，跨重置时间需主动刷新。探测失败保留已知值及错误标记。
- 现有 `/api/agent/test` 接受可选 `testModel: "deepseek-flash"`，否则解析当前会话有效绑定。AGY 执行不冒充 Work/DeepSeek；缺凭据和不支持的来源在入队前明确拒绝，选用单独测试模型不修改原绑定。诊断任务为临时角色、独立记录、仅本机结果，不进入真实联系人外发队列；完成后清理自检相关文件/记录。使用真实 QQ 语音发送时需适配器的官方 FFmpeg 插件。
- 「对话配置」在页面内维护连接、参数、格式、世界书、我的设定五项选择轨道，复用原生抽屉内容；LoRA 列表展示本机总量及当前模型兼容数，加载错误保留已知列表并等待重试。语音替代及主台词提取另见 [方案](VOICE_PLAN.md)，不属于现行接口。

### 2026-12-27 · 媒体模型替换与资源调度

1. **绘图预设**。`core/model-registry.mjs` 的 `gpuBudget` 供工作台、Agent 首次执行及分步重试、HTTP 租约共用。工作台服务接受同一 `registry` 做参数解析和显存策略选择。兼容权重可用 `baseEngine` 继承已有工作流、资源与默认预算，并覆盖 `vramAdmissionBytes` 和 `preferredFreeBytes`。新模型家族仍需增加相应图构建逻辑、选择器和兼容测试。聊天两档通过 `media-profiles.js` 对应两份内置模板。
2. **切换与缓存**。以 GiB 计，硬门槛/期望可用量分别为语音 1.5/3，Anima 2B 2/5.5，MossYume 与 Anima 3.8B 2.5/6，Krea 2 两档 2.5/6.25。目标是调度启发值。跨引擎及受管首次绘图有探针时检查，达到最低值后最多给 1.25 秒等待期以接近目标，仍低于最低值按原 8 秒超时处理。同引擎连续任务复用，不对已驻留权重重复要求空闲显存。语音单独扣除 ComfyUI 进程的可复用 Torch 缓存，读取值与整机物理空闲量的口径不同。
3. **释放路径**。系统空闲内存至少 8 GiB 时，切换到语音只请求 `unload_models`，避免 ComfyUI 重置执行缓存。低内存、手动清理、闲置回收仍请求 `free_memory`。HTTP 租约释放也调度 10 分钟闲置清理。外部共享引擎不由本机强制卸载。只有带令牌的受管语音调用可跳过重复清场，独立调用保留旧检查。
4. **语音适配**。`voice/server.py` 负责鉴权、参考音频、串行锁、停止、空闲卸载和 WAV 返回。`voice/gpt_sovits.py` 负责导入、`load(profile, directory)` 与 `synthesize(engine, request, preset, reference, audio_path)`。替换引擎时保持 `stop()` 与音频迭代接口，更新权重清单、依赖、适配模块入口及发布清单。按需启动时并行导入运行库，领到 GPU 后才装载权重。显式提前启动 Python 时不提前导入。响应头四个整数依次表示依赖剩余等待、权重加载、合成和 WAV 编码毫秒数。
5. **验收**。`qq/tests/media-handoff.test.mjs` 覆盖继承、硬门槛和期望值、冷绘图、同引擎复用、缓存归属、共享服务、低内存、HTTP 空闲回收和语音计时。设备调整须固定模型、种子、尺寸、采样器、步数与提示词，再检查 PNG 尺寸、阶段耗时、退出残留。

### 2026-12-27 · QQ 回执和绘图进度

- OneBot 登录查询期间仅在当前连接内暂存最多 100 条消息，核对账号后按序交给接收逻辑。离线、换连接或停止时旧连接不可继续投递。去重键以账号、私聊或群、目标和消息编号组成。缺编号时用消息时间、发言者、原消息段生成摘要，同秒同内容可能合并。编号和时间均缺失时不入队。旧键有对应任务时按会话迁移，其余保留到去重窗口淘汰。
- 发送前记录 `inFlight` 和本次 `deliveryRevision`，落盘后重查是否可发。有效 OneBot 消息编号或人工确认才能推进。现有 `/api/confirm-delivery` 与 `/api/resend` 接收快照中的 `delivery`，段号或尝试版本过期返回 409。兼容不传此字段的旧客户端，旧客户端无法享受版本校验。
- 绘图状态的 `handoffFreeBytes` 只采纳本次 GPU 租约交接时读到的可用字节数，同引擎复用不继承旧样本。`stepMs` 来自同一采样节点相邻步 WebSocket 事件的单调时钟差，首步和跨步不推测。阶段变化清空任务中心与工作台的旧进度。无新增轮询，未调整模型、显存门槛、分辨率或采样参数。

### 2026-12-26 · 运行恢复与本机交付

- 网关先监听，随后异步预热额度。额度探测使用独立 3.5 秒请求信号，账号切换废弃旧响应。复用原数据目录下的 `codex-quota-cache.json`，以账号标识摘要分区保存快照与限流截止时间。旧无归属快照不参与授权判断。只读会话来源最多读取 8 个文件的末尾各 512 KiB，无法核对身份时只展示参考值。
- AGY 的 `cw_interrupted` 支持重建重试入口。需要图片时只持久化 `cw_retry_images` 标记，重试附件在内存中用 WeakMap 关联，重新选图复用聊天图片校验。统一弹层使用原生 dialog 顶层和原有玻璃样式。
- 交付前执行 `node.exe tavern-kit/release-manifest.mjs --write=docs/RELEASE_MANIFEST.json`。执行 `node.exe tavern-kit/stage-release.mjs "项目外全新目录"` 可导出含未跟踪必需模块、正式 EXE 和本机 SillyTavern 跟踪源码的本地恢复目录，逐个核对清单文件摘要。上游五个旧启动脚本不导出。不要向已有安装目录合并。
- 在恢复目录按清单 normalRestore 安装两套依赖，运行 `npm.cmd --prefix tavern-kit run build:st`，将 `SillyTavern/data/default-user/extensions/courtyard-workspace` 创建为指向新目录内 `extensions/courtyard-workspace` 的目录联接，运行 verify。个人账号、聊天、QQ 运行端、语音及绘图权重、私用素材均需单独管理。源码快照不包含这些数据和 node_modules。

> 本文由原《技术架构与维护.md》与《DESIGN.md》压缩合并并更新至 **2026-12-25（6.0.0-beta.4 · 全五轮 R1–R7 / P1–P5 / A1–A5 / U1–U5 / F1–F8）** 最新实态。变更历史请见 [PROJECT_LOG.md](PROJECT_LOG.md)，协作红线见 [AGENTS.md](../AGENTS.md)，当前五轮工程路线图见 [ANTIGRAVITY_ROADMAP.md](ANTIGRAVITY_ROADMAP.md)，发布校验清单见 [RELEASE_MANIFEST.json](RELEASE_MANIFEST.json)。

---

## 一、历史 ST 兼容运行拓扑与端口约定

所有服务仅监听本机 `127.0.0.1`，均支持 `TAVERN_*_PORT` 环境变量覆盖与 `TAVERN_DATA_DIR` / `TAVERN_WEB_DATA_DIR` 数据隔离（统一入口：`tavern-kit/config/endpoints.mjs`、`tavern-kit/config/paths.mjs`）。

```mermaid
flowchart TD
  Desktop["原生桌面宿主 Frost Courtyard.exe (Tauri 2 + Windows 作业对象)"] --> UI["SillyTavern 主站 8000"]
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

### 1. 桌面生命周期、核心契约与进程回收
- **缩略图缓存**　HTTP 与后台共用 `generateThumbnail`。每类缩略图旁的 `.versions/<文件名>` 记录源文件的修改时间、变更时间、大小、文件号，以及输出尺寸、编码配置和缓存文件特征。发布前再次核对源版本和失效代次。图像、记录分两次改名，任一缺失或不匹配时重新生成。清理时统一调用 `invalidateThumbnail`。PNG 和 JPEG 使用精简解码模块，其他格式按需加载完整 Jimp。
- **QQ 状态单链落盘、发送与退出（R1 / P5）**　`tavern-kit/qq/state-store.mjs` 为 `state.json` 维护单一 FIFO 串行写链，严格分离界面 `revision` 与磁盘 `stateVersion/persistedVersion`；停用请求即时以 `pendingPauses` 拦截发送，开启与改绑仅在原子重命名后提交；段间及发送前等待共用协调服务 `lifetime.signal`，所有分段状态变更均 `await persist()`；`stopServices()` 按「中止接收/定时/SSE → 排空全部可改态异步任务 → 剩余 working 标 review → 最终落盘 → 关闭 workspace/journal/子进程」有序收尾，并在 `/api/shutdown` 中立即中止在途 `agy usage --json` 子进程与关闭 keep-alive 连接，回报 `pendingWrites`。
- **原生桌面入口（6.0.0-beta.4）**：根目录 `Frost Courtyard.exe`（`desktop-app/`，Tauri 2 + Rust + WebView2 + Windows Job Object `KILL_ON_JOB_CLOSE` + 命名互斥锁单实例）。
  - **直进完整霜庭主界面与三段式首屏拆分（P2 / P3）**：启动即以极简霜庭加载页承接，Rust 宿主优先拉起 SillyTavern 并在端口连通同一毫秒（`20 ms` 探活）直接将主窗口切换至真实 `http://127.0.0.1:<webPort>/?cw-main=<runId>`（无替代测试壳、无功能缩水、液态玻璃 `blur=20` 完整保留）。前端按三段加载：Stage 1 仅预载与挂载窗口控制、真实聊天与侧栏入口骨架（记录 `__cwBootMarks`）；Stage 2 空闲执行非关键探测与徽章挂载；Stage 3 对 `qq.js`、`workbench.js`（及内部 `drawing-workbench.js`、`library.js`、`presets.js`、`space-cleanup.js`、`model-manager.js`）和记忆编辑器采用单飞懒加载，失败清除 Promise 允许重试。绘图工作台加载/重连与语音抽屉展开均改用被动查询（`?wake=0` / `wake: false`），浏览页面零重服务唤醒，仅在显式检查或实际生成时按需唤醒。
  - **SillyTavern 预构建资产、懒加载路由与前端并轨**：
    - `tavern-kit/build-st-assets.mjs`（`npm --prefix tavern-kit run build:st`）将 `lib.js` / `lib.js.gz` 与 SHA-256 / 输入指纹 / 静态 Git 版本元数据写入 `SillyTavern/dist/prebuilt/{current,previous}/`，运行期零 `git` 进程、零 Webpack 编译；
    - `SillyTavern/src/server-startup.js` 采用按需 `lazyRouter()` 并在 `listen()` 后异步预热 10 个核心轻量路由，同时将 `archiver`、`Jimp`、`simple-git`、`@huggingface/transformers`/`wavefile`、`CharX`/`Byaf` 下沉至对应异步接口按需加载；
    - 前端经 `<link rel="modulepreload">`（仅 Stage 1 核心模块）、`activateExtensions()` 分层并轨激活与 `firstLoadInit()` 独立步骤并行完成挂载。
  - **原生兼容的 JSONL 安全写入（`adapters/tavern-adapter.mjs`）**：对齐 SillyTavern `trySaveChat` 的无末尾换行格式与原子替换，按会话文件路径串行化写入、自动写入 `<webDataDir>/backups/chat_*.jsonl` 备份并校验 `chat_metadata.integrity`；遇到既有粘连或截断坏行立即拒绝写入（HTTP `409 CHAT_CORRUPTED`）且原文件逐字节不改写。
  - **内部鉴权监督端点与全入口单飞按需唤醒（R3）**：Rust `ServiceManager` 暴露仅监听 `127.0.0.1:0` 的 256-bit Bearer 鉴权监督端点（仅注入协调中枢），单飞互斥唤醒默认 `dormant` 的 `comfyui` / `voice`；协调中枢 `ensureEngine()` 同步登记共享 `ensureFlights` 且底层唤醒独立于单个调用方取消信号，失败时所有并发等待者一致收到 HTTP `503`，单方取消仅中止自身等待（`499`）。
  - **并行优雅退出、结构化摘要与托盘控制（P5）**：退出时通过逐次随机 `TAVERN_SHUTDOWN_TOKEN` 并行通知托管服务优雅落盘并退出（ComfyUI 先调 `/free` 释放显存），逐项核验退出码与端口释放后写入 `logs/last-exit.json` 并内嵌至 `boot-metrics-<runId>.json`（有界保留最近 20 份 `boot-metrics-tauri-*.json`），显式区分托盘驻留次数（`trayHideCount`）与完全退出（`exitMode: "full"`），记录 `managed`、`outcome`（含外部复用 `external_preserved`）、`port`（无端口记 `"n/a"`）、`portReleased` 与 `pendingWrites`，不误杀外部复用进程（热启优雅退出中位数 **`57 ms`**、`0` 强杀）。默认关闭按钮缩至系统托盘（托盘内置 QQ 总开关、AGY 与 Codex 双手拉熔断、关闭行为切换、轻量 `/api/tray-status` 同步）。
  - **受控按需 CPU Worker 配额与事务存储（2026-12-19，详见 [MULTICORE_REWORK_REPORT.md](MULTICORE_REWORK_REPORT.md)）**：协调服务素材索引池（`TAVERN_WORKSPACE_INDEX_WORKERS`，生产范围 `0/1/2`，默认 `2`，仅 `>= 2 文件 && >= 1 MiB` 创建，按 512 条流式回传、空闲 15 s 回收）与主 ST 缩略图池（`TAVERN_THUMBNAIL_WORKERS`，生产范围 `0/1/2`，默认 `2`，QQ 执行端固定 `0`，孤立冷单图走快路径，次级 15 s / 主线程 90 s 分级回收，队列上限 `2×workers` + `128 MiB` 解码预算）；仅隔离基准 `TAVERN_BENCHMARK_ALLOW_4=1` 且另一池关闭时允许单池 `4` 线程；`WorkspaceStore` 全部写入经单一串行 `commit()` 事务原子落盘。
- **核心解耦层（`tavern-kit/core/` 与 `tavern-kit/adapters/`）**：
  - `core/contracts.mjs`：版本化 `CONTRACT_API_MAJOR = 1`、统一错误码、服务端 `Scope` 校验与支持主版本拒切/健康预检/原子回滚的热切换 `AdapterRegistry`；
  - `core/event-bus.mjs`：单一权威 `BRIDGE_SSE_TOPICS`（与前端 `bridge-client.js` 一一对齐，含 `codex-quota` 与 `model-download`）、不可变 JSON 快照重放、512 KiB 内存上限与失步/重启 `event: resync` 全量恢复；
  - `core/model-registry.mjs`：5 大绘图家族 6 档与共享资产单一权威注册表（支持反向引用删除保护与热注册回滚）；
  - `core/resource-manager.mjs`：集中托管 `TaskHub` 单一 GPU FIFO 租约（`leaseGeneration` 代次防旧任务释放新锁）、超时自动进入 `reconciling` 直至真实引擎空闲核验后放行、ComfyUI/Voice 互斥卸载（R6：ComfyUI 卸载后单口径轮询 `/system_stats` CUDA `vram_free` 至满足空余显存或超时返 `409 RESOURCE_BUSY` 阻断下游，`voice/server.py` `/unload` 锁内同步释放）与外部共享保护；已接入绘图、Agent、任务与模型全部生产路径；
  - `core/conversation.mjs` 与 `adapters/tavern-adapter.mjs`：频道无关对话管线（A2：按 `[channel, accountId, conversationId, roleId, requestId]` 完整可信边界去重、显式传递模型/思考档位/历史/图片/工具权限与 `signal`、支持 `supportsImages === false` 预检与流中止严格校验）与无浏览器 DOM 依赖的酒馆磁盘数据适配器，已接入 `pumpAgyQueue()` 生产路径且 `agy-qq` 适配器零全局 `state.jobs` 反查。`core/*` 严禁反向导入 `qq/`、`SillyTavern` 或具体引擎。
- **协调器子模块拆分（A1）与任务分步重试/诊断/会话策略（U2 / U3 / U4 / U5）**：
  - `tavern-kit/qq/server.mjs` 保留为统一组装入口（导出 `startQQServer`），将状态单链持久化（`qq/state-store.mjs`）、单飞重服务唤醒（`qq/engine-ensure.mjs`）、ComfyUI/Voice 显存与空闲探针（`qq/resource-probes.mjs`）、QQ 派发/继承配置/上下文切片（`qq/dispatch.mjs`）及可选会话策略与本机自然日预算（`qq/policy.mjs`）拆分为独立内聚模块；
  - `tavern-kit/tasks/{hub,service}.mjs` 支持结构化分步记录（`steps[]` / `artifacts[]` / `model` / `waitReason` / 仅真实引擎上报的 `progress`）、确认送达幂等保护（`recordStepDelivery`）、迟到旧取消防覆盖（单调 `attempt`）与分步重试接口 `POST /api/tasks/retry-step`（复调 `agent.executeSingleStep` 仅重跑失败步骤并复核最新权限）；
  - `tavern-kit/agent/read-only-diagnostics.mjs` 提供按症状执行的只读故障诊断 `POST /api/diagnostics/check`（前端复用 `diagnostics-ui.js` 挂载于任务、QQ 队列、语音与绘图页），严格不查询付费模型、不发送 QQ、不唤醒重引擎，并对令牌/密钥与个人绝对路径脱敏；
  - `tavern-kit/workspace/models.mjs` 与 `extensions/courtyard-workspace/model-manager.js` 在既有「任务与运行 → 模型与模块」被动整合对话模型来源（AGY / Codex / DeepSeek）、5 组绘图档位（含档位 ID、能力与共享依赖）、多音色槽位、联网搜索与 QQ 协议端，打开不唤醒重引擎。
- **第五轮独立产品能力（F1–F8）**：
  - **F1 统一记忆中心**：`tavern-kit/workspace/{store,service}.mjs` 扩展 `character` 范围、每条事实 `locked` 锁保护（自动写入 `writeMode: 'auto'` 不可覆写锁定条目）、发言者元数据与按范围 15 份快照恢复（恢复写为新版本，不碰其他范围），`memory.js` 在原记忆抽屉内集成范围切换与独立只读摘要视图；QQ 召回严格禁止读取主人全局记忆；
  - **F2 绘图对照实验**：`tavern-kit/drawing/comparison.mjs` + `extensions/courtyard-workspace/drawing-comparison.js` 复用单 GPU FIFO 与 `workflow.mjs`，2–4 方案复制同一基础配方与共享数字种子、显式标注蒸馏档不适用参数、支持停止剩余/单格重试/同步缩放平移/参数写回与显式确认入库；
  - **F3 角色级配置 & F4 素材库分类**：`tavern-kit/workspace/character-presets.mjs` 实现 `本次指定 > 当前会话 > 角色预设 > 应用默认` 优先级（QQ 权限/配额/允许档位始终最高），`presets.js` 仅存稳定 ID；`/api/library` 与 `library.js` 支持角色/模型/类型/渠道/日期/手动标签组合筛选及 `POST /api/library/tags` 事务持久化；
  - **F5 聊天分支 & F6 快捷命令面板**：`tavern-adapter.mjs` `createChatBranch()` + `POST /api/chat/branch` + `chat-branch.js` 在不改动父 JSONL 且剔除未来摘要的前提下生成独立分支；`command-palette.js` + `command-filter.js` 提供 `Ctrl+K` 中文搜索命令面板（严格跳过中文 IME 组合并恢复焦点）；
  - **F7 本地资料问答 & F8 语音输入/立绘轻动效**：`tavern-kit/workspace/local-docs.mjs` + `local-docs.js` 仅索引用户主动选取的 `.txt/.md`，复用 BM25 按集合与角色隔离（默认禁 QQ）并在发送前明示引用范围；`speech-input.js` 提供可插拔按住说话转文字编辑与可选连续语音对话（支持打断播报、回声抑制、失焦自动停麦），`portrait-motion.js` 提供默认关闭的可选立绘轻动效（减动效与隐藏自动静止）。
- **注册表驱动的权重替换边界（A3 / A5）**：`drawing/workflow.mjs` 的 `drawingParameters(value, { registry })` 支持按隔离 `ModelRegistry` 解析声明权重与默认参数而不污染生产 `DRAWING_ENGINES`，配套 `architecture-6.0.test.mjs` 提供纯内存假对话模型与仅换权重工作流变体两项可替换性回归演练。
- 桌面图标修复脚本：`Repair-TavernIcon.ps1`（将 `tavern-neko.ico` 按内容哈希复制到 `%LOCALAPPDATA%\FrostCourtyard\Icons` 并刷新快捷方式）。

### 2. 对话、AGY 与 MCP 工具层
- **多通道模型**：ChatGPT Work（9090）、DeepSeek API（原生 Chat Completion，保留工具推理与思考强度）、**Antigravity（`tavern-kit/agy/*`，官方 `agy acp` 通道 + 5h/周双额度熔断 + 桌面/酒馆共享 `tavern-memory` MCP）**。
- **连接检查、统一上下文压缩与额度一致性（R2 / R4 / R5）**。原生渠道复用 SillyTavern 的连接处理器（`connections.js` 兼容 Promise 与事件双路径并静默初始化 ChatGPT Work 模型目录及已配 DeepSeek 状态）；冷启动探活等待协调器就绪，不误报启动红错。AGY 手动检查通过 `POST /api/agy/select` 直接验证选择，返回可选的 `models` 供目录同步；AGY 上下文与无工具压缩通过 `GET /api/agy/context` 与 `POST /api/agy/compact`（原子写入 `agy-summaries/*.json`，诚实标注 `full / recent / session / none` 覆盖度，QQ 群默认 `64K`）统一服务网页聊天与 QQ 会话，QQ 派发由 `resolveQueueDispatch()` 在出队时取最新绑定并收窄搜索权限。协调服务启动 `1.2s` 后非阻塞预热 AGY（受 `lifetime.signal` 控制，退出即中止）与 Codex 额度；Codex 额度经 `commitCodexSnapshot()` 与单调序号 `codexQuotaSeq` 防乱序覆盖，刷新失败时 HTTP 与 SSE 重连快照一致置 `stale: true`、当前活值 `null` 并保留 `lastSuccess`，`codex-panel.js` 显式展示过期状态。
- **光学材质、标志与非阻塞着色器编译（P4）**。`provider-emblem.js` 维护四厂商共用的离屏 WebGL2 上下文，按物理像素渲染，使用 4 点旋转网格抗锯齿、独立矢量蒙版与 `KHR_parallel_shader_compile` 非阻塞后台编译（编译期间先呈静态 2D 降级不阻塞主线程）。几何框改为事件驱动缓存并先集中读后批量写，离开视口或隐藏的徽章自动跳过绘制并在恢复时限幅步长对齐共用时钟。`vendor/liquid-glass.js` 同步提供 `getGlassEngineAsync()` 异步着色器编译，`liquid-controls.js` 动态观测懒加载面板容器。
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
- **厂商切换与液态金属动态徽章**。`connections.js` 读取网页主连接的已提交值，由 `model-catalog.js` 判定厂商。`provider-theme.js` 对同厂商去重，对连续切换只保留最后的目标。支持 View Transitions 时，新旧快照使用 690 ms 的互补渐变遮罩，立绘、背景和文字一起切换。首次显示、后台文档、强制色与减少动画直接应用。缺少页面过渡能力时切换配色并使用轻量立绘动画。主题由当前主模型推导，不增加独立主题存储。
- **光学材质与标志**。`provider-emblem.js` 维护四厂商共用的离屏 WebGL2 上下文，按物理像素渲染，使用 4 点旋转网格抗锯齿和独立矢量蒙版。顶栏 `30px`、模型菜单 `48px`、本地和 QQ 最新回复 `28px`、QQ 头部 `30px` 共用时钟。未开启的菜单不绘制。没有 WebGL2 或资源加载失败时显示静态 Canvas2D 标志。
- **光学查找表**。`emblem-optics.webp` 上方按每行 16 个单元排列 720 份极坐标光场，每份 160×48。下方为 240 份 40×40 色谱，按每行 64 个单元排列。玻璃循环 24 秒，色谱循环 8 秒，着色器按时间插值。整张纹理 2560×2320，RGBA8 约 22.7 MiB，仅上传一次供全部图标使用。离线重建命令为 `node tavern-kit/build-emblem-optics.mjs "<本地参考片路径>"`，仅针对本次参考片的取景与帧率，日常启动及 UI 构建均无需源片。
- **鼠标联动**。`emblem-motion.js` 只计算每颗徽章的偏移和角速度。绘制时合并指针位移，在距中心 110～154 CSS 像素内按距离衰减，水平和垂直位移驱动光带偏转、变形与反光时间偏移，切向划动带动边缘滑行。鼠标停止后以阻尼弹簧回落，矢量轮廓保持正立。空闲绘制目标为 60 Hz，跟手和生成时为 120 Hz，生成中平滑加速到 2.15 倍。隐藏、减动效、强制色和 `no-blur` 模式停止连续绘制。
- **最新回复焦点卡片与排版精修**。本地聊天（`app.js`）与 QQ 代理（`qq.js`）共享 `.cw-reply-meta-bar` 语义底栏，仅在最新一条角色回复上呈现液态玻璃焦点抬升、实时对应模型液态球、官方公司图标及等宽数字指标（字数、耗时、分段/送达状态或轮次）；历史消息保持轻量留白。`fonts.css` 与 `desktop.css`/`qq.css` 启用字偶距、连字、`tabular-nums` 与中文阅读行高/段距及引语 `<q>`、叙述 `<em>` 层次区分。
- **液态控件**。桌面工作区在空闲时从 `motion.js` 加载 `liquid-controls.js`，QQ 后台工作页不加载这条路径。高频操作按钮、模型检查、当前页和分段选中项共用一个 WebGL2 渲染器。启用前及降级时由 `liquid-controls.css` 显示真实控件。每个画布均忽略点击并从无障碍树中隐藏。主导航使用深色镜面，二级导航和分段选中项使用浅色镜面。`motion.js` 移动主导航和设置指示器后发出 `cw:pill-mounted`，位移动画结束后发出 `cw:pill-settled`。`liquid-controls.js` 通过零重排 `isHostHidden()` 过滤隐藏 `#sheld`、`[inert]`、收起 `<details>`、关闭 `[popover]` 及隐藏抽屉，离屏/离页控件即时清除 `data-liquid` 并移出 `COHESION` 融合池防跨页串扰，并对动态重挂载的分段节点在 `IntersectionObserver` 回调内做视口二次核验。每组分段只移动一个 `.cw-segment-lens`，拖动时隐藏静态层，仅将该组文字送入临时折射画布，停止后移除临时画布。指示器不参与相邻按钮融合。列表枚举只选 `button`，不可将画布计入模型或联系人筛选项。界面只读 `aria-pressed`、`aria-expanded`、`aria-busy` 等状态，松手通过现有控件提交一次选择。普通点击、键盘及拖动共享原有保存逻辑。
- **上游与升级**。本地 `vendor/liquid-glass.js` 来自 [bilalgursen/liquid-glass 的 engine.ts](https://github.com/bilalgursen/liquid-glass/blob/main/src/components/liquid-glass/engine.ts)，Git blob `c2ce33a4d0cd8c2f3ffbc2048888c16dba810118`，通过 Node 的 `stripTypeScriptTypes` 移除类型，保留同目录 `LICENSE-LIQUID-GLASS.txt`。升级时先核对来源、许可和 `GlassView` 接口，业务适配留在 `liquid-controls.js`。无需安装 React 或访问远程 CDN。验证渲染开关、拖出取消、重复切换、连接重试与页面重建。WebGL2 不可用、快速界面或减少动效下保留静态控件。开关、原生菜单、对话框和通知使用 DOM 与 CSS 动效。
- **选择控件**。`choices.css` 共用原生单选、Select2 和折叠栏样式。保留原来的值、事件和多选行为。浏览器缺少 `base-select` 时沿用系统下拉。原生列表展开时，`layers.js` 阻止 Esc 的 keydown 继续传至上游抽屉，保留浏览器收起列表的默认行为。Select2 继续接收按键。旧主题与色盘容器移出设置搜索并设为隐藏和不可交互，保留上游初始化挂点。
- **滑块和表单**。`motion.js` 中的 `bindRanges` 读取原有滑块的 min、max 和当前值，通过 `--cw-fraction` 更新轨道。输入框和预设沿用 SillyTavern 的事件，控件不二次写回。滑块、下拉、开关、折叠栏与次要操作复用 `liquid-controls.css` 的底槽、亮边和镜面变量，不为每个表单字段创建画布。Windows 强制颜色模式使用系统外观。
- **字体与字级**：纯本机字体（中文 `小米兰亭 Pro`，英文/数字 `Segoe UI Variable Text`），不引入远程字体。四级字号 `22 / 18 / 16 / 14 px`（尊重阅读字号缩放）。
- **布局与短窗口约束**：左栏整页导航（216 px 窄屏收图标列）、中区主工作区、右栏统一工具容器（配图/语音/记忆只替换内容不重建播放器，`<1100 px` 覆盖阅读区让出输入区）；绘图工作台右栏按容器高度分配三行，保证 `1024×600` 至 `1366×768` 视口下「确认生成」等主按钮完整可见（44 px 点击目标）。
- **动效与无障碍**。导航选中块使用 340 ms 位移动画，浮层从触发端展开。模型菜单向下展开，剧情工具向上展开，表单使用遮挡底字的实色衬底。普通按钮、通知、开关和弹层分别由 `motion.css`、`motion.js`、`layers.js` 等维护。流式消息每帧至多绘制一次，保留手动上滚阅读位。Esc 逐层关闭并归还焦点。系统与酒馆的「减少动态效果」可以停用玻璃弹性动画。
- **立绘和左栏**。主模型使用 `body[data-cw-provider]` 选择 `portraits/*.webp`，所有装饰位读 `--cw-portrait`。新增厂商时同步修改映射、样式、`provider-emblem.js` 和 `model-catalog.test.mjs`。不替换角色文件。左栏显式从顶部排布，标题与菜单共用滚动区，禁止继承原始横排工具栏的居中对齐；`<details class="cw-nav-config">` 折叠仅关闭其自身归属的打开抽屉，切入子项时自动展开父级折叠栏防止白屏陷阱，侧栏紧凑高度阈值保持在 `max-height: 740px` 以避免默认 `1360×860` 桌面窗口展开二级菜单时跳动。窗口三键 `.cw-tauri-controls` 标记 `data-drawer-keep-open` 防止点击触发抽屉误关。回归时须展开二级菜单并带最近会话测试。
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
| 一键全量回归（CSS 构建 + 规范源语法/资产/导入/联接 + PS AST + 兼容 + 单测） | `npm --prefix tavern-kit run verify` |
| 生成脱敏发布与回退校验清单（`docs/RELEASE_MANIFEST.json`） | `node tavern-kit/release-manifest.mjs --write=docs/RELEASE_MANIFEST.json` |
| 运行环境与在线服务体检（Node / 便携语音 / AGY 额度 / MCP / 端口） | `npm --prefix tavern-kit run doctor` |
| 仅重建前端样式包 `bundle.css` | `npm --prefix tavern-kit run build:ui` |
| 预构建 SillyTavern 前端包与双槽校验清单 | `npm --prefix tavern-kit run build:st` |
| 仅跑单元测试 | `npm --prefix tavern-kit test` |
| 大陆零代理直连下载/校验模型权重（示例：Krea 2 双档） | `pwsh -NoProfile -ExecutionPolicy Bypass -File .\tavern-kit\drawing\install-models.ps1 -Asset krea2All` |
| 桌面宿主 Rust 单元测试 / Release EXE 重建 | `cargo.exe test --offline --locked --manifest-path desktop-app/src-tauri/Cargo.toml` / `cargo.exe build --release --offline --locked --manifest-path desktop-app/src-tauri/Cargo.toml` |
| 创建/修复桌面快捷方式图标 | `pwsh -NoProfile -File .\Repair-TavernIcon.ps1` |
| 只读校验 OneBot 接口形状 | `npm --prefix tavern-kit run check:onebot` |
| Agent 意图与工具链路检查 | `npm --prefix tavern-kit run check:agent -- --intent` |
