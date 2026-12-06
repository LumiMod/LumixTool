# AGENTS.md — LumixTool Developer & AI Agent Quick-Brief

> **Purpose**: Single high-signal onboarding entry for human contributors and AI coding agents working on **LumixTool** (local offline toolkit for Panasonic LUMIX cameras — Windows, macOS Beta, and Android OTG). Read this first, then open **only** the specific doc matching your task from the router below; do not bulk-load `docs/`.

---

## 1. Repository Layout & Multi-Platform Architecture

LumixTool uses a **shared React frontend + platform-specific USB backends** architecture:

```text
Lumix_Tool/
├── app/                          # Desktop app (Electron + React + Vite + Python USB backend) & shared web UI
│   ├── main.js                   # Electron main process, IPC handlers, process mutex, config/backup store
│   ├── preload.js                # Restricted IPC bridge exposed to renderer
│   ├── runtime.js                # Python runtime resolution & subprocess spawning
│   ├── driver.js                 # Windows WinUSB driver check / elevated install / uninstall
│   ├── firmware-safety.js        # Firmware package safety checker (Safe-Updater / SD prep)
│   ├── memory.mjs                # 8 MiB RAM scratchpad scan/allocation & cache logic
│   ├── official-restore.js       # Official DC-S5 v2.9 recovery card preparation
│   ├── src/
│   │   ├── App.jsx               # Desktop entry (Windows / macOS / Linux mock)
│   │   ├── MobileApp.jsx         # Android WebView entry (`vite build --mode android`)
│   │   ├── mobileApi.js          # WebView ↔ Android native USB bridge adapter
│   │   ├── i18n.jsx              # zh / en / ja UI translations
│   │   ├── cameraModels.jsx      # Camera model metadata & selector config
│   │   └── tools/                # Feature modules: lut/, sounds/, focus-sound/, memory/, firmware/, restore/, sdext/, OpenGate.jsx
│   ├── python/
│   │   ├── s5svc.py              # Service-mode USB transport (Windows WinUSB / macOS IOKit via ctypes) & protocol selftest
│   │   ├── s5focus.py            # Sound table dump/apply/restore, RAM scan, version/table safety gates
│   │   ├── lut_payloads.json     # LUT payload definitions
│   │   └── tests/                # Python unit & RAM safety tests (`unittest`)
│   ├── scripts/                  # Dev server (`dev.mjs`) & standalone Python fetchers (`fetch-python*.mjs`)
│   └── tests/                    # Node.js unit tests (`node --test tests/*.test.js`)
├── android/                      # Android OTG native shell (Java/Gradle, WebView + USB Host service-mode/PTP)
│   ├── src/main/                 # AndroidManifest, Java USB/WebView bridge, resources
│   └── src/test/                 # Android JVM unit tests (`./gradlew testDebugUnitTest`)
├── payloads/                     # Experimental camera-side C payloads (e.g. LUT engine)
├── docs/                         # Firmware reverse-engineering notes, sound table, driver setup
└── tools/, js/                   # Experimental research scripts (NOT part of the shipped LumixTool app)
```

---

## 2. Single-Platform / Scoped Change Matrix (单端改动速查)

Contributors and agents **do not need all platforms installed locally**. Pick the row matching your change, run its minimal local check, and let CI (`.github/workflows/ci.yml`) verify the rest:

| Scope / 改动范围 | Key Paths | Minimal Local Verification | Cross-Platform Notes |
|---|---|---|---|
| **Desktop only (Electron / WinUSB / macOS / Packaging)** | `app/main.js`, `app/preload.js`, `app/driver.js`, `app/runtime.js`, `app/scripts/` | `cd app && npm test && npm run build` | No Android SDK needed. On Linux or without a camera, use `LUMIXTOOL_MOCK=1 npm start`. |
| **Shared Frontend UI / Wizard / i18n** | `app/src/**` (`App.jsx`, `MobileApp.jsx`, `tools/`, `i18n.jsx`) | `cd app && npm test && npm run build && npm run build:android` | Both `build` and `build:android` run in Node only (no Android SDK needed). Partial i18n (e.g. zh-only or en-only) is welcome — mark in PR. |
| **Python USB Backend / RAM Safety** | `app/python/s5svc.py`, `app/python/s5focus.py`, `app/python/tests/` | `python -m unittest discover -s app/python/tests -v` (+ `python3 app/python/s5svc.py selftest` on macOS/Linux) | Pure stdlib Python 3 (zero third-party pip deps). |
| **Android Native OTG Shell** | `android/src/**`, `android/build.gradle` | `cd app && npm run build:android` then `cd android && ./gradlew testDebugUnitTest` | Requires JDK 17 + Android SDK. If you also touched `app/src/mobileApi.js`, run `cd app && npm test`. |
| **Firmware Safety / Memory / Restore Logic** | `app/firmware-safety.js`, `app/memory.mjs`, `app/official-restore.js` | `cd app && npm test` | Must keep bounds, anchor, and backup/restore invariants intact. |
| **Docs / Research Scripts** | `docs/`, `README*.md`, `CONTRIBUTING.md`, `tools/`, `js/` | Verify relative links & markdown formatting | Do not mix `tools/` or `js/` research scripts into `app/` or `android/` product PRs. |

---

## 3. Non-Negotiable Safety & Security Red Lines

1. **Volatile RAM Safety Gates (No Blind Writes)**:
   - Any RAM patch MUST verify firmware version / signature anchors before writing (e.g. `VERIFIED_BODY_VERSIONS` + sound table sanity check in `app/python/s5focus.py`; 13 firmware anchor checks before writing the 19 Open Gate halfwords).
   - Sound PCM scratchpad is strictly bounded to `[0x8F000000, 0x8F800000)` with 1 KiB alignment and `LMXTSLOT` conflict checks. Never overwrite another occupied slot.
   - Always preserve stock backups or a clean restore path.
2. **Honest Hardware Verification Status**:
   - Explicitly state whether a change was tested in **Mock Mode (`LUMIXTOOL_MOCK=1`)** or on **real hardware** (include model + firmware version, e.g. `DC-S5 v2.9`).
   - Unverified hardware paths MUST stay clearly labeled `Beta` / experimental.
3. **Never Guide Creation of `MC801e.upd`**:
   - Never instruct users or code to place `MC801e.upd` on an SD card (triggers factory mode and can wipe unique camera calibration partitions).
4. **No Proprietary Binaries, Dumps, or Signing Secrets**:
   - Never commit Panasonic official firmware packages (`*.bin`, `*.upd`), decrypted firmware images, large RAM dumps, or signing credentials (`android/keystore.properties`, `*.jks`, `*.keystore`).
5. **100% Local Offline & Strict IPC Boundary**:
   - Runtime app must stay completely offline (no CDN scripts, no telemetry, no remote fetches at runtime).
   - Electron IPC and elevated Windows driver scripts (`app/driver.js`) must never accept arbitrary file paths or shell commands from the renderer.
6. **Git Discipline**:
   - Keep PRs focused (one concern per PR). Default merge strategy is **Rebase and merge**.
   - Never run `git push` unless explicitly instructed by the user.

---

## 4. Standard Build & Verification Commands (Aligned with CI)

```sh
# 1. Install JS dependencies (Node.js 22 recommended; matches CI)
cd app && npm ci

# 2. JS unit tests + Desktop & Android web bundle builds
cd app && npm test
cd app && npm run build
cd app && npm run build:android

# 3. Launch Desktop app in Mock Mode (no camera required; works on Win/macOS/Linux)
cd app && LUMIXTOOL_MOCK=1 npm start
# Hot-reload dev mode:
cd app && npm run dev

# 4. Python RAM safety & USB protocol tests (zero third-party Python deps)
python -m unittest discover -s app/python/tests -v
python3 app/python/s5svc.py selftest

# 5. Android JVM unit tests (only when touching android/)
cd android && ./gradlew testDebugUnitTest   # Windows: .\gradlew.bat testDebugUnitTest
```

> **Note on `ELECTRON_RUN_AS_NODE`**: If set in your shell environment, unset it before starting Electron (e.g. `env -u ELECTRON_RUN_AS_NODE npm start` on macOS/Linux; `start.bat` and `scripts/dev.mjs` clear it automatically).

---

## 5. Deep-Doc Router (Read Only What Matches Your Task)

| Task | Read This |
|---|---|
| Contribution rules, single-platform workflow, PR checklist | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| Desktop architecture, packaging (`dist:win` / `dist:mac`), RAM allocator & mock mode details | [`app/README.md`](app/README.md) |
| Windows WinUSB / Zadig driver installation & troubleshooting | [`docs/DRIVER_SETUP.md`](docs/DRIVER_SETUP.md) |
| DC-S5 v2.9 sound table layout, RAM allocation & write gates | [`docs/SOUND_TABLE.md`](docs/SOUND_TABLE.md) |
| DC-S5 v2.9 firmware analysis & verified findings | [`docs/S5_V29_FINDINGS_2026-11-25.md`](docs/S5_V29_FINDINGS_2026-11-25.md) |
| LUT pipeline analysis & experimental camera payloads | [`docs/LUT_ANALYSIS.md`](docs/LUT_ANALYSIS.md) · [`payloads/README.md`](payloads/README.md) |
| CI workflow ground truth | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) |
