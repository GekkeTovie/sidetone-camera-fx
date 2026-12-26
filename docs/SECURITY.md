# Security and safety

SideTone Camera FX runs as a SideTone extension (or as the standalone companion) and
opens a local overlay server and an OBS WebSocket connection. This document lists what
it does, what it never does, and which data stays local. It is not a security
certification and not medical advice.

## Permissions and consent

Manifest permissions are objects with a one-line reason:

```json
[
  { "name": "obs", "reason": "Connects to OBS to run the action you chose." },
  { "name": "local-overlay", "reason": "Starts a local server for the overlay in OBS." }
]
```

- SideTone (host branch `feat/extensions-panel-secrets` @ `7007464`, PR #25) shows both
  permissions in plain words with their reasons and passes
  `context.permissions.has(name)` to the extension. Camera FX checks both names in `onEnable`; when one is missing it returns
  `{ status: 'needs_setup' }` and opens no port and no OBS connection. The branch does
  not enforce permissions yet for first-party extensions (informational until the
  third-party sandbox exists).
- In the older shell simulation (`activate(context)` + `shell-adapter.ts`), a missing
  or refused permission gives `needs_setup` / `PERMISSION_DENIED`: no port and no OBS
  connection.

## Network and access

- **Localhost only.** The overlay HTTP + WebSocket server listens only on `127.0.0.1`
  on a random free port (`overlayPort` default 0). No LAN or internet listener. Setting
  a fixed port stays local; a busy port is reported as `OVERLAY_PORT_IN_USE`.
- **Session token.** Each activation generates a random 24-byte hex token. The overlay
  page, the WebSocket (`/ws`) and the clean-plate URL require it; a wrong or missing
  token gives HTTP 401/403 or is rejected. Static overlay files contain no secret and
  are served from the same local host.
- **HTTP methods.** Only `GET` and `HEAD`. Paths resolve inside the overlay folder;
  path traversal is rejected. The clean plate is served only as a safe basename inside
  `<dataDir>/assets`.
- **No external sources.** Overlay, panel and companion UI load no external URLs,
  fonts, scripts, analytics or telemetry. The overlay has no audio and no network
  traffic beyond the local host. The release zip ships the self-contained `panel.html`
  (inline CSS/JS only).
- **Sandboxed panel.** The host serves `panel.html` at `sidetone-panel://<id>/panel.html`
  with a strict CSP (`default-src 'none'; script-src 'unsafe-inline'; style-src
  'unsafe-inline'; ...`, no network, `base-uri 'none'`, `form-action 'none'`) in an
  iframe with `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`. Panel
  messages are JSON objects `{ type, payload? }` of at most 64 KB and validated by the
  host; unknown or malformed messages are refused. The panel cannot read the stored OBS
  password back; it only sets or clears it and sees `hasPassword`.
- **No telemetry.** The extension sends no data anywhere except the configured local
  OBS WebSocket.

## OBS connection

- **WebSocket 5.x on localhost.** Default `ws://127.0.0.1:4455` (configurable). The OBS
  password is used in the OBS SHA-256 challenge-response and never logged or written to
  settings files by the extension.
- **Password storage.** In contract mode the password lives in the host secret store
  (`extension-secrets.json` in SideTone userData, one secret per extension id,
  encrypted with Electron `safeStorage` / DPAPI on Windows; never plain text), read and
  written through `context.getSecret('obsPassword')` /
  `setSecret('obsPassword', ...)` / `deleteSecret('obsPassword')`. When no secret is
  stored, the environment variable `SIDETONE_OBS_PASSWORD` is the fallback. The panel can
  set or clear the secret and reconnects OBS; the password never goes into settings,
  overlay or logs and is never read back into the panel. The older shell simulation path
  reads `storage.getSecret('obsPassword')`. In standalone companion mode Electron
  `safeStorage` (DPAPI on Windows) stores it in a separate encrypted file; if unavailable
  it stays in memory for the session only (`session-only`).
- **Allowed OBS requests:** `GetVersion`, `GetVirtualCamStatus`, `StartVirtualCam`,
  `StopVirtualCam`, `GetSceneList`, `CreateScene`, `GetInputList`, `CreateInput`,
  `GetSceneItemList`, `GetSceneItemId`, `CreateSceneItem`, `SetSceneItemIndex`,
  `SetInputSettings`, `GetSourceScreenshot`, `PressInputPropertiesButton`.
- **Forbidden requests, never used:** `SetCurrentProgramScene`, `RemoveSceneItem`,
  `SetSceneItemEnabled`, `SetSceneItemTransform`, `Toggle*`. The extension never closes
  OBS, starts/stops streams or recordings, removes sources, or changes the user's
  program scene.
- **Only the own scene.** `SetSceneItemIndex`, `SetInputSettings` and `CreateSceneItem`
  are applied only to the scene `SideTone Camera FX` and its own camera/Browser Source.
  An existing camera source is reused and not modified; the Browser Source gets safe
  settings: local URL, no audio (`reroute_audio: false`), warm (`shutdown: false`,
  `restart_when_active: false`), 60 fps.
- **Temporary OBS actions always restored.** The extension changes no persistent OBS
  state that would hide the camera; when OBS disconnects, the active action stops and
  the overlay clears. Disabling the extension closes the OBS WebSocket, stops the
  overlay server and clears timers/overlay state. No temporary OBS change is left
  behind.
- **Screenshot.** `GetSourceScreenshot` is called only for the chosen camera source, for
  freeze actions and the clean plate. The result goes only to the local overlay or to
  `<dataDir>/assets/clean-plate.jpg`.

## Camera never hidden

- The camera source stays at the bottom of the scene and is never disabled or removed.
  Freeze and clean-plate actions draw an opaque overlay **above** the camera. A missing
  clean plate gives a limited smoke/aura fallback that never covers the whole frame.
- The overlay page has its own dead-man timer (`min(durationMs, 15000) + 150 ms`) and
  clears immediately on `stop`, `panic`, WebSocket close/error or a frozen host. It
  leaves no visible pixel behind.
- The emergency stop (`panic`) wins always: it clears the overlay and pending cues.

## Data and secrets

- Per-sound choices and extension settings live in the local `extensions.json`, keyed
  by extension id and sound id, separate from `library.json`. They never go into an
  exported soundpack or profile. Secrets stay local.
- Disabling or removing the extension keeps the user's stored choices until the user
  deletes the extension data. In contract mode the extension data folder is the host
  `dataDirectory` (`extension-data/sidetone-camera-fx/`; clean plate under
  `assets/`). The OBS password is in the host secret store, not in the data folder.
- The local test harness and fallback `FileExtensionStorage` write the same layout under
  a temp/dev data folder and never touch `library.json`.

## Flash safety

- Flashbang is opt-in and off by default, with a photosensitivity warning in the UI.
- Hard limits, also enforced when loading hand-edited files or settings-form input: max 65%
  white, max 2 pulses, at least 1200 ms cooldown, action duration capped at 15000 ms,
  hide time 2–8 s.
- SideTone owns the audio volume; the extension never plays or amplifies sound.

## Release integrity

- Before installing, the host checks the manifest (`sidetone-extension.json`), version
  and sha256 of the exact zip bytes against the index entry.
- `node scripts/verify-package.mjs release/sidetone-camera-fx-0.4.0.zip --index index.json --version 0.4.0`
  verifies the zip, strict branch manifest fields, icon/entry/panel presence and size,
  version/tag/asset and hash.
- The repo and v0.6.0 release are public, but the public index entry
  (`extensions/index.json` in `Dolfijn004/Sidetone`) currently lists only Webhook;
  Camera FX was removed in `3b3693a` while it was in development.
