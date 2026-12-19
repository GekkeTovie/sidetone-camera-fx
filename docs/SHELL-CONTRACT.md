# SideTone Addons shell contract for SideTone Camera FX

This document is the integration contract for Dolfijn004's SideTone Addons host. It
describes exactly what the shell calls, what it passes, what the extension sends back,
and what is still an assumption. The source of truth for the types is
[`src/contracts.ts`](../src/contracts.ts); the adapter that normalises the shell context
is [`src/extension/shell-adapter.ts`](../src/extension/shell-adapter.ts).

The confirmed agreements from issues #19–#23 are applied here: permissions are objects,
status values are `off | ready | needs_setup | error`, the error object is
`{state, code, message, recoverable}`, `sound.play` has the exact payload below, the
manifest is `sidetone-extension.json` with `icon: "icon.png"` and `entry: "main.mjs"`,
and the release is `sidetone-camera-fx-0.1.0.zip` + `.sha256` with tag `v0.1.0`.

## Loading the extension

The release zip root contains `sidetone-extension.json`, `main.mjs`, `icon.png`,
`overlay/*` and `panel/*`. `main.mjs` is one ESM bundle (Node builtins + bundled `ws`);
the installed extension folder needs no `npm install`.

```js
// Shell: after hash, manifest and version checks and after unpacking to <extDir>
const mod = await import(pathToFileURL(path.join(extDir, 'main.mjs')).href);
const activation = await mod.activate(context); // mod.default.activate works too
// later, on toggle off:
await activation.deactivate();
```

`activate(context)` returns an `ExtensionActivation`:

```ts
type ExtensionActivation = {
  deactivate(): Promise<void> | void;
  getStatus(): ExtensionStatusReport;
  getLog(): ExtensionLogEntry[];
  testTrigger(input: { soundId?: string; actionId?: ActionId }): Promise<PlayResult>;
};
```

Assumption A1: the confirmed issues say “`activate` when enabled, `deactivate` when
disabled” but do not fix the module call shape. We export both a named `activate` and
`default.activate`, and also accept an object with `activate`/`deactivate`. If the core
prefers another shape (for example a class or an `init(api)` function), only
`src/extension/entry.ts` and `shell-adapter.ts` need to change; the runtime and engine
stay the same.

## Shell context

```ts
export type SidetoneShellContext = {
  extension: { id: string; version: string; dir: string; dataDir?: string };
  shell?: { version?: string; platform?: string; userDataDir?: string };
  events: { on(event: 'sound.play', handler: (event: SoundPlayEvent) => void): () => void };
  storage: ExtensionStoragePort;
  permissions?: ExtensionPermissionsPort;
  reportStatus?(status: ExtensionStatusReport): void;
  log?(entry: ExtensionLogEntry): void;
  lifecycle?: { onDisable?(handler: () => void): () => void };
};
```

- `extension.dir` is the installed package root (contains `main.mjs`, `overlay/`,
  `panel/`). The runtime serves `overlay/` from `<dir>/overlay` by default.
- `extension.dataDir` (or `storage.dataDir`, or `shell.userDataDir/extensions-data/<id>`)
  is a writable folder for local files (`assets/clean-plate.jpg` and, in dev, the
  fallback `extensions.json`).
- `events.on('sound.play', handler)` returns an unsubscribe function. The extension
  subscribes only while active and unsubscribes on `deactivate`.
- `storage` and `permissions` are required for a real activation; a missing `permissions`
  object means **both permissions are denied** (never a silent grant). A missing or
  invalid `storage` throws a clear error during activation and the shell should show
  `error` / `INVALID_CONFIG`.
- `reportStatus` is called whenever status changes (activation, OBS connect/disconnect,
  action accepted/blocked, latency update, errors, deactivation).
- `log` receives each trigger/action log entry (also available via `getLog()`).
- `lifecycle.onDisable(handler)` registers a callback the shell calls when the user
  disables the extension; the runtime then runs `deactivate()` itself, so the shell may
  skip an extra explicit `deactivate()` call (both are idempotent).

