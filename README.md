# SideTone Camera FX

SideTone Camera FX is an extension for SideTone that plays original camera-effect
overlays on top of a live camera in OBS. It reacts to the SideTone `sound.play` signal:
when a sound with a per-sound choice plays, the chosen camera action fires in the OBS
scene `SideTone Camera FX`. The camera stays live underneath; effects are drawn in a
local Browser Source above it.

The same shared engine also runs as a standalone companion app (Electron) for the Stream
Dock via a dock bridge. Both modes use one engine (`src/engine/camera-engine.ts`), one
set of 16 action definitions (`src/core/actions.ts`) and one overlay (`src/overlay/`).

## What is new in 0.6.0: the guided panel, own effects and green-screen sync

The release `panel.html` is a full visual redesign in the SideTone/Lumen ink-and-amber
desk style. It follows one route in seven steps: **Start** (what is missing and the one
next step), **Effects** (searchable gallery with thumbnails and an animated preview),
**My effects** (make and save your own preset with a live preview), **Sound sync**
(timing diagram, the exact chroma green `#00b140` and recent sounds with their effect),
**Virtual camera**, collapsed **Advanced** (connection, OBS password, flash warning) and
**Activity** (plain-language log). It fits 1280x720 and stacks at narrower widths,
supports keyboard navigation and reduced motion, and keeps all inline CSS/JS with no
network access.

- **Custom Effect (17th choice, not a 17th built-in action).** Built-in actions stay 16.
  `choice: { action: "custom", preset: "my-effect" }` resolves a saved preset. Presets
  live in the extension data folder `camera-fx-presets.json` (and in
  `camera-effects.json` under `presets` in the companion). The panel can create, edit,
  duplicate, save, delete and test a preset without code or JSON. The editor exposes
  name, up to 48 characters of headline text, up to 80 characters of subtext, layout
  (banner, lower-third badge or green screen), background (dark, chroma green or
  transparent), text and accent colours, duration (300 to 15000 ms) and timing offset
  (-500 to 500 ms). Text is drawn as plain Canvas text only; no HTML, CSS or scripts are
  accepted or stored. Values are escaped, length-capped and clamped on the panel and
  again in the extension.
- **Green-screen sync.** For the whole effect window the overlay fills the 1280x720
  canvas with the exact solid colour `#00b140` (no fade on the green) and clears when
  the effect ends on the sound signal. In OBS, add a Chroma Key filter to the Browser
  Source `SideTone Camera FX Overlay` and set Key Color to `#00b140`. Camera FX cannot
  add or change OBS filters safely: the allowed OBS requests do not include filter
  changes, so that one-time step stays in OBS.
- **Timing sync.** `overlayOffsetMs` now works from -500 to 500 ms. Positive values
  delay the visual (`startAt` in the future); negative values let the visual hit sooner
  by sending `advanceMs` so the overlay starts partway through the effect and ends
  earlier. A per-sound `overlayOffsetMs` wins over the preset offset, which wins over
  the global setting. The panel's Sound sync tab visualises this and My effects edits
  the preset offset.
- **Sound linking.** SideTone keeps per-sound choices on its Extensions page under
  Camera FX > **Per sound**. Camera FX 0.6.0's panel does not call the host's newer
  panel library/choice requests yet; it shows sounds that have reached Camera FX with
  their chosen effect and a Test sound button. See the issue #1 status in
  [docs/FEEDBACK-FOR-DOLFIJN004.md](docs/FEEDBACK-FOR-DOLFIJN004.md).
- **Companion parity.** The stand-alone app stores the same presets under `presets` in
  `camera-effects.json`, can add/duplicate/edit/delete them under Settings, and a
  binding can be `{ soundId, actionId: "custom", preset: "code" }` under Bindings.

