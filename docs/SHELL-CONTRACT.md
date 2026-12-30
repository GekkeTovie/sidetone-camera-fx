# SideTone extension contract for SideTone Camera FX

This document originally mapped Camera FX 0.4.0 onto the SideTone extension host branch
`feat/extensions-panel-secrets` (fork `GekkeTovie/soundboard`, commit `7007464`,
based on `extensions-infrastructure` @ `96edbae`, 20 December 2026). The PR against
`Dolfijn004/main` is https://github.com/Dolfijn004/Sidetone/pull/25. The source of
truth on the SideTone side is `EXTENSIONS.md` and `src/shared/extensions.ts` on that
branch; the host code is `electron/extensions*.ts`. Remaining requests and real-OBS
status are in [FEEDBACK-FOR-DOLFIJN004.md](FEEDBACK-FOR-DOLFIJN004.md).

Camera FX keeps its shared engine and its older local shell simulation, but the package
that SideTone loads uses the real host API below.

## Entry and host API

`main.mjs` (bundled from `src/extension/entry.ts`) is an ES module. SideTone imports it
fresh on enable and calls:

```js
export async function onEnable(context)
// context = { id, version, directory, dataDirectory, settings, permissions, log,
//             getSecret, setSecret, deleteSecret }
// may return { status: 'needs_setup' }
export async function onDisable()
export function onSignal(signal, { choice, test, dataDirectory, permissions, log, ... })
// may return a promise
export function onPanelMessage(message, { dataDirectory, permissions, log, post, ... })
// message = { type, payload? }; may return a promise
```

- `context.directory` is the install folder (`extensions/sidetone-camera-fx/`). Camera FX
  serves `overlay/` from `<directory>/overlay` and the panel file from
  `<directory>/panel.html` through the host.
- `context.dataDirectory` is the host data folder (`extension-data/sidetone-camera-fx/`).
  It survives reinstall and removal. Camera FX keeps `assets/` (clean plate) there.
  When a local host does not pass it, Camera FX falls back to `<directory>/data`.
- `context.settings` holds the saved `settings` values with schema defaults filled in.
  Camera FX normalizes them again and clamps every safety limit. Saving settings reloads
  the extension (the host calls `onDisable` then `onEnable`).
- `context.permissions` has `list` and `has(name)`. Camera FX checks `obs` and
  `local-overlay`. When one is missing, `onEnable` returns `{ status: 'needs_setup' }`
  and starts no server and no OBS connection.
- `context.log(message)` writes one line to the Sidetone log with the prefix
  `[extensions:sidetone-camera-fx]`. The host also keeps the last 20 lines in memory for
  the detail view `Recent log` section. Camera FX logs action results and startup
  failures. Passwords are never logged.
- `onSignal(signal, { choice, test, ... })` receives one `sound.play` signal. `choice`
  is the saved `soundSettings` object for that sound, or `null` when the sound has no
  choice. `test` is `true` only for the Test button signal. It is a fresh copy.
- `onPanelMessage(message, { post, ... })` receives one validated relay message from
  the sandboxed panel and can answer with `post({ type, payload? })`.
- `onDisable()` is called on toggle off and also by the host after a failed `onEnable`.
  Camera FX stops the overlay server, panics the overlay, clears timers and closes OBS.
- The module also exports `activate(context)` and
  `default.{onEnable,onDisable,onSignal,onPanelMessage,activate}`. `activate` is the
  older local shell simulation entry (`scripts/local-install-test.mjs`, local preview,
  companion tests); SideTone does not call it.

### Error and status mapping

The host owns the status (`off | ready | needs_setup | error`). Camera FX reports a
known error by throwing an `Error` with `code` (set to one of the agreed codes) and
`recoverable` (`true`). The host keeps that code and prefixes the message with the
extension id and the failed action.

