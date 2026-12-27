# 参与贡献 / Contributing to LumixTool

感谢你关注并愿意改进 **LumixTool**！无论是修复错别字、补充多语言翻译、优化界面、完善测试，还是研究和适配新的 Panasonic LUMIX 机型，都非常欢迎。

不需要被流程吓到——我们更看重**清晰沟通**和**相机硬件安全**。如果不确定改动方向，欢迎先提一个 [Issue](https://github.com/LumiMod/Lumix_Tool/issues) 或直接开 **Draft PR** 一起讨论。

> **Welcome!** Contributions of all sizes—typos, translations, UI polish, tests, bug fixes, or new camera support—are warmly welcome. We prioritize **clear communication** and **camera safety** over strict process. Feel free to open an Issue or Draft PR early to discuss ideas.
>
> 首次接触源码的开发者与 AI Coding Agent，建议先阅读 [`AGENTS.md`](AGENTS.md)（架构总览、单端改动速查表、安全红线与文档路由）。

---

## 一、快速开始 / Getting Started

### 1. 仓库结构速览 / Repository Layout

| 目录 / Directory | 说明 / Description |
|---|---|
| `app/` | Windows 桌面应用（Electron + React + Vite + Python 后端）与安卓共享前端代码 |
| `android/` | Android OTG 原生工程（WebView + USB Host 服务模式协议与单元测试） |
| `docs/` | 固件研究记录、音效表、驱动安装指南等文档 |
| `payloads/` | 相机端实验性载荷源码（如 LUT 引擎） |
| `tools/`、`js/` | 固件逆向与实验性研究脚本（**不属于正式应用代码**） |

### 2. 本地开发与模拟模式 / Local Development & Mock Mode

没有连接相机也可以完整调试界面与大多数流程（macOS / Linux 同样支持模拟模式）：

```sh
cd app
npm ci
LUMIXTOOL_MOCK=1 npm start     # 模拟模式启动桌面端 / Start desktop app in mock mode
npm run dev                    # 开发模式（热更新）/ Dev mode with hot reload
```

### 3. 运行测试与构建 / Running Tests & Builds

```sh
# 1. JS / 前端单元测试 (JS unit tests)
cd app
npm test

# 2. 桌面端与安卓前端构建检查 (Desktop & Android web bundle build)
npm run build
npm run build:android

# 3. Python 后端内存安全与协议测试 (Python RAM safety & USB protocol tests)
python3 -m unittest discover -s app/python/tests -v
python3 app/python/s5svc.py selftest
# Windows 若无 python3 命令可使用: python -m unittest discover -s app/python/tests -v

# 4. Android 原生单元测试（如有改动 android/）(Android unit tests, if android/ changed)
cd android
./gradlew testDebugUnitTest    # Windows: .\gradlew.bat testDebugUnitTest
```

---

## 二、PR 规范建议（宽松友好版）/ Pull Request Guidelines

我们尽量保持低门槛，只对**直接关系到相机安全和仓库整洁**的事项做重点把关：

### 1. 保持 PR 聚焦 / Keep PRs Focused
- 尽量**一个 PR 解决一件事**（例如：修一个 Bug、加一个小功能、单独补翻译），方便快速 Review 和回退。
- `tools/`、`js/` 里的研究脚本尽量不要和 `app/`、`android/` 正式应用的改动混在同一个 PR 里。

### 2. 标题与提交信息（推荐但不强制）/ PR Title & Commit Style (Recommended)
- 推荐采用简明的 [Conventional Commits](https://www.conventionalcommits.org/) 格式，方便整理版本日志：
  - `feat(lut): ...` — 新功能
  - `fix(firmware): ...` — Bug 修复
  - `docs: ...` — 文档 / README 更新
  - `perf(sounds): ...` — 性能优化
  - `refactor: ...` — 代码重构
  - `test: ...` — 补充测试
  - `chore: ...` / `build(android): ...` — 构建或杂项
- 本仓库默认采用 **Rebase and merge（变基快进合并）** 以保持线性、清晰的提交历史，因此建议每个提交尽量语义清晰、内容完整；如果你不熟悉 `git rebase`，直接提 PR 也没关系，维护者可以一起协助整理。

### 3. 真机验证与安全红线 / Hardware Verification & Safety Rules（重要 / Important）

因为 LumixTool 涉及直接读写相机易失性 RAM，这部分是我们最严格关注的内容：

- **诚实标注验证状态**：在 PR 描述中明确说明是在**模拟模式**验证，还是经过了**真机实测**（请注明具体机型与固件版本，例如 `DC-S5 v2.9`）。尚未经真机验证的新功能请明确标为 `Beta` / `实验性`，完全可以以 Draft 或 Beta 形式先提交讨论。
- **写入前必须做安全校验**：任何涉及改写相机内存地址的补丁，都应包含**固件版本/特征锚点校验**、**地址范围检查**，以及**原厂备份或可还原路径**，不接受无校验的盲写逻辑。
- **请勿提交受版权保护或敏感文件**：
  - 不要提交松下官方固件包、解密后的固件镜像（`.bin` 等）或大体积 RAM dump。
  - 不要提交签名密钥或本地凭据（如 `android/keystore.properties`、`*.jks`、`*.keystore`）。

### 4. 单端贡献指引与多语言协作 / Single-Platform Contributions & i18n

LumixTool 覆盖 Windows、macOS、Android 与 Python 后端，但**你完全不需要在本地配齐所有平台的开发环境**。我们非常欢迎只聚焦自己熟悉平台或手头设备的单端 PR——未在本地验证的其他平台会由 GitHub Actions CI 自动检查，或在 Review 阶段由维护者与社区接力补齐。

| 你的改动范围 / Scope | 本地必跑最小命令 / Minimal Local Check | 无需本地处理的部分 / Leave to CI or Maintainers |
|---|---|---|
| **仅桌面端**（Windows / macOS / Electron / 驱动 / 打包） | `cd app && npm test && npm run build` | 无需安装 Android SDK 或运行 Gradle |
| **共享前端 UI**（`app/src/`） | `cd app && npm test && npm run build && npm run build:android` | 无需安装 Android SDK（`build:android` 仅需 Node.js） |
| **仅 Python 后端 / USB 协议**（`app/python/`） | `python -m unittest discover -s app/python/tests -v`（macOS/Linux 可加跑 `python3 app/python/s5svc.py selftest`） | 无需启动 Electron 或 Android 构建 |
| **仅 Android 原生端**（`android/`） | `cd app && npm run build:android`，再执行 `cd android && ./gradlew testDebugUnitTest` | 无需验证 Windows / macOS 桌面打包 |
| **仅文档 / 翻译**（`docs/`、`README*.md`、`app/src/i18n.jsx`） | 改 `i18n.jsx` 时跑 `cd app && npm test && npm run build`；纯 Markdown 检查链接即可 | 无需真机或跨端测试 |

- **三语支持（中 / 英 / 日）**：界面文案位于 `app/src/i18n.jsx`，说明文档有 `README.md`、`README.en.md`、`README.ja.md`。
  - 如果你只熟悉其中一种语言，**完全可以先只改自己熟悉的语言**，在 PR 中勾选「待补译」即可，欢迎社区或其他维护者接力补齐。
- **单端改动请在 PR 中写明范围**：例如注明“仅修改 macOS IOKit 传输层，未在真机/Windows 上实测”，方便维护者快速 Review 与安排实机验证。

---

## 三、PR 提交流程 / Submitting a PR

1. Fork 本仓库，并从 `main` 拉出新分支（例如 `fix/sound-progress` 或 `feat/s5ii-detect`）。
2. 完成修改后，尽量在本地跑一遍相关测试（CI 也会在提 PR 后自动运行）。
3. 提交 PR 时按模板简单勾选和填写说明即可，不需要长篇大论，讲清楚**改了什么、为什么改、怎么测的**就足够了。
4. 如果 PR 还在进行中，可以先标为 **Draft**，随时欢迎在评论区交流！

---

感谢每一位帮助 LUMIX 社区变得更好的贡献者！  
*Thank you for helping make LumixTool better for the LUMIX community!*