- **Version:** `0.6.0` (manifest, package, tag `v0.6.0`).
- **Repo:** `GekkeTovie/sidetone-camera-fx` (public since 22 December 2026).
- **Licence:** GPL-3.0-only (bundled OBS virtual camera module: GPL-2.0, libdshowcapture: LGPL-2.1).
- **Target contract:** upstream `Dolfijn004/Sidetone` `main` at `6753a38` (`v1.5.0`, 30
  Dec; the extension host files and index are unchanged since `50eb0f9` at 24 Dec, after
  the `v1.3.0` tag at `61562cb`) and `extensions-infrastructure` at `5fded19` (22 Dec,
  safe panel host API). PR #25 (panels, secrets, Test sound picker) and PR #26
  (Camera FX index entry) are merged. Commit `3b3693a` removed Camera FX from the public
  index while it was in development; `main`, `v1.5.0`, `v1.3.0` and
  `extensions-infrastructure` still list only Webhook. SideTone 1.3.0 (`8fa3262`) shows an installed extension with
  a `panel` as a sidebar item under Deck and an `Open Camera FX` button in the detail
  dialog. The release manifest declares the sandboxed `panel` and every release zip
  includes `panel.html`. The local panel copy was updated on 26 Dec 2026 for the
  sidebar placement; the published 0.6.0 zip still has the earlier detail-dialog
  wording.
- **Branch `feat/panel-host-requests`:** based on local `main` at `d0aae72`. It wires the
  panel to the SideTone 1.3 `sidetone.*` host requests: Sound sync → Sound links
  (library pages, draft preview, save/clear a link, open Per sound) and Advanced →
  Default sound timing (`overlayOffsetMs`). Not released yet; version stays 0.6.0.
  [docs/INDEX-RE-ADD.md](docs/INDEX-RE-ADD.md) holds the question and the prepared
  index change for Dolfijn.
- **Status:** version 0.6.0, package built and verified; tests green: `npm test`
  (`118 passed, 0 failed`), `npm run typecheck` pass, real host test against
  `extensions-infrastructure @ 5fded19` (`64 passed, 0 failed`; saved in
  `dev/branch-host-test-ext-5fded19.txt`) and the panel opened in the real Sidetone
  1.2.0 desktop test app against mock OBS (saved a preset and tested it on the real
  overlay server). The bundled OBS Virtual Camera was registered, captured through
  DirectShow with real frames from the companion writer (`boss-intro` effect on a
  live Logitech StreamCam image), uninstalled and reinstalled on Windows. **Not yet
  tested with real OBS Studio, in the Windows Camera app (not installed on this PC)
  or with a signed DLL.** See [docs/TESTING.md](docs/TESTING.md) and
  [docs/VIRTUALCAM.md](docs/VIRTUALCAM.md).

## How the real SideTone host calls Camera FX

The branch contract is in `EXTENSIONS.md`; the summary for Camera FX is in
[docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md).

1. The host installs `sidetone-camera-fx-0.6.0.zip` from the index / GitHub Release,
   checks the manifest, version and sha256, and unpacks it under
   `extensions/sidetone-camera-fx/`. Upstream 1.3.0 (`5fded19`) validates the manifest
   with the `panel` field.
2. When the user turns the extension on, the host imports `main.mjs` and calls
   `await onEnable(context)` with `context = { id, version, directory, dataDirectory,
   settings, permissions, secrets, log }` (upstream 1.3.0; the older fork also passed
   top-level `getSecret`, `setSecret`, `deleteSecret`). Camera FX checks
   `permissions.has('obs')` and `permissions.has('local-overlay')` (a missing permission
   returns `{ status: 'needs_setup' }`), reads the OBS password from the host secret
   store (`context.secrets.get('obs-password')`, with legacy key `obsPassword` and
   `SIDETONE_OBS_PASSWORD` fallback), starts its local overlay server and connects to OBS
   WebSocket. If startup fails (for example OBS is closed, the password is wrong or the
   overlay port is busy), `onEnable` throws an Error with the agreed `code` and the
   host shows `Error` with that code and the toggle off. `onEnable` also logs the
   bundled virtual camera registration status (`[vcam] ...`).
3. SideTone sends `onSignal(signal, { choice, test, dataDirectory, permissions, log })`
   for each `sound.play` signal from a sound that matches `sounds` (`"any"`). `choice`
   is the saved `soundSettings` object for that sound, or `null` when the sound has no
   choice. `test` is `true` only for the Test button.
4. Camera FX acts only when `choice` is an object with a valid `action`. A sound without
   a choice does nothing and does not touch OBS or the overlay.
5. The host's **Test** button sends `soundId: "test"`, `name: "Test"`, `source: "ui"`,
   `choice: null`, `test: true` when no Test sound is picked, and Camera FX runs the
   action in the `testAction` setting (default `element-of-surprise`). When a Test sound
   with a saved choice is picked, the host sends that choice instead and Camera FX runs
   it.