| Situation | Code | Thrown from | Host result |
|---|---|---|---|
| OBS closed or unreachable at enable | `OBS_NOT_CONNECTED` | `onEnable` | status `error`, toggle off, error code kept |
| OBS refuses the password | `OBS_AUTH_FAILED` | `onEnable` | status `error`, toggle off, error code kept |
| Overlay server cannot bind (`overlayPort` busy) | `OVERLAY_PORT_IN_USE` | `onEnable` | status `error`, toggle off, error code kept |
| Missing settings folder, bad panel message, bad secret request, scene setup fails | `INVALID_CONFIG` | `onEnable` / `onPanelMessage` | status `error` or last error, code kept |
| Missing overlay asset or clean plate | `ASSET_MISSING` | `onEnable` | status `error`, toggle off, error code kept |
| `obs` or `local-overlay` permission not declared | — (`{ status: 'needs_setup' }`) | `onEnable` | extension on, status `needs_setup`, no signals, no Test button |
| OBS gone when a sound or Test signal runs | `OBS_NOT_CONNECTED` | `onSignal` | last error with that code, extension stays `ready` |

The host wraps the message as `Extension \"sidetone-camera-fx\" failed to enable: OBS is
not connected. ...` and stores `code: \"OBS_NOT_CONNECTED\"`. The internal runtime keeps
its full `{ state, code, message, recoverable }` status for the older local shell
simulation.

## Manifest (`sidetone-extension.json`)

Only the branch fields are allowed; unknown fields make the package invalid
(`INVALID_PACKAGE`). The old `x-perSound` and `x-actionOptions` fields are gone.

```json
{
  "id": "sidetone-camera-fx",
  "name": "Camera FX",
  "version": "0.6.0",
  "description": "OBS camera effects triggered by sounds",
  "icon": "icon.png",
  "entry": "main.mjs",
  "panel": "panel.html",
  "permissions": [
    { "name": "obs", "reason": "Connects to OBS to run the action you chose." },
    { "name": "local-overlay", "reason": "Starts a local server for the overlay in OBS." }
  ],
  "triggers": ["sound.play"],
  "sounds": "any",
  "settings": { "type": "object", "properties": { "...": {} }, "additionalProperties": false },
  "soundSettings": { "type": "object", "properties": { "...": {} }, "additionalProperties": false }
}
```

`soundSettings.properties` uses the flat keys the branch form supports:
`action` (enum of the 16 action ids plus `custom`, default `element-of-surprise`),
`preset` (string, max 40 characters, preset code for Custom Effect), `overlayOffsetMs`
(optional integer -500..500, no default), `durationMs` (optional, no default),
`flashOpacity`, `flashPulses`, `hideSeconds`, `bossName`, `censoredBox.x`,
`censoredBox.y`, `censoredBox.w`, `censoredBox.h`. A saved choice is
one flat object, for example:

```json
{
  "action": "custom",
  "preset": "party-pop",
  "overlayOffsetMs": -150
}
```

Built-in action example:

```json
{
  "action": "you-died",
  "durationMs": 3000,
  "flashOpacity": 0.65,
  "flashPulses": 2,
  "hideSeconds": 8,
  "bossName": "STREAM BOSS",
  "censoredBox.x": 0.3,
  "censoredBox.y": 0.2,
  "censoredBox.w": 0.4,
  "censoredBox.h": 0.4
}
```

`settings.properties` holds 17 flat settings: `obsUrl`, `obsScene`, `cameraSource`,
`overlayInputName`, `overlayWidth`, `overlayHeight`, `overlayPort` (0 = free port),
`flashbangEnabled`, `flashMaxOpacity`, `flashPulses`, `flashCooldownMs`,
`maxDurationMs`, `overlayOffsetMs`, `cleanPlateFile`, `autoStartVirtualCam`, `bossName`
and `testAction` (enum of the 16 action ids, default `element-of-surprise`). `testAction`
is the fallback when the Test button is used without a chosen sound. `obsPasswordFile`
is gone; the OBS password lives in the host secret store.

`normalizeContractChoice` in `src/extension/settings.ts` maps the flat shape to the
engine's `{ actionId, options }` and still accepts the older shape from local data. The
engine clamps every value again.

## OBS password and host secret store

Camera FX reads its OBS password from the host secret store with
`context.secrets.get('obs-password')` (the legacy fork key `obsPassword` and the
`SIDETONE_OBS_PASSWORD` environment variable remain fallbacks). A `setObsPassword`
message from the panel calls `context.setSecret('obs-password', password)` and
reconnects OBS; `clearObsPassword` calls `context.deleteSecret('obs-password')` and
reconnects. The host stores secrets per extension id in `extension-secrets.json` in
userData (encrypted with Electron `safeStorage` / DPAPI on Windows, never plain text)
and deletes them when the extension is removed.

