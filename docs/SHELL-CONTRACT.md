# SideTone extension contract for SideTone Camera FX (v0.2.0)

This document maps Camera FX 0.2.0 onto the real extension contract of
Dolfijn004/Sidetone branch `extensions-infrastructure` (commit `7b4171e`). The source
of truth on the SideTone side is `EXTENSIONS.md` and `src/shared/extensions.ts` in that
branch; the host code is `electron/extensions*.ts`. The gaps and proposals are in
[docs/FEEDBACK-FOR-DOLFIJN004.md](FEEDBACK-FOR-DOLFIJN004.md).

Camera FX keeps its shared engine and its older local shell simulation, but the package
that SideTone loads uses the real host API below.

## Entry and host API

`main.mjs` (bundled from `src/extension/entry.ts`) is an ES module. SideTone imports it
fresh on enable and calls:

```js
export async function onEnable(context) // context = { id, version, directory, settings }
export async function onDisable()
export async function onSignal(signal, { choice }) // may return a promise
```

- `context.directory` is the install folder (`extensions/sidetone-camera-fx/`). Camera FX
  serves `overlay/` from `<directory>/overlay` and uses `<directory>/data` as its data
  folder (the branch has no `dataDir`).
- `context.settings` holds the saved `settings` values with schema defaults filled in.
  Camera FX normalizes them again and clamps every safety limit.
- `onSignal(signal, { choice })` receives one `sound.play` signal. `choice` is the saved
  `soundSettings` object for that sound, or `null` when the sound has no choice. It is a
  fresh copy.
- `onDisable()` is called on toggle off and also by the host after a failed `onEnable`.
  Camera FX stops the overlay server, panics the overlay, clears timers and closes OBS.
- The module also exports `activate(context)` and `default.{onEnable,onDisable,onSignal,activate}`.
  `activate` is the older local shell simulation entry (`scripts/local-install-test.mjs`,
  panel preview, companion tests); SideTone does not call it.

### Error and status mapping

The branch has no status/error callback in `context`; a throw in `onEnable` turns the
toggle off with `code: "LOAD_FAILED"`, and a throw or rejection in `onSignal` becomes the
last error while the extension stays `ready`. The branch wraps the thrown message, so
Camera FX prefixes the agreed code (`src/extension/contract-host.ts`):

| Situation | Code in our message | Thrown from | Host result |
|---|---|---|---|
| OBS closed/unreachable at enable | `OBS_NOT_CONNECTED` | `onEnable` | status `error`, toggle off, `LOAD_FAILED` |
| OBS refuses the password | `OBS_AUTH_FAILED` | `onEnable` | status `error`, toggle off, `LOAD_FAILED` |
| Overlay server cannot bind (`overlayPort` busy) | `OVERLAY_PORT_IN_USE` | `onEnable` | status `error`, toggle off, `LOAD_FAILED` |
| Settings unusable or OBS scene setup fails | `INVALID_CONFIG` | `onEnable` | status `error`, toggle off, `LOAD_FAILED` |
| Missing extension asset or clean plate | `ASSET_MISSING` | `onEnable` | status `error`, toggle off, `LOAD_FAILED` |
| OBS gone when a sound or Test signal runs | `OBS_NOT_CONNECTED` | `onSignal` | last error `LOAD_FAILED`, extension stays `ready` |

The thrown message looks like `OBS_NOT_CONNECTED: OBS is not connected. Start OBS and
enable the WebSocket server on port 4455.` The host reports it as
`LOAD_FAILED: Extension "sidetone-camera-fx" failed to enable: OBS_NOT_CONNECTED: ...`.
Request to Dolfijn: read an agreed `code` from the thrown error and pass it through, or
add `context.reportStatus()`. Until then the internal runtime keeps the full
`{ state, code, message, recoverable }` status and the older local shell simulation uses
it.

`needs_setup` is reserved in the branch; no flow sets it today. Permissions in the
manifest are shown by the app, but `context` has no `permissions.has()` and the installed
record has no permissions field, so Camera FX cannot query a refusal.

## Manifest (`sidetone-extension.json`)

