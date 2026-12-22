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

Branch-host verification (`scripts/sidetone-branch-host-test.mjs`, 64 passed,
0 failed; `dev/branch-host-test-output.txt`) covers the panel file and CSP, the
panel relay, secret store encryption and password set/clear, Test with `choice:
null`, Test with a chosen sound choice, 0.6.0 preset save/delete/test through the
panel relay, log lines in details, and the existing
install/enable/signal/error/`needs_setup` paths. The same test supports both the
old `createExtensionSecretStore` API and the 1.2.0 `createExtensionSecretsStore`
API used by the desktop branch.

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
2. **SideTone Electron window UI.** Camera FX 0.6.0 was installed and opened in
   the Sidetone 1.2.0 desktop test app (`.test-profile`) against mock OBS: the
   sandboxed panel iframe rendered its real state and saved a preset to
   `extension-data/sidetone-camera-fx/camera-fx-presets.json`. The live log
   section and the host's per-sound Test select were not clicked in the app; those
   paths are covered through the real manager in the branch-host test.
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


## Feature requests from Camera FX 0.6.0

Camera FX 0.6.0's panel is honest about what the current host API exposes. These
requests would remove the remaining steps that must happen in OBS or the host forms:

1. **Read-only sound list and saved choices for the panel.** The panel can only show
   sounds after they reach Camera FX through a runtime log line, because the host API
   does not pass the sound library or `choicesByExtensionId` to the panel. A read-only
   IPC/relay call such as `listSounds()` and `getPerSoundChoices()` would let the panel
   show every sound, its chosen action, and whether it is linked before the first play.
2. **Panel write access to per-sound choices (or a deep link to the host Per sound
   form).** A validated `setPerSoundChoice(soundId, choice)` relay or a host-controlled
   "open Per sound for this sound" action would let the panel's Sound sync tab save the
   link it shows, instead of asking the user to scroll to the host form. The choice must
   still be validated against the manifest `soundSettings` schema by the host.
3. **Panel write access to extension settings or a host-rendered settings form inside
   the panel route.** The panel currently displays active settings read-only and points
   to the host form above it. A validated `saveSettings(patch)` relay would let
   Advanced edit OBS URL, scene, camera source and overlay size in place, with the same
   host validation as the form.
4. **Safe OBS filter request for chroma key (optional).** Camera FX draws an exact solid
   `#00b140` overlay so users can add OBS Chroma Key manually. Adding or editing an OBS
   filter is not in the allowed OBS request set and is intentionally not attempted. If
   the host later defines a narrowly scoped, user-visible safe request such as
   `EnsureOverlayChromaKey(color: "#00b140")` (only on the extension's own Browser
   Source, never on camera sources or other scenes), the green-screen step could become
   one click. Without such a contract the step stays in OBS and the panel says so.
5. **Panel test status for a draft preset without it becoming a saved sound.** The
   current `testPreset` relay message covers this locally on the overlay without touching
   host choices; no host change is needed for it. The panel's `testSound` message reuses
   the saved choice from the last signal. A host `testChoice(choice)` relay would also
   allow testing an unsaved link directly.
6. **Panel relay while the panel was opened before the extension was enabled.** In the
   1.2.0 branch host, `setPanelOpen(id, true)` only records an open panel when the
   extension is already active (`active.has(id)`). If the user opens the details dialog
   while the extension is off and then turns it on, the host ignores the panel's
   messages until the dialog is closed and reopened. Camera FX 0.6.0 now shows an
   actionable notice and times out instead of hanging, but a host fix to record the
   open panel regardless of active state (or to send state after enable) would remove
   the close/reopen step.