Minimal shell wiring:

```js
const context = {
  extension: { id: manifest.id, version: manifest.version, dir: extDir, dataDir },
  shell: { version: app.getVersion(), platform: process.platform, userDataDir },
  events: {
    on(name, handler) { if (name === 'sound.play') events.on(name, handler); return () => events.off(name, handler); },
  },
  storage: {
    dataDir,
    getSettings: () => store.get(manifest.id, 'settings'),
    setSettings: (settings) => store.set(manifest.id, 'settings', settings),
    getPerSound: () => store.get(manifest.id, 'perSound'),
    setPerSound: (soundId, choice) => store.setPerSound(manifest.id, soundId, choice),
    onPerSoundChanged: (listener) => store.onChange(manifest.id, 'perSound', listener),
    getSecret: (key) => secrets.get(manifest.id, key),
    setSecret: (key, value) => secrets.set(manifest.id, key, value),
  },
  permissions: { has: (name) => permissions.isGranted(manifest.id, name) },
  reportStatus: (status) => extensionUi.setStatus(manifest.id, status),
  log: (entry) => extensionUi.appendLog(manifest.id, entry),
  lifecycle: { onDisable: (handler) => lifecycle.onDisable(manifest.id, handler) },
};
const activation = await (await import(pathToFileURL(path.join(extDir, 'main.mjs')).href)).activate(context);
```

## Event: `sound.play` (#23)

Exact payload emitted by SideTone when a sound starts playing (deck, hotkey, UI button
or preview):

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

| Field | Type | Meaning |
|---|---|---|
| `type` | `"sound.play"` | event name |
| `soundId` | string | library sound id; key for the per-sound choice |
| `name` | string | sound display name (for the log/test trigger) |
| `tags` | string[] | sound tags (`[]` if none) |
| `volume` | number 0..1 | playback volume set by SideTone |
| `source` | `"deck" \| "hotkey" \| "ui" \| "preview"` | where the play came from |
| `timestamp` | number | milliseconds since epoch when the sound started |

The test button uses the **same path** as a real trigger. It calls `testTrigger()` with
`source: "ui"`; for an action-only test (no mapped sound) the runtime uses an internal
sound id `test:<actionId>` and the same engine trigger path. Other sources are rejected
by the type contract; the runtime still accepts unknown strings defensively and uses
them only in the log.

Camera FX only acts when `perSound[soundId]` exists. A sound without a choice does
nothing (logs `ignored`, no status change). A blocked action (for example Flashbang not
opted in, or a long action busy) is logged as `blocked` and nothing is drawn. The sound
itself is already playing via SideTone; the extension never plays audio.

## Permissions (#21)

Manifest:

```json
"permissions": [
  { "name": "obs", "reason": "Connects to OBS to run the action you chose." },
  { "name": "local-overlay", "reason": "Starts a local server for the overlay in OBS." }
]
```

The shell shows both with their reason and lets the user grant or refuse each. The
extension owns its OBS WebSocket connection and its overlay HTTP/WS server; SideTone
does not proxy OBS actions.

- Both `obs` and `local-overlay` are required to activate. Before either port is opened
  or an OBS socket is created, the runtime calls `permissions.has('obs')` and
  `permissions.has('local-overlay')`.
- If either is refused (or `permissions` is missing), the status becomes
  `{ "state": "needs_setup", "code": "PERMISSION_DENIED", "message": "OBS or local-overlay permission was refused. Allow it in SideTone to enable Camera FX.", "recoverable": true }`.
  No port is opened and no OBS connection is made; `sound.play` events are ignored until
  the extension is toggled on again after the grant.
- `obs`: OBS WebSocket 5.x at `settings.obsUrl` (default `ws://127.0.0.1:4455`). The OBS
  password comes from `storage.getSecret('obsPassword')` if the shell provides secrets
  (assumption A5).
