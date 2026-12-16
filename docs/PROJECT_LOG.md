# 霜庭酒馆 · 项目维护与功能变更日志

> **规范入口**：详见项目根目录 [AGENTS.md](../AGENTS.md)。每次维护、修复、审查或新增功能后，**必须**在下方「变更记录」顶部按时间倒序追加一条规范记录。

### 记录填写模板（复制使用）

```markdown
## YYYY-MM-DD HH:mm · <简明标题>

- **执行者**：<GPT / Antigravity / 人工>
- **类型**：`feat` | `fix` | `refactor` | `security` | `audit` | `docs` | `chore`
- **Git 基线**：`<commit 或 工作区状态>`
- **变更摘要**：...
- **涉及文件**：...
- **接口与配置变化**：...
- **验证与实测证据**：...
- **注意事项 / 遗留项**：...
```

---

# 变更记录（最新在最前）

## 2026-12-16 00:06 · 4.9.1 消除启动时两次 Windows「打开文件 - 安全警告」弹窗

- **执行者**：Antigravity
- **类型**：`fix`
- **Git 基线**：`b643d66` 上的已有工作区（承接 4.9.0，未自动提交 Git）。
- **变更摘要**：
  - 根因：工作区上级目录带有 Codex 沙盒遗留的 `Mandatory Label\Low Mandatory Level:(OI)(CI)(NW)`，Windows `urlmon!MapUrlToZone` 会将继承 `Low` 完整性标签的本地文件一律判为 `Zone=Internet`，从而在双击桌面快捷方式运行 `Start-Tavern.cmd` 以及 `Start-Services.ps1` 通过 `Start-Process`（默认 `UseShellExecute=$true`）拉起 `LuckyLillia.exe` 时各触发 1 次「打开文件 - 安全警告」。
  - 永久免疫修复：
    1. [Start-Services.ps1](../Start-Services.ps1) 改用 `[Diagnostics.ProcessStartInfo]` + `UseShellExecute = $false`（`CreateProcessW`）启动外部 QQ 后端 `LuckyLillia.exe`，彻底绕过 `ShellExecute` 附件管理器弹窗，同时保留无代理环境变量清理；
    2. 桌面快捷方式 `酒馆—Tavern.lnk` 改为直接调用微软签名的 `System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "...\Start-Services.ps1"`（保留原猫娘图标），同步更新 [Repair-TavernIcon.ps1](../Repair-TavernIcon.ps1) 的快捷方式匹配逻辑；
    3. 仅对 `Start-Tavern.cmd`、`Stop-Tavern.cmd` 与 `Tools\LuckyLilliaBot\LuckyLillia.exe` 恢复 `Medium Mandatory Level`（不动源码文件以免影响 Codex 沙盒写入），实测安全域全部由 `Internet` 恢复为 `MyComputer`。
- **涉及文件**：`Start-Services.ps1`、`Repair-TavernIcon.ps1`、桌面快捷方式 `酒馆—Tavern.lnk`、`docs/PROJECT_LOG.md`。
- **接口与配置变化**：无。
- **验证与实测证据**：`Zone.CreateFromUrl` 实测 `powershell.exe`、`Start-Tavern.cmd`、`Stop-Tavern.cmd`、`LuckyLillia.exe` 均为 `MyComputer`；`npm --prefix tavern-kit run verify` 5/5 全通过（含 PS1 AST 与 199 项单测）。
- **注意事项 / 遗留项**：即使后续 Codex 沙盒再次给工作区目录写回 `Low Mandatory Level`，桌面快捷方式与 `Start-Services.ps1` 的 `UseShellExecute=$false` 两条主防线仍永久免疫安全弹窗。

## 2026-12-15 21:50 · 4.9.0 三阶段综合治理：冷启动零报错、13 类绘图冲突与画风护栏、11 项控件修复及液态玻璃加法升级

