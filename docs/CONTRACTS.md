# SideTone Camera FX: module and protocol contracts

Current architecture (20 December 2026). Source of truth for types:
[`src/contracts.ts`](../src/contracts.ts). The shell-facing interface is described in
[SHELL-CONTRACT.md](SHELL-CONTRACT.md).

The project started as a standalone companion with a SideTone fork dock bridge and was
updated into a SideTone extension per Dolfijn004's extensions concept plan and closed
issues #19–#23. Both modes share one engine and one set of actions.

## Layout and ownership

| Area | Files | Role |
|---|---|---|
| Contracts | `src/contracts.ts` | All shared types: actions, config, host snapshot, engine options, extension context/storage/permissions/status/log, panel messages, manifest and index |
| Core | `src/core/actions.ts`, `config.ts`, `state.ts` | 16 actions, config normalisation (flash ≤ 0.65, 1–2 pulses, cooldown ≥ 1200 ms, durations, clean-plate basename), `CueGate` (one action at a time, restart/ignore, cooldown, generation, safe fallback) |
| Engine | `src/engine/camera-engine.ts` | Shared `CameraEngine`: overlay HTTP/WS server on 127.0.0.1 with token, OBS WebSocket setup and watchdog, clean plate, cue/start/stop/panic, `playAction`, `triggerSound`, `applyConfig`, latency `'visible'` event; no Electron or SideTone specifics |
| OBS | `src/host/obs-client.ts`, `obs-manager.ts`, `obs-secret.ts` | OBS WebSocket 5 handshake/auth, safe requests, scene/camera/Browser Source setup, screenshots, safeStorage password (standalone) |
| Extension | `src/extension/contract-host.ts`, `shell-adapter.ts`, `runtime.ts`, `settings.ts`, `storage.ts`, `mock-shell.ts`, `entry.ts` | `contract-host.ts` implements the real branch API (`onEnable(context)`, `onDisable()`, `onSignal(signal, { choice, test, dataDirectory, permissions, log })`) around the shared runtime; `shell-adapter.ts` adapts the older `SidetoneShellContext` used by the local simulation; `entry.ts` is bundled to `main.mjs` and exports both |
| Panel | `src/panel/panel.html`, `panel.js`, `panel.css` | Legacy local preview panel. The branch has no HTML panel slot and the release zip ships no `panel/` folder; the branch renders the manifest `settings` and `soundSettings` forms |
| Standalone shell | `src/main.ts`, `src/preload.ts`, `src/ui/*`, `src/host/host.ts`, `src/host/sidetone-client.ts` | Electron companion with tray, window, local UI, dock-bridge client; `CameraHost extends CameraEngine` adds bridge, sound/deck listing, `camera-effects.json` persistence |
| Overlay | `src/overlay/overlay.html`, `overlay.js`, `overlay.css`, `engine.js` | Canvas 2D overlay for all 16 actions, protocol controller, dead-man timer, no audio, no external URLs |
| Dev/test | `scripts/*`, `dev/*`, `tests/*` | Mock OBS, package build/verify, local test index + host simulation, Electron capture scripts, node:test suites |

Hard rules: never hide/disable/remove the camera; never call `SetCurrentProgramScene`,
`RemoveSceneItem`, `SetSceneItemEnabled`, `SetSceneItemTransform` or `Toggle*`; overlay
never plays audio; all visuals are original procedural art; no AI attribution in
commits (author GekkeTovie).

## Engine (`CameraEngine`)

`new CameraEngine(options: CameraEngineOptions)` with `homeDir`, `overlayDir`, `log?`,
`obs?`, `port?`, `autoConnect?`, `configSource: 'file' | 'memory'`, `initialConfig?`,
`onConfigPersist?`, `bridgeSend?`, `writeHostFile?`.

- `start()` -> `{port, token, overlayUrl}`; serves `/overlay.html?token=...`,
  `/overlay.js|overlay.css|engine.js`, `/asset/clean-plate?token=...`,
  `/ws?role=overlay&token=...`, `/ws?role=ui&token=...` on `127.0.0.1`.
- `stop()`, `panic()`, `reset()`, `captureCleanPlate()`, `connectObs()`,
  `setObsPassword()`, `getConfig()`, `updateConfig(patch)`, `applyConfig(config)`.
- `playAction(actionId, {withSound?})` for the standalone UI/test buttons.
- `triggerSound(soundId, opts?: TriggerSoundOptions)` for extension sound events:
  binding or forced action, per-sound params (`flashOpacity`, `flashPulses`,
  `hideSeconds`, `bossName`, `censoredBox`, `durationMs`), immediate prepare + start,
  `receivedAt` for latency.
- Bridge methods `handleBridgeCue/Go/Cancel` use `bridgeSend` for `cue-result` and
  `play-sound`.
- Events: `'snapshot'`, `'log'`, `'visible'` `{actionId, cueId, receivedAt, startedAt,
  latencyMs}` (overlay `started` ack or 120 ms fallback).

Config defaults (`src/core/config.ts`): OBS `ws://127.0.0.1:4455`, scene
`SideTone Camera FX`, overlay input `SideTone Camera FX Overlay`, 1280×720, flash
`{maxOpacity: 0.65, pulses: 2, cooldownMs: 1200}`, `maxDurationMs: 15000`,
`overlayOffsetMs: 0`, `autoStartVirtualCam: false`, `bossName: STREAM BOSS`.

## Overlay protocol