- `local-overlay`: HTTP + WebSocket server on `127.0.0.1` with a random port and a
  random 24-byte session token (`overlay.html?token=...`, `/ws?role=overlay&token=...`,
  `/asset/clean-plate?token=...`). Only GET/HEAD are served; paths stay inside the
  overlay folder; wrong or missing tokens get 401/403.
- Detail view content: SideTone shows the permission list with reasons, OBS state
  (connected / not connected / wrong password) and the overlay URL with a copy button.
  In Camera FX this data is in `status.detail.obs`, `status.detail.overlay` and also
  rendered by the panel.

## Storage and per-sound choices (#19)

```ts
interface ExtensionStoragePort {
  readonly dataDir: string;
  getSettings(): Promise<Record<string, unknown> | null>;
  setSettings(settings: Record<string, unknown>): Promise<void>;
  getPerSound(): Promise<Record<string, PerSoundChoice>>;
  setPerSound(soundId: string, choice: PerSoundChoice | null): Promise<void>;
  onPerSoundChanged?(listener: (all: Record<string, PerSoundChoice>) => void): () => void;
  getSecret?(key: string): Promise<string | null> | string | null;
  setSecret?(key: string, value: string | null): Promise<void>;
}
type PerSoundChoice = {
  actionId: ActionId;
  options?: {
    flashOpacity?: number;      // 0.05..0.65
    flashPulses?: number;       // 1..2
    hideSeconds?: number;       // 2..8 (instant-transmission)
    bossName?: string;          // boss-intro, max 60 chars
    censoredBox?: { x: number; y: number; w: number; h: number }; // 0..1, w/h > 0
    durationMs?: number;        // 100..15000, also capped by settings.maxDurationMs
  };
};
```

The runtime normalises and clamps everything again on read and write (unknown action ->
entry dropped; unknown/irrelevant options dropped; flash opacity never above 0.65; 1–2
pulses; hide 2–8 s; duration 100–15000 ms). The panel sends flat keys
`censoredBox.x/y/w/h`; the runtime stores the nested `censoredBox` shape and accepts
both.

### `extensions.json` layout

