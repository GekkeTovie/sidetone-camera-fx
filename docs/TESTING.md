# Testing, evidence and live checklist

## Commands

```bash
cd sidetone-camera-fx
npm test                  # build + node --test tests/*.test.mjs
npm run typecheck         # strict TypeScript, no emit
npm run package:release   # bundle main.mjs, build release/sidetone-camera-fx-0.6.0.zip + .sha256, update index.json
node scripts/verify-package.mjs release/sidetone-camera-fx-0.6.0.zip --index index.json --version 0.6.0
node scripts/local-install-test.mjs        # older local shell simulation (53 checks)
node scripts/sidetone-upstream-host-test.mjs   # real upstream extensions-infrastructure @ ff890bc (v1.2.0)
SIDETONE_BRANCH_DIR="C:/Users/TovieIT/PC Chats/Sidetone" node scripts/sidetone-branch-host-test.mjs
# virtual camera rebuild and evidence scripts:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/build-virtualcam.ps1
CFX_FFMPEG="<path to ffmpeg.exe>" node_modules/electron/dist/electron.exe scripts/capture-vcam-evidence.cjs
```

All automated tests use local resources only: `node:test`, a real WebSocket mock OBS
server (`scripts/mock-obs.mjs`), fake SideTone service/shell and a real overlay
WebSocket client. The real-app panel check additionally needs the Sidetone desktop
test build and a running mock OBS.

## Current test status (measured 26 December 2026)

- `npm test`: **118 tests, 118 pass, 0 fail** (includes extraction and execution of
  the release zip `main.mjs` against mock OBS and overlay; the manifest test also
  checks that the root `panel.html` copy no longer assumes a detail-dialog placement).
- `npm run typecheck`: pass.
- `node scripts/local-install-test.mjs`: **53 passed, 0 failed** (saved in
  `dev/local-install-test-output.txt`).
- `node scripts/sidetone-upstream-host-test.mjs` against real
  `upstream/extensions-infrastructure` @ `ff890bc` (v1.2.0) and the default release
  zip: **15 passed, 0 failed**.
- `SIDETONE_BRANCH_DIR=<checkout> node scripts/sidetone-branch-host-test.mjs`
  against the current upstream host: **64 passed, 0 failed** on
  `sidetone-upstream/extensions-infrastructure` @ `5fded19` (also in
  `sidetone-upstream/main` @ `50eb0f9` and tag `v1.3.0`), saved in
  `dev/branch-host-test-ext-5fded19.txt` and `dev/branch-host-test-output.txt`.
  Earlier runs on `main @ 7b21693` and `extensions-infrastructure @ 3b3693a` are saved
  in `dev/branch-host-test-main-7b21693.txt` and `dev/branch-host-test-ext-3b3693a.txt`.
  This includes 0.6.0 `savePreset`, `deletePreset` and `testPreset` through the real
  panel relay, the 1.3.0 sidebar panel, the safe panel host API and the 1.2.0
  update/rollback and icon host code; the script also supports the old
  `createExtensionSecretStore` host.
- **Real Sidetone 1.2.0 desktop test app** (`.test-profile` with mock OBS on port
  4455): panel 0.6.0 showed `Ready`; the panel saved a green preset to
  `extension-data/sidetone-camera-fx/camera-fx-presets.json`; Test on overlay reached
  a real overlay WebSocket client with `actionId: custom`, `durationMs: 1200`.
  Evidence: `docs/evidence/app-panel-real.png`, `_app-panel-evidence.json`. The real
  desktop app run on 1.3.0 itself is not done yet; the host code path is covered by
  the branch-host test on `5fded19`.
- **Panel and sync evidence:** `docs/evidence/panel-*.png`,
  `_panel-capture.json`, `custom-green-frame.png`, `_custom-sync-evidence.json`.
- `node scripts/verify-package.mjs` on the 0.6.0 zip: OK.
- Full rebased Sidetone branch (`feat/extensions-panel-secrets` @ `a4a2f46`):
  `npm run typecheck` pass and `npm test` **583 tests, 583 pass, 0 fail**.

| Test file | Count | What it proves |
|---|---:|---|
| `tests/core.test.mjs` | 27 | 16 actions, Flashbang safety, CueGate, config normalisation/save |
| `tests/obs.test.mjs` | 12 | OBS WebSocket 5 handshake/auth, safe requests, setup, screenshots, no forbidden requests |
| `tests/overlay.test.mjs` | 13 | overlay protocol, dead-man timer, flash bounds, all 16 drawings |
| `tests/host.test.mjs` | 16 | standalone CameraHost, deck cues, OBS setup, overlay disconnect, slow screenshot |
| `tests/sidetone-client.test.mjs` | 4 | dock-bridge connection/token, read-only data access |
| `tests/e2e.test.mjs` | 3 | end-to-end standalone flow with mock OBS and overlay |
| `tests/extension.test.mjs` | 9 | extension runtime activation/signals/errors/refusals |
| `tests/panel.test.mjs` | 7 | legacy preview panel helpers and safety limits |
| `tests/manifest.test.mjs` | 8 | manifest/index/package verification, secrets, optional panel, virtualcam package files |
| `tests/contract.test.mjs` | 9 | adapters for upstream `secrets.get` and legacy fork secret API, panel messages, Test choice, virtual camera actions |
| `tests/local-install.test.mjs` | 1 | runs the local shell simulation (53 checks) |
| `tests/package-runtime.test.mjs` | 1 | installs the release zip and runs bundled `main.mjs` against mock OBS |

## Real host tests

