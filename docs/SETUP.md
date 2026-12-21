# Installation and setup

This guide covers the SideTone extension (main path), the bundled virtual camera, the
optional OBS setup, and the standalone companion app. Camera FX 0.5.0 targets upstream
`Dolfijn004/Sidetone` `extensions-infrastructure` @ `ff890bc` (v1.2.0): `onEnable(context)`
with `context.secrets.get`, `onDisable()`, `onSignal(signal, { choice, test,
secrets, ... })` and, when the host supports the panel variant, `onPanelMessage(message,
{ post, secrets, getSecret, setSecret, deleteSecret, ... })`. The default manifest has
no `panel` field; PR #25 on `GekkeTovie/soundboard` (`feat/extensions-panel-secrets` @
`a4a2f46`, rebased onto `ff890bc`) adds the sandboxed panel and Test sound picker. See
[VIRTUALCAM.md](VIRTUALCAM.md), [TESTING.md](TESTING.md) and
[FEEDBACK-FOR-DOLFIJN004.md](FEEDBACK-FOR-DOLFIJN004.md).

## Requirements

- Windows 11 x64 (first target; Linux later).
- **OBS Studio 28 or newer** with the built-in WebSocket server (protocol 5.x, default
  `ws://127.0.0.1:4455`).
- SideTone with the extension host (for extension mode) or the fork below (for the
  standalone companion mode).
- Node.js 20+ and npm for development (not needed to run the installed extension
  package).
- Optional: Stream Dock hardware for the standalone companion.

## A. Extension mode (SideTone Addons)

### 1. Build and verify the package (development)

```bash
cd sidetone-camera-fx
npm install
npm run build
npm test
npm run package:release
node scripts/verify-package.mjs release/sidetone-camera-fx-0.5.0.zip --index index.json --version 0.5.0
node scripts/package-release.mjs --panel
node scripts/verify-package.mjs release/panel/sidetone-camera-fx-0.5.0.zip --allow-panel
```

`npm run package:release` writes `release/sidetone-camera-fx-0.5.0.zip`,
`release/sidetone-camera-fx-0.5.0.zip.sha256` and updates the sha256 in root
`index.json`. The optional panel variant goes to `release/panel/` and does not change
`index.json`.

### 2. Install in SideTone (upstream `extensions-infrastructure` or PR #25 branch)

1. SideTone reads its index `extensions/index.json`. The public entry for
   `sidetone-camera-fx` is only added after this repo and the release are public.
2. For local development, test mode reads a local test index and zip
   (`npm run start:extensions` with fixtures in `tests/fixtures/extensions/`).
   `scripts/sidetone-upstream-host-test.mjs` exercises the real upstream 1.2.0 host with
   the default zip; `scripts/sidetone-branch-host-test.mjs` exercises the old panel fork
   checkout (`7007464`). On the rebased PR branch, `npm test` covers the panel, protocol,
   Test choice and UI.
3. The host downloads the zip, verifies manifest, version and sha256, and unpacks it
   into the extension's own folder (`sidetone-extension.json`, `main.mjs`, `icon.png`,
   `overlay/`, `virtualcam/`, and `panel.html` only in the panel variant). The default
   manifest has only the fields upstream 1.2.0 accepts.
4. A fresh install loads no extension code. Open **Extensions**, install/enable
   **Camera FX**, and review the two permissions:
   - `obs` — connects to OBS to run the action you chose;
   - `local-overlay` — starts a local server for the overlay in OBS.
   The branch shows these permissions in plain words with their reasons and passes
   `permissions.has(name)` to the extension. If `obs` or `local-overlay` is missing,
   Camera FX returns `{ status: 'needs_setup' }`: the extension stays on, gets no
   signals and shows no Test button until you fix it and save settings or toggle it.
5. After enabling, the detail view shows the settings form from the manifest `settings`
   schema, the **Secrets** form (declared `obs-password`), the **Per sound** section
   built from `soundSettings`, and the log section. On the panel-capable PR branch (or
   old fork), the panel variant also shows the sandboxed Camera FX panel (`panel.html`:
   live status, overlay URL, Test action, clean plate capture, OBS password set/clear,
   virtual camera status/install/uninstall).

### 3. OBS preparation

1. Open OBS Studio → **Tools → WebSocket Server Settings**.
2. Enable **WebSocket server** (port `4455` by default). Use a strong password and keep
   **Enable authentication** on.
3. Make sure a camera source exists (for example **Video Capture Device**). The
   extension reuses an existing camera source, otherwise picks the first camera input,
   otherwise creates `SideTone Camera` (`dshow_input`).
4. Do not change your program scene. The extension creates or reuses its own scene
   `SideTone Camera FX` with the camera at the bottom and the Browser Source
   `SideTone Camera FX Overlay` above it, then switches your virtual camera output
   manually (once) to that scene.