SideTone owns the file. The extension only sees its own entry through the storage port.
Local only; never in `library.json`, a soundpack or a profile. Disabling or removing the
extension keeps the data until the user deletes the extension data.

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
        "obsScene": "SideTone Camera FX",
        "cameraSource": "Webcam",
        "overlayInputName": "SideTone Camera FX Overlay",
        "overlayWidth": 1280,
        "overlayHeight": 720,
        "flashbangEnabled": false,
        "flashMaxOpacity": 0.65,
        "flashPulses": 2,
        "flashCooldownMs": 1200,
        "maxDurationMs": 15000,
        "overlayOffsetMs": 0,
        "cleanPlateFile": "clean-plate.jpg",
        "autoStartVirtualCam": false,
        "bossName": "STREAM BOSS"
      },
      "perSound": {
        "sound-flash": { "actionId": "flashbang", "options": { "flashOpacity": 0.4, "flashPulses": 1 } },
        "sound-censor": { "actionId": "censored", "options": { "censoredBox": { "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4 } } }
      },
      "secrets": { "obsPassword": "local-only" }
    }
  }
}
```

`enabled`, `installedVersion` and `permissions` are core-owned fields; the extension
writes only `settings`, `perSound` and `secrets` (via `getSecret`/`setSecret`). The clean
plate image is a local file `<dataDir>/assets/clean-plate.jpg`; `settings.cleanPlateFile`
records the file name. The repo also ships `FileExtensionStorage`
(`src/extension/storage.ts`), which uses this exact shape for standalone/dev runs and
for the local host simulation.

## Status, errors, lifecycle

```ts
type ExtensionStatusReport = {
  state: 'off' | 'ready' | 'needs_setup' | 'error';
  code?: 'OK' | 'OBS_NOT_CONNECTED' | 'OBS_AUTH_FAILED' | 'OVERLAY_PORT_IN_USE'
       | 'INVALID_CONFIG' | 'ASSET_MISSING' | 'PERMISSION_DENIED' | 'SHELL_ERROR';
  message: string;          // user-facing, English
  recoverable?: boolean;
  detail?: {
    obs?: ObsStatus;        // { status, message, obsVersion?, obsWebSocketVersion?, virtualCam? }
    overlay?: { url?: string; ready: boolean; clients: number };
    permissions?: { obs: boolean; 'local-overlay': boolean };
    latencyMs?: number | null;
  };
};
```

State meanings (UI labels: Off, Ready, Needs setup, Error):

| State | When | Example |
|---|---|---|
| `off` | before activation and after `deactivate()` | `{state:'off', code:'OK', message:'Camera FX is off.'}` |
| `ready` | extension active, both permissions granted, OBS connected, scene + Browser Source ready | OBS connected; overlay server up |
| `needs_setup` | permission refused, or OBS connected but the scene/source setup is not ready yet | `PERMISSION_DENIED` or `INVALID_CONFIG` |
| `error` | OBS unreachable/closed, OBS password rejected, overlay port in use, settings unreadable, payload error | error object below |

Error object (exactly as confirmed):

```json
{ "state": "error", "code": "OBS_NOT_CONNECTED", "message": "OBS is not connected. Start OBS and enable the WebSocket server on port 4455.", "recoverable": true }
```

| Code | State | Recoverable | Behaviour |
|---|---|---|---|
| `OBS_NOT_CONNECTED` | `error` | `true` | OBS closed/unreachable; a later sound or test trigger retries the connection |
| `OBS_AUTH_FAILED` | `error` | `true` | wrong/absent OBS password; no crash, no OBS changes; fix the secret and re-enable |
| `OVERLAY_PORT_IN_USE` | `error` | `true` | local overlay server could not bind; toggle off/on or retry |
| `INVALID_CONFIG` | `error` or `needs_setup` | `true` | settings unreadable, or OBS connected but scene not ready |
| `ASSET_MISSING` | `error` | `true` | required local asset missing (for example clean plate) |
| `PERMISSION_DENIED` | `needs_setup` | `true` | `obs` or `local-overlay` refused; no port, no OBS |
| `SHELL_ERROR` | `error` | `true` | unexpected adapter/runtime error; core stays up |

`message` is always English and user-facing. The shell keeps showing the last error
until the next successful start/trigger. A recoverable error retries on the next sound
or test button. A non-recoverable error keeps the extension stopped until the user acts
(currently all Camera FX errors are recoverable).

Activation sequence (what runs inside `activate(context)`):

1. `permissions.has('obs')`, `permissions.has('local-overlay')`; load `settings` and
   `perSound` from storage.
2. Permission denied -> `needs_setup`/`PERMISSION_DENIED`; stop (no server, no OBS).
3. Create the shared `CameraEngine` in memory-config mode, start the local overlay
   HTTP/WS server on 127.0.0.1 (random port, token). Failure -> `OVERLAY_PORT_IN_USE`.
4. Subscribe to `sound.play`, `onPerSoundChanged`, `onDisable`.
5. Read `obsPassword` secret, connect OBS WebSocket, call `ensureSetup` (scene
   `SideTone Camera FX`, camera source, Browser Source `SideTone Camera FX Overlay`
   above the camera), check virtual camera status.
6. Report `ready` when OBS is connected and setup succeeded; otherwise the matching error
   status with `detail.obs` and `detail.overlay`.

Deactivation sequence (`deactivate()`):

1. Mark inactive and unsubscribe all events/listeners.
2. Panic the overlay (clear page now), stop active action and pending cues, clear timers
   and latency waiters.
3. Stop the overlay server: close overlay/UI WebSockets and the HTTP listener (port is
   released).
4. Disconnect the OBS WebSocket; no temporary OBS change is left behind because the
   extension never hides sources or changes scenes.
5. Report `{state:'off', code:'OK', message:'Camera FX is off.'}`. Per-sound choices and
   settings stay in `extensions.json`. `deactivate()` is idempotent.

Other OBS safety rules: only the safe OBS WebSocket requests are used (`GetVersion`,
`GetVirtualCamStatus`, `StartVirtualCam`, `StopVirtualCam`, `GetSceneList`,
`CreateScene`, `GetInputList`, `CreateInput`, `GetSceneItemList`, `GetSceneItemId`,
`CreateSceneItem`, `SetSceneItemIndex`, `SetInputSettings`, `GetSourceScreenshot`,
`PressInputPropertiesButton`). Never `SetCurrentProgramScene`, `RemoveSceneItem`,
`SetSceneItemEnabled`, `SetSceneItemTransform` or `Toggle*`. The camera source is never
disabled or removed; actions draw an opaque overlay above it, and the overlay page has a
dead-man timer that clears it even if the host freezes.

## Event log and latency

`getLog()` and `context.log(entry)` use:

```ts
type ExtensionLogEntry = {
  at: number;                  // epoch ms when logged
  source?: string;             // deck | hotkey | ui | preview
  soundId?: string;
  soundName?: string;
  actionId?: ActionId;
  result: 'started' | 'blocked' | 'ignored' | 'error' | 'test' | 'info';
  message: string;
  latencyMs?: number;
  triggerAt?: number;          // trigger time used for latency
};
```

The log keeps the last 20 entries. Latency is measured from the trigger time
(`sound.play.timestamp` if it is plausible, otherwise receipt time) to the overlay's
`started` ack (first frame), with a 120 ms fallback if no ack arrives; it is reported in
the log entry and `status.detail.latencyMs`. This is app-level latency, not
glass-to-glass camera latency.

## Panel UI slot (#19)

The manifest carries the optional field `"panel": "panel/panel.html"`. The shell hosts
`panel/panel.html` (+ `panel.js`, `panel.css`) in an isolated frame (sandboxed iframe or
webview) on the extension detail page and relays messages. The panel needs no shell
globals and uses only local files (CSP-safe: no inline scripts, no external URLs).

Panel -> shell (`PanelClientMessage`, sent through `window.parent.postMessage`):

| Message | Meaning |
|---|---|
| `{type:'sidetone:ready'}` | panel loaded, ready for context |
| `{type:'sidetone:setPerSound', soundId, choice}` | save/clear one per-sound choice (`choice` null clears) |
| `{type:'sidetone:setSettings', settings}` | save partial extension settings (already clamped by panel; runtime clamps again) |
| `{type:'sidetone:test', soundId?}` or `{type:'sidetone:test', actionId}` | test button; same path as a real trigger (`source: 'ui'`) |
| `{type:'sidetone:captureCleanPlate'}` | capture empty-room clean plate via OBS camera screenshot |
| `{type:'sidetone:refreshSidetone'}` | log/refresh request (the host refreshes the sound list) |

Shell -> panel (`PanelHostMessage`, via `iframe.contentWindow.postMessage` / webview send):

```ts
type PanelContext = {
  extensionId: 'sidetone-camera-fx';
  version: '0.1.0';
  sounds: { id: string; name: string; emoji?: string; color?: string }[];
  settings: ExtensionSettings;              // flat settings, see README
  perSound: Record<string, PerSoundChoice>;
  schema: Record<string, unknown>;          // manifest `settings` JSON Schema (or whole manifest)
  overlayUrl?: string;
};
type PanelHostMessage =
  | { type: 'sidetone:context'; context: PanelContext }
  | { type: 'sidetone:data'; data: Partial<PanelContext> }
  | { type: 'sidetone:status'; status: ExtensionStatusReport; log: ExtensionLogEntry[] }
  | { type: 'sidetone:result'; result: PlayResult & { soundId?: string } };