The password never goes into `settings`, `extensions.json`, the overlay or the log. The
panel only shows whether a password is stored; it never reads the value back.

## HTML panel

The manifest declares `panel: "panel.html"`. The file is shipped at the zip root and is
self-contained: inline CSS and script, no external scripts, stylesheets or remote URLs,
at most 512 KB. The host serves it at `sidetone-panel://sidetone-camera-fx/panel.html`
with:

`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; object-src 'none'`

The iframe uses `sandbox="allow-scripts"` and `referrerpolicy="no-referrer"`, so the
panel has no same-origin access to SideTone and no network access. SideTone 1.3.0
(commit `8fa3262`) gives every installed extension with `panel` a sidebar item under
Deck and serves this iframe in its own full-page view; the detail dialog has an
`Open Camera FX` button instead of a second iframe. The host test passes 64/64 on
`extensions-infrastructure @ 5fded19` (also in `main @ 50eb0f9` and `v1.3.0`). The
Camera FX 0.6.0 panel (local copy updated on 26 Dec 2026 for the sidebar placement)
provides:

- live status, OBS/overlay/latency details, error message and overlay URL with Copy;
- the seven-step route Start, Effects, My effects, Sound sync, Virtual camera,
  Advanced and Activity, with custom preset save/delete and Test on overlay;
- Test action, clean plate capture, panic clear, OBS password set/clear and virtual
  camera status/install/uninstall.

Panel to extension messages: `ready`, `refresh`, `test`, `testPreset`, `testSound`,
`savePreset`, `deletePreset`, `captureCleanPlate`, `panic`, `setObsPassword`
(`payload.password`), `clearObsPassword`, `vcamStatus`, `vcamRefresh`, `vcamInstall`,
`vcamUninstall`. Extension to panel: `state` (`version`, `status`, `overlayUrl`,
`hasPassword`, `testAction`, `vcam`, `settings`, `presets`, `activity`) and `notice`
(`message`, `kind`). Invalid messages are refused by the host with `INVALID_CONFIG`
and ignored by the renderer when malformed.

SideTone 1.3.0 (`5fded19`) also reserves panel host requests
`sidetone.getSoundLibrary`, `sidetone.saveChoice`, `sidetone.saveSettings`,
`sidetone.testChoice` and `sidetone.openChoiceForm`, answered with
`sidetone.response`.

Branch `feat/panel-host-requests` wires the panel to those requests. `panel.html` gains a
`<script id="camera-fx-host13">` block with a small request/response helper. It asks
only from the parent frame (`window.parent`), checks `e.source === window.parent`, and
requires the matching `requestId` for every `sidetone.response`.

- **Sound sync → Sound links** uses `sidetone.getSoundLibrary` in pages of 25 and
  follows the returned `nextOffset`. The list shows only the current page; the sound
  picker, effect picker, custom preset code and draft state stay in the panel.
- **Preview draft** sends `sidetone.testChoice` with the draft choice and the sound id.
  It never saves. Quick preview is limited to Boss Intro, Censored and Togi Sunflower
  (no flash, capture or custom media).
- **Save choice** sends `sidetone.saveChoice`. Choosing `No effect` sends `choice: null`
  to clear the saved link. The panel shows Unsaved / Saved / No saved choice from the
  host's confirmation and never re-sends a write after a timeout.
- **More options in Per sound** sends `sidetone.openChoiceForm` and points at the
  Extensions page Per sound form. Unknown optional fields in a saved choice are kept
  when the draft changes only the action or preset code.
- **Advanced → Default sound timing** reads `sidetone.saveSettings` with an empty patch
  and writes only the integer `overlayOffsetMs` (-500..500). Other settings, secrets and
  flash opt-ins are not sent from the panel.
- On a host without these requests (for example SideTone 1.2) the request times out; the
  panel shows the manual Extensions → Camera FX → Details → Per sound path and disables
  the quick editor. A conflicting external change is shown instead of overwritten.