5. OBS password: on upstream 1.2.0 enter it in the **Secrets** form as `obs-password`
   and press **Save**. On the panel fork you can also type it in the Camera FX panel.
   The host stores it encrypted (`extension-secrets.json` in SideTone userData,
   `safeStorage`/DPAPI on Windows); legacy key `obsPassword` and the
   `SIDETONE_OBS_PASSWORD` environment variable remain fallbacks. The password never
   goes into `extensions.json`, the overlay or logs.

### 4. Settings and per-sound choices

- Extension settings live in `extensions.json` in the record's `settings` object
  (17 flat fields: OBS URL/scene/camera source/overlay input name, size and port,
  Flashbang opt-in and limits, max duration, overlay timing offset, clean plate file,
  auto-start virtual camera, boss name, Test button fallback action).
- Per-sound choices live in `choicesByExtensionId['sidetone-camera-fx'][soundId]` and
  are flat `soundSettings` values: `{ action, durationMs, flashOpacity, flashPulses,
  hideSeconds, bossName, "censoredBox.x/y/w/h" }`. No choice means the sound does
  nothing. Use **Per sound** in the detail view: tick **Use for this sound**, choose
  one of the 16 actions and the extra fields.
- The **Test** button sends `soundId: "test"` with `choice: null` and `test: true`
  when no Test sound is picked; Camera FX runs the action in the `testAction` setting
  (default `element-of-surprise`). Pick a library sound with a saved choice in the Test
  sound list and press **Test**: the host sends that sound's saved choice and Camera FX
  runs it instead. The panel's **Test action** button runs `testAction` and shows a
  notice.
- Secrets stay local in the host secret store and never go into a soundpack or profile.

### 5. Clean plate and testing

1. Contract mode uses the host data folder `extension-data/sidetone-camera-fx/`
   (`context.dataDirectory`). Without a clean plate file under `assets/`, disappear
   actions use the limited smoke fallback and never cover the camera. A configured
   `cleanPlateFile` that is missing makes enable fail with `ASSET_MISSING`. Use
   **Capture clean plate** in the Camera FX panel or in the standalone companion to
   capture one.
2. Save an action for a sound in **Per sound**, enable the extension and press **Test**.
   Without a picked Test sound it runs `testAction`; with a picked sound it runs that
   sound's saved choice. Check the `Recent log` lines in the detail view. A normal sound
   without a choice does nothing.
3. Flashbang is opt-in: enable it only after reading the photosensitivity warning.
   Hard limits: max 65% white, max 2 pulses, cooldown at least 1.2 s.
4. Disable the extension to verify clean shutdown: overlay clears, overlay server stops,
   OBS WebSocket closes; per-sound choices remain.

## B. Standalone companion mode (Electron + Stream Dock bridge)

The companion app uses the same engine and is driven by the SideTone fork dock bridge.

### 1. SideTone fork with dock bridge

```bash
cd sidetone-deck
git switch feat/camera-fx-bridge
npm install
npm run build
npm start
```

The bridge starts with SideTone, listens only on `127.0.0.1` on a free port (or
`SIDETONE_DECK_BRIDGE_PORT`), writes `deck-bridge.json` (`port`, `token`, `pid`) in the
SideTone data folder (`%APPDATA%\Sidetone`, or `SIDETONE_USER_DATA` /
`SOUNDBOARD_USER_DATA`), removes it on clean stop, and can be disabled with
`SIDETONE_DECK_BRIDGE=0`. It is tested with `node --test tests/deck-bridge.test.mjs`,
`npm run typecheck` and `npm run license:check`.

### 2. Start the companion

```bash
cd sidetone-camera-fx
npm install
npm run build
npm start
```

If `npm start` reports a missing Electron binary (npm 11 can block postinstall), run
`node node_modules/electron/install.js`.

The app opens with Camera FX **off**. Enable it in the UI; the local host listens on
`127.0.0.1` with a random port and session token, written temporarily to
`<SideTone data folder>/host.json`.

### 3. Configure

1. Save the OBS WebSocket URL/password in the UI (password encrypted with
   `safeStorage`, or session-only) and connect.
2. Choose the camera source (or leave empty to reuse the first camera / create
   `SideTone Camera`).
3. Clean plate: **Capture clean plate** in the overview.
4. Bindings: in **Links**, map SideTone sounds (from `library.json` / `deck.json`,
   read-only) to actions. Bindings are stored in `camera-effects.json` in the SideTone
   data folder; the first binding for a sound id wins. Unbound sounds behave as before:
   sound only.
5. Test actions with the test buttons and the emergency stop.
6. Set the OBS virtual camera output once to the scene `SideTone Camera FX` (optional:
   `autoStartVirtualCam`).

## Settings reference

Extension settings are flat fields in `extensions.json` (standalone companion uses the
nested form in `camera-effects.json`; defaults are the same):