6. Turning the extension off calls `onDisable()`. The OBS WebSocket closes, the overlay
   server stops, pending timers and overlay state are cleared, and the overlay page
   clears immediately.
7. When the host supports the panel, the detail view shows the sandboxed HTML panel from
   `panel.html` (iframe
   `sandbox="allow-scripts"`, strict CSP) with status, overlay URL, Test action, clean
   plate capture, OBS password set/clear and virtual camera status/install/uninstall.
   The panel talks to `onPanelMessage(message, { post, secrets, getSecret, setSecret,
   deleteSecret, ... })` through a validated relay. The OBS password can be entered in
   the host's Secrets form or in the panel (declared as `obs-password`).

Settings and per-sound choices use the host's own forms from the manifest `settings`
and `soundSettings` JSON Schemas, and the OBS password lives in the host secret store
(`extension-secrets.json`, encrypted with `safeStorage`/DPAPI), never in settings or the
log. The old preview panel (`src/panel/`) and the older `activate(context)` export stay
in the repo for local preview and tests only. Remaining requests for Dolfijn are in
[docs/FEEDBACK-FOR-DOLFIJN004.md](docs/FEEDBACK-FOR-DOLFIJN004.md).

### Standalone companion mode (Stream Dock)

The companion app in `src/main.ts` + `src/ui/` uses the same engine and is driven by a
dock bridge in the SideTone fork (`sidetone-deck/electron/deck-bridge.ts`, branch
`feat/camera-fx-bridge` in `GekkeTovie/soundboard`). SideTone writes `deck-bridge.json`
(`port`, `token`, `pid`) in its data folder; the companion answers `deck-cue` with
`cue-result` and gets `deck-go` when SideTone forwards the press and plays the sound.
Bindings in this mode live in `camera-effects.json` in the SideTone data folder.

## Repository layout

```
sidetone-extension.json     manifest (repo root and zip root)
panel.html                  sandboxed host panel (included in the release zip, self-contained)
virtualcam/                 bundled OBS Virtual Camera source, DLLs, writer, setup helper
icon.png                    extension icon (zip root)
index.json                  prepared index entry (repo public; not in SideTone's index yet)
src/contracts.ts            all shared types (extension, panel, engine, protocol)
src/core/                   actions.ts (16 actions), config.ts, state.ts (CueGate)
src/engine/camera-engine.ts shared engine: overlay HTTP/WS server, OBS manager calls, cue gate
src/host/                   ObsClient/ObsManager (WebSocket 5), standalone CameraHost wrapper, SideTone dock-bridge client
src/extension/entry.ts      main.mjs entry: onEnable/onDisable/onSignal/onPanelMessage (real contract) + activate (local shell)
src/extension/contract-host.ts  adapter from the real host API and secret store to the shared runtime
src/extension/              runtime.ts, shell-adapter.ts, settings.ts, storage.ts, mock-shell.ts
src/panel/                  old preview panel for local preview/tests only (not in the zip)
src/overlay/                overlay.html/js/css + engine.js (Canvas 2D visuals, dead-man timer, no audio)
src/ui/, src/main.ts, src/preload.ts   standalone companion (Electron)
dev/                        local test index, test extension, harness outputs, OBS checks
docs/                       SHELL-CONTRACT, FEEDBACK-FOR-DOLFIJN004, OBS-VIRTUALCAM-PLAN, SETUP, ACTIONS, TESTING, SECURITY, CONTRACTS, evidence/
scripts/                    package-release, verify-package, local-install-test, sidetone-branch-host-test, mock-obs, capture-evidence
tests/                      node:test suites
```

Runtime flow with the real branch host:

```
Sidetone extensions host (extensions-infrastructure @ 5fded19)
  |  onEnable(context) / onSignal(signal, { choice, test, ... }) / onPanelMessage(message, ctx) / onDisable()
  v
main.mjs (bundled src/extension/entry.ts)
  -> contract-host.ts (in-memory shell adapter; settings, choice, data folder, permissions, log from the host)
  -> runtime.ts (CameraFxExtensionRuntime)
  -> CameraEngine (shared)
       |- local HTTP + WS overlay server on 127.0.0.1:<random port> (token protected)
       |- OBS WebSocket 5 client -> scene "SideTone Camera FX" + Browser Source
       `- CueGate -> overlay cue/start/stop/panic
