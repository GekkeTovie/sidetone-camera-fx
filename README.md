# SideTone Camera FX

SideTone Camera FX is a SideTone extension that plays original camera-effect overlays on
top of a live camera in OBS. It reacts to the SideTone `sound.play` event: when a sound
with a per-sound choice plays, the chosen camera action fires in the OBS scene
`SideTone Camera FX`. The camera stays live underneath; effects are drawn in a local
Browser Source above it.

The same shared engine also runs as a standalone companion app (Electron) for the Stream
Dock via a dock bridge. Both modes use one engine (`src/engine/camera-engine.ts`), one
set of 16 action definitions (`src/core/actions.ts`) and one overlay (`src/overlay/`).

- **Version:** `0.1.0` (manifest, package, tag `v0.1.0`).
- **Repo:** `GekkeTovie/sidetone-camera-fx` (private for now; Dolfijn004 has access).
- **Licence:** GPL-3.0-only.
- **Status:** package built and verified; tested with mock OBS, a mock SideTone shell
  and a local test index. **Not yet tested inside the real SideTone Addons host or with
  real OBS Studio** (OBS is not installed on the build PC). See
  [docs/TESTING.md](docs/TESTING.md).

## How SideTone Addons hooks in

### Extension mode (main path)

1. The SideTone extension host installs `sidetone-camera-fx-0.1.0.zip` from the index /
   GitHub Release, checks the manifest, version and sha256, and unpacks it into the
   extension's own folder.
2. When the user enables the extension and grants its permissions (`obs`,
   `local-overlay`), SideTone imports `main.mjs` and calls `await activate(context)`.
3. SideTone emits `sound.play` for every sound that starts playing. SideTone Addons only
   delivers events while the extension is enabled.
4. Camera FX looks up the sound id in `extensions.json` under its own extension entry
   (per-sound choice). No choice means: do nothing. A choice maps the sound to one of
   the 16 actions plus optional per-action options.
5. The extension starts its own local overlay server, connects to OBS WebSocket, creates
   or reuses the scene `SideTone Camera FX` with the camera below and the Browser Source
   `SideTone Camera FX Overlay` above it, and sends the cue to the overlay page.
6. Disabling the extension calls `deactivate()`. The OBS WebSocket closes, the overlay
   server stops, pending timers and overlay state are cleared, and the overlay page
   clears immediately.
7. The extension detail page hosts the extension-provided HTML panel
   (`panel/panel.html`) in an isolated frame. It contains the per-sound editor, extension
   settings, clean-plate button, test trigger, status/last error and event log.

The complete interface (context, storage, permissions, status, error codes, panel
postMessage protocol, `extensions.json` layout) is in
[docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md). Remaining assumptions are listed at
the bottom of that document.

### Standalone companion mode (Stream Dock)

The companion app in `src/main.ts` + `src/ui/` uses the same engine and is driven by a
dock bridge in the SideTone fork (`sidetone-deck/electron/deck-bridge.ts`, branch
`feat/camera-fx-bridge` in `GekkeTovie/soundboard`):

- SideTone writes `deck-bridge.json` (`port`, `token`, `pid`) in its data folder. The
  companion connects with the token and receives `deck-cue {id, soundId, control}`.
- The companion answers `cue-result {id, accepted, reason}`. `accepted` is answered with
  `deck-go {id}` when SideTone forwards the press and plays the sound. `blocked` means:
  SideTone drops the press so no sound plays (for example a long action is still busy or
  Flashbang is not opted in). `unbound` or `unavailable` means: SideTone plays the sound
  normally.
- SideTone's `deck.json` assignment (pages, folders, side buttons, encoders) is read
  read-only to list sounds and deck controls in the companion UI. The companion never
  writes `deck.json` or `library.json`.
- In this mode the sound → action bindings live in `camera-effects.json` in the SideTone
  data folder (not in `extensions.json`). The first binding for a sound id wins.

## Repository layout

