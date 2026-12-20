# Feedback for Dolfijn004: Camera FX on `extensions-infrastructure` (7b4171e)

Ready to post as a comment or issue. Tested against `Dolfijn004/Sidetone` branch
`extensions-infrastructure`, commit `7b4171e`. Camera FX 0.2.0 loads, enables, receives
`onSignal` and runs actions through the branch host with a test profile, mock OBS and a
fake overlay page (`38 passed, 0 failed`, `dev/branch-host-test-output.txt`).

## What works already

- Strict manifest `sidetone-extension.json` with `id`, `name`, `version`, `description`,
  `icon`, `entry`, `permissions`, `triggers`, `sounds`, `settings` and `soundSettings`.
- `onEnable(context)`, `onDisable()` and `onSignal(signal, { choice })` (sync or async,
  `choice` is a fresh copy or `null`).
- Local test mode (`createLocalExtensionFetch`), install from the test index with hash /
  manifest / zip checks, `extensions.json`, `choicesByExtensionId`, settings form
  validation, `soundSettings` form, toggle off/on and the Test button (`soundId: "test"`,
  `choice: null`, source `ui`).
- An invalid manifest (for example an unknown `panel` field) is refused with
  `INVALID_PACKAGE` before anything is installed.

## Gaps and requests

1. **No way to report status or an agreed error code from the extension.**
   `onEnable` and `onSignal` can only throw; every throw becomes
   `code: "LOAD_FAILED"` with the thrown message. Camera FX can show the agreed code only
   inside the message (`OBS_NOT_CONNECTED: ...`, `OBS_AUTH_FAILED: ...`,
   `OVERLAY_PORT_IN_USE: ...`, `INVALID_CONFIG: ...`, `ASSET_MISSING: ...`).
   Request: let a thrown error carry `code` (read `error.code` if it is one of the agreed
   codes) and/or add `context.reportStatus(status)` / `context.reportError(error)` to
   `onEnable`. `needs_setup` is documented but no flow sets it yet.

2. **No secret API.** The manifest exposes `obs` permission and OBS normally needs a
   WebSocket password. `context` has no secret getter, and saving a password in
   `settings` would put it in plain text in `extensions.json`.
   Request: `context.getSecret(key)` / `setSecret(key, value)` or a host-managed
   `obsPassword` secret. Until then Camera FX reads `SIDETONE_OBS_PASSWORD` from the
   environment.

3. **Permissions are shown but not passed or enforced.** `context` has no
   `permissions.has(name)` (or granted list), and an `InstalledExtension` has no
   permissions field. Camera FX cannot check whether `obs` / `local-overlay` were
   granted and must assume both are allowed once `onEnable` runs.
   Request: pass the granted permissions in `context` (or a `permissions.has()`) and do
   not call `onEnable` until the user granted them.

4. **Test button has no per-sound choice.** The Test signal always has `choice: null`,
   so with a `soundSettings`-based extension the Test button cannot run the user's
   chosen action for a sound. Camera FX added a `testAction` setting (default
   `element-of-surprise`) that the Test button runs.
   Request (optional): let the detail view offer "Test with the choice of: [sound]" and
   send that sound's saved choice with the test signal, or document the `testAction`
   pattern for extensions with per-sound settings.

5. **No data folder for binary assets.** `context` gives `directory` but no writable
   `dataDir` (clean plate image, cached files). Camera FX uses `<directory>/data`, which
   is removed on reinstall.
   Request: `context.dataDir` (or `context.directory` for the package and a separate
   user data path per extension id).

6. **No HTML panel slot yet.** `EXTENSIONS.md` says the detail page will later have a
   place for the extension's own HTML panel in a sandboxed frame, but there is no
   manifest field or host relay yet. Camera FX 0.2.0 therefore fits its main options in
   `settings` + `soundSettings`. Keeping the old `panel/panel.html` in the zip is
   harmless because manifests may not list it.
   Request: define the panel field and the isolated-frame message relay when the
   sandbox exists; do not allow a panel field before the sandbox is enforced.

7. **No extension log channel.** The host logs internally, but `context` has no
   `log(entry)` and there is no extension event log in the detail view.
   Request (optional): `context.log(...)` with the last N entries in the detail view.

8. **Small manifest/schema notes.**
   - The settings form ignores nested object properties (`censoredBox` must be four flat
     fields `censoredBox.x/y/w/h` in `soundSettings`). That works; it is worth stating in
     `EXTENSIONS.md` that keys with dots are flat keys and that defaults are filled in
     when `Use for this sound` is checked.
   - `validateExtensionSettings` accepts a schema `properties` entry whose `type` is an
     array or `null`; the form treats them as unsupported. Fine, just noting it.
   - `soundSettings` fields with no `default` (for example `durationMs`) stay absent and
     the extension uses its own action default. Good; document it.

Nothing in `Dolfijn004/Sidetone` was changed. Camera FX stays out of
`extensions/index.json` while the repo and release are private.
