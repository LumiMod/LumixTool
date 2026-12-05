# 一键SD扩展 / 恢复原厂 · 页面改版生产报告

> 更新于 2026-12-05，当前版本 **v0.5.0-beta.6**。备卡支持 Android 和 Windows。第六节另列 beta.5 的历史构建记录。
> 功能定名：**一键SD扩展**（不再与 Luminol 强绑定，内部仍使用 `luminol` profile 标识）

---

## 一、本次改版结论

1. **首页完成 0 风险 / 风险两级分区**：上方「安全功能」、下方「风险操作」，均使用「短标题 + ? 帮助图标」。
2. **一键SD扩展成为独立功能**：从首页独立进入，做成类似「米家添加设备」的全屏 5 步引导，每一步底部固定「下一步 / 已完成」操作。
3. **恢复原厂**：同样改为全屏 2 步引导（SD 卡准备 + 两种救砖方式），与一键SD扩展共用同一套向导外壳与视觉语言。
4. 录制质量与 USB 模式都使用分页 SVG 菜单图。USB 页按实拍还原扳手、IN/OUT 与黄色选中行。
5. **修正首次使用逻辑**：首次使用步骤不再无条件承诺“看到扩展界面”；明确只有 SD 卡里已有 `S5_DK.BIN + MODS/` 时，打开在线手册并返回才会加载扩展。
6. 所有可见文案已同步 **中文 / English / 日本語**；构建、单测、Android 编译均通过。

---

## 二、首页：0 风险 / 风险分区

- 顶部保留相机连接 Hero 卡与机型切换。
- **安全功能**（绿色标识）：实时 LUT 直出、片门全开解锁、相机音效替换。
- **风险操作**（橙色标识）：**一键SD扩展**、固件安全更新、机身校准备份、恢复原厂。
- 两个分区标题右侧都有 `?` 帮助按钮，点击弹出简短说明（沿用固件安全更新页的 `m-help-sheet` 样式）。

![首页分区](images/one-click-sd-extension/home.png)

---

## 三、一键SD扩展：全屏 5 步引导

向导使用 Portal 渲染到 `document.body`，确保全屏 sheet 不被移动端页面容器/动画影响；顶部有返回、标题、帮助，第二步起显示进度条；底部操作按钮固定可见。

| 步骤 | 内容 | 关键交互 |
| :--- | :--- | :--- |
| 1 · 连接与状态 | 检测相机状态，或直接先准备 SD 卡。已激活的相机可备卡或卸载 | 连接、先准备 SD 卡、下一步 |
| 2 · 确认写入 | 二次确认：仅写 2 KiB postboot2、在线手册入口、写完拔电池；勾选风险确认后才能提交；显示暂存结果 | 确认写入 / 确认卸载、上一步 |
| 3 · 相机触发 | 切换两页录制质量菜单示意图，对照相机画面 | 确认后回读校验，或取消本次写入 |
| 4 · 准备 SD 卡 | 正常开机，在扳手 → IN/OUT → USB → USB 模式中选择 PC(Storage)。连接手机或电脑，选卡的根目录。手机未显示相机盘时可改用读卡器或电脑 | 选择目录并写入、我的卡已准备好、稍后准备 |
| 5 · 首次使用 | 显示实际写入的文件数。弹出相机盘或插回读卡器中的卡，正常开机使用 | 我已看到扩展界面、返回准备 SD 卡 |

<table>
<tr>
<td><img src="images/one-click-sd-extension/sd-step1-connect.png" alt="未连接" width="240"></td>
<td><img src="images/one-click-sd-extension/sd-step1-connected.png" alt="已连接未激活" width="240"></td>
<td><img src="images/one-click-sd-extension/sd-step1-active.png" alt="已激活可卸载" width="240"></td>
</tr>
<tr>
<td align="center">① 未连接</td>
<td align="center">① 已连接、未激活</td>
<td align="center">① 已激活（卸载/重写）</td>
</tr>
</table>