```
sidetone-extension.json     manifest (repo root and zip root)
icon.png                    extension icon (zip root)
index.json                  prepared index entry (repo private; not in SideTone's index yet)
main.mjs                    bundled extension entry inside the release zip (esbuild from src/extension/entry.ts)
src/contracts.ts            all shared types (extension, panel, engine, protocol)
src/core/                   actions.ts (16 actions), config.ts, state.ts (CueGate)
src/engine/camera-engine.ts shared engine: overlay HTTP/WS server, OBS manager calls, cue gate
src/host/                   ObsClient/ObsManager (WebSocket 5), standalone CameraHost wrapper, SideTone dock-bridge client
src/extension/              shell-adapter.ts -> runtime.ts -> CameraEngine; settings, storage, mock shell, entry
src/panel/                  extension HTML panel for the SideTone detail page (isolated frame)
src/overlay/                overlay.html/js/css + engine.js (Canvas 2D visuals, dead-man timer, no audio)
src/ui/, src/main.ts, src/preload.ts   standalone companion (Electron)
dev/                        local test index, test extension and harness output
scripts/                    package-release, verify-package, local-install-test, mock-obs, capture-evidence
tests/                      node:test suites (core, obs, overlay, host, e2e, extension, panel, manifest, local install)
docs/                       SHELL-CONTRACT, SETUP, ACTIONS, TESTING, SECURITY, CONTRACTS, evidence/
```

Runtime flow in extension mode:

```
SideTone Addons host
  |  activate(context) / sound.play / storage / permissions / reportStatus
  v
main.mjs (bundled src/extension/entry.ts)
  -> shell-adapter.ts (SidetoneShellContext -> own port)
  -> runtime.ts (CameraFxExtensionRuntime: activate/deactivate, per-sound, status, latency)
  -> CameraEngine (shared)
       |- local HTTP + WS overlay server on 127.0.0.1:<random> (token protected)
       |- OBS WebSocket 5 client -> scene "SideTone Camera FX" + Browser Source
       `- CueGate -> overlay cue/start/stop/panic
```

## Manifest (`sidetone-extension.json`)

| Field | Value |
|---|---|
| `id` | `sidetone-camera-fx` |
| `name` | `SideTone Camera FX` |
| `version` | `0.1.0` |
| `description` | `OBS camera effects triggered by sounds` |
| `icon` | `icon.png` (repo root and zip root) |
| `entry` | `main.mjs` (ESM bundle, only Node builtins + bundled `ws`; no `npm install` in the extension folder) |
| `permissions` | `[{ "name": "obs", "reason": "Connects to OBS to run the action you chose." }, { "name": "local-overlay", "reason": "Starts a local server for the overlay in OBS." }]` |
| `triggers` | `["sound.play"]` |
| `sounds` | `"any"` (the user maps any sound to any action) |
| `settings` | JSON Schema: 15 extension settings + `x-perSound` (16 action ids) + `x-actionOptions` (per-action extra fields) |
| `panel` | `panel/panel.html` (optional extension field, see assumptions) |

Extension settings (flat, stored in `extensions.json`):
`obsUrl` (`ws://127.0.0.1:4455`), `obsScene` (`SideTone Camera FX`), `cameraSource` (`""`),
`overlayInputName` (`SideTone Camera FX Overlay`), `overlayWidth` (`1280`, 320–3840),
`overlayHeight` (`720`, 240–2160), `flashbangEnabled` (`false`, opt-in with
photosensitivity warning), `flashMaxOpacity` (0–0.65, default 0.65), `flashPulses` (1–2,
default 2), `flashCooldownMs` (≥ 1200, default 1200), `maxDurationMs` (1000–15000, default
15000), `overlayOffsetMs` (−500..500), `cleanPlateFile`, `autoStartVirtualCam` (`false`),
`bossName` (`STREAM BOSS`).

Per-sound fields from `x-actionOptions` (all optional; the engine clamps them again):
durationMs (100–15000 for every action), Flashbang `flashOpacity` (0.05–0.65),
`flashPulses` (1–2); Instant Transmission `hideSeconds` (2–8); Boss Intro `bossName`;
Censored `censoredBox.x/y/w/h` (0–1, w/h > 0). Stored options use the nested
`censoredBox: {x,y,w,h}` shape; the panel's flat `censoredBox.x` keys are normalised by
the runtime.