```

## Manifest (`sidetone-extension.json`)

The branch manifest validator rejects unknown fields. Camera FX uses exactly these fields:

| Field | Value |
|---|---|
| `id` | `sidetone-camera-fx` |
| `name` | `Camera FX` |
| `version` | `0.6.0` |
| `description` | `OBS camera effects triggered by sounds, with bundled OBS Virtual Camera source, filter and installer` |
| `icon` | `icon.png` (repo root and zip root) |
| `entry` | `main.mjs` (ESM bundle, only Node builtins + bundled `ws`; no `npm install` in the extension folder) |
| `secrets` | `[{ "name": "obs-password", "title": "OBS WebSocket password", "description": "…" }]` (upstream name rules: lowercase and hyphens only) |
| `panel` | `panel.html` (self-contained HTML, max 512 KB, included in every release zip) |
| `permissions` | `[{ "name": "obs", "reason": "Connects to OBS to run the action you chose." }, { "name": "local-overlay", "reason": "Starts a local server for the overlay in OBS." }]` |
| `triggers` | `["sound.play"]` |
| `sounds` | `"any"` (the user maps any sound to any action) |
| `settings` | JSON Schema for the extension settings form (17 fields) |
| `soundSettings` | JSON Schema for the per-sound form (11 fields) |

Extension settings (flat, saved by SideTone in `extensions.json`):
`obsUrl` (`ws://127.0.0.1:4455`), `obsScene` (`SideTone Camera FX`), `cameraSource` (`""`),
`overlayInputName` (`SideTone Camera FX Overlay`), `overlayWidth` (`1280`, 320–3840),
`overlayHeight` (`720`, 240–2160), `overlayPort` (`0` = free port, 0–65535),
`flashbangEnabled` (`false`, opt-in with photosensitivity warning), `flashMaxOpacity`
(0–0.65, default 0.65), `flashPulses` (1–2, default 2), `flashCooldownMs` (≥ 1200,
default 1200), `maxDurationMs` (1000–15000, default 15000), `overlayOffsetMs` (−500..500),
`cleanPlateFile`, `autoStartVirtualCam` (`false`), `bossName` (`STREAM BOSS`),
`testAction` (16 action ids, default `element-of-surprise`, used when Test is pressed
without a chosen sound). `soundSettings.action` additionally accepts `custom`; the
17th choice is resolved through `preset` or the bundled presets. `obsPasswordFile` is gone; the OBS password lives in the host
secret store.

Per-sound fields from `soundSettings` (all optional except the default `action`, and the
engine clamps them again): `action` (the 16 action ids plus `custom`, default
`element-of-surprise`), `preset` (preset code, max 40 characters, used with `custom`),
`overlayOffsetMs` (optional integer -500 to 500, no default so an empty field does not
override a preset offset),
`durationMs` (100–15000, no default so the action default applies when empty), Flashbang
`flashOpacity` (0.05–0.65) and `flashPulses` (1–2), Instant Transmission `hideSeconds`
(2–8), Boss Intro `bossName`, Censored `censoredBox.x/y/w/h` (0–1, w/h > 0). The branch
form saves a flat choice object, for example
`{ "action": "you-died", "durationMs": 3000, "flashOpacity": 0.65, ... }`; the runtime
normalises it to the engine shape and still accepts the older `{ actionId, options }`
shape from local data.

## Release package and index

`npm run package:release` bundles `main.mjs`, copies the manifest, `icon.png`,
`panel.html`, overlay assets, the complete `virtualcam/` folder (source, licences, DLLs,
writer, setup helper and docs), README, LICENSE and a minimal `package.json` into
`release/sidetone-camera-fx-0.6.0.zip`, writes
`release/sidetone-camera-fx-0.6.0.zip.sha256` (`<sha256>  <filename>`) and updates
`index.json` with the same sha256. The zip root contains:

```
sidetone-extension.json
main.mjs
panel.html
icon.png
overlay/{overlay.html, overlay.js, overlay.css, engine.js}
virtualcam/{bin,obs-studio,writer,setup,README.md,THIRD-PARTY-NOTICES.md,*.cmd}
README.md, LICENSE, package.json
```

Check the current hash (it changes whenever the zip is rebuilt after a source or doc
change):

