# Testing, evidence and live checklist

## Commands

```bash
cd sidetone-camera-fx
npm test                  # npm run build && node --test tests/*.test.mjs
npm run typecheck         # strict TypeScript, no emit
npm run package:release   # bundle main.mjs, build release/sidetone-camera-fx-0.1.0.zip + .sha256, update index.json
node scripts/verify-package.mjs release/sidetone-camera-fx-0.1.0.zip --index index.json --version 0.1.0
node dev/build-test-extension.mjs   # rebuild local test index + test extension zips
node scripts/local-install-test.mjs # local SideTone Addons host simulation (53 checks)
```

All tests use local resources only: `node:test`, a real WebSocket mock OBS server
(`scripts/mock-obs.mjs`), a fake SideTone service, a mock shell and a real overlay
WebSocket client. No real OBS, camera, Stream Dock or SideTone host is needed.

## Current test status (measured 20 December 2026)

`npm test` -> **102 tests, 102 pass, 0 fail**; `node scripts/local-install-test.mjs` ->
**53 passed, 0 failed** (saved in `dev/local-install-test-output.txt`).

| Test file | Count | What it proves |
|---|---:|---|
| `tests/core.test.mjs` | 27 | 16 actions in order, Togi #16, Flashbang opt-in/cooldown/limits, `CueGate` restart/ignore/generation/fallback, config normalisation and atomic save |
| `tests/obs.test.mjs` | 12 | OBS WebSocket 5 handshake + auth (good/bad password), requests/timeouts, `ensureSetup` creates/reuses scene + camera + Browser Source once, overlay above camera, no forbidden requests, screenshot/refresh, disconnect |
| `tests/overlay.test.mjs` | 13 | `hello`/`ready`, freeze cue, start/duration/done and `startAt`, dead-man timer, stop/panic/WS-close clears, stale generation, clean-plate fallback, flash <= 65% and <= 2 pulses, all 16 drawings, Togi placeholder |
| `tests/host.test.mjs` | 16 | Standalone `CameraHost`: start/token/`host.json`, OBS setup via mock OBS, deck cue unbound/accepted/cancel, long action ignores, short restarts, Flashbang opt-in/cooldown, smoke fallback, screenshot cue, clean plate, overlay disconnect, test buttons/`play-sound`, slow screenshot timeout |
| `tests/sidetone-client.test.mjs` | 4 | Dock-bridge connection + token, waiting for token file and reconnect, read-only `library.json`/`deck.json`, missing/broken files |
| `tests/e2e.test.mjs` | 3 | End-to-end standalone flow with real `CameraHost`, real `ObsClient`/`ObsManager`, mock OBS, real overlay WS and the real SideTone `DeckBridge` (all 16 actions, forbidden requests, bridge gating, panic) |
| `tests/extension.test.mjs` | 9 | Extension runtime: activation/OBS/overlay server, mapped `sound.play` + latency, unmapped no-op, clamped per-sound flash options, flat `censoredBox.*` -> nested box, test trigger, refused permissions (no port, no OBS), wrong password `OBS_AUTH_FAILED`, closed OBS `OBS_NOT_CONNECTED`, deactivate mid-overlay closes sockets/port, per-sound persistence through `extensions.json` without touching `library.json`, entry activation shape |
| `tests/panel.test.mjs` | 7 | Panel pure helpers: schema-derived fields and action options from manifest, clamping at hard safety limits, `buildChoice`, per-sound normalisation, English status labels (`Off`, `Ready`, `Needs setup`, `Error`), search and formatting |
| `tests/manifest.test.mjs` | 8 | Manifest valid + invalid mutations (id, version, unsafe entry/icon, permissions objects, missing reason, trigger, settings), index validation, package verification (hash/version/entry/icon/panel), real zip |
| `tests/local-install.test.mjs` | 1 | Runs `scripts/local-install-test.mjs` and requires exit 0 (skips when the release zip is absent) |
| `tests/package-runtime.test.mjs` | 1 | Extracts the release zip to a temp folder, imports the bundled `main.mjs` as ESM in plain Node, activates it with a mock shell against mock OBS and a real overlay WebSocket client, and checks `sound.play`, test trigger, per-sound options and deactivate |

## Local test index and host simulation

The repo is private, so the public index entry is postponed (see
[SHELL-CONTRACT.md](SHELL-CONTRACT.md)). Development uses:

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

Note: a changed OBS password secret is read at activation; after changing it, toggle
the extension off and on. A closed OBS is retried on the next sound/test trigger.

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
- `scripts/capture-ui-evidence.cjs` — companion UI and panel screenshots
  (`ui-companion*.png`, `ui-panel*.png`, `_ui-capture.json`) when present.

Run from the repo root after `npm run build`:

```bash
node_modules/electron/dist/electron.exe scripts/capture-evidence.cjs
```

Evidence is a snapshot of the code at capture time; it is not a live OBS recording.
The current `docs/evidence/` folder contains the per-action PNGs (01–16, Togi in two
phases, Naruto fallback), `_capture.json`, the companion UI screenshots
(`ui-companion*.png`) and the panel screenshots (`ui-panel*.png`, `ui-panel-narrow.png`)
with `_ui-capture.json` for what was captured and how.

## Not live tested

- **Real OBS Studio**: OBS is not installed on `DESKTOP-9GPI2BJ`. Scene setup,
  Browser Source rendering, the virtual camera output choice, real camera screenshots
  and real latency are untested.
- **Real SideTone Addons host**: the extension host is not built yet. The entry shape,
  panel postMessage relay and `extensions.json` API are verified with the mock shell and
  local harness only.
- **Physical Stream Dock / HID** and the SideTone fork dock-bridge on real hardware.
- A signed Windows installer.

## Manual live checklist (Merlijn, with OBS and the SideTone host)

1. `npm test` and `node scripts/local-install-test.mjs` are green.
2. Real OBS: enable WebSocket server on 4455 with a password. Enable the extension,
   grant `obs` + `local-overlay`; status becomes Ready. Check scene
   `SideTone Camera FX` has the camera at the bottom and Browser Source above; set the
   virtual camera output once to that scene.
3. Permission refusal: refuse `local-overlay`; status shows Needs setup and no overlay
   URL/port appears. Grant again and re-enable.
4. Wrong OBS password: status shows Error `OBS_AUTH_FAILED`; no crash, OBS unchanged.
   Close OBS: Error `OBS_NOT_CONNECTED`; start OBS and press Test -> Ready.
5. Map two sounds in the panel (for example Flashbang with strength 40% and Naruto
   Disappear). Confirm a sound without a choice does nothing.
6. Capture a clean plate (empty room). Trigger mapped sounds with deck hotkeys; check
   visual, latency log and that the camera is never hidden.
7. Toggle the extension off during an action: overlay clears at once, OBS connection
   closes, overlay URL stops responding. Toggle on: per-sound choices still there.
8. Flashbang: off by default; enable only after the warning; verify max 65% white,
   max 2 pulses and at least 1.2 s between flashes.
9. Restart SideTone: enabled state, permissions and per-sound choices survive.
10. Record a short clip and take screenshots for the real-OBS evidence folder.