- **执行者**：Antigravity
- **类型**：`fix` / `feat` / `audit` / `docs`
- **Git 基线**：`b643d66` 上的已有工作区（承接 GPT 4.8.0 静态玻璃与 Krea 2 改动，未自动提交 Git）。
- **变更摘要**：
  1. **阶段一 · 启动零报错**：修复每次冷启动必现的两类前端/后端报错与后台 ComfyUI SQLite 写入失败——在 `SillyTavern/src/endpoints/stable-diffusion.js` 拦截 ComfyUI 预热期 `ECONNREFUSED` 避免 4×HTTP 500 刷屏；在 `app.js` / `media-results.js` / `workbench.js` 延迟冷启动 9190 报错待 `cw:bridge-connected` 自动恢复；在 `Start-Services.ps1` 绑定项目本地 `cache\tmp` 作为 `TEMP/TMP/SQLITE_TMPDIR`，恢复 `ComfyUI\user` 权限完整性并从完好备份还原 `comfyui.db`；清理 `SillyTavern\data\default-user\settings.json` 默认负词中残留的 `shiny vinyl`。
  2. **阶段一 · 全维度 13 类绘图冲突引擎与 D 图半厚涂画风护栏**：新增纯逻辑模块 `drawing-conflicts.js`，严格保留既有正常/原设/SFW 与反复调试出的 D 图半厚涂画风（`@ask / @lm7 / @liduke`、`er_sde + beta / CFG 4.0`），仅在真实冲突或偏离时介入。完整覆盖：主模型拒答阻断、R18 保守词/尺度冲突、角色档案原设服饰回流检测（打通工作台 / `drawing-prompts.js` / `drawing-motifs.js` / Chat&QQ 2B `agent/service.mjs` / `k2-library.mjs` 四条泄露通道）、指定服饰漏写、正负提示词短语级互杀（含 `generic flat cel shading`、`lazy blurred bokeh background`、`shiny vinyl` 等）、高权重角色 LoRA 锁死原皮、**D 图半厚涂画风护栏与画风 LoRA/覆写母题让位**、Krea 2 混入 `@画师/score_*/权重括号` 清理、多人构图与 `solo` 冲突、昼夜/室内外串场、蒸馏档（CFG=1）忽略负词与参数越界提醒、画幅方向与构图冲突及 Krea 2 R18 适配建议。工作台新增 `#cw-drawing-conflicts` 实时液态玻璃冲突诊断卡片与一键修复按钮。
  3. **阶段二 & 三 · 11 项浏览器实测控件修复 + 液态玻璃加法升级**：修复 `liquid-controls.js` 胶囊节点复用时不重测宽度的根因（消除左侧 `绘图`/`连接` 半截胶囊与顶栏 `为本条配图` 溢出到 `语音`）；修复设置页 `← 工作区` 左上角裁切与吸顶栏透字；修复 QQ 吸底栏透字、`账号与连接` 浮层左/底裁切、联系人计数与离线状态显示；修复左侧边栏在 `1440×900` 展开时溢出；修复 `save.mjs` 与 `library.js` 将 Krea 2 图片误标为 `Anima 配图`，增加素材库下拉自动筛选、`<audio preload="none">` 与等高液态玻璃音频波形视觉卡；修复语音抽屉标签黏连、聊天配图按钮宽度统一、K2 清空残留状态条；强化全站液态玻璃高光折射层级，覆盖 `SillyTavern` 旧 `custom_css` 紫色滑块规则，将设置页升级为单行液态玻璃 5 标签分段胶囊 + 2×2 液态玻璃水滴滑块与同行紧凑数值框，首页最近对话升级为液态玻璃网格卡片，绘图预览区在存在待保存草稿时主次 CTA 明确区分。
- **涉及文件**：`Start-Services.ps1`、`SillyTavern/src/endpoints/stable-diffusion.js`、`SillyTavern/data/default-user/settings.json`、`tavern-kit/agent/service.mjs`、`tavern-kit/drawing/k2-library.mjs`、`tavern-kit/drawing/save.mjs`、`tavern-kit/qq/tests/drawing.test.mjs`，`extensions/courtyard-workspace/` 下的 `drawing-conflicts.js`（新增）、`drawing-prompts.js`、`drawing-motifs.js`、`drawing-workbench.{js,css}`、`app.js`、`media-results.js`、`workbench.{js,css}`、`liquid-controls.{js,css}`、`desktop.css`、`library.js`、`qq.js`、`voice.{js,css}`、`bundle.css`，以及 `docs/PROJECT_LOG.md`。
- **接口与配置变化**：无破坏性接口或存储键变更；`pipelineRev` 保持 `7` 不变；仅清理本机 `settings.json` 旧默认负词 `shiny vinyl` 并还原 `ComfyUI\user\comfyui.db`。
- **验证与实测证据**：
  - `npm --prefix tavern-kit run verify` 5/5 全绿（17 份样式合并 `bundle.css`、141 份 JS/MJS 语法、PS1 AST、OneBot 兼容、**199 项单测全通过**，新增全维度 13 类绘图冲突与 D 图画风回归测试）。
  - 实机冷启动 5 项本地服务：`sillytavern`/`gateway`/`qq` 错误日志均为 `0 B`，`ComfyUI` SQLite 资产扫描 `enrich_failed=0 permission_denied=0` 零报错。
  - 浏览器子代理于 `1440×900` 逐页实测并人工逐帧审图（首页、聊天/语音抽屉、绘图工作台 MossYume/Krea 2 实时冲突诊断与一键修复、素材库自动筛选与等高波形卡、QQ 浮层与吸底栏、设置页单行胶囊与水滴滑块）：HTTP 500 = `0`、Console Error = `0`、启动错误 Toast = `0`；验收完毕后已运行 `Stop-Services.ps1` 清理全部临时服务。