```bash
cd sidetone-camera-fx
npm run build
npm run package:release
node scripts/verify-package.mjs release/sidetone-camera-fx-0.6.0.zip --index index.json --version 0.6.0
sha256sum release/sidetone-camera-fx-0.6.0.zip
cat release/sidetone-camera-fx-0.6.0.zip.sha256
cat index.json
```

`index.json` in this repo is the prepared entry (`schemaVersion: 1`, `extensions[0]` with
`repo`, `releaseTag: v0.6.0`, `asset`, `sha256`). Dolfijn's public index is
`extensions/index.json` in `Dolfijn004/Sidetone` on `main`. The repo and v0.6.0
release are public now, but the public index on `main`, `v1.3.0` and
`extensions-infrastructure` still contains only Webhook. Re-adding Camera FX is a
Dolfijn/Merlijn decision. During development the local test index
(`dev/index.local.json`) is used.

## `sound.play` signal

SideTone sends this payload (validated by the branch):

```json
{
  "type": "sound.play",
  "soundId": "abc123",
  "name": "Flashbang",
  "tags": ["meme"],
  "volume": 0.8,
  "source": "deck",
  "timestamp": 1766172000000
}
```

`source` is one of `deck`, `hotkey`, `ui`, `preview`. `volume` is 0..1. `timestamp` is
ms since epoch. The host also passes `{ choice, test, dataDirectory, permissions, log }`:
`choice` is the saved `soundSettings` object for that sound or `null` when the sound has
no choice, and `test` is `true` only for the Test button. Camera FX uses `timestamp` (or
receipt time when absent/implausible) for latency, and `name`/`source` for the log.

## Per-sound storage (`extensions.json`)

SideTone owns `extensions.json` in its user data folder. The branch shape has
`version: 1`, a list of installed extensions and a top-level `choicesByExtensionId`
object that keeps per-sound choices per extension id across reinstall. Each record has
`id`, `name`, `description`, `version`, `enabled`, `installedAt`, `source`, `status`,
optional `error`, `settings` and a `choices` copy. Per-sound choices are never stored in
a soundpack or `library.json`; disabling or removing the extension keeps them. The older
fallback `FileExtensionStorage` used by the local shell simulation keeps its own layout
(`schemaVersion`, `extensions` map with `perSound`); it is for tests and the standalone
dev flow only.

## Test button and status mapping

- The Test button is available for an on and ready extension. It calls
  `manager.testSignal(id)`, which sends `sound.play` with `soundId: "test"`, `name:
  "Test"`, `tags: []`, `volume: 0.8`, `source: "ui"`, `choice: null` and `test: true`.
  Camera FX runs `settings.testAction`. With a chosen sound in the Test sound list, the
  host sends that sound's saved choice and Camera FX runs it instead. A normal sound
  with `choice: null` and `test: false` runs no action.
- The host owns the status `off | ready | needs_setup | error`. Camera FX returns
  `{ status: 'needs_setup' }` from `onEnable` when `obs` or `local-overlay` is missing.
  Startup failures and signal failures throw an Error with `code` (one of
  `OBS_NOT_CONNECTED`, `OBS_AUTH_FAILED`, `OVERLAY_PORT_IN_USE`, `INVALID_CONFIG`,
  `ASSET_MISSING`) and `recoverable: true`; the host keeps that code, sets `error` with
  the toggle off for `onEnable`, and keeps the extension `ready` with a last error for
  `onSignal`. The internal runtime (used by the local shell simulation) still produces
  the full `{ state, code, message, recoverable }` report.
  - **OBS password:** stored in the host secret store as secret `obs-password` (upstream
  name rules) through `context.secrets.get`; legacy fork key `obsPassword` and
  `SIDETONE_OBS_PASSWORD` still work as fallback. The panel can save or clear it and
  reconnects OBS. The password never goes into `extensions.json`, the overlay or the
  log.
- **Data folder:** the host passes `context.dataDirectory`
  (`extension-data/sidetone-camera-fx/`), kept across reinstall and removal. Camera FX
  keeps `assets/` (clean plate) there.
- **Log:** Camera FX writes action results and startup failures through
  `context.log()`; SideTone shows them as `[extensions:sidetone-camera-fx] ...` lines
  and keeps the last 20 lines in the detail view.

## Virtual camera (bundled, works without OBS Studio)

