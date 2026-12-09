# DC-S5 持久音效替换方案（路线 B：`postboot2` 2 KiB 引导 + SD 卡音效包）

> **适用机型 / 固件**：Panasonic LUMIX DC-S5（初代 `MC801`，官方固件 `2.9` / `0x0290`）
> **状态**：阶段 1 / 阶段 2 纯 RAM 探针、加载器源码与 `LMXTSND1` 打包工具已就绪，**等待连接真机联调**。
> **原则**：阶段 1 与阶段 2 **严禁写 Flash**（100% 纯 RAM，拔电池即彻底还原）；仅在两阶段真机实测全部通过后，再进入阶段 3 封装 2 KiB `postboot2`。

---

## 1. 总体架构

```text
[PC / Android LumixTool]
  └─ 导出自定义音效包到 SD 卡：\LUMIXTOOL\SOUNDS.BIN (LMXTSND1 格式，含每项 2 KiB 防爆音静音尾 + CRC32)

[DC-S5 机身侧]
  ├─ 阶段 1/2（纯 RAM 验证）：tools/load_program.py 注入 0x86370000，挂钩 0x8647994C
  └─ 阶段 3（持久化）：postboot2 (Flash 0x40480000, 仅 2 KiB) 冷启动通过 LOAD 头挂载 8 字节跳板
        │
        ▼  （开机后首次触发任意提示音，此时 SD 卡已挂载完成）
     一次性运行 Loader：
       1. 校验机身版本 == 0x0290
       2. 依次查询卡槽 1 (drive 0) / 卡槽 2 (drive 1) 是否存在 SOUNDS.BIN
          - 无卡或无文件 → 0 写入，静默保持 100% 原厂音效
       3. 调用主核 FS_GetDriveHandle / FS_Open / FS_Read / FS_Close 将整包读入 0x0F000000 (≤ 7 MiB)
       4. 校验魔数 "LMXTSND1"、版本、长度边界、IEEE CRC32、每项 2 KiB 静音尾及声表槽位编号
       5. Clean D-Cache → 改写声表 0x86E35100 (+0x04 PCM 虚拟地址, +0x14 PCM 字节数)
       6. 重放 0x8647994C 原厂 8 字节并跳转 0x86479954 → 第一声即播放自定义音效
```

### 为什么优先选 0x8647994C（首次发声点）而不是存储挂载回调？
1. [SESSION_2026-11-24.md](SESSION_2026-11-24.md) 已实测：**挂钩 `0x8647994C` 执行 C 编译的 Thumb-2 代码 100% 稳定不崩栈**，而挂底层存储回调容易因受限栈上下文导致相机黑屏重启。
2. 首次发声时机天然晚于 SD 卡挂载完成，无需追踪复杂的挂载状态机，且天然兼容单/双卡槽。
3. 后续在阶段 3 的同一个 2 KiB `postboot2` 中，可以统一兼容 **6K Open Gate + Cinema Mode + SD 卡音效包**，彻底避免 `postboot2` 分区互相覆盖冲突。

---

## 2. 关键固件地址清单（MC801 FW 2.9）

| 符号 / 用途 | 主核 VA | Service USB 地址 | 备注 |
|---|---|---|---|
| `FS_GetDriveHandle` | `0x065D3E76` | `0x865D3E76` | `(drive_idx, &handle)`，`0`=槽1、`1`=槽2，Thumb 调用 `+1` |
| `FS_Open` | `0x065D36AE` | `0x865D36AE` | `(handle, &fd, path_va, access=0, disp=2, extra=0)`，返回 `0` 成功 |
| `FS_Read` | `0x065D376C` | `0x865D376C` | `(fd, buf_va, size, &bytes_read, 0, 0)`，返回 `0` 成功 |
| `FS_Close` | `0x065D3722` | `0x865D3722` | `(fd, 0)` |
| 音效播放包装（挂钩点） | `0x0647994C` | `0x8647994C` | 原厂 8 字节：`f0b5 91b0 0d46 0446`（`push {r4-r7,lr}; sub sp,#0x44; mov r5,r1; mov r4,r0`） |
| 28 项音效表 | `0x06E35100` | `0x86E35100` | 每项 32 字节；`+0x04` = PCM 虚拟地址，`+0x14` = PCM 字节数 |
| 机身版本字段 | `0x063B0000` | `0x863B0000` | `0x0290` = FW 2.9 |
| 可执行程序洞（阶段 1/2） | `0x06370000` | `0x86370000` | 256 KiB 全零可执行区（已实机验证安全） |
| `SOUNDS.BIN` 加载区 | `0x0F000000` | `0x8F000000` | 上限 7 MiB（`0x0F000000..0x0F700000`） |
| 阶段 1 探针日志 | `0x0F300020` | `0x8F300020` | 64 字节（16 × u32） |
| 阶段 2 加载器日志 | `0x0F7F0000` | `0x8F7F0000` | 48 字节（12 × u32） |
| `postboot2`（阶段 3） | `0x076E7000` | `0x876E7000` | Flash `0x40480000`，仅写前 2 KiB |