`scripts/sidetone-upstream-host-test.mjs` extracts the real
`Dolfijn004/Sidetone` `upstream/extensions-infrastructure` code at `ff890bc`
(v1.2.0), bundles it with esbuild, and loads the default release zip through the
real manager with a fresh profile, local fixture fetch, password-protected mock
OBS and fake overlay. It proves: upstream validator accepts the manifest with
`secrets` and **no `panel`**; install/package contents including bundled filter
binaries, source, licences and helpers; encrypted `obs-password`; settings form;
enable with `context.secrets.get` and `[vcam]` status log; Browser Source creation;
Test action (`za-warudo`) plus OBS screenshot; mapped `sound.play` choice; toggle
off; removal; no password in logs.

`scripts/sidetone-branch-host-test.mjs` proves the fork panel branch: install,
invalid manifest refusal, panel iframe/CSP/relay, panel password set/clear,
Test button and chosen-sound Test choice, per-sound choices, `sound.play`, toggle
off/on, all known error codes, `needs_setup`, log buffer and secret store, and no
forbidden OBS requests. It calls the real manager/panel/secret functions (same as
IPC handlers) but does not open the Sidetone window.

## Real Windows virtual camera evidence

Details and limitations: [VIRTUALCAM.md](VIRTUALCAM.md). Summary of what was run
and observed on 20-21 December 2026:

- Bundled build `scripts/build-virtualcam.ps1` exit 0: `obs-virtualcam-module64.dll`
  (229888 bytes), `obs-virtualcam-module32.dll` (185856), `camera-fx-vcam-writer.exe`
  (162304), `camera-fx-vcam-setup.exe` (214528; rebuilt with locked-DLL replace),
  `placeholder.png` (314050).
- Elevated install: status JSON `installed:true, complete:true, dll64Exists:true,
  dll32Exists:true, directShow64:true, directShow32:true`; HKLM and WOW6432Node
  CLSID/DirectShow keys present.
- ffmpeg DirectShow: lists `OBS Virtual Camera`; options `Video Output` pin with
  `nv12/yuv420p/yuyv422 1280x720 fps=30`.
- Placeholder capture: `docs/evidence/vcam-placeholder.png`.
- Real companion direct pipeline (Electron CameraHost + DirectVirtualCam, real
  Logitech StreamCam 1280x720 @ 15 fps, 61 frames total, 42 during `boss-intro`):
  `docs/evidence/vcam-live-camera.png`, `docs/evidence/vcam-boss-intro-effect.png`
  (camera image + BOSS/STREAM BOSS card and health bar), reference
  `docs/evidence/vcam-physical-camera.png`, data `docs/evidence/vcam-capture.json`.
- Elevated uninstall: status `installed:false`, target folder removed, CLSID key
  gone, ffmpeg no longer lists the device.
- Reinstall after uninstall: first attempt failed with Windows error 32 because
  other running apps had loaded `obs-virtualcam-module64.dll`; fixed in
  `vcam-setup.cpp` (rename loaded DLL aside, copy new DLL, schedule old for reboot
  deletion); rebuilt elevated reinstall succeeded, status complete/registered and
  ffmpeg listed the device again. Old `.old` copy remains until reboot.

## Mock OBS

`scripts/mock-obs.mjs` is a real WebSocket server that mimics OBS WebSocket 5:
Hello/Identify/Identified with optional password, safe requests, in-memory
scene/input state, valid JPEG screenshot, and failure injection. It proves
protocol/order/idempotence/safety, not real OBS rendering.

## Not live tested

- **Real OBS Studio**: not installed; scene, Browser Source rendering and real
  OBS virtual camera output are untested.
- **Windows Camera app**: not installed on this PC (`Get-AppxPackage *Camera*` is
  empty and Start-menu launch failed). DirectShow visibility is proven with ffmpeg;
  check the Camera app on a PC that has it.
- **Real SideTone Electron window**: the 0.6.0 panel was opened and clicked in the
  Sidetone 1.2.0 desktop test app against mock OBS, including preset save and Test on
  overlay. The host's live log section and per-sound Test select were not clicked in
  the app; their flows are covered by the branch-host test.
- **Bundled virtual camera inside the real Sidetone Electron window**: the evidence
  runs the companion CameraHost/DirectVirtualCam under Electron directly.
- **Physical Stream Dock / HID** and dock-bridge on real hardware.
- A **signed DLL/installer** and legal review of the GPL distribution.

## Manual live checklist (Merlijn)

1. `npm test`, `npm run typecheck`, package verification, both real host tests and
   `node scripts/local-install-test.mjs` are green.
2. Install the virtual camera from the companion **Overview -> Virtual camera ->
   Install virtual camera** (UAC) or `virtualcam\install-vcam.cmd` as admin. Check
   `status-vcam.cmd` shows complete/registered.
3. Start the companion writer with **Start direct camera**, open Discord or a
   camera test site and pick `OBS Virtual Camera`; trigger a mapped sound and save a
   real captured frame. Stop the writer before using OBS Studio's own virtual camera
   output.
4. Open the Windows Camera app (on a PC that has it), switch to `OBS Virtual Camera`
   and confirm the placeholder or live image. Restart apps that listed cameras after
   installing/removing.
5. Test **Uninstall** and reinstall; if an app still holds the DLL, confirm the
   install succeeds and the old `.old` file disappears after reboot.
6. In the real Sidetone Electron window with the fork panel host, install the panel
   variant zip, enable Camera FX, save `obs-password` in the Secrets form (or panel),
   press Test with and without a chosen sound, and check the virtual camera buttons
   and logs. On upstream 1.2.0 without panel support, use the settings/secrets form
   and the companion/CLI for the virtual camera.
7. Check GPL obligations (source, licences, notices) and get legal review before a
   public release; sign the DLL/helper binaries for distribution.