Camera FX 0.6.0 ships OBS Studio 33.0.3's own `virtualcam-module` (GPL-2.0, x64 and
x86) with complete source and licences, under `virtualcam/`. It registers as
`OBS Virtual Camera` and uses the standard `OBSVirtualCamVideo` shared memory. See
[docs/VIRTUALCAM.md](docs/VIRTUALCAM.md) and
[virtualcam/THIRD-PARTY-NOTICES.md](virtualcam/THIRD-PARTY-NOTICES.md).

- **Install / uninstall:** companion **Overview -> Virtual camera -> Install virtual
  camera** / **Uninstall**, or run `virtualcam\install-vcam.cmd` /
  `uninstall-vcam.cmd` as Administrator (UAC prompt). Status: `status-vcam.cmd` or
  `camera-fx-vcam-setup.exe status --json`. The helper copies to
  `%ProgramFiles%\SideTone Camera FX\virtualcam` and registers both COM DLLs.
- **Without writer:** the filter shows `placeholder.png`.
- **With writer:** companion **Start direct camera** launches the bundled
  `camera-fx-vcam-writer.exe`; the hidden Electron capture page copies the real camera
  `getUserMedia` and the same overlay controller into frames and the native writer
  converts RGBA to NV12 in `OBSVirtualCamVideo`. No OBS Studio is needed for the camera
  output. Stop the writer before using OBS Studio's own virtual camera output (one
  writer at a time).
- **Locked DLL:** running apps that listed cameras keep the DLL loaded. The helper
  renames the old DLL aside, copies the new one and schedules the old copy for deletion
  at the next reboot; restart apps that listed cameras after an install or removal.

## OBS setup (optional, when OBS Studio is used)

- Scene: `SideTone Camera FX` (created or reused; no existing user scene is changed).
- Camera source: an existing camera input is reused if present, otherwise the first
  camera input is used, otherwise `SideTone Camera` is created. The camera stays enabled
  at the bottom of the scene.
- Browser Source: `SideTone Camera FX Overlay`, above the camera, with the local overlay
  URL (`http://127.0.0.1:<port>/overlay.html?token=...`), 1280×720 (configurable), 60 fps,
  no audio.
- OBS WebSocket 5 on `ws://127.0.0.1:4455` (configurable). Only safe OBS requests are
  used; see [docs/SECURITY.md](docs/SECURITY.md).
- For OBS output, choose the scene `SideTone Camera FX` once in OBS's virtual camera
  output. The extension only reads `GetVirtualCamStatus` and optionally starts it
  (`autoStartVirtualCam`).

## Actions (16)

All 16 visuals are original procedural Canvas 2D drawings in `src/overlay/`. No
copyrighted memes, anime frames or sounds are shipped. Togi Sunflower is an original
placeholder visual; use your own clip and an own/free sound.

| # | id | Name | Duration | Second trigger | Needs |
|---:|---|---|---:|---|---|
| 1 | `flashbang` | Flashbang | 800 ms | restart | opt-in; max 65% white, max 2 pulses, cooldown ≥ 1200 ms |
| 2 | `element-of-surprise` | ELEMENT OF SURPRISE | 1500 ms | restart | — |
| 3 | `naruto-disappear` | Naruto Disappear | 2000 ms | restart | clean plate, screenshot; safe smoke fallback |
| 4 | `wood-log` | Wood Log Substitution Jutsu | 2500 ms | ignore | clean plate; fallback |
| 5 | `instant-transmission` | Dragon Ball Instant Transmission | 1200 + hideSeconds + 800 ms | ignore | clean plate; hideSeconds 2–8 |
| 6 | `emergency-meeting` | Emergency Meeting | 3500 ms | ignore | screenshot |
| 7 | `za-warudo` | ZA WARUDO (Time Stop) | 5000 ms | ignore | screenshot |
| 8 | `you-died` | YOU DIED | 3000 ms | ignore | screenshot |
| 9 | `fake-bsod` | Fake Blue Screen (BSOD) | 3000 ms | ignore | — |
| 10 | `rage-quit` | Rage Quit / Table Flip | 2000 ms | restart | — |
| 11 | `anime-power-up` | Anime Power-Up (Speed Lines) | 2500 ms | ignore | — |
| 12 | `buffering` | Buffering / Lag Spike | 2500 ms | ignore | screenshot |
| 13 | `censored` | Censored! | 1800 ms | restart | configurable box |
| 14 | `shock-punch-in` | Shock Punch-In | 1200 ms | restart | screenshot |
| 15 | `boss-intro` | Boss Intro | 3000 ms | ignore | configurable name |
| 16 | `togi-sunflower` | Togi Sunflower | 3000 ms | restart | — |