`tests/real-panel-host13.test.mjs` runs the exact bundled script from `panel.html` in a
DOM stub and covers paging, source and request-id checks, drafts, conflicts, the ACK
wait, timeout fallback and optional field preservation.

The old larger preview panel (`src/panel/panel.html`, `panel.js`, `panel.css`) stays in
the repo for local preview and tests only; it is not in the release zip.

## Test button

The branch detail view has a `Test` button for an extension that is on and `ready`. It
calls `manager.testSignal(id)` or `manager.testSignal(id, soundId)`. The signal is:

```json
{ "type": "sound.play", "soundId": "test", "name": "Test", "tags": [], "volume": 0.8, "source": "ui", "timestamp": 1790000000000 }
```

- Without a chosen sound, `choice` is `null` and `test: true`. Camera FX uses
  `context.test === true` to run `settings.testAction` through the same action path as
  a real trigger.
- With a chosen sound from the Test sound list, the host sends that sound's saved choice
  (from `choicesByExtensionId`) and `test: true`. Camera FX runs that choice instead of
  `testAction`. The list shows only library sounds that match `sounds` and have a saved
  choice. An invalid sound id or one not allowed by `sounds` returns `INVALID_CONFIG`.

A normal sound with `choice: null` and `test: false` returns `false` and does not
connect to OBS, take a screenshot or touch the overlay. The host waits up to 5000 ms for
`onSignal`; a throw sets the last error with our code and keeps the extension on and
`ready`.

## `sound.play` signal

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

`source` is `deck`, `hotkey`, `ui` or `preview`; `volume` is 0..1; `timestamp` is integer
ms since epoch. The host passes one copy to each ready extension whose `sounds` matches
the sound id, even when the sound has no choice. Camera FX uses `soundId` for the choice
and the log, `timestamp` (or receipt time) for latency, and `name`/`source` for the log.

## Storage

SideTone owns `extensions.json` in its user data folder:

```json
{
  "version": 1,
  "extensions": [
    {
      "id": "sidetone-camera-fx",
      "name": "Camera FX",
      "description": "OBS camera effects triggered by sounds",
      "version": "0.4.0",
      "enabled": true,
      "installedAt": "2026-12-20T00:00:00.000Z",
      "source": { "repo": "GekkeTovie/sidetone-camera-fx", "releaseTag": "v0.4.0", "asset": "sidetone-camera-fx-0.4.0.zip", "sha256": "..." },
      "status": "ready",
      "settings": { "obsUrl": "ws://127.0.0.1:4455", "testAction": "element-of-surprise" },
      "choices": { "sound-flash": { "action": "flashbang", "...": "..." } }
    }
  ],
  "choicesByExtensionId": {
    "sidetone-camera-fx": { "sound-flash": { "action": "flashbang", "...": "..." } }
  }
}
```

`choicesByExtensionId` is the lasting copy; it survives remove and reinstall. Camera FX
writes no per-sound choices itself: the host saves them and passes the choice with each
signal. Secrets live separately in `extension-secrets.json`.

Extension data folder: `extension-data/sidetone-camera-fx/` in the Sidetone user data
folder. Camera FX uses `assets/` for the clean plate. Per-sound choices are never in a
soundpack or `library.json`.

## Release, index and zip

- Tag `v0.4.0`, asset `sidetone-camera-fx-0.4.0.zip`, hash file
  `sidetone-camera-fx-0.4.0.zip.sha256` with `<sha256>  <filename>` (one line, two
  spaces).
- Zip root: `sidetone-extension.json`, `main.mjs`, `panel.html`, `icon.png`, `overlay/*`,
  `README.md`, `LICENSE`, `package.json`. No enclosing folder.
- Verify:

```bash
node scripts/verify-package.mjs release/sidetone-camera-fx-0.4.0.zip --index index.json --version 0.4.0
```

- The public index is `extensions/index.json` in `Dolfijn004/Sidetone` on `main`. The
  repo and v0.6.0 release are public now, but the index on `main`, `v1.3.0` and
  `extensions-infrastructure` still lists only Webhook; Camera FX was removed in
  `3b3693a` while it was in development. `index.json` in this repo and
  `dev/index.local.json` are local test fixtures only.

## Older local shell simulation (not used by SideTone)