## Release package and index

`npm run package:release` bundles `main.mjs`, copies the manifest, `icon.png`, overlay
assets, panel assets, README, LICENSE and a minimal `package.json` into
`release/sidetone-camera-fx-0.1.0.zip`, writes
`release/sidetone-camera-fx-0.1.0.zip.sha256` (`<sha256>  <filename>`) and updates
`index.json` with the same sha256. The zip contains:

```
sidetone-extension.json
main.mjs
icon.png
overlay/{overlay.html, overlay.js, overlay.css, engine.js}
panel/{panel.html, panel.js, panel.css}
README.md, LICENSE, package.json
```

Check the current hash (it changes whenever the zip is rebuilt after a source or doc
change):

```bash
cd sidetone-camera-fx
npm run build
npm run package:release
node scripts/verify-package.mjs release/sidetone-camera-fx-0.1.0.zip --index index.json --version 0.1.0
sha256sum release/sidetone-camera-fx-0.1.0.zip
cat release/sidetone-camera-fx-0.1.0.zip.sha256
cat index.json
```

`index.json` in this repo is the prepared entry
(`schemaVersion: 1`, `extensions[0]` with `repo`, `releaseTag: v0.1.0`, `asset`,
`sha256`). Dolfijn's index is `extensions/index.json` in `Dolfijn004/Sidetone` on
`main`. Because this repo is private, no PR or entry is sent there yet. A first-party
entry is added by PR once the repo and release are public. During development the local
test index (`dev/index.local.json`) is used.

## `sound.play` event

