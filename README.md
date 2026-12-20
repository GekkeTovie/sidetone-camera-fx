# SideTone Camera FX

SideTone Camera FX is an extension for SideTone that plays original camera-effect
overlays on top of a live camera in OBS. It reacts to the SideTone `sound.play` signal:
when a sound with a per-sound choice plays, the chosen camera action fires in the OBS
scene `SideTone Camera FX`. The camera stays live underneath; effects are drawn in a
local Browser Source above it.

The same shared engine also runs as a standalone companion app (Electron) for the Stream
Dock via a dock bridge. Both modes use one engine (`src/engine/camera-engine.ts`), one
set of 16 action definitions (`src/core/actions.ts`) and one overlay (`src/overlay/`).

- **Version:** `0.4.0` (manifest, package, tag `v0.4.0`).
- **Repo:** `GekkeTovie/sidetone-camera-fx` (private for now; Dolfijn004 has access).
- **Licence:** GPL-3.0-only.
- **Target contract:** SideTone fork host branch `feat/extensions-panel-secrets`
  (`GekkeTovie/soundboard`, commit `7007464`, based on `extensions-infrastructure` @
  `96edbae`); PR against `Dolfijn004/main`:
  https://github.com/Dolfijn004/Sidetone/pull/25.
- **Status:** package built and verified. Tested through that branch host code with a
  test profile, mock OBS and a fake overlay page (`60 passed, 0 failed`), through the
  local shell simulation (`53 passed, 0 failed`) and with `npm test` (`111 passed,
  0 failed`). **Not yet tested with real OBS Studio** (OBS and the OBS Virtual Camera
  are not installed on the build PC; installing only the virtual camera is not possible
  with the official installer, so installation was stopped) **or inside the real
  Sidetone Electron window**. See [docs/TESTING.md](docs/TESTING.md) and
  [docs/OBS-VIRTUALCAM-PLAN.md](docs/OBS-VIRTUALCAM-PLAN.md).

## How the real SideTone host calls Camera FX

The branch contract is in `EXTENSIONS.md`; the summary for Camera FX is in
[docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md).

1. The host installs `sidetone-camera-fx-0.4.0.zip` from the index / GitHub Release,
   checks the manifest, version and sha256, and unpacks it under
   `extensions/sidetone-camera-fx/`.
2. When the user turns the extension on, the host imports `main.mjs` and calls
   `await onEnable(context)` with `context = { id, version, directory, dataDirectory,
   settings, permissions, log, getSecret, setSecret, deleteSecret }`. Camera FX checks
   `permissions.has('obs')` and `permissions.has('local-overlay')` (a missing permission
   returns `{ status: 'needs_setup' }`), reads the OBS password from the host secret
   store, starts its local overlay server and connects to OBS WebSocket. If startup
   fails (for example OBS is closed, the password is wrong or the overlay port is
   busy), `onEnable` throws an Error with the agreed `code` and the host shows `Error`
   with that code and the toggle off.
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
7. The detail view shows the sandboxed HTML panel from `panel.html` (iframe
   `sandbox="allow-scripts"`, strict CSP) with status, overlay URL, Test action, clean
   plate capture and OBS password set/clear, plus the last 20 log lines. The panel talks
   to `onPanelMessage(message, { post, ... })` through a validated relay.

Settings and per-sound choices use the branch's own forms from the manifest `settings`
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
panel.html                  sandboxed host panel (zip root, self-contained)
icon.png                    extension icon (zip root)
index.json                  prepared index entry (repo private; not in SideTone's index yet)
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
Sidetone extensions host (branch feat/extensions-panel-secrets)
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
| `version` | `0.4.0` |
| `description` | `OBS camera effects triggered by sounds` |
| `icon` | `icon.png` (repo root and zip root) |
| `entry` | `main.mjs` (ESM bundle, only Node builtins + bundled `ws`; no `npm install` in the extension folder) |
| `panel` | `panel.html` (self-contained HTML, max 512 KB, served at `sidetone-panel://sidetone-camera-fx/panel.html`) |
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
without a chosen sound). `obsPasswordFile` is gone; the OBS password lives in the host
secret store.