Only the branch fields are allowed; unknown fields make the package invalid
(`INVALID_PACKAGE`). The old `panel`, `x-perSound` and `x-actionOptions` fields are gone.

```json
{
  "id": "sidetone-camera-fx",
  "name": "Camera FX",
  "version": "0.2.0",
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

`settings.properties` adds `overlayPort` (0 = free port) and `testAction` (enum of the
16 action ids, default `element-of-surprise`) to the earlier flat settings. `testAction`
exists because the Test button sends `choice: null`; see below.

`normalizeContractChoice` in `src/extension/settings.ts` maps the flat shape to the
engine's `{ actionId, options }` and still accepts the older shape from local data. The
engine clamps every value again.

## Test button

The branch detail view has a `Test` button for an extension that is on and `ready`. It
calls `manager.testSignal(id)`, which sends exactly:

```json
{ "type": "sound.play", "soundId": "test", "name": "Test", "tags": [], "volume": 0.8, "source": "ui", "timestamp": 1790000000000 }
```

with `choice: null`. Camera FX handles `soundId: "test"` with `choice: null` by running
`settings.testAction` through the same action path as a real trigger. A normal sound
with `choice: null` returns `false` and does not connect to OBS, take a screenshot or
touch the overlay. The host waits up to 5000 ms for `onSignal`; a throw shows
`Test failed: ...` with our code in the message and does not turn the extension off.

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
      "version": "0.2.0",
      "enabled": true,
      "installedAt": "2026-12-20T00:00:00.000Z",
      "source": { "repo": "GekkeTovie/sidetone-camera-fx", "releaseTag": "v0.2.0", "asset": "sidetone-camera-fx-0.2.0.zip", "sha256": "..." },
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
keeps per-sound choices in its running runtime map from the `choice` passed with each
signal. It writes no files besides `<directory>/data/assets` for the clean plate. Per-sound
choices are never in a soundpack or `library.json`.

OBS password: the branch has no secret API. Contract mode reads
`SIDETONE_OBS_PASSWORD` from the environment; empty means no password. Request to
Dolfijn: a host secret API. In the older local shell simulation the `activate(context)`
adapter still uses `storage.getSecret('obsPassword')`.

## Release, index and zip

- Tag `v0.2.0`, asset `sidetone-camera-fx-0.2.0.zip`, hash file
  `sidetone-camera-fx-0.2.0.zip.sha256` with `<sha256>  <filename>` (one line, two
  spaces).
- Zip root: `sidetone-extension.json`, `main.mjs`, `icon.png`, `overlay/*`,
  `panel/*` (kept for a future HTML panel slot, not listed in the manifest), `README.md`,
  `LICENSE`, `package.json`. No enclosing folder.
- Verify:

```bash
node scripts/verify-package.mjs release/sidetone-camera-fx-0.2.0.zip --index index.json --version 0.2.0
```

- The public index is `extensions/index.json` in `Dolfijn004/Sidetone` on `main`. The
  branch `EXTENSIONS.md` forbids an entry for a private repository. This repo is private,
  so no entry or PR is sent. `index.json` in this repo and `dev/index.local.json` are
  local test fixtures only.

## What the branch does not have yet (see feedback file)

1. Extension-reported status / agreed error codes (all throws become `LOAD_FAILED`).
2. Secret API (`obsPassword`).
3. Permission grant query in `context`.
4. Per-sound choice with the Test button.
5. Writable `dataDir` in `context` for assets such as the clean plate.
6. Sandboxed HTML panel slot and its manifest field/message relay.
7. Extension log channel.
8. `needs_setup` flow.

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
`tests/package-runtime.test.mjs` drive this path. It is kept for regression tests and the
old panel preview; the real SideTone host only uses `onEnable`/`onSignal`/`onDisable`.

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

Results on 20 December 2026: `npm test` 107 pass; local shell simulation 53 pass; real
branch host (`extensions-infrastructure` @ `7b4171e`) 38 pass. Evidence:
`dev/local-install-test-output.txt`, `dev/branch-host-test-output.txt`.
