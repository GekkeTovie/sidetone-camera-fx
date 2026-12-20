# Feedback for Dolfijn004: Camera FX on `extensions-infrastructure` (96edbae)

Status after commit `96edbae` (20 December 2026). Tested against `Dolfijn004/Sidetone`
branch `extensions-infrastructure`, commit `96edbae`. Camera FX 0.3.0 loads, enables,
receives `onSignal` and runs actions through the branch host with its own test profile,
mock OBS (with password) and a fake overlay page (`46 passed, 0 failed`,
`dev/branch-host-test-output.txt`).

## Resolved by 96edbae (thanks)

- **Error codes:** a thrown Error with `code` and `recoverable` keeps the agreed code
  (`OBS_NOT_CONNECTED`, `OBS_AUTH_FAILED`, `OVERLAY_PORT_IN_USE`, `INVALID_CONFIG`,
  `ASSET_MISSING`). Verified for all five codes through `createExtensionsManager`.
- **`needs_setup`:** `onEnable` may return `{ status: 'needs_setup' }`; the extension
  stays on, gets no signals and shows no Test button. Camera FX uses it when a declared
  permission is missing. Verified with an obs-only manifest fixture.
- **Permissions in `context`:** `permissions.list` and `permissions.has(name)` work in
  `onEnable` and `onSignal`.
- **Data folder:** `dataDirectory` is created before `onEnable`, separate from the
  install folder and kept across reinstall/remove. Camera FX stores assets and the
  optional password file there.
- **Log channel:** `log(message)` writes `[extensions:sidetone-camera-fx] ...` lines.
  Verified that action logs arrive and contain no password.
- **Test flag:** `onSignal` gets `test: true` only for the Test button. Camera FX no
  longer has to detect the test signal by `soundId: "test"`.
- **Settings reload:** saving settings stops and re-enables the extension; the new OBS
  settings (including `obsPasswordFile`) apply at once. Verified with wrong and correct
  password files.
- **Flat schema keys:** dots are flat keys and defaults are documented in
  `EXTENSIONS.md`; the Camera FX form works as expected.

## Still open or optional

1. **No HTML panel slot yet.** The branch renders only the `settings` and
   `soundSettings` forms and rejects a manifest `panel` field. Camera FX 0.3.0 ships no
   panel and fits its options in the forms. A richer panel (clean-plate capture button,
   live status, latency log, per-sound bulk edit) needs a sandboxed frame, a manifest
   field and a message relay. Request: only add that field when the sandbox exists.

2. **No host secret store (optional).** `obsPasswordFile` in `dataDirectory` and
   `SIDETONE_OBS_PASSWORD` cover the OBS password today. A host secret store would be
   nicer because the password would not sit in a plain file. Request (optional):
   `context.getSecret(key)` / a host-managed `obsPassword` secret. Until then the
   `obsPasswordFile` setting is enough.

3. **Permissions are declarative, not enforced.** The host passes declared names and
   shows them, but first-party extensions run with the app's rights. Camera FX returns
   `needs_setup` when a declared permission is missing, but the host always passes the
   manifest list. Request: once third-party sandboxing exists, let the user refuse a
   permission and pass that refusal in `context.permissions`.

4. **Test button has no per-sound choice (optional).** The Test signal still has
   `choice: null`. Camera FX uses the `testAction` setting. Request (optional): a
   "Test with the choice of [sound]" option, or keep the documented `testAction`
   pattern.

5. **Status detail and log are not visible in the UI.** The host stores the status
   (`ready`, `needs_setup`, last error) and receives log lines, but the detail view shows
   only the status label and last error. For example, the overlay URL or "Browser Source
   not connected yet" is not visible. Request (optional): show the extension's last log
   lines or a small status detail in the detail view.

6. **Real OBS and Electron UI test.** Still not done: OBS Studio is not installed on the
   build PC, and the branch host is tested through `createExtensionsManager` without the
   Electron window. Camera FX stays out of `extensions/index.json` while the repo and
   release are private.

Nothing in `Dolfijn004/Sidetone` was changed.