<table>
<tr>
<td><img src="images/one-click-sd-extension/sd-step2-confirm.png" alt="确认写入" width="240"></td>
<td><img src="images/one-click-sd-extension/sd-step3-menu.png" alt="录制质量入口" width="240"></td>
<td><img src="images/one-click-sd-extension/sd-step4-card-pc.png" alt="准备 SD 卡：PC(Storage)" width="240"></td>
</tr>
<tr>
<td align="center">② 二次确认写入</td>
<td align="center">③ MENU → 视频 → 录制质量</td>
<td align="center">④ 准备 SD 卡 · PC(Storage)</td>
</tr>
</table>

<table>
<tr>
<td><img src="images/one-click-sd-extension/sd-step4-card-reader.png" alt="备用：读卡器 / 其他目录" width="300"></td>
<td><img src="images/one-click-sd-extension/sd-step5-first-use.png" alt="首次使用" width="300"></td>
</tr>
<tr>
<td align="center">④ 备用：读卡器 / 其他目录</td>
<td align="center">⑤ 首次使用</td>
</tr>
</table>

第 4 步可在 USB、USB 模式、PC(Storage) 三页间切换。图中的黄色选中行短暂闪亮。开启系统减少动态效果后保持静止。

<table><tr>
<td><img src="images/one-click-sd-extension/sd-step4-usb-mode.png" alt="USB 菜单中的 USB 模式" width="300"></td>
<td><img src="images/one-click-sd-extension/sd-step4-storage.png" alt="USB 模式中的 PC(Storage)" width="300"></td>
</tr></table>

---

## 四、恢复原厂的两步引导