Messages host -> overlay: `cue` (actionId, number, durationMs, params, hasCleanPlate,
cleanPlateUrl, optional freezeDataUrl/bossName), `start` (`startAt` epoch ms), `stop`,
`panic`, `assets`. Overlay -> host: `hello`, `ready`, `prepared`, `started`, `done`,
`error`. On close/error, `stop` or `panic` the overlay clears immediately and cancels
timers/rAF. Dead-man timer: `min(durationMs, 15000) + 150 ms`.

## OBS manager

`ensureSetup({scene, cameraSource, overlayInputName, overlayUrl, width, height})`:
reuses or creates the scene, camera source (`dshow_input` / first camera input) and
Browser Source (`browser_source`, local URL, no audio, warm, 60 fps), ensures the camera
is at the bottom and the overlay on top, and returns ids. Allowed and forbidden OBS
requests are listed in [SECURITY.md](SECURITY.md). `GetSourceScreenshot` is used only
for camera freeze frames and the clean plate.

## Extension contract summary

Real branch contract (Dolfijn004/Sidetone `extensions-infrastructure`, commit 96edbae):

- Entry exports `onEnable(context)`, `onDisable()`, `onSignal(signal, { choice, test, dataDirectory, permissions, log })`;
  `context = { id, version, directory, dataDirectory, settings, permissions, log }`.
  `main.mjs` is bundled from `src/extension/entry.ts`. The old `activate(context)`
  export stays for the local shell simulation and companion tests only.
- `onEnable` starts the overlay server and OBS; failures throw an Error with `code`
  (one of the agreed codes) and `recoverable: true`, which the host keeps. A missing
  `obs` or `local-overlay` permission returns `{ status: 'needs_setup' }`. `onSignal`
  with a choice runs that action; the Test button sends `soundId: "test"`,
  `choice: null`, `test: true` and runs `settings.testAction`; a normal sound with
  `choice: null` does nothing.
- `sound.play` payload: `{type, soundId, name, tags, volume, source, timestamp}` with
  `source: 'deck' | 'hotkey' | 'ui' | 'preview'`.
- Error codes: `OBS_NOT_CONNECTED`, `OBS_AUTH_FAILED`, `OVERLAY_PORT_IN_USE`,
  `INVALID_CONFIG`, `ASSET_MISSING`. Host statuses: `off | ready | needs_setup | error`.
- Per-sound choices and settings live in the branch `extensions.json` record under
  `settings` and `choicesByExtensionId['sidetone-camera-fx']`; choice values are flat
  `soundSettings` objects (`action`, `durationMs`, `flashOpacity`, `flashPulses`,
  `hideSeconds`, `bossName`, `censoredBox.x/y/w/h`). The data folder is the host
  `dataDirectory` (`extension-data/sidetone-camera-fx/`); the OBS password comes from
  the `obsPasswordFile` file in that folder or `SIDETONE_OBS_PASSWORD`.
- Manifest `sidetone-extension.json`: only `id`, `name` (`Camera FX`), `version`,
  `description`, `icon: "icon.png"`, `entry: "main.mjs"`, `permissions` as objects,
  `triggers: ["sound.play"]`, `sounds: "any"`, `settings` JSON Schema and
  `soundSettings` JSON Schema. No `panel`, `x-perSound` or `x-actionOptions`.
- The old HTML panel (`src/panel/`) stays in the repo for local preview only; the
  release zip ships no `panel/` folder because the branch has no panel slot.
- Release `sidetone-camera-fx-0.3.0.zip` + `.sha256`; index entry shape
  `{schemaVersion: 1, extensions: [{id, name, description, repo, releaseTag, asset,
  sha256}]}`. No entry in the public index while the repo is private.

Full details and the gap list: [SHELL-CONTRACT.md](SHELL-CONTRACT.md) and
[FEEDBACK-FOR-DOLFIJN004.md](FEEDBACK-FOR-DOLFIJN004.md).

## Standalone dock-bridge protocol

SideTone fork (`sidetone-deck/electron/deck-bridge.ts`, branch
`feat/camera-fx-bridge` in `GekkeTovie/soundboard`) runs a WebSocket server on
`127.0.0.1` and writes `deck-bridge.json` (`port`, `token`, `pid`) in the SideTone data
folder. Messages: `welcome`, `deck-cue {id, soundId, control, at}`, `deck-go {id}`,
`deck-cancel {id}`, `cue-result {id, accepted, reason?}`, `play-sound {soundId}`,
`panic`, `request-state`.

Cue flow: on a deck press the bridge sends `deck-cue` and waits up to 800 ms. `accepted`
forwards the press (sound plays) and sends `deck-go`; `blocked` drops the press and its
release (no sound); `unbound`/`unavailable` plays the sound normally. Releasing while a
cue is pending cancels it and never forwards later. No companion connected or timeout:
forward normally. `CameraHost` receives cues, answers through `bridgeSend`, and sends
`play-sound` for UI test buttons with sound. `library.json` and `deck.json` are read
read-only by `src/host/sidetone-client.ts`.

## Commands

```bash
npm test                  # build + node --test tests/*.test.mjs
npm run typecheck
npm run package:release   # zip + sha256 + index.json
node scripts/verify-package.mjs release/sidetone-camera-fx-0.3.0.zip --index index.json --version 0.3.0
node dev/build-test-extension.mjs
node scripts/local-install-test.mjs
SIDETONE_BRANCH_DIR=<Sidetone extensions-infrastructure checkout> node scripts/sidetone-branch-host-test.mjs
```