```

- The panel derives settings fields from `context.schema.properties`, action choices from
  `context.schema['x-perSound'].actionId.enum`, and per-action extra fields from
  `context.schema['x-actionOptions'][actionId]`. Action names can be passed as
  `schema['x-actionNames']`; otherwise the panel uses its built-in English names.
- The shell forwards each PanelClientMessage to the runtime's
  `handlePanelMessage(message)` (present on `CameraFxExtensionRuntime`) or applies it
  through its own storage/permissions layer, then sends updated `sidetone:data` /
  `sidetone:status` / `sidetone:result` back to the panel. The runtime method supports
  `setPerSound`, `setSettings`, `test`, `captureCleanPlate` and `refreshSidetone`.
  With the packaged `main.mjs` activation object, route `setPerSound`/`setSettings`
  through the storage port and `test`/`captureCleanPlate` through `testTrigger` /
  clean-plate capture as available.
- If no `sidetone:context` arrives within ~450 ms, the panel starts a local preview mode
  with demo sounds (useful for review without a shell).

## Manifest, release and index (#22)

Manifest fields and package contents are listed in the [README](../README.md#manifest-sidetone-extensionjson).
Key points: `icon` is `icon.png` at the package root; `entry` is `main.mjs`;
permissions are objects; `settings` includes `x-perSound` and `x-actionOptions`
(extension fields used by the panel). `panel` is an extra optional field for the HTML
panel; it is not in Dolfijn's confirmed field list (assumption A3).

Release: tag `v0.1.0`, asset `sidetone-camera-fx-0.1.0.zip`, hash file
`sidetone-camera-fx-0.1.0.zip.sha256` with `<sha256>  <filename>`, and the same sha256
in the index entry. Verify with:

```bash
node scripts/verify-package.mjs release/sidetone-camera-fx-0.1.0.zip --index index.json --version 0.1.0
```

The public index is `extensions/index.json` in `Dolfijn004/Sidetone` on `main`; a
first-party entry is added by PR when the repo and release are public. Until then the
repo is private and the entry stays out of that index; development uses
`dev/index.local.json` and `dev/test-extension/` (test extension `sidetone-test-echo`).

## Open questions and assumptions

| # | Assumption in our adapter | What to confirm / change |
|---|---|---|
| A1 | Entry shape: ESM `main.mjs` exporting `activate(context)` and `default.activate`, returning `{deactivate, getStatus, getLog, testTrigger}` | Core's actual call shape; we adapt `entry.ts`/`shell-adapter.ts` |
| A2 | Shell API method names: `events.on`, `storage.getSettings/setSettings/getPerSound/setPerSound/onPerSoundChanged/getSecret/setSecret`, `permissions.has`, `reportStatus`, `log`, `lifecycle.onDisable` | If core names differ, map them inside `src/extension/shell-adapter.ts` only |
| A3 | Panel discovery: manifest field `panel: "panel/panel.html"` and postMessage protocol/types above | Core's HTML panel loading convention and message relay; UI slot in the detail page |
| A4 | `dataDir` provided through `extension.dataDir`, `storage.dataDir` or `shell.userDataDir/extensions-data/<id>` | Final data folder layout; clean plate lives in `<dataDir>/assets/clean-plate.jpg` |
| A5 | OBS password via `storage.getSecret('obsPassword')`; no OBS password field in the manifest/panel | Final secret API; where the user enters the OBS password (SideTone detail view or panel field) |
| A6 | Index location and public entry: no PR to `Dolfijn004/Sidetone` while the repo is private | When repo/release go public, send the PR for `extensions/index.json` |
| A7 | Test trigger uses `source: 'ui'` (the confirmed payload has no `test` value); `testTrigger({actionId})` runs the same engine path with an internal `test:<actionId>` sound id | Confirm that this is acceptable for the detail-view test button |

## Try it in five minutes

```bash
cd sidetone-camera-fx
npm install
npm test                                # 102 tests
node dev/build-test-extension.mjs       # local test index + test extension zips
node scripts/local-install-test.mjs     # 53-check host simulation with mock OBS
```

Reference implementations for the shell side: `src/extension/mock-shell.ts` (in-memory
`SidetoneShellContext`) and `scripts/local-install-test.mjs` (install from index, hash /
manifest checks, own folder, `extensions.json`, toggle, events, permissions, errors).