Per-sound fields from `soundSettings` (all optional except the default `action`, and the
engine clamps them again): `action` (16 action ids, default `element-of-surprise`),
`durationMs` (100–15000, no default so the action default applies when empty), Flashbang
`flashOpacity` (0.05–0.65) and `flashPulses` (1–2), Instant Transmission `hideSeconds`
(2–8), Boss Intro `bossName`, Censored `censoredBox.x/y/w/h` (0–1, w/h > 0). The branch
form saves a flat choice object, for example
`{ "action": "you-died", "durationMs": 3000, "flashOpacity": 0.65, ... }`; the runtime
normalises it to the engine shape and still accepts the older `{ actionId, options }`
shape from local data.

## Release package and index

`npm run package:release` bundles `main.mjs`, copies the manifest, `panel.html`,
`icon.png`, overlay assets, README, LICENSE and a minimal `package.json` into
`release/sidetone-camera-fx-0.4.0.zip`, writes
`release/sidetone-camera-fx-0.4.0.zip.sha256` (`<sha256>  <filename>`) and updates
`index.json` with the same sha256. The zip root contains:

```
sidetone-extension.json
main.mjs
panel.html
icon.png
overlay/{overlay.html, overlay.js, overlay.css, engine.js}
README.md, LICENSE, package.json
```

Check the current hash (it changes whenever the zip is rebuilt after a source or doc
change):

```bash
cd sidetone-camera-fx
npm run build
npm run package:release
node scripts/verify-package.mjs release/sidetone-camera-fx-0.4.0.zip --index index.json --version 0.4.0
sha256sum release/sidetone-camera-fx-0.4.0.zip
cat release/sidetone-camera-fx-0.4.0.zip.sha256
cat index.json
```

`index.json` in this repo is the prepared entry (`schemaVersion: 1`, `extensions[0]` with
`repo`, `releaseTag: v0.4.0`, `asset`, `sha256`). Dolfijn's public index is
`extensions/index.json` in `Dolfijn004/Sidetone` on `main`. The branch `EXTENSIONS.md`
says explicitly: do not add an entry for a private repository. Because this repo is
private, no PR or entry is sent there yet. When the repo and release are public, the PR
for `extensions/index.json` can be opened. During development the local test index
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
- **OBS password:** stored in the host secret store as secret `obsPassword` through
  `context.getSecret`/`setSecret`/`deleteSecret` (encrypted with Electron `safeStorage`
  / DPAPI in `extension-secrets.json`), with `SIDETONE_OBS_PASSWORD` as fallback. The
  panel can save or clear it and reconnects OBS. The password never goes into
  `extensions.json`, the overlay or the log.
- **Data folder:** the host passes `context.dataDirectory`
  (`extension-data/sidetone-camera-fx/`), kept across reinstall and removal. Camera FX
  keeps `assets/` (clean plate) there.
- **Log:** Camera FX writes action results and startup failures through
  `context.log()`; SideTone shows them as `[extensions:sidetone-camera-fx] ...` lines
  and keeps the last 20 lines in the detail view.

## OBS setup

- Scene: `SideTone Camera FX` (created or reused; no existing user scene is changed).
- Camera source: an existing camera input is reused if present, otherwise the first
  camera input is used, otherwise `SideTone Camera` is created. The camera stays enabled
  at the bottom of the scene.
- Browser Source: `SideTone Camera FX Overlay`, above the camera, with the local overlay
  URL (`http://127.0.0.1:<port>/overlay.html?token=...`), 1280×720 (configurable), 60 fps,
  no audio.
- OBS WebSocket 5 on `ws://127.0.0.1:4455` (configurable). Only safe OBS requests are
  used; see [docs/SECURITY.md](docs/SECURITY.md).
- The virtual camera output is chosen once manually in OBS to show the scene
  `SideTone Camera FX`. The extension only reads `GetVirtualCamStatus` and optionally
  starts it (`autoStartVirtualCam`).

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

```bash
cd sidetone-camera-fx
npm test                  # build + node --test tests/*.test.mjs
npm run typecheck
npm run package:release
node scripts/local-install-test.mjs
# Real branch host (needs a checkout of Dolfijn's branch):
SIDETONE_BRANCH_DIR=<checkout> node scripts/sidetone-branch-host-test.mjs
```

Measured on 20 December 2026:

