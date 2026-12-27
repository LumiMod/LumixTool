<!--
欢迎提交 Pull Request！不需要每个选项都完美满足，按实际情况勾选和填写即可。
如果不确定改动方向，欢迎先标记为 Draft PR 一起讨论。详细说明见 CONTRIBUTING.md。
Welcome! Just fill in what applies—no need to overthink it. Draft PRs are always welcome.
-->

## 变更说明 / Summary

<!-- 请简述本次 PR 做了什么、为什么做（如果有对应 Issue，可用 Closes #编号 关联） -->
<!-- Briefly describe what changed and why (e.g. Closes #123). -->



## 变更类型 / Type of Change

- [ ] 新功能 (`feat`) / New feature
- [ ] 问题修复 (`fix`) / Bug fix
- [ ] 文档或翻译 (`docs` / `i18n`) / Documentation or translation
- [ ] 重构或性能优化 (`refactor` / `perf`) / Refactor or performance
- [ ] 测试或构建 (`test` / `build` / `chore`) / Tests, build, or chores
- [ ] 固件研究 / 实验性脚本 (`payloads` / `tools`) / Firmware research or scripts

## 影响范围 / Affected Areas

<!-- 完全欢迎单端 PR，只需勾选实际改动的部分 / Single-platform PRs are welcome; check only what applies -->
- [ ] 桌面端（Windows / macOS）(`app/`)
- [ ] Android 端 (`android/`)
- [ ] Python 后端与 USB 协议 (`app/python/`)
- [ ] 固件安全 / 内存读写 / Payload (`app/firmware-safety.js`, `app/memory.mjs`, `payloads/`)
- [ ] 文档 / 多语言文案 (`docs/`, `README*.md`, `app/src/i18n.jsx`)

## 验证情况 / Verification

<!-- 请如实勾选验证方式；未经过真机测试也可以提 PR，注明即可 -->
- [ ] 模拟模式已验证（`LUMIXTOOL_MOCK=1`） / Verified in mock mode
- [ ] 真机已实测 / Tested on real camera
  - **机型与固件版本 / Model & Firmware**: <!-- 例如: DC-S5 v2.9 -->
- [ ] 尚未经真机实测（已标注 Beta 或待真机验证） / Not yet tested on real hardware
- [ ] 仅文档、翻译或注释改动，无需运行测试 / Docs/translation only

### 自动化测试 / Automated Tests（按涉及范围勾选 / Check what applies）

- [ ] `cd app && npm test`
- [ ] `cd app && npm run build` / `npm run build:android`
- [ ] `python -m unittest discover -s app/python/tests -v`（及 `python3 app/python/s5svc.py selftest`）
- [ ] `cd android && ./gradlew testDebugUnitTest`

## 固件与内存安全自查 / Camera Safety Check

<!-- 仅在涉及相机内存写入或固件补丁时勾选；纯 UI / 文档改动可跳过 -->
- [ ] 写入前已包含固件版本 / 特征锚点校验与地址范围检查 / Includes firmware anchor & bounds checks before writing
- [ ] 已保留原厂备份或提供可还原路径 / Preserves stock backup or reversible restore path
- [ ] 未包含官方固件二进制、大体积 dump 或签名密钥（如 `keystore.properties`、`*.jks`） / No proprietary firmware binaries, dumps, or signing keys included

## 多语言与截图 / i18n & Screenshots（可选 / Optional）

- [ ] 已同步更新中 / 英 / 日三语，或无需更新翻译 / Translations updated or not applicable
- [ ] 仅更新了部分语言，欢迎后续补译 / Partial translation only (help wanted for other languages)

<!-- 如果涉及 UI 变化，欢迎直接粘贴前后对比截图 / Screenshots for UI changes are very helpful! -->