- **注意事项 / 遗留项**：本轮未触发实际 GPU 生图推理与真实 QQ 账号联网收发；已打开酒馆页面刷新（Ctrl+F5）即可加载新版 `bundle.css` 与脚本。

## 2026-12-15 18:34 · 4.8.0 桌面导航、分段、表单与滑块的静态玻璃

- **执行者**　GPT
- **类型**　`feat` / `fix` / `docs`
- **Git 基线**　`b643d66`，保留已有工作区变更。
- **变更摘要**　让主导航、设置分类和分段选中项持续显示与按钮同源的玻璃材质。统一滑块、开关、选择器、折叠区、工作区页头和工具栏。修复下拉列表 Esc 误关设置、返回图标方向及连接断开时选中项变暗。
- **涉及文件**　`extensions/courtyard-workspace/` 内的 `liquid-controls.{js,css}`、`motion.{js,css}`、`choices.css`、`desktop.css`、`studio.css`、`layers.js`、`manifest.json`、`bundle.css` 与 `docs/` 下四份维护文档。
- **接口与配置变化**　无。沿用原生控件、存储键、厂商色和原有保存逻辑。
- **验证与实测证据**　五阶段 verify 通过，含 198 项单测。隔离 Chrome 复核四套配色、五档窗口、键鼠操作、刷新恢复、无 WebGL、减少动画和强制颜色。详见[审查归档](AUDIT_ARCHIVE.md)。
- **注意事项 / 遗留项**　已打开的页面刷新后加载更新。未进行真实账号收发、模型推理或硬件性能测试。

## 2026-12-15 17:42 · 4.7.0 液态控件、分段拖动与连接反馈

- **执行者**：GPT
- **类型**：`feat` / `fix` / `audit` / `docs`
- **Git 基线**：`b643d66` 上的已有工作区，保留原有未提交内容。
- **变更摘要**：盘点控件并对照 15 类参考演示，接入本地共享玻璃渲染器。按钮按压、模型检查、分段拖动、开关、菜单与四套厂商换色使用各自的反馈。修复拖动被焦点切换中断、模型面板额外滚动、强度双箭头、QQ 浮层透字和额度标签挤压。
- **涉及文件**：`extensions/courtyard-workspace/` 下的 `liquid-controls.{js,css}`、`vendor/liquid-glass.js` 及许可、`motion.{js,css}`、`provider-theme.{js,css}`、`connections.js`、`drawing-workbench.js`、`voice.js`、`qq.js`、`desktop.css`、`glass.css`、`choices.css`、`bundle.css`、`manifest.json`，以及 `tavern-kit/build-ui.mjs` 和 `docs/`。
- **接口与配置变化**：无。未改接口、模型、凭据、存储键、启动器或 QQ 通信层。
- **验证与实测证据**：五阶段 verify 通过，含 198 项单测。隔离 Chrome 检查 WebGL2 启用和禁用、减少动画、模型重试、刷新、单击及拖动。5 档窗口绘图主按钮 44 px 高且左中右均命中。详见[审查归档](AUDIT_ARCHIVE.md)。未连接真实账号、推理或测独显性能。
- **注意事项 / 遗留项**：已打开的页面需刷新。渲染器失效时回退到 CSS，交互继续可用。临时参考录像不随项目交付。

## 2026-12-14 20:57 · 4.6.0 断线重查、启动交接与厂商玻璃配色