| Setting | Default | Range / notes |
|---|---|---|
| `obsUrl` | `ws://127.0.0.1:4455` | OBS WebSocket 5 URL |
| `obsScene` | `SideTone Camera FX` | own scene, never an existing user scene |
| `cameraSource` | `""` | existing camera input name, empty = pick first/create |
| `overlayInputName` | `SideTone Camera FX Overlay` | Browser Source name |
| `overlayWidth` / `overlayHeight` | 1280 / 720 | 320–3840 / 240–2160 |
| `overlayPort` | 0 | 0 = free port; 1–65535 fixed local port; a busy port gives `OVERLAY_PORT_IN_USE` |
| `flashbangEnabled` | `false` | opt-in, photosensitivity warning |
| `flashMaxOpacity` | 0.65 | 0–0.65 |
| `flashPulses` | 2 | 1–2 |
| `flashCooldownMs` | 1200 | at least 1200 |
| `maxDurationMs` | 15000 | 1000–15000 |
| `overlayOffsetMs` | 0 | −500..500 ms |
| `cleanPlateFile` | `""` | safe basename in `<dataDirectory>/assets` |
| `autoStartVirtualCam` | `false` | start OBS virtual camera if off |
| `bossName` | `STREAM BOSS` | max 60 chars |
| `testAction` | `element-of-surprise` | action the Test button runs when no Test sound is picked (16 actions) |

Invalid values are clamped or dropped on every load/save. Inputs are normalised in the
settings form and again in the runtime/engine.

## Troubleshooting

| Problem | Check / fix |
|---|---|
| OBS connection fails or auth error | Is the WebSocket server enabled on port 4455? Correct URL/password? The host stores `OBS_AUTH_FAILED` or `OBS_NOT_CONNECTED` as the error code. Save the password again in the Camera FX panel (or check `SIDETONE_OBS_PASSWORD` fallback) and press Test |
| Extension shows Needs setup | `obs` or `local-overlay` is missing from the permissions the host passes in `context.permissions`. Check the manifest permissions; save settings or toggle the extension off/on after a fix |
| Error `INVALID_CONFIG` at enable | Check the settings form values; bad `cleanPlateFile`/config or an invalid panel message uses this code too |
| Error `LOAD_FAILED` | The thrown error had no known code; read the message |
| No overlay / overlay not ready | Is the scene `SideTone Camera FX` active in the virtual camera output? Does the Browser Source `SideTone Camera FX Overlay` show the local overlay URL? Check the OBS scene and sources, the Camera FX panel status/overlay URL and the `Recent log` lines in the detail view |
| Scene exists already | The engine reuses the scene and existing camera source; only its own Browser Source and stacking order are managed |
| Clean plate fails | Select a valid camera source, make sure OBS shows camera image and the scene is ready, then capture again |
| Virtual camera not found | Install it as Administrator via companion **Overview -> Virtual camera -> Install virtual camera** or `virtualcam\install-vcam.cmd` (UAC prompt); check `status-vcam.cmd`. Restart apps that listed cameras |
| Virtual camera shows placeholder only | No writer is running. Press **Start direct camera** in the companion (without OBS), or start OBS Studio's own virtual camera output (not both at once) |
| Virtual camera install fails with error 32 / file in use | Apps that listed cameras have the DLL loaded. The current setup helper renames the old DLL aside, installs the new one and schedules the old copy for deletion at reboot; close camera apps and retry, or reboot to clear `.old` files |
| Virtual camera uninstall leaves an `.old` file | That DLL was loaded by another app; it is deleted at the next reboot |
| Virtual camera off in OBS | In OBS choose the output/scene `SideTone Camera FX` once and start the virtual camera (or enable `autoStartVirtualCam`) |
| Disappear action only shows smoke | No clean plate yet (safe fallback, camera never hidden). Capture a clean plate |
| No effect on a sound in extension mode | Does the sound have a choice in **Per sound** (tick **Use for this sound**)? Is Flashbang enabled? Is a long action still running? |
| No sound in standalone mode | Check the binding, SideTone audio output and whether the action was blocked |
| "SideTone not connected" in standalone mode | Is SideTone running the `feat/camera-fx-bridge` branch? Is `SIDETONE_DECK_BRIDGE` not `0`? Same data folder? Is `deck-bridge.json` present? |
| Extension crash or stop mid-action | The overlay clears via dead-man timer and socket close; the camera stays visible. Re-enable/restart |
| OBS password changed | Save it again in the Camera FX panel (Clear stored password also reconnects) or update `SIDETONE_OBS_PASSWORD`, then press Test or toggle the extension off/on |
| Overlay port in use | Set `overlayPort` back to 0 or close the program that uses the port, then enable again |

More: [TESTING.md](TESTING.md), [ACTIONS.md](ACTIONS.md), [SECURITY.md](SECURITY.md),
[SHELL-CONTRACT.md](SHELL-CONTRACT.md).
