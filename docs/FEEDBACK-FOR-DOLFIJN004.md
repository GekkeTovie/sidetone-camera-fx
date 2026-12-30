# Feedback for Dolfijn004: Camera FX and the SideTone extension host

Status: 30 December 2026. Upstream `Dolfijn004/Sidetone` `main` is `6753a38` (`v1.5.0`,
30 Dec). The extension host files (`electron/extensions*.ts`, `src/shared/extensions.ts`,
`src/renderer-extensions.ts`, `EXTENSIONS.md`) and `extensions/index.json` are unchanged
since `50eb0f9` (24 Dec, after the `v1.3.0` tag at `61562cb`), so all earlier checks on
`50eb0f9` and `v1.3.0` still hold; `extensions-infrastructure` is `5fded19`
(22 Dec, safe panel host API). PR #25 (sandboxed panels, secrets, Test sound picker)
and PR #26 (Camera FX index entry) are merged. Camera FX 0.6.0 passes the real host
test (64 passed, 0 failed) against `extensions-infrastructure @ 5fded19`, which is
also in `main @ 50eb0f9`, `v1.3.0` and `v1.5.0`; saved in
`dev/branch-host-test-ext-5fded19.txt` and `dev/branch-host-test-output.txt`.
Earlier runs on `main @ 7b21693` and `extensions-infrastructure @ 3b3693a` are saved
in `dev/branch-host-test-main-7b21693.txt` and `dev/branch-host-test-ext-3b3693a.txt`.

The public extension index still contains only Webhook (`v0.3.0`) on `main @ 6753a38`,
`v1.5.0`, `v1.3.0` and `extensions-infrastructure @ 5fded19`. PR #26 merged a Camera FX
`v0.5.1` entry on 21 December (`7536ea2`), then `3b3693a` removed it before 1.2.0 because
the extension was still in development. The Camera FX repo and v0.6.0 release are public
now; re-adding the entry is a decision for Dolfijn. The ready index change and the
exact question for Dolfijn are in [INDEX-RE-ADD.md](INDEX-RE-ADD.md).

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
0 failed on upstream `main @ 7b21693` and `extensions-infrastructure @ 3b3693a`;
`dev/branch-host-test-main-7b21693.txt`, `dev/branch-host-test-ext-3b3693a.txt`)
covers the panel file and CSP, the
panel relay, secret store encryption and password set/clear, Test with `choice:
null`, Test with a chosen sound choice, 0.6.0 preset save/delete/test through the
panel relay, log lines in details, and the existing
install/enable/signal/error/`needs_setup` paths. The same test supports both the
old `createExtensionSecretStore` API and the 1.2.0 `createExtensionSecretsStore`
API used by the desktop branch.

## Status of the gaps in GekkeTovie/sidetone-camera-fx issue #1

Checked on `extensions-infrastructure @ 5fded19` and `main @ 50eb0f9`:

1. **Error codes from extensions: closed.** `onEnable`, `onSignal`, `onDisable` and
   `onPanelMessage` can throw an `Error` with a known `code` and optional `recoverable`.
   Camera FX uses `CameraFxContractError`; the host test proves `OBS_NOT_CONNECTED`,
   `OBS_AUTH_FAILED`, `OVERLAY_PORT_IN_USE`, `INVALID_CONFIG` and `ASSET_MISSING`.
2. **Secret API: closed.** The host has declared secrets, read-only
   `context.secrets.get(name)`, the Encrypted Secrets form and the panel
   `setSecret`/`deleteSecret` helpers. Camera FX reads `obs-password` (legacy
   `obsPassword` read fallback) and its panel stores and clears it; the host test
   proves encrypted storage and reconnect.
3. **Permissions: partly open.** `context.permissions.list` and `has(name)` exist, but
   they only report the declared manifest names. Permissions stay declarative: the
   host has no user grant/refusal state and does not enforce them. Camera FX checks
   `has()` and declares `obs` and `local-overlay`; it cannot detect a refused grant
   because the host does not offer one. This is not blocking 0.6.0.
4. **Test button per sound: closed.** The Extensions page has a Test sound picker and
   sends the saved choice with `test: true`; Camera FX runs that choice and falls back
   to `testAction` when choice is null. The host test proves both paths.
5. **Writable data folder: closed.** `context.dataDirectory` is
   `extension-data/<id>/` in the SideTone user data folder and survives reinstall and
   removal. Camera FX uses it for presets and assets; the host test checks the folder.
6. **HTML panel slot: closed, plus sidebar placement in 1.3.0.** Commit `8fa3262`
   implements issue #27: an installed extension with `panel` gets a sidebar item under
   Deck, a full-page sandboxed view, one `setPanelOpen` lifecycle and an `Open <name>`
   button in the detail dialog. Camera FX 0.6.0 passes the host test on `5fded19`.
7. **Log channel: closed.** `context.log`, the `[extensions:<id>]` prefix, the last 50
   lines in memory and the `Show log` button exist. Camera FX logs through it; the host
   test sees 26 lines and no OBS password.
8. **Manifest/schema notes: documentation only.** Flat dotted keys (`censoredBox.x`,
   etc.) and optional `soundSettings` fields without a default still behave as before.

