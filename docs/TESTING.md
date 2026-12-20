# Testing, evidence and live checklist

## Commands

```bash
cd sidetone-camera-fx
npm test                  # npm run build && node --test tests/*.test.mjs
npm run typecheck         # strict TypeScript, no emit
npm run package:release   # bundle main.mjs, build release/sidetone-camera-fx-0.4.0.zip + .sha256, update index.json
node scripts/verify-package.mjs release/sidetone-camera-fx-0.4.0.zip --index index.json --version 0.4.0
node dev/build-test-extension.mjs   # rebuild local test index + test extension zips
node scripts/local-install-test.mjs # older local shell simulation (53 checks)
SIDETONE_BRANCH_DIR="C:/Users/TovieIT/PC Chats/Sidetone" node scripts/sidetone-branch-host-test.mjs
```

All tests use local resources only: `node:test`, a real WebSocket mock OBS server
(`scripts/mock-obs.mjs`), a fake SideTone service, a mock shell and a real overlay
WebSocket client. No real OBS, camera, Stream Dock or SideTone Electron window is needed.
The branch host test reads the real host code from a local checkout of the fork branch
`feat/extensions-panel-secrets` (`GekkeTovie/soundboard` @ `7007464`, based on
`Dolfijn004/Sidetone` `extensions-infrastructure` @ `96edbae`; PR #25) and bundles it
with esbuild.

## Current test status (measured 20 December 2026)

- `npm test`: **111 tests, 111 pass, 0 fail**.
- `npm run typecheck`: pass.
- `node scripts/local-install-test.mjs`: **53 passed, 0 failed** (saved in
  `dev/local-install-test-output.txt`).
- `scripts/sidetone-branch-host-test.mjs` against branch `feat/extensions-panel-secrets`
  @ `7007464`: **60 passed, 0 failed** (saved in `dev/branch-host-test-output.txt`).
- `node scripts/verify-package.mjs release/sidetone-camera-fx-0.4.0.zip --index index.json --version 0.4.0`:
  OK.

| Test file | Count | What it proves |
|---|---:|---|
| `tests/core.test.mjs` | 27 | 16 actions in order, Togi #16, Flashbang opt-in/cooldown/limits, `CueGate` restart/ignore/generation/fallback, config normalisation and atomic save |
| `tests/obs.test.mjs` | 12 | OBS WebSocket 5 handshake + auth (good/bad password), requests/timeouts, `ensureSetup` creates/reuses scene + camera + Browser Source once, overlay above camera, no forbidden requests, screenshot/refresh, disconnect |
| `tests/overlay.test.mjs` | 13 | `hello`/`ready`, freeze cue, start/duration/done and `startAt`, dead-man timer, stop/panic/WS-close clears, stale generation, clean-plate fallback, flash <= 65% and <= 2 pulses, all 16 drawings, Togi placeholder |
| `tests/host.test.mjs` | 16 | Standalone `CameraHost`: start/token/`host.json`, OBS setup via mock OBS, deck cue unbound/accepted/cancel, long action ignores, short restarts, Flashbang opt-in/cooldown, smoke fallback, screenshot cue, clean plate, overlay disconnect, test buttons/`play-sound`, slow screenshot timeout |
| `tests/sidetone-client.test.mjs` | 4 | Dock-bridge connection + token, waiting for token file and reconnect, read-only `library.json`/`deck.json`, missing/broken files |
| `tests/e2e.test.mjs` | 3 | End-to-end standalone flow with real `CameraHost`, real `ObsClient`/`ObsManager`, mock OBS, real overlay WS and the real SideTone `DeckBridge` (all 16 actions, forbidden requests, bridge gating, panic) |
| `tests/extension.test.mjs` | 9 | Extension runtime: activation/OBS/overlay server, mapped `sound.play` + latency, unmapped no-op, clamped per-sound flash options, flat `censoredBox.*` -> nested box, test trigger, refused permissions (no port, no OBS), wrong password `OBS_AUTH_FAILED`, closed OBS `OBS_NOT_CONNECTED`, deactivate mid-overlay closes sockets/port, per-sound persistence through `extensions.json` without touching `library.json`, entry activation shape |
| `tests/panel.test.mjs` | 7 | Legacy preview panel helpers: schema-derived fields and action options from manifest, clamping at hard safety limits, `buildChoice`, per-sound normalisation, English status labels (`Off`, `Ready`, `Needs setup`, `Error`), search and formatting |
| `tests/manifest.test.mjs` | 8 | Branch manifest valid + invalid mutations (id, version, unsafe entry/icon/panel, unknown fields, permissions objects, missing reason, trigger, settings, `soundSettings`), index validation, package verification (hash/version/entry/icon/panel), real zip |
| `tests/contract.test.mjs` | 9 | Real-contract choice shape `{ action, ...flat options }` and legacy `{ actionId, options }` normalise to the engine choice; `testAction`/`overlayPort` settings; entry exports `onEnable`/`onDisable`/`onSignal`/`onPanelMessage`; manifest `panel` field and no `obsPasswordFile`; contract host `onEnable` with `dataDirectory`, `permissions`, `log`, `needs_setup`, known error codes with `recoverable`, asset/config checks; host secret store `getSecret`/`setSecret`/`deleteSecret` with env fallback; panel messages (`ready`, `test`, `captureCleanPlate`, `setObsPassword`, `clearObsPassword`, invalid message); Test with chosen sound choice and invalid sound id |
| `tests/local-install.test.mjs` | 1 | Runs `scripts/local-install-test.mjs` and requires exit 0 |
| `tests/package-runtime.test.mjs` | 1 | Extracts the release zip to a temp folder, imports the bundled `main.mjs` as ESM in plain Node, activates it with a mock shell against mock OBS and a real overlay WebSocket client, and checks `sound.play`, test trigger, per-sound options and deactivate |

## Real branch host test

`scripts/sidetone-branch-host-test.mjs` uses the real host code of the fork branch
`feat/extensions-panel-secrets` (`7007464`) with a fresh test profile folder, the local
test mode fetch, password-protected mock OBS and a fake overlay WebSocket client (the
OBS Browser Source page). It proves:

- local test mode lists and installs the Camera FX release zip (hash, strict manifest,
  installed files); an invalid manifest (unknown field) is refused with `INVALID_PACKAGE`
  and leaves no install folder;
- the installed package holds entry, icon, panel and overlay assets; the panel is
  self-contained and within 512 KB, served on `sidetone-panel://sidetone-camera-fx/panel.html`
  with a strict CSP; other panel paths are refused;
- unreachable OBS fails enable with error code `OBS_NOT_CONNECTED` (`recoverable:
  true`) and the toggle goes off; the stored record keeps the error;
- OBS password is read from the host secret store (encrypted on disk in
  `extension-secrets.json`); with mock OBS the extension becomes Ready, the host data
  folder exists, OBS gets the scene with the camera at the bottom and Browser Source on
  top, and the overlay WebSocket is reachable;
- panel relay: `ready` returns state (version, overlay URL, password flag);
  `setObsPassword` stores the password encrypted and reconnects OBS; `clearObsPassword`
  clears it; an invalid message is refused with `INVALID_CONFIG`;
- Test button (`soundId: "test"`, `choice: null`, `test: true`) runs `testAction`
  (`za-warudo`), sends `GetSourceScreenshot` to OBS and a cue to the overlay, and stays
  Ready; panel relay Test does the same and posts a result notice;
- extension log lines arrive on the host log channel with the
  `[extensions:sidetone-camera-fx]` prefix and contain no password; the detail view
  returns the last log lines;
- a per-sound choice saves from the `soundSettings` schema (`action: "you-died"`); an
  invalid action is refused with `INVALID_CONFIG`;
- Test with a chosen sound sends that sound's saved choice instead of `testAction`
  (`cue=you-died`) and requests a camera screenshot from OBS; an invalid sound id is
  refused with `INVALID_CONFIG`;
- `sound.play` without a choice is delivered but runs no cue and no OBS request;
- `sound.play` with a choice runs `you-died` on the overlay and requests a camera
  screenshot from OBS; the choice is stored in `extensions.json` under
  `choicesByExtensionId`;
- toggle off/on reports off/Ready and a fresh overlay token;
- busy overlay port gives `OVERLAY_PORT_IN_USE`, missing clean plate gives
  `ASSET_MISSING`, wrong password in the secret store gives `OBS_AUTH_FAILED`, missing
  password gives `OBS_AUTH_FAILED`; each failed enable turns the toggle off;
- invalid settings are refused with `INVALID_CONFIG`;
- Test with OBS gone gives `OBS_NOT_CONNECTED` and keeps the extension on/Ready;
- an obs-only manifest fixture returns `{ status: 'needs_setup' }`: the host keeps the
  extension on as Needs setup, refuses the Test signal with `LOAD_FAILED`, and toggle
  off reports off;
- no forbidden OBS requests were sent.

See `dev/branch-host-test-output.txt` and [FEEDBACK-FOR-DOLFIJN004.md](FEEDBACK-FOR-DOLFIJN004.md).
This test calls the branch's `createExtensionsManager` and
`extensionPanelResponse`/`createExtensionSecretStore` directly (the same functions the
IPC handlers call); it does not open the Sidetone Electron window.

## Local test index and shell simulation

The repo is private, so the public index entry is postponed (see
[SHELL-CONTRACT.md](SHELL-CONTRACT.md) and the branch's own rule in `EXTENSIONS.md`). The
older in-memory shell simulation still uses the `activate(context)` path and the mock
shell, not the real branch host. Development uses:

- `dev/index.local.json` — local index with the test extension `sidetone-test-echo`,
  an intentionally invalid fixture `sidetone-test-invalid`, and the camera-fx entry
  copied from root `index.json`.
- `dev/test-extension/` — tiny ESM test extension (records `sound.play` events) and the
  invalid fixture zips.
- `scripts/local-install-test.mjs` — a small SideTone Addons host simulation that
  serves the local index on 127.0.0.1, mimics the GitHub Release download URL, checks
  sha256 + manifest + version, unpacks into an own folder, manages `extensions.json`,
  permissions, events, status/log, toggles on/off and tests camera-fx with mock OBS and
  a real overlay WebSocket client.

It proves: fresh install loads no code; install with wrong sha256 or missing
entry/icon is refused; toggle on/off persists; disabled receives no events; uninstall
keeps per-sound data; refused `obs` or `local-overlay` gives `needs_setup` with no port
and no OBS traffic; camera-fx installs from the local index (`icon.png`, `main.mjs`,
overlay assets); overlay URL 200 / wrong token 403; `sound.play` -> cue with per-sound
flash clamp (0.4, 1 pulse) and latency; flat censored box -> nested box; unmapped sound
-> no cue; test button for sound and action; per-sound change notification; toggle off
mid-action closes overlay WS and HTTP port; data kept and mapping restored on toggle on;
no forbidden OBS requests; error paths `OBS_AUTH_FAILED` and `OBS_NOT_CONNECTED`
(`recoverable: true`), recovery via the test trigger when OBS returns. See
`dev/local-install-test-output.txt` for the full evidence.

Note: a changed OBS password is read at enable/activation; after changing it, toggle
the extension off and on (or use the panel's Save password action in the host branch). In
contract mode the password comes from the host secret store (`obsPassword`) with
`SIDETONE_OBS_PASSWORD` as fallback. A closed OBS is retried on the next sound/test
trigger.

## Mock OBS

`scripts/mock-obs.mjs` is a real WebSocket server that mimics OBS WebSocket 5:

- `Hello`/`Identify`/`Identified`, optional password (SHA-256 challenge response);
- the safe requests `ObsManager` uses, with in-memory scene/input state;
- `GetSourceScreenshot` returns a small valid JPEG data URL;
- failure injection for tests (screenshot error/timeout, auth failure).

Manual dry run:

```bash
node scripts/mock-obs.mjs
# or: OBS_MOCK_PORT=4455 OBS_PASSWORD=secret node scripts/mock-obs.mjs
```

**Limits:** this is not real OBS. It proves protocol, order, idempotence and safety,
but not real camera images, OBS settings, the virtual camera output or real latency.

## Visual evidence

Electron scripts render the real code against mock OBS:

- `scripts/capture-evidence.cjs` — real `CameraHost` + mock OBS + real overlay page in
  an Electron BrowserWindow, captures all 16 actions and the Naruto fallback (no clean
  plate) to `docs/evidence/` (`01-flashbang.png` ... `16-togi-sunflower.png`,
  `16-togi-sunflower-flower.png`, `03-naruto-disappear-fallback.png`,
  `_capture.json`).
- `scripts/capture-ui-evidence.cjs` — companion UI and old preview panel screenshots
  (`ui-companion*.png`, `ui-panel*.png`, `_ui-capture.json`) from 0.3.0; these predate
  the 0.4.0 host panel and are not evidence of the new `panel.html`.

Evidence is a snapshot of the code at capture time; it is not a live OBS recording.

## OBS Virtual Camera check (20 December 2026)

What was checked on this PC (evidence in `dev/obs-device-check.txt` and
`dev/obs-installer-check.txt`):

- Present: Logitech StreamCam (`PNPClass: Image`, driver `1.4.40.0`).
- Absent: OBS install folders (`C:\Program Files\obs-studio`, x86), OBS Virtual Camera
  CLSID `{A3FCE0F5-3493-419F-958A-ABA1250EC20B}` (HKLM, WOW6432Node, HKCU), DirectShow
  video input device category, OBS Studio registry key, OBS process, winget package.
- Official OBS Studio 33.0.3 installer (Windows x64) was inspected from the official
  `obsproject/bouf` NSIS script: one mandatory read-only `Section "OBS Studio" SecCore`,
  `RequestExecutionLevel admin`, no installer components page (`MUI_PAGE_COMPONENTS`
  absent). It cannot install only the virtual camera. Per the task rule, installation
  was stopped before downloading or running the installer; nothing was installed or
  changed.

Consequence: only the virtual camera registration can be proven without OBS running, and
even that is unavailable because the official installer installs full OBS Studio. The
virtual camera gets frames only when a writer fills `OBSVirtualCamVideo`; without a
running OBS virtual camera output the filter shows a placeholder. A real Camera FX test
therefore needs full OBS Studio installed, an OBS scene with the camera and Browser
Source, OBS WebSocket, the virtual camera output started, and a DirectShow consumer to
capture a frame. See [OBS-VIRTUALCAM-PLAN.md](OBS-VIRTUALCAM-PLAN.md).

## Not live tested

- **Real OBS Studio / OBS Virtual Camera**: not installed; the official installer cannot
  install only the virtual camera and was not run. Scene setup, Browser Source
  rendering, the virtual camera output, real camera screenshots, a captured camera frame
  and real latency are untested. No real OBS screenshot or frame evidence exists.
- **Real SideTone Electron window**: the branch's real host code is verified with
  `scripts/sidetone-branch-host-test.mjs` (manager/install/enable/signal/test/panel
  relay/secret store paths), but the Extensions page UI, clicking Test, typing in the
  panel iframe and the log view are not exercised in the Electron window. The branch
  host is on fork branch `feat/extensions-panel-secrets` (PR #25), not on
  `Dolfijn004/main` yet.
- **Bundled OBS virtual camera**: only researched, not built
  ([OBS-VIRTUALCAM-PLAN.md](OBS-VIRTUALCAM-PLAN.md)).
- **Physical Stream Dock / HID** and the SideTone fork dock-bridge on real hardware.
- A signed Windows installer.

## Manual live checklist (Merlijn, with OBS and the SideTone host)

1. `npm test`, `node scripts/local-install-test.mjs` and the branch host test (with
   `SIDETONE_BRANCH_DIR` set) are green; the zip is verified with
   `verify-package.mjs`.
2. Install full OBS Studio (official installer; it cannot install only the virtual
   camera) or decide to allow it. In OBS, enable WebSocket server on 4455 with a
   password. Install the 0.4.0 zip in the SideTone branch host
   (`feat/extensions-panel-secrets` or after PR #25 is merged), enable Camera FX, set
   `obsUrl` and Test action in settings, then open the Camera FX panel and save the OBS
   password there (it goes to `extension-secrets.json`, not `extensions.json`).
   Status becomes Ready. Check scene `SideTone Camera FX` has the camera at the bottom
   and Browser Source above; set the OBS virtual camera output once to that scene.
3. Open the **Per sound** section, tick **Use for this sound** for a sound, choose an
   action (for example Flashbang with strength 40% or Naruto Disappear). Confirm a
   sound without a choice does nothing.
4. In the detail view press **Test** without a Test sound: it runs `testAction`. Pick a
   sound with a saved choice in the Test sound list and press **Test** again: it must
   run that choice. Check the visual, the live camera underneath and the `Recent log`
   lines in the detail view. The panel's **Test action** runs `testAction` and shows a
   notice.
5. Wrong OBS password: save a wrong password in the panel or enable with it; enable
   fails (or reconnects with `OBS_AUTH_FAILED`), the toggle goes off / last error shows
   the code, no crash, OBS unchanged. Close OBS: `OBS_NOT_CONNECTED`; start OBS and
   press Test -> Ready.
6. Trigger mapped sounds with deck hotkeys; check visual, latency and that the camera
   is never hidden. Capture a clean plate in the panel or with the standalone companion
   and set `cleanPlateFile` to its name; the panel's **Capture clean plate** stores it
   in `extension-data/sidetone-camera-fx/assets/`.
7. Toggle the extension off during an action: overlay clears at once, OBS connection
   closes, overlay URL stops responding. Toggle on: per-sound choices still there; the
   stored OBS password still works.
8. Flashbang: off by default; enable only after reading the warning; verify max 65%
   white, max 2 pulses and at least 1.2 s between flashes.
9. Restart SideTone: enabled state, per-sound choices and the stored secret survive.
10. Start the OBS virtual camera and open Discord or the Windows Camera app as a
    DirectShow consumer; trigger an action and save a real frame/screenshot as
    evidence. Until this step produces a real captured frame, the real OBS test is
    unproven.