For local tests and the standalone/dev flow, `src/extension/runtime.ts` +
`shell-adapter.ts` still accept a `SidetoneShellContext`:

```ts
{
  extension: { id, version, dir, dataDir },
  shell?: { version, platform, userDataDir },
  events: { on('sound.play', handler): () => void },
  storage: { dataDir, getSettings, setSettings, getPerSound, setPerSound, onPerSoundChanged?, getSecret?, setSecret? },
  permissions?: { has(name): boolean | Promise<boolean> },
  reportStatus?(status),
  log?(entry),
  lifecycle?: { onDisable?(handler): () => void }
}
```

`activate(context)` returns `{ deactivate, getStatus, getLog, testTrigger }` and uses the
full status types (`off | ready | needs_setup | error`, error object `{ state, code,
message, recoverable }`). `scripts/local-install-test.mjs` and
`tests/package-runtime.test.mjs` drive this path. It is kept for regression tests and
the old panel preview; the real SideTone host only uses
`onEnable`/`onSignal`/`onPanelMessage`/`onDisable`.

## Try it

```bash
cd sidetone-camera-fx
npm install
npm test
npm run typecheck
npm run package:release
node scripts/local-install-test.mjs
SIDETONE_BRANCH_DIR="C:/Users/TovieIT/PC Chats/Sidetone" node scripts/sidetone-branch-host-test.mjs
```

Results on 30 December 2026 on branch `feat/panel-host-requests`: `npm test` 125 pass,
0 fail (including `tests/real-panel-host13.test.mjs` 7 pass); `npm run typecheck` pass.

Results on 26 December 2026 for 0.6.0: `npm test` 118 pass; `npm run typecheck` pass;
real host test on `extensions-infrastructure @ 5fded19` (also in `main @ 50eb0f9` and
`v1.3.0`) 64 pass, 0 fail, saved in `dev/branch-host-test-ext-5fded19.txt` and
`dev/branch-host-test-output.txt`; earlier runs on `7b21693` and `3b3693a` are saved
in `dev/branch-host-test-main-7b21693.txt` and `dev/branch-host-test-ext-3b3693a.txt`.
Real-app panel check in `.test-profile` (Sidetone 1.2.0) saved a preset and sent a
`custom` cue to the overlay. Evidence: `dev/local-install-test-output.txt`,
`docs/evidence/_app-panel-evidence.json`.


## Panel 0.6.0 (`panel.html`)

The panel stays one self-contained HTML file (about 104 KB, limit 512 KB) with inline
CSS/JS, no external scripts, stylesheets or URLs. The host serves it on
`sidetone-panel://sidetone-camera-fx/panel.html` with the strict CSP and relays JSON
messages. All previous messages still work.

`state` messages now also carry `settings` (the flat extension settings), `presets`
(saved `CustomPreset` list) and `activity` (the last log entries). Panel messages:

| Message | Payload | Result |
|---|---|---|
| `ready`, `refresh` | none | Sends fresh `state` |
| `test` | `{ actionId? }` | Runs `testAction` or the given built-in action |
| `testPreset` | `{ preset }` | Normalizes the draft and runs `Custom Effect` on the overlay with those values |
| `savePreset` | `{ preset }` | Validates, clamps, saves to `camera-fx-presets.json`, updates the engine and state; same id updates in place, new id is made unique, max 40 presets |
| `deletePreset` | `{ id }` | Removes the saved preset and updates file, engine and state |
| `testSound` | `{ soundId }` | Tests the saved choice for a recent sound through the runtime |
| `vcamStatus`, `vcamRefresh`, `vcamInstall`, `vcamUninstall` | none | Virtual camera status and actions |
| `captureCleanPlate`, `panic` | none | Clean plate capture or immediate overlay clear |
| `setObsPassword`, `clearObsPassword` | `{ password }` | Host secret store and OBS reconnect |

Presets are stored as `{ "version": 1, "presets": [...] }` in
`<dataDirectory>/camera-fx-presets.json`. The engine's `OverlayStartMessage` accepts an
optional `advanceMs` for negative timing; the overlay subtracts it from `startedAt` and
shortens both the normal and dead-man timers. The companion stores the same presets in
`camera-effects.json` under `presets` and binding entries may add `preset`.