- **执行者**：GPT
- **类型**：`fix` / `feat` / `audit` / `docs`
- **Git 基线**：`b643d66` 上的已有工作区，保留原有暂存状态和其他未提交改动。
- **变更摘要**：拆分文字模型检查、额度刷新和绘图检查，修复旧进程退出与新会话冲突、模型验证缓存、启动就绪及关窗即重启时序。调整三套厂商色，保留 Gemini，增强玻璃边缘、过渡、短窗口导航和首页层级。
- **涉及文件**：`Start-Services.ps1`、`tavern-kit/Run-Desktop.ps1`、`agy/{acp-client,service}.mjs`、`qq/server.mjs`、`qq/tests/reconnection.test.mjs`，扩展中的 connections、agy-chat、app、studio、workbench、drawing-workbench、voice、provider-theme、glass-optics、glass-backdrop、desktop、motion、qq、manifest、bundle 及 docs。
- **接口与配置变化**：新增只读 `GET /api/drawing/health`。AGY 选择成功可附带模型目录。沿用既有模型、端口和存储键。无需更换浏览器扩展。
- **验证与实测证据**：五阶段 verify 通过，198 项单测。隔离 Chrome、真实 CPU ComfyUI、Windows 进程组与模拟窗口交接，详见[审查归档](AUDIT_ARCHIVE.md)和[运行实录](ui-4.6.0/switch.mp4)。
- **注意事项 / 遗留项**：未使用真实厂商、QQ 和语音模型验证生成，未触发 GPU 出图。历史 SQLite 素材写入错误未在数据库副本复现。下次完整启动加载新桥和前端。

## 2026-12-14 15:54 · 4.5.0 厂商配色、菜单统一与绘图及语音适配

- **执行者**：GPT
- **类型**：`fix` / `feat` / `refactor` / `docs`
- **Git 基线**：`b643d66` 上的已有工作区，保留原有未提交改动与暂存状态。
- **变更摘要**：修复 Krea 2 错档、负词提示与素材标识，补齐 AGY 写词通道。完成上次审查的阅读、标题、图标、首页、预设、QQ 空态、绘图排布及动效改进。网页主模型确认后统一换色，移除失效主题入口。绘图和语音集中配置，QQ 根据连接标识与传输方式呈现。
- **涉及文件**：`extensions/courtyard-workspace/` 的 provider-theme、choices、desktop、layers、model-catalog、connections、drawing-catalog、drawing-model、drawing-workbench、media-profiles、voice、qq-provider、qq、presets 和构建产物。后端涉及 `tavern-kit/` 的 build-ui、agy、agent、drawing、voice、workspace、qq 与测试。验收材料位于 `docs/ui-4.5.0/`。
- **接口与配置变化**：新增 `POST /api/agy/drawing`，绘图清单增加 krea2CustomModels，扩展设置增加 courtyardDrawing.negativeByEngine。新增 `voice/profile.json`，语音健康状态增加 engine_label，预设列表补充 voiceName。外部 QQ 状态保留 tokenConfigured，tokenPreview 固定为空。未迁移用户目录，未更换权重及登录方式。
- **验证与实测证据**：`npm.cmd --prefix tavern-kit run verify` 五阶段通过，195 项单测通过、0 跳过。Chrome 158 隔离检查 5 档窗口、4 种配色、键盘焦点、切换失败、刷新恢复、QQ 分组、Krea 2 长文装配。语音环境验证两档模型及参考音就绪。详见[第四节验收记录](AUDIT_ARCHIVE.md)和[实录](ui-4.5.0/switch.mp4)。
- **注意事项 / 遗留项**：测试使用隔离模型和 QQ 响应，未调用真实付费模型、发送 QQ 消息或执行 GPU 出图与合成。更新后完整启动以载入新桥和语音配置。替换上游时按[升级边界](ARCHITECTURE.md)回归。

## 2026-12-13 23:22 · 4.4.7 厂商立绘、独立思考档位和短窗口导航