---

## 3. SD 卡音效包二进制规范（`LMXTSND1`）

由 [tools/sound_pack.py](../tools/sound_pack.py) 生成并校验，全部字段小端序：

- **Header（32 字节，偏移 `0x00..0x1F`）**
  - `+0x00` `magic[8]`：`LMXTSND1`
  - `+0x08` `u32 version`：`1`
  - `+0x0C` `u32 fw_version`：`0x00000290`
  - `+0x10` `u32 entry_count`：`1..28`
  - `+0x14` `u32 total_bytes`：整文件字节数（`<= 7 MiB`）
  - `+0x18` `u32 payload_crc32`：字节范围 `[0x20 .. total_bytes)` 的 IEEE CRC32
  - `+0x1C` `u32 flags`：`0`（预留）
- **Entry Table（每项 24 字节，紧接 `0x20` 后）**
  - `+0x00` `u32 slot_id`（`0..27`，唯一递增）
  - `+0x04` `u32 data_offset`（相对文件头偏移，4 字节对齐）
  - `+0x08` `u32 pcm_bytes`（偶数，`2..264600`，即 ≤ 3 秒 @ 44.1 kHz 16-bit LE 单声道）
  - `+0x0C` `u32 tail_bytes`（`>= 2048`，必须全 `0x00` 防 DMA 越界爆音）
  - `+0x10` `u32 expected_stock_va`（该槽位在 V2.9 下的原厂 PCM 虚拟地址）
  - `+0x14` `u32 reserved`（`0`）
- **PCM 数据区**：依次存放每项原始 PCM + 2048 字节全零保护尾（4 字节对齐）。

---

## 4. 家里电脑 AI 真机联调手册（直接照步骤执行）

### 前置准备
1. 拉取本分支/最新代码，确认本机已安装 ARM GCC（放入 `tools/armgcc/...` 或加入系统 `PATH` 的 `arm-none-eabi-gcc`）。
2. 编译 payload：
   ```powershell
   pwsh -File payloads/build.ps1
   # 确认产出 payloads/fs_probe.bin 和 payloads/sd_sound_loader.bin（均应 < 2 KiB）
   ```
3. 将测试 SD 卡（FAT32/exFAT 相机已格式化）插到电脑（假设盘符 `G:\`）：
   ```powershell
   python tools/sound_pack.py prepare-test G:\
   python tools/sound_pack.py demo-pack G:\
   ```
   然后安全弹出 SD 卡并插入相机**卡槽 1**。
4. 相机先关机，拨盘调到**单拍**，按住 **回放 PLAY + AF-ON** 开机进入服务模式（`04DA:2370`），连好 USB。

---

### 阶段 1：纯 RAM 验证 `FS_GetDriveHandle / FS_Open / FS_Read / FS_Close`

```powershell
# 1. 清空日志区并注入 Stage 1 探针（纯 RAM，零 Flash 写入）
python tools/fs_probe_test.py clear-stage1
python tools/load_program.py push payloads/fs_probe.bin

# 2. 【人工操作】拔线或保持连接，半按快门触发一次对焦提示音（相机不该死机且仍能正常滴一声）
#    若需正常模式触发：用电源键关机再开机（不要拔电池！），半按快门一次，再热重启进服务模式或直接连 USB 读回

# 3. 读回并解码结果
python tools/fs_probe_test.py check-stage1

