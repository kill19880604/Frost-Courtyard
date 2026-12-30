# 霜庭酒馆（Frost-Courtyard）协作与维护规范

**本机工作树是新根内 Source，不是旧 AI-Tavern 或正式 App。** 先读 [当前任务](docs/CURRENT.md)。修改存储、发布或交接规则时，另运行 `tools/check-storage.ps1`；需要验证真实入口时加入 `-IncludeDesktop`（隔离账号和端口）。不得从私有原始工作树或正式账号取测试输入。

> 本文件位于项目根目录，面向所有 AI 编码助手（GPT / Codex / Antigravity / Claude 等）与人工维护者。**开始修改本项目前须先阅读本文件，完成任何维护或功能改动后必须按本文规定更新文档。**

---

## 一、唯一文档目录与文件职责

本项目所有正式文档统一归口于 **`docs/`** 目录。**严禁**在项目根目录或项目外日期目录新建散落的 `.md` 报告、说明或审查文档（根目录仅保留 `README.md` 与本文件 `AGENTS.md`）。

| 文档路径 | 职责 | 何时更新 |
| --- | --- | --- |
| `docs/PROJECT_LOG.md` | **滚动维护与功能变更账本（必更）** | 每次维护、Bug 修复、安全审查、架构调整或新增功能后**必须**追加一条记录 |
| `docs/ARCHITECTURE.md` | 系统架构、模块边界、UI/动效设计规范与维护命令 | 增删服务、端口、引擎、目录结构、核心约束或 UI 规范变更时同步更新 |
| `docs/USER_GUIDE.md` | 启动退出、聊天、绘图工作台、语音、搜索与 QQ 操作手册 | 用户可见操作流程、模型档位、快捷键或配置路径变更时同步更新 |
| `docs/AUDIT_ARCHIVE.md` | 历史安全与功能审查归档（01–40 项对照与验收边界） | 完成新一轮专项审查或关闭既有遗留项时追加/更新状态 |

---

## 二、每次维护 / 新加功能的强制文档更新规范

每次改动完成后，**在交付答复用户之前**，必须执行以下闭环：

1. **先跑全量回归验收**：在项目根目录执行 `npm --prefix tavern-kit run verify`（若修改了前端 CSS，确保已生成 `bundle.css`），记录真实通过项数与未覆盖边界。
2. **向 `docs/PROJECT_LOG.md` 顶部（时间倒序，最新在最前）追加一条标准记录**，必须包含下列字段（缺一不可，不写空话套话）：

```markdown
## YYYY-MM-DD HH:mm · <简明标题>

- **执行者**：<GPT / Antigravity / 人工等>
- **类型**：`feat` | `fix` | `refactor` | `security` | `audit` | `docs` | `chore`
- **Git 基线**：`<commit-hash 或 工作区未提交说明>`
- **变更摘要**：用 2–5 句精确说明改了什么、解决了什么问题。
- **涉及文件**：仅列核心新增/修改/删除的相对路径。
- **接口与配置变化**：说明新增/变更的 HTTP 路由、环境变量、模型/权重文件、数据结构或 `无`。
- **验证与实测证据**：写明 `verify` 通过项数、单测名称、实机验证数据（耗时/显存/端口等）与**未验证边界**（绝不夸大验证范围）。
- **注意事项 / 遗留项**：若有需重启生效、待用户决策或已知边界，写清；无则写 `无`。
```

3. **按需同步主手册**：若改动影响架构/端口/引擎/UI 规范，更新 `docs/ARCHITECTURE.md`；若影响日常操作或接入流程，更新 `docs/USER_GUIDE.md`；如涉及历史审查项状态变化，更新 `docs/AUDIT_ARCHIVE.md`。**不要复制整篇长文，保持高密度压缩表述。**

---

## 三、项目不可违背的工程与安全红线

1. **大文件下载零代理铁律**：任何模型权重、LoRA 或运行时大文件下载**禁止走梯子/代理**，必须走中国大陆直连源（主源 `modelscope.cn`），并在脚本中清除 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 后使用 `System32/curl.exe --noproxy=*` + 精确字节数与 SHA256 校验（见 `tavern-kit/drawing/install-models.ps1` 与 `tavern-kit/drawing/loras.mjs`）。
2. **私密数据零入库**：严禁将凭据、API Key、OneBot Token、QQ 账号记录、个人参考音/原文、`tavern-kit/data/`、`tavern-kit/qq/store/`、`tavern-kit/qq/backend.json` 写入代码、测试样例或 Git 提交。
3. **第三方版权边界**：`tavern-kit/data/k2-editorial/` 仅限个人非商业本地自用，**严禁删除或修改**其中的 `LICENSE` 与 `NOTICE.md`，严禁将其素材打包再分发或推入公共仓库。
4. **模型与显存分工（RTX 4070 8 GB + 32 GB RAM）**：
   - 网页聊天与 QQ 自动配图固定使用轻快的 **Anima 2B**；
   - 大参数引擎（**MossYume 5B**、**Anima 3.8B**、**Krea 2 Turbo / Raw**）仅限「绘图工作台」调用，统一走 `TaskHub` GPU 互斥锁、开跑前卸载语音显存、闲置 10 分钟 `/free` 释放；
   - 大编码器（`qwen3.5_9b_bf16`、`qwen3vl_4b_fp8_scaled`）默认 `device: 'cpu'` 驻留内存，DiT 走 ComfyUI `--lowvram --enable-dynamic-vram` 动态卸载。
5. **配置隔离与向后兼容**：
   - 新增持久化路径必须统一经 `tavern-kit/config/paths.mjs` 解析，支持 `TAVERN_DATA_DIR`、`TAVERN_WEB_DATA_DIR` 与全部 `TAVERN_*_PORT` 覆盖；
   - `drawing-migration.js` 必须保持两次迁移幂等且不覆盖用户自定义负词/降噪/调度器（当前 `pipelineRev: 7`）；
   - 修改 `extensions/courtyard-workspace/*.css` 后必须执行 `npm --prefix tavern-kit run build:ui` 刷新 `bundle.css`，并确认 1024×600 ~ 1366×768 短窗口下工作台主按钮不被裁切。
6. **单测与验收纪律**：任何改动收尾前运行 `npm --prefix tavern-kit run verify`（CSS 构建 + JS/MJS 语法 + PowerShell AST + OneBot 兼容 + 全量单测），禁止跳过失败用例。
