# Installation and setup

This guide covers the SideTone extension (main path), the OBS setup, and the standalone
companion app. The SideTone Addons extension host is still being built by Dolfijn004;
until it is available, test with the local host simulation in
[TESTING.md](TESTING.md) or install the zip in your own test host.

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
node scripts/verify-package.mjs release/sidetone-camera-fx-0.1.0.zip --index index.json --version 0.1.0
```

`npm run package:release` writes `release/sidetone-camera-fx-0.1.0.zip`,
`release/sidetone-camera-fx-0.1.0.zip.sha256` and updates the sha256 in root
`index.json`.

### 2. Install in SideTone (once the extension host is available)

1. SideTone reads its index `extensions/index.json` from main. The public entry for
   `sidetone-camera-fx` is only added after this repo and the release are public.
2. For local development SideTone uses a test index and test extension
   (`dev/index.local.json`, `dev/test-extension/`); the same flow is simulated by
   `node scripts/local-install-test.mjs`.
3. The host downloads the zip, verifies manifest, version and sha256, and unpacks it
   into the extension's own folder (`sidetone-extension.json`, `main.mjs`, `icon.png`,
   `overlay/`, `panel/`).
4. A fresh install loads no extension code. Open **Extensions**, install/enable
   **SideTone Camera FX**, and review the two permissions:
   - `obs` — connects to OBS to run the action you chose;
   - `local-overlay` — starts a local server for the overlay in OBS.
   Grant both. If either is refused, the extension shows **Needs setup**
   (`needs_setup`, code `PERMISSION_DENIED`) and opens no port and no OBS connection.
5. After enabling, the detail view shows the extension's HTML panel: status, OBS state,
   overlay URL with a copy button, settings, per-sound editor, test buttons and the
   trigger log.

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
5. Enter the OBS password in the place the shell provides (secret key `obsPassword` in
   our assumed contract; see [SHELL-CONTRACT.md](SHELL-CONTRACT.md)).

### 4. Settings and per-sound choices

- Extension settings live in `extensions.json` under `extensions['sidetone-camera-fx'].settings`
  (15 flat fields: OBS URL/scene/camera source/overlay input name and size, Flashbang
  opt-in and limits, max duration, overlay timing offset, clean plate file, auto-start
  virtual camera, boss name).
- Per-sound choices live under `.perSound[soundId] = { actionId, options }`. No choice
  means the sound does nothing. Use the panel to pick an action (the 16 actions) and the
  action-specific fields from the manifest schema (`flashOpacity`, `flashPulses`,
  `hideSeconds`, `bossName`, `censoredBox.*`, `durationMs`).
- Secrets (`obsPassword`) stay local and never go into a soundpack or profile.

### 5. Clean plate and testing

1. In the panel, leave the camera view, keep the camera still, and press **Capture clean
   plate**. The screenshot of the camera source is stored as
   `<dataDir>/assets/clean-plate.jpg`. Without a clean plate, disappear actions use the
   limited smoke fallback and never cover the camera.
2. Map a sound to an action in the panel and press the test button (per sound or per
   action). The test button uses the same path as a real `sound.play` trigger
   (`source: "ui"`).
3. Flashbang is opt-in: enable it only after confirming the photosensitivity warning.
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
| `flashbangEnabled` | `false` | opt-in, photosensitivity warning |
| `flashMaxOpacity` | 0.65 | 0–0.65 |
| `flashPulses` | 2 | 1–2 |
| `flashCooldownMs` | 1200 | at least 1200 |
| `maxDurationMs` | 15000 | 1000–15000 |
| `overlayOffsetMs` | 0 | −500..500 ms |
| `cleanPlateFile` | `""` | safe basename in `<dataDir>/assets` |
| `autoStartVirtualCam` | `false` | start OBS virtual camera if off |
| `bossName` | `STREAM BOSS` | max 60 chars |

Invalid values are clamped or dropped on every load/save. Inputs are normalised in the
panel and again in the runtime/engine.

## Troubleshooting

| Problem | Check / fix |
|---|---|
| OBS connection fails or auth error | Is the WebSocket server enabled on port 4455? Correct URL/password? Status shows `OBS_AUTH_FAILED` or `OBS_NOT_CONNECTED`; after fixing the password toggle the extension off/on, then press Test |
| Extension shows Needs setup | A permission (`obs` or `local-overlay`) was refused. Grant both and re-enable. No port is opened while refused |
| No overlay / overlay not ready | Is the scene `SideTone Camera FX` active in the virtual camera output? Does the Browser Source `SideTone Camera FX Overlay` show the local overlay URL? Check OBS state in the panel |
| Scene exists already | The engine reuses the scene and existing camera source; only its own Browser Source and stacking order are managed |
| Clean plate fails | Select a valid camera source, make sure OBS shows camera image and the scene is ready, then capture again |
| Virtual camera off | In OBS choose the output/scene `SideTone Camera FX` once and start the virtual camera (or enable `autoStartVirtualCam`) |
| Disappear action only shows smoke | No clean plate yet (safe fallback, camera never hidden). Capture a clean plate |
| No effect on a sound in extension mode | Does the sound have a per-sound choice in the panel? Is Flashbang enabled? Is a long action still running? |
| No sound in standalone mode | Check the binding, SideTone audio output and whether the action was blocked |
| "SideTone not connected" in standalone mode | Is SideTone running the `feat/camera-fx-bridge` branch? Is `SIDETONE_DECK_BRIDGE` not `0`? Same data folder? Is `deck-bridge.json` present? |
| Extension crash or stop mid-action | The overlay clears via dead-man timer and socket close; the camera stays visible. Re-enable/restart |
| OBS password changed | Toggle the extension off/on (the secret is read on activation) |

More: [TESTING.md](TESTING.md), [ACTIONS.md](ACTIONS.md), [SECURITY.md](SECURITY.md),
[SHELL-CONTRACT.md](SHELL-CONTRACT.md).
