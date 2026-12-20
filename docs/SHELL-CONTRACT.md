# SideTone extension contract for SideTone Camera FX (v0.3.0)

This document maps Camera FX 0.3.0 onto the real extension contract of
Dolfijn004/Sidetone branch `extensions-infrastructure` (commit `96edbae`, 20 December
2026). The source of truth on the SideTone side is `EXTENSIONS.md` and
`src/shared/extensions.ts` in that branch; the host code is `electron/extensions*.ts`.
Remaining requests for Dolfijn are in [docs/FEEDBACK-FOR-DOLFIJN004.md](FEEDBACK-FOR-DOLFIJN004.md).

Camera FX keeps its shared engine and its older local shell simulation, but the package
that SideTone loads uses the real host API below.

## Entry and host API

`main.mjs` (bundled from `src/extension/entry.ts`) is an ES module. SideTone imports it
fresh on enable and calls:

```js
export async function onEnable(context)
// context = { id, version, directory, dataDirectory, settings, permissions, log }
// may return { status: 'needs_setup' }
export async function onDisable()
export async function onSignal(signal, { choice, test, dataDirectory, permissions, log })
// may return a promise
```

- `context.directory` is the install folder (`extensions/sidetone-camera-fx/`). Camera FX
  serves `overlay/` from `<directory>/overlay`.
- `context.dataDirectory` is the host data folder (`extension-data/sidetone-camera-fx/`).
  It survives reinstall and removal. Camera FX keeps `assets/` (clean plate) and the
  optional OBS password file there. When a local host does not pass it, Camera FX falls
  back to `<directory>/data`.
- `context.settings` holds the saved `settings` values with schema defaults filled in.
  Camera FX normalizes them again and clamps every safety limit. Saving settings reloads
  the extension (the host calls `onDisable` then `onEnable`).
- `context.permissions` has `list` and `has(name)`. Camera FX checks `obs` and
  `local-overlay`. When one is missing, `onEnable` returns `{ status: 'needs_setup' }`
  and starts no server and no OBS connection.
- `context.log(message)` writes one line to the Sidetone log with the prefix
  `[extensions:sidetone-camera-fx]`. Camera FX logs action results and startup failures.
  Passwords are never logged.
- `onSignal(signal, { choice, test, ... })` receives one `sound.play` signal. `choice`
  is the saved `soundSettings` object for that sound, or `null` when the sound has no
  choice. `test` is `true` only for the Test button signal. It is a fresh copy.
- `onDisable()` is called on toggle off and also by the host after a failed `onEnable`.
  Camera FX stops the overlay server, panics the overlay, clears timers and closes OBS.
- The module also exports `activate(context)` and `default.{onEnable,onDisable,onSignal,activate}`.
  `activate` is the older local shell simulation entry (`scripts/local-install-test.mjs`,
  local preview, companion tests); SideTone does not call it.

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
| Missing settings folder, bad password file, scene setup fails | `INVALID_CONFIG` | `onEnable` | status `error`, toggle off, error code kept |
| Missing overlay asset or clean plate | `ASSET_MISSING` | `onEnable` | status `error`, toggle off, error code kept |
| `obs` or `local-overlay` permission not declared | — (`{ status: 'needs_setup' }`) | `onEnable` | extension on, status `needs_setup`, no signals, no Test button |
| OBS gone when a sound or Test signal runs | `OBS_NOT_CONNECTED` | `onSignal` | last error with that code, extension stays `ready` |

The host wraps the message as `Extension "sidetone-camera-fx" failed to enable: OBS is
not connected. ...` and stores `code: "OBS_NOT_CONNECTED"`. The internal runtime keeps
its full `{ state, code, message, recoverable }` status for the older local shell
simulation.

## Manifest (`sidetone-extension.json`)

Only the branch fields are allowed; unknown fields make the package invalid
(`INVALID_PACKAGE`). The old `panel`, `x-perSound` and `x-actionOptions` fields are gone.