New in `5fded19`: reserved panel host requests `sidetone.getSoundLibrary`,
`sidetone.saveChoice`, `sidetone.saveSettings`, `sidetone.testChoice` and
`sidetone.openChoiceForm`, validated by the host. The Camera FX panel on branch
`feat/panel-host-requests` (based on local `main` at `d0aae72`, not released yet) now uses
all five: Sound sync → Sound links reads the library in pages of 25, previews a draft
with `testChoice` without saving, saves or clears a link with `saveChoice`, and opens
the host form with `openChoiceForm`; Advanced reads and writes only the integer
`overlayOffsetMs` with `saveSettings`. The seven script tests in
`tests/real-panel-host13.test.mjs` pass; the panel request and response shapes match the
host handlers at `6753a38` (same code as `5fded19`). OBS chroma key stays
extension-owned (point 4 below).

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
   `extension-data/sidetone-camera-fx/camera-fx-presets.json`. The panel and host API
   are now proven against the 1.3.0 host code (`extensions-infrastructure @ 5fded19`,
   `main @ 50eb0f9`) in the branch-host test (64 passed, 0 failed); the real desktop
   app run on 1.3.0 itself is still open.
3. **Panel placement: resolved in 1.3.0.** Commit `8fa3262` adds the sidebar item under
   Deck, the full-page panel view and the `Open Camera FX` button in the detail dialog;
   issue #27 is implemented. The local Camera FX panel copy now says "Extensions page"
   instead of "above this panel". The published v0.6.0 release zip predates that
   wording fix, so a new package is needed before release if Merlijn wants the new copy
   in the index entry.
4. **Permissions are declarative, not enforced.** The host passes declared names
   through `context.permissions.has/list` and shows them, but first-party extensions
   still run with the app's rights and there is no user refusal state.
   Request: once third-party sandboxing exists, let the user refuse a permission and
   pass that refusal in `context.permissions`.
5. **Public extension index.** PR #26 merged a Camera FX `v0.5.1` entry on 21 December,
   but commit `3b3693a` removed it before 1.2.0; `main @ 6753a38`, `v1.5.0`, `v1.3.0` and
   `extensions-infrastructure @ 5fded19` still list only Webhook. The Camera FX repo and
   v0.6.0 release are public now. Re-adding the entry is a decision for Dolfijn; a new
   entry can point at `v0.6.0` (`sidetone-camera-fx-0.6.0.zip`, sha256
   `31d19465e073e3d3b9b610c242760f7b6393b8ab59f40c2ffc20827023ed520b`) now, or at a newer
   release that includes the panel-copy fix and the `feat/panel-host-requests` panel. The
   change is prepared on local fork branch `feat/extensions-index-camera-fx` (not
   pushed); see [INDEX-RE-ADD.md](INDEX-RE-ADD.md). We did not change the upstream index.

Nothing in `Dolfijn004/Sidetone` main was changed directly; all host work is on
the fork branch above.


## Feature requests from Camera FX 0.6.0

Camera FX 0.6.0's panel is honest about what the current host API exposes. Update
26 December 2026: requests 1, 2, 3 and 5 are covered by the reserved `sidetone.*`
panel requests in `5fded19` (Camera FX's panel does not call them yet); request 4
stays optional and extension-owned; request 6 is removed by the sidebar panel, and
request 7 is implemented by 1.3.0 (`8fa3262`).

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
7. **Sidebar item under Deck for extension panels.** GitHub issue:
   https://github.com/Dolfijn004/Sidetone/issues/27. The 1.2.0 host embeds the
   extension `panel` only inside Extensions > Camera FX > Panel in the detail dialog.
   The intended experience is that installing Camera FX adds a separate sidebar item
   under Deck named "Camera FX" that opens its new panel as a full view. The extension
   cannot do this itself: the sidebar and views are host UI, and the sandboxed panel has
   no access to the host page. Request: for every installed extension whose manifest
   declares `panel`, add a sidebar nav item after Deck and before Audio routing, with
   the extension icon and manifest name, and a matching view in `.appMain` that embeds
   the same sandboxed `sidetone-panel://<id>/panel.html` iframe with the same CSP,
   relay and secret rules. Mark the panel open with `setPanelOpen(id, true)` while that
   view is visible and false when leaving it; that also removes request 6 for a
   sidebar panel. Rebuild the sidebar items on install, remove and enable; remove the
   item when the extension is removed, and hide it or show the panel's off notice when
   the extension is disabled. Avoid two live panels at once: replace the detail-dialog
   panel with an "Open Camera FX" button (or keep it as a secondary link) and keep the
   active view selection when the user switches steps inside the panel. No manifest
   change is needed for Camera FX 0.6.0; if the host wants explicit opt-in, an optional
   manifest field such as `panelPlacement: "sidebar"` could select it, but defaulting
   a declared panel to a sidebar view is simpler. Host tests should cover item order,
   open/close lifecycle, relay, disable/remove and switching between views. The panel
   Implemented in `8fa3262` (v1.3.0); the local Camera FX panel copy now points at the
   Extensions page instead of "above this panel".