Android 和 Windows 均可在「恢复原厂」内获取 [Panasonic DC-S5 官方 2.9 固件](https://av.jpn.support.panasonic.com/support/global/cs/dsc/download/ff/dl/s5.html)。首次使用需联网，在应用内查看并同意[松下软件许可协议](https://av.jpn.support.panasonic.com/support/global/cs/dsc/download/ff/dl/s5_dl.html)后下载约 88 MB。校验通过的固件会保存在应用私有目录中，后续可以离线备卡。安装包不含松下固件，DC-S5D 不适用。

| 步骤 | 内容 |
| :--- | :--- |
| 1 · 准备 SD 卡 | 点击「获取官方固件」，按相机状态选择恢复方式，应用自动填入 `S5___V29.bin` 或 `MC801.upd`。选择 SD 卡根目录保存，等待读回校验通过后安全弹出。已备好卡的用户可直接查看引导。 |
| 2 · 两种救砖方式 | 方式一（能开机）：菜单「固件更新」；方式二（黑屏/按键失灵）：SD 槽 1 放 `MC801.upd`、拨盘自拍计时、先 ON、按住 AF-ON + PLAY、插满电电池进通道 4；附注意事项 |

<table>
<tr>
<td><img src="images/one-click-sd-extension/restore-step1-sd.png" alt="恢复原厂准备 SD 卡" width="300"></td>
<td><img src="images/one-click-sd-extension/restore-step2-guide.png" alt="两种救砖方式" width="300"></td>
</tr>
<tr>
<td align="center">① 按相机状态保存一份固件</td>
<td align="center">② 菜单更新 / 通道 4 盲刷</td>
</tr>
</table>

---

## 五、技术实现

### 5.1 新增/修改组件

| 文件 | 作用 |
| :--- | :--- |
| `app/src/components/wizard/Wizard.jsx` + `wizard.css` | 全屏向导外壳（Portal、进度、固定底部操作、帮助/确认弹层） |
| `app/src/components/wizard/Illustrations.jsx` | 连接、写入、收尾、SD 卡、恢复原厂、卸载等 SVG 示意图 |
| `app/src/components/wizard/MenuGuideArt.jsx` | 复用 LUT 菜单素材的「录制质量」入口示意图 |
| `app/src/tools/sdext/SdExtensionWizard.jsx` | 一键SD扩展 5 步状态机 |
| `app/src/tools/restore/FactoryRestoreWizard.jsx` | 恢复原厂 2 步状态机 |
| `app/src/MobileApp.jsx` | 首页分区、`sdext` / `restore` 路由、设备回调、预览参数 |
| `app/src/i18n.jsx` | zh / en / ja 新增文案（含收尾 SD 依赖说明） |
| `app/src/mobile.css` | 首页分区标题、帮助按钮、Hero 标签修复 |
| `app/src/tools/firmware/FirmwareUpdate.jsx` | 新增 `hideLuminol`，移动端固件页不再重复显示旧 Luminol 卡片 |
| `app/src/tools/lut/LutMenuPreview.jsx` | 导出 `MenuRail` / `MenuRows` / `MenuHeading` / `Glyph` 供复用 |

### 5.2 设备与文件操作

- 复用既有服务模式 API：`setLuminolRam`、`stageFlashUnlock`、`verifyFlashUnlock`、`cancelFlashUnlock`、`pickFirmware`、`verifyFirmware`、`copyFirmwareToSd`。
- **SD 扩展包**：`app/public/luminol/` 内置 `S5_DK.BIN` + `MODS/`（12 个文件，由构建复制到 `renderer-dist` / Android assets）。
  - Windows 的「固件安全更新」页提供「先准备 SD 卡」。PC(Storage) 入口优先打开唯一匹配的可移动卷。匹配条件为 LUMIX 卷标、DCIM 目录或 S5_DK.BIN 文件。出现多个匹配、检测超时或使用读卡器时，用户手动选目录。主进程沿用原有路径限制和 4 MiB 上限。
  - Android 通过系统目录选择器（SAF）访问卡。两端都会覆盖旧文件，并在关闭写入句柄后逐个按字节回读。校验失败时停在备卡页，可重试。
- 恢复原厂通过独立的获取、下载和保存接口处理。两端读取 `app/src/official-restore.json`，对照项目从原厂样本计算的大小和 SHA-256 校验 ZIP、解压的 BIN、缓存及保存的目标文件。`MC801.upd` 是向导使用的另一个文件名，内容与原厂 BIN 逐字节相同。校验通过仅表示备卡成功。实际恢复结果需要在相机上确认。

### 5.3 预览与截图

> 本文所有截图均为**按页面内容高度生成的完整长图**（非固定视口裁切），步骤卡片与底部按钮均完整可见。


- 新增 `?preview=home | sdext-N | restore-N` 预览参数（仅用于截图/文档，不影响正常使用）。
- 截图使用 Edge headless + 注入的 `window.LumixAndroid` mock bridge（模拟已连接相机/激活状态），页面按手机宽度 412 px 居中渲染。
- 截图生成脚本：`.tmp/preview-tools/shots.py`；预览静态服务：`.tmp/preview-tools/serve.mjs`。

---

## 六、验证与构建结果

### beta.6 备卡验收

- 隔离源码构建通过 87 项前端测试。中、英、日各 809 个文案键，缺失和空值均为 0。
- 412 px 预览覆盖三页 SVG、读卡器、固定底栏、取消、重试、减少动态效果和提前备卡。纯 RAM 状态下拔掉相机线接读卡器，仍保持读卡器选项。
- Windows Electron 临时目录实测覆盖旧 LIST.TXT，12 个文件回读一致。Android 已编译并签名，真实手机 SAF 挂载和写入留待实机验收。

### beta.5 历史构建记录

| 项目 | 命令 | 结果 |
| :--- | :--- | :--- |
| 前端单测 | `npm test`（app） | **86 / 86 通过**，0 失败 |
| 移动端 Web 构建 | `npm run build:android` | **成功**，3135 modules，产物在 `android/build/generated/web` |
| 桌面端构建 | `npm run build` | **成功**，产物 `app/renderer-dist` |
| Android 原生编译 | `gradlew.bat assembleDebug` | **BUILD SUCCESSFUL**（含新增 `copySdPackage` / `PICK_SD_TREE`） |
| Android Release 编译 | `gradlew.bat assembleRelease` | **BUILD SUCCESSFUL**，`versionCode 495 / versionName 0.5.0-beta.5`，正式签名通过 |
| Android Release APK | — | `app/release/LumixTool-0.5.0-beta.5.apk`（1,901,755 B，签名证书与 beta.4 一致） |
| Windows Release ZIP | `npm run dist:win` | `app/release/LumixTool-0.5.0-beta.5-win-x64.zip`（164,905,888 B） |
| 手机安装 | `adb install -r` + `am start` | **Success**，已安装 495 / 0.5.0-beta.5，冷启动 OK |
| i18n 一致性 | 三语字典比对 | zh/en/ja 各 **798** 键，`wiz.*` + `mobile.home.*` **0 缺失 / 0 空值** |
| 文件资产 | `SD_FILES` 比对 | `public/luminol` 12/12 存在 |

发布产物 SHA-256：

~~~text
785c6a881fd4aa9f8c0b437a1b09a88e5bdc13e7296183301da623df93b71b91  LumixTool-0.5.0-beta.5.apk
a9197263e7eee935a8346312cd8b94b1f9b4b9a1c8bad38ff8e0cc6edb095370  LumixTool-0.5.0-beta.5-win-x64.zip
~~~

> 构建环境：Node 22 / Vite 8 / Android Gradle Plugin 8.9.2 / compileSdk 35；Android 构建首次 43 s，增量/Release 约 6–33 s。
> 前端仅有既有的 chunk > 500 kB 警告，无错误。

---

## 七、已知限制与实机验证建议

1. **截图使用 mock 设备**：所有页面均在 mock bridge 下渲染；真实设备上的服务模式读写仍走既有、已实机验证的 Python/Java 协议。
2. **Android SD 目录拷贝为新增原生能力**：已通过编译，但未在真机 SAF 上逐项验证；建议在 Android 上实测一次“选择 SD 根目录 → 写入 12 个文件 → 插回相机”。
3. **第 3 步菜单示意图**：按实机菜单照片重绘的 SVG 示意，未使用照片；若后续拿到官方菜单截图，可替换 `MenuGuideArt` 中的图标/文案。
4. **首次使用依赖 SD 内容**：已在文案中明确；如果 SD 卡没有 `S5_DK.BIN + MODS/`，打开在线手册不会出现扩展界面，这是预期行为。
5. **桌面端**：备卡入口在「固件安全更新」的 SD 扩展卡片内，独立全屏五步安装向导位于移动端。
6. **卸载流程**：已支持（已激活状态 → 卸载并恢复原厂 → 触发卸载 → 收尾），但同样建议实机走一遍完整卸载。

---

## 八、复现与验收命令

```powershell
# 前端单测
cd E:\work\lumixBin\Lumix_Tool\app
npm test

# 移动端 Web 构建
npm run build:android

# Android Debug / Release APK（Release 需 android\keystore.properties）
cd ..\android
.\gradlew.bat assembleDebug --console=plain
.\gradlew.bat assembleRelease --console=plain

# 桌面端构建 / Windows 发布包
cd ..\app
npm run build
npm run dist:win

# 安装到已连接手机
adb install -r release\LumixTool-0.5.0-beta.5.apk
```

截图复现（需先启动预览服务）：

```powershell
cd E:\work\lumixBin
node .tmp\preview-tools\serve.mjs .tmp\preview-web 5188
python .tmp\preview-tools\shots.py
```

---

## 九、变更文件清单

已修改（tracked）：

- `app/src/MobileApp.jsx`
- `app/src/i18n.jsx`
- `app/src/mobile.css`
- `app/src/tools/firmware/FirmwareUpdate.jsx`
- `app/src/tools/lut/LutMenuPreview.jsx`
- `app/main.js`
- `app/preload.js`
- `android/src/main/java/tools/lumix/mobile/CameraActivity.java`
- `android/src/main/java/tools/lumix/mobile/MobileView.java`
- `android/src/main/java/tools/lumix/mobile/LumixProtocol.java`（此前 v4 修复）
- `android/src/test/java/tools/lumix/mobile/LumixProtocolTest.java`（此前 v4 修复）
- `app/python/s5focus.py`、`app/python/tests/test_s5focus.py`（此前 v4 修复）

新增：

- `app/src/components/wizard/`（Wizard / wizard.css / Illustrations / MenuGuideArt）
- `app/src/tools/sdext/SdExtensionWizard.jsx`
- `app/src/tools/restore/FactoryRestoreWizard.jsx`
- `app/public/luminol/`（S5_DK.BIN + MODS/）
- `docs/images/one-click-sd-extension/`（本报告截图）
- `docs/LUMINOL_POSTBOOT2_V3_FREEZE_RCA.md`（v3 卡死根因与 v4 修复归档）