- `npm test`: **111 tests, 111 pass, 0 fail**.
- `scripts/local-install-test.mjs`: **53 passed, 0 failed** (local shell simulation,
  saved in `dev/local-install-test-output.txt`).
- `npm run typecheck`: pass (strict TypeScript).
- `scripts/sidetone-branch-host-test.mjs` against the fork branch
  `feat/extensions-panel-secrets` @ `7007464` (`GekkeTovie/soundboard`, PR #25):
  **60 passed, 0 failed** (saved in `dev/branch-host-test-output.txt`). It loads the
  release zip through the branch's real `createExtensionsManager` in local test mode
  with its own test profile, password-protected mock OBS and a fake overlay WebSocket
  page. It covers: install, invalid manifest field refused with `INVALID_PACKAGE`,
  unreachable OBS at enable with code `OBS_NOT_CONNECTED`, Ready with the OBS password
  from the encrypted host secret store, panel served on `sidetone-panel://` with strict
  CSP and other panel paths refused, OBS Browser Source + scene order, panel relay
  state/password set-clear-reconnect/invalid message, Test button (`test: true`,
  `choice: null`) running `testAction`, log lines with the extension prefix and no
  password, recent log lines in the detail view, per-sound choice saving/validation,
  Test with a chosen sound sending its choice, a `sound.play` without choice doing
  nothing, a mapped `sound.play` (`you-died`) cue + screenshot, toggle off/on,
  `OVERLAY_PORT_IN_USE`, `ASSET_MISSING`, wrong password `OBS_AUTH_FAILED`, missing
  password `OBS_AUTH_FAILED`, invalid settings, OBS gone at Test with
  `OBS_NOT_CONNECTED` on a ready extension, `needs_setup` (obs-only manifest fixture:
  no signals, no Test button, toggle off) and a scan for forbidden OBS requests.

**Not live tested:** real OBS Studio (not installed on this PC), the OBS virtual camera
output (official installer has one mandatory full-OBS section, so only-virtual-camera
installation was stopped; see `dev/obs-installer-check.txt` and
`dev/obs-device-check.txt`), a physical Stream Dock, the real Sidetone Electron window
(the branch host code is tested without its UI) and a signed installer.

## More documentation

- [docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md) — the real branch contract and how
  Camera FX maps onto it
- [docs/FEEDBACK-FOR-DOLFIJN004.md](docs/FEEDBACK-FOR-DOLFIJN004.md) — gaps and
  proposals for Dolfijn (ready to post as a comment)
- [docs/SETUP.md](docs/SETUP.md) — OBS setup, extension install, standalone companion,
  troubleshooting
- [docs/ACTIONS.md](docs/ACTIONS.md) — all 16 actions and rules
- [docs/TESTING.md](docs/TESTING.md) — suites, harnesses, evidence, live checklist
- [docs/SECURITY.md](docs/SECURITY.md) — permissions, localhost, tokens, secrets, bounds
- [docs/CONTRACTS.md](docs/CONTRACTS.md) — engine/module contracts and protocol details

## Open items

1. Host branch `feat/extensions-panel-secrets` (commit `7007464`) adds the sandboxed
   panel slot, secret store, recent log lines and Test with a chosen sound; PR #25 to
   `Dolfijn004/main` is open and not merged by us. Review/merge is up to Dolfijn. Still
   optional: enforced permission refusal and a public extension index entry. See
   [docs/FEEDBACK-FOR-DOLFIJN004.md](docs/FEEDBACK-FOR-DOLFIJN004.md).
2. Real OBS Studio run on Windows: full OBS Studio install is required (the official
   installer cannot install only the virtual camera and was not run); then scene setup,
   Browser Source rendering, virtual camera output, Flashbang, clean plate and a real
   captured camera frame. Bundling the virtual camera in the companion is researched in
   [docs/OBS-VIRTUALCAM-PLAN.md](docs/OBS-VIRTUALCAM-PLAN.md) and not built.
3. Repo/release visibility: repo is private. When public, open the PR for
   `extensions/index.json` in `Dolfijn004/Sidetone` (not before). Releases `v0.2.0`,
   `v0.3.0` and `v0.4.0` are on this repo.
4. Physical Stream Dock test for the standalone dock-bridge mode.