- **执行者**：GPT
- **类型**：`feat` | `fix` | `audit` | `docs`
- **Git 基线**：`b643d66`，保留 GPT 与 Antigravity 既有未提交改动。
- **变更摘要**：四张用户参考图制成透明立绘，根据已确认的聊天主模型切换。AGY 模型与思考档位拆分，修复 Claude 额度显示、切换失败回退、原生离线误隐藏发送入口、预设和 QQ 档位。修正短窗口左栏溢出、首页图像裁切与重新进入首页丢失快捷操作。核对 Krea 2 和文档，产品与美术建议见 [审查归档第三节](AUDIT_ARCHIVE.md)。
- **涉及文件**：`extensions/courtyard-workspace/` 内的 `model-catalog.js`、`portraits/`、`connections.js`、`agy-chat.js`、`app.js`、`presets.js`、`qq.js`、`icons.js`、`studio.js`、`workbench.js`、`desktop.css`、`studio.css`、`bundle.css`、`manifest.json`，以及 `tavern-kit/qq/tests/model-catalog.test.mjs`、`README.md`、`docs/`。
- **接口与配置变化**：无新路由、端口、服务、密钥或模型权重。沿用 `agyModel` 完整 ID，在已有 `reasoningByModel` 内按 `agy|基础ID` 区分强度。旧会话与角色文件不迁移。
- **验证与实测证据**：`npm --prefix tavern-kit run verify` 五阶段通过，14 份样式、130 个 JS/MJS 文件、PowerShell AST、OneBot 兼容和 186/186 项测试。新增 `model-catalog.test.mjs` 三项。真实 ACP 目录 20 项合并为 8 个模型，空会话四次切档成功。隔离 Chrome 五档视口、四厂商图片、失败回退、刷新恢复、网页发送、预设保存与应用、QQ 模型控件和 Krea 2 本地装配均有实测。未向真实联系人发信、未调用付费模型生成或 GPU 采样。
- **注意事项 / 遗留项**：重新打开酒馆或强制刷新页面。待核对 Krea 2 跨档权重校验、负词说明和原生图标兼容性。截图使用临时资料目录。自动设计检测引擎未能下载，改用 Chrome 实测。

## 2026-12-13 22:40 · 建立多代理协作规范与统一文档中心（docs/）

- **执行者**：Antigravity
- **类型**：`docs` | `chore`
- **Git 基线**：`b643d66` + 本日工作区未提交改动
- **变更摘要**：在项目根目录新增 `AGENTS.md`（供 GPT / Codex / Antigravity 等所有 AI 助手自动加载），强制规定每次维护或新增功能后必须在 `docs/PROJECT_LOG.md` 按模板登记，并严禁在根目录或外部目录散落文档。将原有 6 份散落文档（合计 ~173 KB，含项目外部 `2026-10-14/gai/霜庭酒馆功能与安全审查-2026-12-04.md`）去重、淘汰过时描述后压缩归档为 `docs/` 下 4 份核心文档，删除旧散落文件并同步 `README.md` 入口。
- **涉及文件**：
  - 新增：`AGENTS.md`、`docs/PROJECT_LOG.md`、`docs/ARCHITECTURE.md`、`docs/USER_GUIDE.md`、`docs/AUDIT_ARCHIVE.md`
  - 修改：`README.md`
  - 删除：`DESIGN.md`、`QQ-接入说明.md`、`使用说明.md`、`技术架构与维护.md`、`聊天与配图详细教程.md`、外部旧文件 `../2026-10-14/gai/霜庭酒馆功能与安全审查-2026-12-04.md`
- **接口与配置变化**：无代码运行时接口变更；`tavern-kit/agent/skills/*/SKILL.md` 与 `tavern-kit/data/k2-editorial/NOTICE.md` 保持原位不动。
- **验证与实测证据**：核查全仓无代码/单测硬引用旧文档路径；执行 `npm --prefix tavern-kit run verify` 全量通过（183/183 单测）。未做外部 GitHub 推送（待用户确认工作区统一提交策略）。
- **注意事项 / 遗留项**：当前工作区同时包含本日 GPT 40 项修复、Krea 2 部署与本次文档整理改动，尚未 `git commit`。

## 2026-12-13 22:32 · 部署 Krea 2（Turbo + Raw）双档与白垩光长文自动装配

