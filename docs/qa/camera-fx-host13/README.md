# Camera FX full-page panel · SideTone 1.3.0 candidate

Branch note (30 December 2026): this work is now commit `HEAD` on `feat/panel-host-requests`,
based on `main` at `d0aae72`. During that rebase one copy line in `panel.html` changed
to the later Extensions-page wording; everything else matches the tested candidate
`6d5951a36cec3a7d3c6887aa699a3be7b305c14e7bdec3b0e463058eb88dd3bb`. The branch panel is
`dc68358ef92b7c78c8e4d889095063db3990dae6f1297003093bde05d8187e28`. The seven script
tests pass on the branch; the native full-page evidence below was taken on the
candidate before that one-line copy change.

Local review only, not a released version or installer. The only runtime change is the inline, sandboxed `panel.html`. Host: `Dolfijn004/Sidetone` v1.3.0 `61562cbeb69640b7985d8a0c31aaee9a7cc4c843`; request API `5fded194dfecbf9ba86d03e96deaf88324344325`. Extension starts from `GekkeTovie/sidetone-camera-fx` `efcc5bed32dd6a513675c115de8bf1a26d5c4509`, child of v0.6.0 `af126051c7ca5ef78113d53daa37381083c925d9`.

## What to try

1. In the Camera FX sidebar, open **Sound sync → Sound links**. The first request asks for 25 rows; subsequent pages follow the host's actual continuation even if a page is short. Staying on one page makes no further paging requests.
2. Select a sound and an effect. **Preview draft** requests a visual test only; no sound is played and nothing is saved. The compact panel limits quick previews to Boss Intro, Censored and Togi Sunflower. Flash and capture are not quick-preview options. Select **Save choice** to persist or **No effect → Save choice** to clear just this sound. Unedited per-sound fields stay attached. **More options in Per sound** opens the host's editor on that sound.
3. Under **Advanced**, read or save default timing. Only the integer `overlayOffsetMs` is ever sent in an actual settings change. Other settings, secrets, and flash opt-ins are not requested for editing.
4. Older hosts that do not answer display the manual Extensions → Camera FX → Details → Per sound / Settings path. A lost write acknowledgement is not re-sent. Refresh to see the host's authoritative state. Navigating away from the live panel or between pages retains session drafts; closing the process discards unsaved drafts. Only confirmed saved data is promised after restart.

## Reproduction on a disposable Windows fixture

Use a separate, clean **disposable host checkout** called `host` beneath a fresh QA directory. Do not select the installed application, an active development checkout, or someone's profile. Build the pinned host and its Electron runtime; build this extension with `npm ci` and `npm run build`. In the QA root create the empty marker `.camera-fx-disposable-qa` explicitly. The harness writes a marked **test-only** catalog and candidate bytes under that throwaway host's `tests/fixtures/extensions`; there is no public catalog step. It creates fresh `profiles/candidate-panel-*` and `evidence/candidate-panel-*` under the fixture root. Only loopback mock OBS and synthetic sound metadata are used; audio is muted, camera/HID/OS tray/shortcuts/visible windows are excluded. Do not use any existing running app or a live OBS endpoint.

With the original stock ZIP verified at `31d19465e073e3d3b9b610c242760f7b6393b8ab59f40c2ffc20827023ed520b`, prepare a throwaway ZIP by replacing **only** the existing root `panel.html` entry with this worktree's file (for example `adm-zip` `updateFile` + `writeZip` to a new filename). Do not invoke the release/publishing helpers. Compute its SHA and verify all other uncompressed entries. Our ZIP had 83 entries, exactly one differing, SHA `2c857244361967387f7cf215b9cc269cce6011e22a3a0b58daec085e90e10aeb`; panel bytes `6d5951a36cec3a7d3c6887aa699a3be7b305c14e7bdec3b0e463058eb88dd3bb`. Recompression/checkout line endings may produce a different ZIP: verify the contents and use the exact SHA of yours.

From the candidate root:

```powershell
node --test tests/real-panel-host13.test.mjs
$env:QA_FIXTURE_ROOT = 'D:\Disposable\side-camera-qa' # dedicated host under this folder
$env:QA_EXT = (Get-Location).Path
$env:QA_ZIP = 'D:\Disposable\candidate-fixture.zip'
$env:QA_SHA = (Get-FileHash -LiteralPath $env:QA_ZIP -Algorithm SHA256).Hash.ToLowerInvariant()
$env:QA_RUN = 'candidate-panel-proof01' # must not already exist
$env:QA_EXTRA_SCRIPT = (Resolve-Path scripts/host13-panel-native-assertions.cjs).Path
$driver = (Resolve-Path scripts/host13-panel-native-driver.cjs).Path
$p = Start-Process -FilePath "$env:QA_FIXTURE_ROOT\host\node_modules\electron\dist\electron.exe" -ArgumentList @('"'+$driver+'"') -WindowStyle Hidden -PassThru -Wait
if ($p.ExitCode -ne 0) { throw 'First pass failed; inspect result.json.' }
node scripts/host13-panel-native-reopen.mjs $env:QA_FIXTURE_ROOT $env:QA_RUN
```

The second launch binds the owned, previously saved mock port (fails closed if unavailable), then uses the *same* disposable profile. No reinstall, settings injection, or reseeding on the second pass. Current release SideTone itself eagerly warms visible library files; placeholder metadata can produce temporary decode notices. The screenshot waits for these normal fixture notices to clear. It does not hide them with CSS or claim playback was tested.

## Results and limitations

- 125/125 extension tests, no failures or skips, in an isolated copy with its test index/ZIP matched. This includes seven deterministically scheduled tests of the exact bundled script, response validation, paging, drafts, conflicts, delayed ACK, timeout fallback and field preservation. The optional sibling deck bridge fixture was included for the full run (compiled module SHA `8f7c0da7deea953e3653e142c71438b362dbbbda64345b66263684f885c120a8`).
- [Native full-page evidence](result.json), [cold-process readback](cold-result.json), [actual hidden native host screenshot](03-sound-links-candidate.png). Programmatic UI input on the real host, renderer, sandbox and extension manager: 28 metadata-only sounds in 25+3 rows; unsaved drafts survived sidebar navigation; no-save preview reached mock OBS; explicit saves and one isolated clear verified on disk, built-in editor focused on the exact sound; persisted 80 ms and sound 26/Boss Intro read back from another process. The released host and public extension were not modified.
- Real 1.2.0 UI **not** retested as a native app for this candidate; no-reply fallback was simulated and the built-in Per sound route was exercised natively on tagged 1.3.0. No true OBS/hardware, audio playback, user-library or OS integration acceptance, installer upgrade, public publication or live approval claimed.