# 4. 无论成功失败，测完先恢复原厂挂钩
python tools/load_program.py restore
```

**判读与调优指引（给家里 AI）**：
- `passed: true`（`data_ascii == "LUMIX_SD_OK_V29!"`）：**阶段 1 彻底通关！** 记录下 `winning_drive` 和 `winning_path`，直接进入阶段 2。
- `done: true` 但 `drive0_rc != 0` 且 `drive1_rc != 0`：检查相机是否在服务模式下尚未挂载 SD 卡——**用电源键关机再正常开机（保留 RAM）半按快门**，再进服务模式读回 `0x8F300020`。
- `drive0_rc == 0` 但 `open_rc_path0/1 != 0`：反汇编 `0x065D36AE` 确认 `FS_Open` 的 `path` 是否需要宽字符（UTF-16LE）或不同 `access / disp` 标志（例如 `access=1, disp=1` 或带盘符 `"A:\\LUMIX_TEST.BIN"`），修改 `payloads/fs_probe.c` 重编重测。
- `open` 返回 `0` 但 `bytes_read == 0` 或 `data_hex` 全 0：检查 `FS_Read` 的 `buf` 参数是否需要物理地址（`0x8F304000`）或是否需改为 `DCIMVAC`（invalidate-only）。
- 若死机：拔电池即可 100% 恢复原厂，先用 `payloads/test_marker.bin` 确认 `s5_ram.ld` 链接入口 `_start` 落在偏移 0。

---

### 阶段 2：纯 RAM 验证 SD 卡自动加载 `SOUNDS.BIN`

阶段 1 通关（并按需把确认过的 `FS_Open` 路径/参数同步到 `payloads/sd_sound_loader.c`）后执行：

```powershell
python tools/fs_probe_test.py clear-stage2
python tools/load_program.py push payloads/sd_sound_loader.bin

# 【人工操作】电源键热重启进正常模式 → 半按快门听声音！
# 期望：半按快门第一声就变成 demo-pack 生成的 0.35s 双音清脆提示音（880Hz -> 1320Hz），且无尾音爆音。

# 回服务模式读回日志核验：
python tools/fs_probe_test.py check-stage2
# 期望：status == "ok", patched_count == 1, crc_actual == crc_expected

# 验证拔卡安全回退：拔掉 SD 卡 + 拔电池冷启 → 100% 原厂音
# 清理挂钩：
python tools/load_program.py restore
```

---

### 阶段 3（仅在阶段 1 + 阶段 2 真机全部通过后开展）

1. **检查 `sd_sound_loader.bin` 体积**：确保连同 `postboot2` `LOAD` 头（与可选 6K/Cinema Mode 表）总长严格 `<= 2048` 字节（或先做纯音效 2 KiB / 统一 SD 引导 2 KiB，把 6K/Cinema Mode 也改成读取 SD 卡配置）。
2. **复用现有安全 Flash 写入管道**：接入 [s5focus.py](../app/python/s5focus.py) 与 [LumixProtocol.java](../android/src/main/java/tools/lumix/mobile/LumixProtocol.java) 的 47 锚点 + 128 KiB `postboot2` SHA-256 校验 + 独立高风险确认弹窗 + 两步式 2048 字节回读验证 + 一键卸载回原厂。
3. **LumixTool UI 集成**：在「相机音效替换」页面新增「导出到 SD 卡（`SOUNDS.BIN`）」与「安装/卸载 2 KiB 持久引导（高风险）」入口（桌面端与 Android 端同步）。

---

## 5. 本阶段已交付文件

- [payloads/s5_ram.ld](../payloads/s5_ram.ld)：保证 `.text.entry` (`_start`) 严格对齐在 `0x86370000` 偏移 0。
- [payloads/build.ps1](../payloads/build.ps1)：自动查找 `tools/armgcc` 或系统 `PATH` 中的 `arm-none-eabi-gcc`。
- [payloads/fs_probe.c](../payloads/fs_probe.c)：阶段 1 纯 RAM `FS_Open / FS_Read / FS_Close` 探针。
- [payloads/sd_sound_loader.c](../payloads/sd_sound_loader.c)：阶段 2 纯 RAM `SOUNDS.BIN` 完整校验与加载器（含 CRC32、D-Cache 维护、首音即生效）。
- [tools/sound_pack.py](../tools/sound_pack.py)：`LMXTSND1` 打包 / WAV 转 44.1kHz 单声道 / 2 KiB 静音尾 / 校验 / 演示包与测试文件生成工具。
- [tools/fs_probe_test.py](../tools/fs_probe_test.py)：阶段 1 & 阶段 2 日志清零与结构化解码脚本。
- [tools/tests/test_sound_pack.py](../tools/tests/test_sound_pack.py)：`sound_pack.py` 与探针解码器自动化单元测试。