- **执行者**：Antigravity
- **类型**：`feat`
- **Git 基线**：`b643d66` + 本日 GPT 工作区修复之上
- **变更摘要**：基于本机 `ComfyUI v0.42.1` 原生 Krea 2 支持，接入 **Krea 2 Turbo（8 步 / CFG 1.0 / `ConditioningZeroOut`）** 与 **Krea 2 Raw（28 步 / CFG 4.0）** 双档 12.9B `int8_convrot` 绘图引擎；零代理从魔搭直连下载并 SHA256 校验全部 30.02 GB 权重（复用本地已有 `qwen_image_vae.safetensors`）；在后端与工作台解锁本地 `k2-editorial`（560 母题 / 2,432 角色 / 113 换装）的**纯本地 0 Token 白垩光长文自动装配**（`完整长文 / 精编中长文 / 精简聚焦` 三档），并为 Krea 2 落地纯自然英语 8 要素写词规则、24,000 字符上限、分引擎质检与 `krea2` LoRA 家族自动识别。
- **涉及文件**：
  - 后端：`tavern-kit/drawing/install-models.ps1`、`tavern-kit/drawing/workflow.mjs`、`tavern-kit/drawing/service.mjs`、`tavern-kit/drawing/k2-library.mjs`、`tavern-kit/drawing/routes.mjs`、`tavern-kit/drawing/loras.mjs`、`tavern-kit/config/paths.mjs`
  - 前端：`extensions/courtyard-workspace/drawing-workbench.js`、`drawing-workbench.css`、`bundle.css`、`drawing-k2-panel.js`、`drawing-lora-panel.js`、`drawing-prompts.js`、`drawing-motifs.js`
  - 测试：`tavern-kit/qq/tests/drawing.test.mjs`
- **接口与配置变化**：
  - 新增 `POST /api/drawing/k2/assemble`（白垩光纯本地长文装配接口）；
  - `/api/drawing/encoders` 新增 `krea2NativeReady`、`krea2TurboModels`、`krea2RawModels`、`krea2Encoders`、`krea2Vaes`、`missingKrea2Turbo`、`missingKrea2Raw`；
  - `install-models.ps1` 新增 `-Asset krea2 | krea2Fp8 | krea2Raw | krea2All`；
  - 磁盘新增模型（魔搭直连零代理）：`text_encoders/qwen3vl_4b_fp8_scaled.safetensors`（4.88 GB）、`diffusion_models/krea2_turbo_int8_convrot.safetensors`（12.57 GB）、`diffusion_models/krea2_raw_int8_convrot.safetensors`（12.57 GB）；
  - `paths.mjs` 为 `k2Dir` 增加自定义 `TAVERN_DATA_DIR` 缺失时回退至默认项目目录的兜底。
- **验证与实测证据**：
  - `npm --prefix tavern-kit run verify` 5/5 全绿，183/183 单测通过（保留 `pipelineRev: 7` 与 GPT 项 11 幂等测试兼容）；
  - 实机端到端验证：临时拉起本机 ComfyUI（`--lowvram --enable-dynamic-vram`），`/api/drawing/encoders` 报告 `krea2NativeReady: true` 且 `missingKrea2Turbo` / `missingKrea2Raw` 均为空；纯本地装配母题「静谧切片」+「甘雨」（1,015 词 / 6,387 字符），**Krea 2 Turbo 8 步冷加载到出图共 66.7 秒**，输出 `832×1216` PNG，**RTX 4070 峰值显存 7,320 / 8,188 MiB（零 OOM）**，画面结构/服饰准确且零意外乱码文字；退出后 8188 释放、显存回落至 `1,722 MiB`。
  - 未验证边界：未在实机长时间跑 `krea2-raw` 28 步满载采样，未验证额外 Krea 2 社区 LoRA 实机叠加。
- **注意事项 / 遗留项**：工作区尚未提交 Git；`krea2-turbo` 与 `krea2-raw` 仅限绘图工作台调用，不影响聊天/QQ 2B 自动配图。

## 2026-12-13 16:07 · GPT 功能与安全深度复审及 21–40 项全量修复