SideTone emits this payload when a sound starts playing (confirmed in #23):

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
ms since epoch. Camera FX uses `soundId` to find the per-sound choice, `timestamp` (or
receipt time when absent/implausible) as the latency trigger time, and `name`/`source`
for the log. A sound without a choice does nothing.

## Per-sound storage (`extensions.json`)

Per-sound choices live in the local `extensions.json`, separate from `library.json`, and
never travel in an exported soundpack or profile. In the real host SideTone owns the
file; the extension reads and writes its own entry through the storage port. Secrets
stay local. Disabling or removing the extension keeps the stored choices. The fallback
`FileExtensionStorage` used by the standalone/dev harness writes the same shape:

```json
{
  "schemaVersion": 1,
  "extensions": {
    "sidetone-camera-fx": {
      "enabled": true,
      "installedVersion": "0.1.0",
      "permissions": { "obs": true, "local-overlay": true },
      "settings": {
        "obsUrl": "ws://127.0.0.1:4455",
        "flashbangEnabled": true,
        "flashMaxOpacity": 0.65,
        "cameraSource": "Webcam",
        "cleanPlateFile": "clean-plate.jpg"
      },
      "perSound": {
        "sound-flash": { "actionId": "flashbang", "options": { "flashOpacity": 0.5, "flashPulses": 1 } },
        "sound-naruto": { "actionId": "naruto-disappear" },
        "sound-censor": { "actionId": "censored", "options": { "censoredBox": { "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4 } } }
      },
      "secrets": { "obsPassword": "local-only" }
    }
  }
}
```

The clean plate image is stored in the extension data folder as
`assets/clean-plate.jpg`; `settings.cleanPlateFile` records it.

## UI panel

`panel/panel.html` (+ `panel.js`, `panel.css`) is the extension's own panel for the
SideTone detail page slot, rendered in an isolated frame. All UI text is English. It
contains:

- status pill (`Off`, `Ready`, `Needs setup`, `Error`), last error code/message,
  recoverable hint, OBS state, overlay URL with copy button, last latency;
- schema-driven settings form from the manifest `settings.properties` (Flashbang opt-in
  needs a confirmation dialog with the photosensitivity warning; hard client-side caps);
- per-sound editor: searchable sound list, action dropdown (None + 16 actions) and the
  action-specific fields from `x-actionOptions` (for example Flashbang strength/pulses,
  Instant Transmission seconds, Boss Intro name, Censored box), save and clear;
- test buttons (per sound and per action), clean-plate button, refresh library button;
- recent trigger log (time, sound, action, result, latency).

Host communication uses `window.postMessage`; the exact messages are in
[docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md#panel-ui-slot-19). Without a host answer
the panel enters a local preview mode with demo sounds.

## OBS setup

- Scene: `SideTone Camera FX` (created or reused by the engine; no existing user scene
  is changed).
- Camera source: an existing camera input is reused if present, otherwise the first
  camera input (`dshow_input`, `v4l2_input`, `av_capture_input`, `macos-avcapture`) is
  used; otherwise `SideTone Camera` (`dshow_input`) is created. The camera stays enabled
  at the bottom of the scene.
- Browser Source: `SideTone Camera FX Overlay`, above the camera, with the local overlay
  URL (`http://127.0.0.1:<port>/overlay.html?token=...`), 1280×720 (configurable), 60 fps,
  `shutdown: false`, `restart_when_active: false`, `reroute_audio: false` (no audio).
- OBS WebSocket 5 on `ws://127.0.0.1:4455` (configurable). The OBS password is read from
  the local secret store (`obsPassword`) and never logged.
- The virtual camera output is chosen once manually in OBS to show the scene
  `SideTone Camera FX`. It cannot be set through the WebSocket; the extension only reads
  `GetVirtualCamStatus` and optionally starts it (`autoStartVirtualCam`).
- Permissions: `obs` and `local-overlay`. If either is refused, the extension reports
  `needs_setup` (code `PERMISSION_DENIED`), opens no port and makes no OBS connection.
- Detail view: SideTone shows the permissions with their reasons, OBS connection state
  (connected / not connected / wrong password) and the overlay URL with a copy button.

## Actions (16) and status

All 16 visuals are original procedural Canvas 2D drawings in `src/overlay/`. No
copyrighted memes, anime frames or sounds are shipped. Togi Sunflower is an original
placeholder visual; use your own clip and an own/free sound.

| # | id | Name | Duration | Second trigger | Needs | Status |
|---:|---|---|---:|---|---|---|
| 1 | `flashbang` | Flashbang | 800 ms | restart | opt-in | Implemented; opt-in default off, max 65% white, max 2 pulses, cooldown ≥ 1200 ms; overlay unit tests + screenshot script; real OBS check pending |
| 2 | `element-of-surprise` | ELEMENT OF SURPRISE | 1500 ms | restart | — | Implemented; overlay tests + screenshot script; real OBS check pending |
| 3 | `naruto-disappear` | Naruto Disappear | 2000 ms | restart | clean plate, screenshot | Implemented with safe smoke fallback without clean plate; tests + screenshots; real OBS check pending |
| 4 | `wood-log` | Wood Log Substitution Jutsu | 2500 ms | ignore | clean plate | Implemented with fallback; tests + screenshot script; real OBS check pending |
| 5 | `instant-transmission` | Dragon Ball Instant Transmission | 1200 + hideSeconds + 800 ms (default 10000) | ignore | clean plate | Implemented; hideSeconds 2–8; tests + screenshot script; real OBS check pending |
| 6 | `emergency-meeting` | Emergency Meeting | 3500 ms | ignore | screenshot | Implemented; tests + screenshot script; real OBS check pending |
| 7 | `za-warudo` | ZA WARUDO (Time Stop) | 5000 ms | ignore | screenshot | Implemented; tests + screenshot script; real OBS check pending |
| 8 | `you-died` | YOU DIED | 3000 ms | ignore | screenshot | Implemented; tests + screenshot script; real OBS check pending |
| 9 | `fake-bsod` | Fake Blue Screen (BSOD) | 3000 ms | ignore | — | Implemented; overlay only; tests + screenshot script; real OBS check pending |
| 10 | `rage-quit` | Rage Quit / Table Flip | 2000 ms | restart | — | Implemented; tests + screenshot script; real OBS check pending |
| 11 | `anime-power-up` | Anime Power-Up (Speed Lines) | 2500 ms | ignore | — | Implemented; tests + screenshot script; real OBS check pending |
| 12 | `buffering` | Buffering / Lag Spike | 2500 ms | ignore | screenshot | Implemented; tests + screenshot script; real OBS check pending |
| 13 | `censored` | Censored! | 1800 ms | restart | — | Implemented with configurable box; tests + screenshot script; real OBS check pending |
| 14 | `shock-punch-in` | Shock Punch-In | 1200 ms | restart | screenshot | Implemented; tests + screenshot script; real OBS check pending |
| 15 | `boss-intro` | Boss Intro | 3000 ms | ignore | — | Implemented with configurable name; tests + screenshot script; real OBS check pending |
| 16 | `togi-sunflower` | Togi Sunflower | 3000 ms | restart | — | Implemented original placeholder (two original figures fading to a sunflower); tests + screenshots; real OBS check pending |

Details, rules and fallback behaviour: [docs/ACTIONS.md](docs/ACTIONS.md).

## Safety and errors

- The camera is **never hidden**: camera stays enabled at the bottom of the scene; freeze
  and clean-plate actions draw an opaque overlay above it. A missing clean plate gives a
  limited smoke/aura fallback.
- Never used: `SetCurrentProgramScene`, `RemoveSceneItem`, `SetSceneItemEnabled`,
  `SetSceneItemTransform`, `Toggle*`. OBS is never closed and no stream/recording is
  started or stopped.
- When OBS disconnects, the overlay is cleared and the active action stops. When the
  extension is disabled, the OBS WebSocket is closed, the overlay server stops and
  timers/state are cleared. The overlay page also has a dead-man timer and clears itself
  when its WebSocket closes.
- Status values: `off`, `ready`, `needs_setup`, `error` (UI: Off / Ready / Needs setup /
  Error). Error object: `{ "state": "error", "code": "...", "message": "...",
  "recoverable": true|false }`.

| Code | When | Recoverable |
|---|---|---|
| `OK` | Ready / off | — |
| `OBS_NOT_CONNECTED` | OBS is closed or unreachable | yes, retries on the next sound/test |
| `OBS_AUTH_FAILED` | OBS rejects the WebSocket password | yes, after the password is fixed |
| `OVERLAY_PORT_IN_USE` | the local overlay server cannot bind | yes |
| `INVALID_CONFIG` | settings cannot be read or the scene is not ready | yes |
| `ASSET_MISSING` | a required asset (for example the clean plate) is missing | yes |
| `PERMISSION_DENIED` | state `needs_setup`: `obs` or `local-overlay` refused | yes, after granting |

Latency is measured from the trigger time (the `sound.play` timestamp when it is
plausible, otherwise receipt time) to the overlay's `started` acknowledgement (first
frame), with a 120 ms fallback if no ack arrives. This is app-level latency, not
glass-to-glass camera latency.

## What we have vs what the SideTone shell must deliver

| Issue | SideTone shell must deliver | Already in this repo |
|---|---|---|
| #20 extension host | Extensions page, Available/Installed, install from release with manifest/version/hash check, own folder, `extensions.json`, toggle, status, no code loaded on fresh install | Release zip, manifest, prepared index entry, verifier (`scripts/verify-package.mjs`), local host simulation (`scripts/local-install-test.mjs`) |
| #21 permissions | Show `obs` + `local-overlay` with reasons, grant/refuse, show OBS state and overlay URL + copy, pass `permissions.has()` | Manifest permissions (objects), refusal handling (`needs_setup`, no port/OBS), OBS status/overlay URL in status detail and panel |
| #22 format | Read `extensions/index.json` from main, release asset + sha256 | `sidetone-extension.json`, `sidetone-camera-fx-0.1.0.zip` + `.sha256`, root `index.json`, local test index + test extension |
| #23 runtime API | Emit `sound.play`, call `activate(context)`/`deactivate()`, storage + change notifications, status/error, test trigger, optional log | Entry `main.mjs`, adapter (`shell-adapter.ts`), runtime, mock shell, status/log/latency, tests |
| #19 per-sound + panel | Store/forward extension entries in `extensions.json`, UI slot with isolated frame, forward panel messages, keep data on disable/remove | `extensions.json` layout + `FileExtensionStorage`, `panel/panel.html` (schema-driven, English), `handlePanelMessage` |

Still to confirm with Dolfijn (assumed in our adapter; see
[docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md#open-questions-and-assumptions)):
entry call shape `activate(context)` and returned object, shell method names for
storage/events/permissions, panel field `panel` and postMessage protocol, data folder
for binary assets, OBS password secret key, where the public index entry is PR'd.

## Local test index and host simulation

Because the repo is private, development uses a local test index and a test extension:

```bash
cd sidetone-camera-fx
node dev/build-test-extension.mjs       # rebuilds test extension zip, invalid fixture, dev/index.local.json
node scripts/local-install-test.mjs     # local SideTone host simulation against release/ + dev/
```

The harness serves `dev/index.local.json` and a mock GitHub Releases endpoint on
localhost, verifies hashes and manifests, installs into its own folder, toggles
extensions on/off, and runs camera-fx against a real overlay WebSocket client and mock
OBS. Current result: **53 passed, 0 failed** (saved in
`dev/local-install-test-output.txt`). It covers:

- test extension `sidetone-test-echo`: install from local index, fresh install loads no
  code, toggle on/off, exact `sound.play` payload, test trigger, per-sound storage in
  `extensions.json`, data kept after uninstall/reinstall, bad hash refused, missing
  entry/icon refused, refused permission -> `needs_setup`.
- camera-fx package: install from local index (`icon.png`, `main.mjs`, overlay assets),
  `ready` with OBS connected, overlay URL 200 / wrong token 403, `sound.play` -> cue with
  per-sound flash clamp, flat `censoredBox.*` -> nested box in the cue, unmapped sound ->
  no cue, test trigger for sound/action, per-sound change notification, toggle off
  mid-action closes overlay WS and HTTP port, events ignored afterwards, per-sound data
  kept, toggle on restores mapping, no forbidden OBS requests, error paths
  `OBS_AUTH_FAILED` and `OBS_NOT_CONNECTED` (`recoverable: true`), recovery via test
  trigger when OBS returns.

## Tests

```bash
cd sidetone-camera-fx
npm test            # npm run build && node --test tests/*.test.mjs
npm run typecheck
```

At the time of writing: **102 tests, 102 pass, 0 fail** (core, OBS, overlay, host,
SideTone client, bridge e2e, extension runtime, panel helpers, manifest/package, local
install wrapper, packaged bundle runtime). See [docs/TESTING.md](docs/TESTING.md) for per-suite coverage. OBS is
mocked (`scripts/mock-obs.mjs`); the overlay is real Canvas 2D rendered in Electron for
evidence (`scripts/capture-evidence.cjs`, output in `docs/evidence/`).

**Not live tested:** real OBS Studio (not installed on this PC), the OBS virtual camera
output, a physical Stream Dock, the real SideTone Addons extension host (not built yet),
and a signed installer.

## More documentation

- [docs/SHELL-CONTRACT.md](docs/SHELL-CONTRACT.md) — interface for Dolfijn004 (context,
  events, permissions, storage, status, panel protocol, `extensions.json`)
- [docs/SETUP.md](docs/SETUP.md) — OBS setup, extension install, standalone companion,
  troubleshooting
- [docs/ACTIONS.md](docs/ACTIONS.md) — all 16 actions and rules
- [docs/TESTING.md](docs/TESTING.md) — suites, local harness, evidence, live checklist
- [docs/SECURITY.md](docs/SECURITY.md) — permissions, localhost, tokens, secrets, bounds
- [docs/CONTRACTS.md](docs/CONTRACTS.md) — engine/module contracts and protocol details

## Open items

1. Test inside the real SideTone Addons extension host (entry shape, postMessage panel
   wiring, `extensions.json` API) and fix any mismatch in the adapter.
2. Real OBS Studio run on Windows: scene setup, Browser Source rendering, virtual camera
   output, Flashbang and clean plate, then capture screenshots/short recording.
3. Repo/release visibility: repo is private. When public, create release `v0.1.0` and
   send the PR for `extensions/index.json` in `Dolfijn004/Sidetone` (not before).
4. Physical Stream Dock test for the standalone dock-bridge mode.
5. Decide whether OBS password entry belongs in the SideTone detail view or the panel,
   and choose the final secret key/API with Dolfijn (we assume `obsPassword`).