```json
{
  "id": "sidetone-camera-fx",
  "name": "Camera FX",
  "version": "0.3.0",
  "description": "OBS camera effects triggered by sounds",
  "icon": "icon.png",
  "entry": "main.mjs",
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
`action` (enum of the 16 action ids, default `element-of-surprise`), `durationMs`
(optional, no default), `flashOpacity`, `flashPulses`, `hideSeconds`, `bossName`,
`censoredBox.x`, `censoredBox.y`, `censoredBox.w`, `censoredBox.h`. A saved choice is
one flat object, for example:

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

`settings.properties` holds the flat settings: `obsUrl`, `obsScene`, `cameraSource`,
`overlayInputName`, `overlayWidth`, `overlayHeight`, `overlayPort` (0 = free port),
`flashbangEnabled`, `flashMaxOpacity`, `flashPulses`, `flashCooldownMs`,
`maxDurationMs`, `overlayOffsetMs`, `cleanPlateFile`, `obsPasswordFile`,
`autoStartVirtualCam`, `bossName` and `testAction` (enum of the 16 action ids, default
`element-of-surprise`). `testAction` exists because the Test button sends `choice: null`.

`normalizeContractChoice` in `src/extension/settings.ts` maps the flat shape to the
engine's `{ actionId, options }` and still accepts the older shape from local data. The
engine clamps every value again.

## OBS password and data folder

The branch has no secret store. Camera FX uses two local options:

1. `obsPasswordFile`: a simple file name in the extension data folder, for example
   `obs-password.txt` with `C:\Users\<you>\AppData\Roaming\Sidetone\extension-data\sidetone-camera-fx\obs-password.txt`.
   Only the basename is used. The password is read at enable; changing the file or the
   settings and saving reloads the extension. A configured file that is missing or
   unreadable fails enable with `INVALID_CONFIG`.
2. When `obsPasswordFile` is empty, the environment variable `SIDETONE_OBS_PASSWORD`.

The password never goes into `settings`, `extensions.json`, the overlay or the log.
`obsPasswordFile` itself is just a file name and is safe to store.

## HTML panel

The branch has no HTML panel slot: the manifest `panel` field is rejected and the
detail page renders only the forms from `settings` and `soundSettings`. Camera FX 0.3.0
therefore:

- ships no `panel/` folder in the release zip;
- keeps `src/panel/` in the repository as a local preview/legacy tool only;
- uses the branch settings form for all extension settings, including the Test action
  and the OBS password file;
- uses the branch **Per sound** form for the action and its options.

A rich HTML panel can return when the branch has a sandboxed frame, a manifest field
and a message relay. That request stays in the feedback file.

## Test button

The branch detail view has a `Test` button for an extension that is on and `ready`. It
calls `manager.testSignal(id)`, which sends:

```json
{ "type": "sound.play", "soundId": "test", "name": "Test", "tags": [], "volume": 0.8, "source": "ui", "timestamp": 1790000000000 }
```

with `choice: null` and `test: true`. Camera FX uses `context.test === true` to run
`settings.testAction` through the same action path as a real trigger. A normal sound
with `choice: null` and `test: false` returns `false` and does not connect to OBS, take
a screenshot or touch the overlay. The host waits up to 5000 ms for `onSignal`; a throw
sets the last error with our code and keeps the extension on and `ready`.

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
      "version": "0.3.0",
      "enabled": true,
      "installedAt": "2026-12-20T00:00:00.000Z",
      "source": { "repo": "GekkeTovie/sidetone-camera-fx", "releaseTag": "v0.3.0", "asset": "sidetone-camera-fx-0.3.0.zip", "sha256": "..." },
      "status": "ready",
      "settings": { "obsUrl": "ws://127.0.0.1:4455", "obsPasswordFile": "obs-password.txt", "testAction": "element-of-surprise" },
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
signal.

Extension data folder: `extension-data/sidetone-camera-fx/` in the Sidetone user data
folder. Camera FX uses `assets/` for the clean plate and the optional password file
there. Per-sound choices are never in a soundpack or `library.json`.

## Release, index and zip

- Tag `v0.3.0`, asset `sidetone-camera-fx-0.3.0.zip`, hash file
  `sidetone-camera-fx-0.3.0.zip.sha256` with `<sha256>  <filename>` (one line, two
  spaces).
- Zip root: `sidetone-extension.json`, `main.mjs`, `icon.png`, `overlay/*`, `README.md`,
  `LICENSE`, `package.json`. No enclosing folder and no `panel/*`.
- Verify:

```bash
node scripts/verify-package.mjs release/sidetone-camera-fx-0.3.0.zip --index index.json --version 0.3.0
```

- The public index is `extensions/index.json` in `Dolfijn004/Sidetone` on `main`. The
  branch `EXTENSIONS.md` forbids an entry for a private repository. This repo is private,
  so no entry or PR is sent. `index.json` in this repo and `dev/index.local.json` are
  local test fixtures only.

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
the old panel preview; the real SideTone host only uses `onEnable`/`onSignal`/`onDisable`.

## Try it

```bash
cd sidetone-camera-fx
npm install
npm test
npm run typecheck
npm run package:release
node scripts/local-install-test.mjs
SIDETONE_BRANCH_DIR=<Dolfijn branch checkout> node scripts/sidetone-branch-host-test.mjs
```

Results on 20 December 2026: `npm test` 109 pass; local shell simulation 53 pass; real
branch host (`extensions-infrastructure` @ `96edbae`) 46 pass. Evidence:
`dev/local-install-test-output.txt`, `dev/branch-host-test-output.txt`.