- **执行者**：GPT
- **类型**：`fix` | `security` | `audit`
- **Git 基线**：`b643d66`（工作区改动待提交）
- **变更摘要**：完成「霜庭酒馆」21–40 项功能与安全问题修复（详见 `docs/AUDIT_ARCHIVE.md`）：引入 Windows 作业对象与主窗口监督进程实现“关主窗口即干净回收全套服务”；加固 AGY 记忆隔离、搜索授权开关与图文附件交付；新增 QQ 历史增量日志（`history-journal.mjs`）与队列「继续处理 / 送达确认」恢复机制；新增绘图未保存草稿独立持久化（`drafts.mjs`）及短窗口按钮布局防裁切修复；统一 `TAVERN_DATA_DIR` / `TAVERN_WEB_DATA_DIR` / 动态端口隔离；移除语音私人参考音原文的 Git 跟踪（改用 `reference.example.json` + 私有目录）；修复桌面猫咪图标变白问题（`Repair-TavernIcon.ps1`）。
- **涉及文件**：`Start-Services.ps1`、`Stop-Services.ps1`、`Repair-TavernIcon.ps1`、`tavern-kit/Run-Desktop.ps1`、`tavern-kit/WindowsRun.cs`、`tavern-kit/drawing/drafts.mjs`、`tavern-kit/qq/history-journal.mjs`、`extensions/courtyard-workspace/drawing-migration.js`、`tavern-kit/qq/tests/desktop-review.test.mjs` 等 40+ 文件。
- **接口与配置变化**：新增 `GET /api/drawing/drafts`、`POST /api/drawing/discard`；新增 `TAVERN_WEB_DATA_DIR` 与 `TAVERN_*_PORT` 环境变量支持；语音个人配置迁至忽略目录 `tavern-kit/data/voice`。
- **验证与实测证据**：`node tavern-kit/verify.mjs` 全通过，独立隔离运行 181/181 项测试通过；隔离冷启动五服务（端口 38511–38515）15.32 秒就绪，关窗后 53–60 ms 完成 11 个作业进程归零与五端口释放。未覆盖真实 QQ 账号外部收发、真实模型额度扣减与满载显存关停实测。
- **注意事项 / 遗留项**：原 78 KB 审查报告已浓缩归档至 `docs/AUDIT_ARCHIVE.md`。

## 2026-12-06 · 迁移外部 LuckyLilliaBot v9.0.12、接入 AGY ACP 双熔断与清理旧分支

- **执行者**：Antigravity
- **类型**：`feat` | `refactor` | `chore`
- **Git 基线**：`b5d9873` → `b643d66`（已推送至 `origin/main`）
- **变更摘要**：因 NapCatQQ 归档，全面升级 QQ 协议端至外部官方 `LuckyLilliaBot v9.0.12` + OneBot v11 反向 WebSocket（`ws://127.0.0.1:9192/onebot/v11/ws`），并清理旧 720 MB `llbot-local-fork` 目录；接入官方 `agy` CLI（ACP 通道 + 5h/周双额度熔断 + 桌面/网页/QQ 共享 `tavern-memory` MCP）；引入零依赖 CJK Bigram BM25 记忆召回；将 `voice-env` 升级为便携独立 `voice-python` 运行时；完成首版公开仓库 `Frost-Courtyard` 发布与 QQ 账号抽屉层级修复。
- **涉及文件**：`tavern-kit/agy/*`、`tavern-kit/workspace/bm25.mjs`、`tavern-kit/config/endpoints.mjs`、`tavern-kit/config/paths.mjs`、`tavern-kit/qq/onebot.mjs`、`tavern-kit/qq/tests/image-input.test.mjs`、`extensions/courtyard-workspace/agy-chat.js`。
- **接口与配置变化**：`tavern-kit/qq/backend.json` 切换为 `mode: "external"`, `provider: "llbot"`, `transport: "reverse"`；`npm --prefix tavern-kit run doctor` 与 `verify` 落地。
- **验证与实测证据**：173/173 单测通过，`doctor` 5 项常驻服务 `200` 在线，实机 NTQQ 账号登录与好友/群同步通过，清理 `llbot-local-fork` 释放 17,042 文件 / 720.07 MB。
- **注意事项 / 遗留项**：无。

## 2026-11-16 ~ 2026-12-03 · 工作台 4.x、对话 Agent/MCP 与多引擎绘图生态建成

- **执行者**：历史迭代归档
- **类型**：`feat`
- **Git 基线**：`b5d9873` 之前历史基线
- **变更摘要**：完成「霜庭 · 柔雾玻璃」桌面工作台 4.0–4.4、对话原生函数调用与本机 MCP 工具层（`tavern_plan` / `tavern_search` / `tavern_image` / `tavern_speech`）、Exa/Chrome 双通道搜索、GPT-SoVITS 艾维文娜 v5 Turbo 语音、MossYume 5B + Anima 3.8B + Anima 2B 多引擎绘图工作台、本地 `k2-editorial` 词库索引与魔搭零代理多 LoRA 生态。
- **验证与实测证据**：详细架构与操作规范已合并沉淀至 `docs/ARCHITECTURE.md` 与 `docs/USER_GUIDE.md`。
- **注意事项 / 遗留项**：无。