Details and fallback behaviour: [docs/ACTIONS.md](docs/ACTIONS.md).

## Safety

- The camera is **never hidden**: it stays enabled at the bottom of the scene; freeze and
  clean-plate actions draw an opaque overlay above it.
- Never used: `SetCurrentProgramScene`, `RemoveSceneItem`, `SetSceneItemEnabled`,
  `SetSceneItemTransform`, `Toggle*`. OBS is never closed and no stream/recording is
  started or stopped.
- When OBS disconnects, the overlay clears and the active action stops. When the
  extension is disabled, the OBS WebSocket closes, the overlay server stops and
  timers/state are cleared. The overlay page also has a dead-man timer and clears itself
  when its WebSocket closes.
- The overlay server binds to `127.0.0.1` with a random port and a random 24-byte session
  token; wrong or missing tokens get 401/403. Only GET/HEAD are served.

## Tests and evidence

Camera FX 0.6.0 evidence is in `docs/evidence/`:

- `panel-01-start.png` through `panel-07-activity.png`, `panel-08-narrow.png` and
  `panel-09-narrow-presets.png`: the real release `panel.html` rendered in Electron at
  each step, including a user-made `Party pop` preset saved from the form
  (`_panel-capture.json` records the panel's `savePreset` and `testPreset` messages).
- `custom-green-frame.png` and `_custom-sync-evidence.json`: a real overlay
  BrowserWindow after `CameraHost.triggerSound` with a sound bound to a Custom Effect
  green preset. Five canvas points read exactly `rgba(0,177,64,255)` = `#00b140`;
  measured wall-clock frames show the green appearing at about 31 ms with offset 0,
  delayed to about 313 ms with offset +300 ms, and ending at about 922 ms with offset
  -300 ms on a 1200 ms preset (visible window about 918 ms, expected 900 ms).
- Reproduce with:
  `node_modules/electron/dist/electron.exe scripts/capture-panel-evidence.cjs` and
  `node_modules/electron/dist/electron.exe scripts/capture-sync-evidence.cjs`.


```bash
cd sidetone-camera-fx
npm test                  # build + node --test tests/*.test.mjs
npm run typecheck
npm run package:release
node scripts/package-release.mjs --panel
node scripts/local-install-test.mjs
# Older upstream 1.2.0 host (ff890bc), default zip:
node scripts/sidetone-upstream-host-test.mjs
# Real current host (checkout at extensions-infrastructure @ 5fded19), release zip:
SIDETONE_BRANCH_DIR=<checkout> node scripts/sidetone-branch-host-test.mjs
```

Measured on 30 December 2026 on branch `feat/panel-host-requests`: `npm test` 125 pass,
0 fail (includes `tests/real-panel-host13.test.mjs` 7 pass); `npm run typecheck` pass.
The release zip is still v0.6.0 and was not rebuilt.

Measured on 20-22 December 2026:

- `npm test`: **118 tests, 118 pass, 0 fail** (includes extracting and running the
  release zip `main.mjs` against mock OBS and the overlay).
- `npm run typecheck`: pass (strict TypeScript).
- `SIDETONE_BRANCH_DIR=<checkout at 5fded19> node scripts/sidetone-branch-host-test.mjs`
  against the current host (`extensions-infrastructure @ 5fded19`, also in `main @
  50eb0f9` and `v1.3.0`): **64 passed, 0 failed** (saved in
  `dev/branch-host-test-ext-5fded19.txt` and `dev/branch-host-test-output.txt`).
  Covers the sidebar panel file and CSP, secret store encryption, panel relay, Test
  with and without a chosen sound, 0.6.0 `savePreset`/`deletePreset`/`testPreset`
  relay and the install/enable/signal/error/`needs_setup` paths. Earlier runs on
  `main @ 7b21693` and `extensions-infrastructure @ 3b3693a` are saved too. The script
  also keeps the old `createExtensionSecretStore` path for the earlier fork host.
- **Real Sidetone 1.2.0 desktop test app:** installed 0.6.0 in `.test-profile`
  against mock OBS on port 4455, opened the sandboxed panel and checked it shows
  `Ready`; made and saved a green preset in the panel, confirmed it was written to
  `extension-data/sidetone-camera-fx/camera-fx-presets.json`, then pressed Test on
  overlay and saw a `custom` cue with 1200 ms reach a real overlay WebSocket client.
  Evidence: `docs/evidence/app-panel-real.png` and `_app-panel-evidence.json`.
- **Panel screenshots and sync measurement:**
  `docs/evidence/panel-01-start.png` … `panel-09-narrow-presets.png` and
  `_panel-capture.json`; `docs/evidence/custom-green-frame.png` and
  `_custom-sync-evidence.json` (exact `#00b140`, normal green appears at ~5 ms and
  clears at ~1408 ms; +300 ms late at ~314 ms; -300 ms early shows for ~899 ms).
- The earlier upstream host test (`15 passed`) and local install simulation still
  cover the upstream v1.2.0 validator and shell paths; the PR #25 branch
  (`feat/extensions-panel-secrets`) has its own typecheck and **583 tests passing**.
- **Real Windows virtual camera evidence:** `docs/evidence/vcam-placeholder.png`,
  `vcam-live-camera.png`, `vcam-boss-intro-effect.png`, `vcam-physical-camera.png` and
  `vcam-capture.json`; details in [docs/VIRTUALCAM.md](docs/VIRTUALCAM.md).

**Not live tested:** real OBS Studio (not installed on this PC), the bundled virtual
camera inside the Windows Camera app (Camera app not installed on this PC; DirectShow
visibility proven with ffmpeg), a physical Stream Dock and a signed DLL/installer.
`npm run package:release` default zip hash changes when docs change; update
`index.json` and release notes before publishing.

## More documentation

- [docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md) — the real branch contract and how
  Camera FX maps onto it
- [docs/FEEDBACK-FOR-DOLFIJN004.md](docs/FEEDBACK-FOR-DOLFIJN004.md) — gaps and
  proposals for Dolfijn (ready to post as a comment)
- [docs/SETUP.md](docs/SETUP.md) — OBS setup, extension install, standalone companion,
  troubleshooting
- [docs/ACTIONS.md](docs/ACTIONS.md) — all 16 actions and rules
- [docs/TESTING.md](docs/TESTING.md) — suites, harnesses, evidence, live checklist
- [docs/VIRTUALCAM.md](docs/VIRTUALCAM.md) — bundled virtual camera route, licences, install, evidence
- [docs/SECURITY.md](docs/SECURITY.md) — permissions, localhost, tokens, secrets, bounds
- [docs/CONTRACTS.md](docs/CONTRACTS.md) — engine/module contracts and protocol details

## Open items

1. Upstream host: PR #25 and PR #26 are merged. `extensions-infrastructure @ 5fded19`
   (in `main @ 6753a38`, `v1.5.0`, `v1.3.0` and `50eb0f9`) has the sidebar panel, the safe panel API
   (`getSoundLibrary`, `saveChoice`, `saveSettings`, `testChoice`, `openChoiceForm`),
   error codes, secrets, dataDirectory and log channel. Still optional/open: enforced
   permission refusal and a public extension index entry.
2. Real OBS Studio run on Windows (scene, Browser Source rendering, Flashbang, clean
   plate) and the Windows Camera app check are still open; the bundled virtual camera
   itself is built and tested through DirectShow and the companion writer. A signed DLL
   and legal review of the GPL distribution remain before public release.
3. Public extension index: the repo and v0.6.0 release are public, but the index on
   `main @ 6753a38`, `v1.5.0`, `v1.3.0` and `extensions-infrastructure` still contains
   only Webhook. Dolfijn removed Camera FX in `3b3693a` while it was in development;
   Merlijn/Dolfijn must decide whether to re-add the entry (and whether to publish a new
   package with the panel-copy fix and the bridge panel first). The index change for
   v0.6.0 is prepared on local fork branch `feat/extensions-index-camera-fx` (not
   pushed); see [docs/INDEX-RE-ADD.md](docs/INDEX-RE-ADD.md). Releases `v0.2.0` through
   `v0.6.0` are on this repo.
4. Camera FX panel: the panel is wired to the `sidetone.*` host requests on branch
   `feat/panel-host-requests` (7 script tests pass, `npm test` 125 pass, typecheck pass).
   It is not in a release zip yet.
5. Physical Stream Dock test for the standalone dock-bridge mode.
