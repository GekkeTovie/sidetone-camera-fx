# Feedback for Dolfijn004: Camera FX and the SideTone extension host

Status: 20 December 2026. Camera FX 0.4.0 works against the new host branch
`feat/extensions-panel-secrets` in fork `GekkeTovie/soundboard`, commit `7007464`
(based on `extensions-infrastructure` @ `96edbae`). The PR against
`Dolfijn004/main` is https://github.com/Dolfijn004/Sidetone/pull/25 (open, not
merged by us; `main` does not contain `extensions-infrastructure` yet).

## Built in the host branch and used by Camera FX 0.4.0

- **Sandboxed HTML panel slot.** Manifest field `panel` points to a self-contained
  HTML file (at most 512 KB, required in the zip). The detail view shows it in an
  iframe with `sandbox="allow-scripts"`, `referrerpolicy="no-referrer"` and a
  fixed `sidetone-panel://<id>/panel.html` URL served with a strict CSP
  (`default-src 'none'`). A validated message relay (`{ type, payload? }`, JSON
  object, at most 64 KB) connects the panel to `onPanelMessage(message, context)`
  and back through `context.post`. Camera FX 0.4.0 ships `panel.html` with live
  status, overlay URL, a Test action button, clean plate capture and OBS password
  set/clear.
- **Recent log lines.** The host keeps the last 20 lines per extension from
  `context.log` in memory and returns them in `getDetails().logs`; the detail view
  shows `Recent log`. Lines clear on enable, reload and remove, and stay after
  toggle off.
- **Test button with a chosen sound.** The detail view can pick a library sound
  with a saved choice; the host sends that sound's saved choice with the fixed
  Test signal (`soundId: "test"`, `test: true`). Without a sound the choice stays
  `null`. An invalid or not-allowed sound id gives `INVALID_CONFIG`. Camera FX
  uses the chosen choice and falls back to `testAction` when there is none.
- **Host secret store.** Values are encrypted with Electron `safeStorage` (DPAPI
  on Windows), kept per extension id in `extension-secrets.json` in userData,
  separate from `extensions.json`, with serialized atomic writes and a corrupt
  backup. `context.getSecret` / `setSecret` / `deleteSecret` work in `onEnable`,
  `onSignal` and `onPanelMessage`. Removing an extension deletes its secrets.
  Camera FX reads the OBS password from the `obsPassword` secret (falling back to
  `SIDETONE_OBS_PASSWORD`), and its panel can set or clear it. The old
  `obsPasswordFile` setting is gone.

Branch-host verification (`scripts/sidetone-branch-host-test.mjs`, 60 passed,
0 failed; `dev/branch-host-test-output.txt`) covers the panel file and CSP, the
panel relay, secret store encryption and password set/clear, Test with `choice:
null`, Test with a chosen sound choice, log lines in details, and the existing
install/enable/signal/error/`needs_setup` paths.

## Still open or pending

1. **Real OBS Studio and the OBS Virtual Camera are not installed.**
   `dev/obs-device-check.txt` shows only the Logitech StreamCam (driver
   1.4.40.0), no OBS Virtual Camera CLSID, no DirectShow video category, no OBS
   folder and no OBS process. The official OBS Studio 33.0.3 installer has one
   mandatory `OBS Studio` section and no component selection
   (`dev/obs-installer-check.txt`); installing only the virtual camera is not
   possible without full OBS Studio, so installation was stopped before download
   or run. The real effect test (OBS scene, Browser Source, WebSocket, virtual
   camera frame) therefore remains untested. Bundling the virtual camera in the
   companion is researched in [OBS-VIRTUALCAM-PLAN.md](OBS-VIRTUALCAM-PLAN.md):
   technically possible, but GPL-2.0, admin registration and a native NV12 writer
   make it a separate project; recommendation is full OBS Studio for now.
2. **SideTone Electron window UI.** The host code is tested through
   `createExtensionsManager` with a fake overlay and mock OBS; the panel iframe,
   live log section and Test sound select were not clicked in a real Electron
   window. The panel's own HTML was verified for self-containment and CSP, and its
   message flow through the real manager, not visually in the app.
3. **PR review and merge.** `Dolfijn004/main` does not contain the extension
   infrastructure yet. The branch is based on `extensions-infrastructure`
   (`96edbae`), so review commit `7007464` or merge that branch first. We did not
   merge or force anything.
4. **Permissions are declarative, not enforced.** The host passes declared names
   and shows them, but first-party extensions run with the app's rights.
   Request: once third-party sandboxing exists, let the user refuse a permission
   and pass that refusal in `context.permissions`.
5. **Public extension index.** Camera FX remains out of
   `extensions/index.json` while the repo and release are private.

Nothing in `Dolfijn004/Sidetone` main was changed directly; all host work is on
the fork branch above.
