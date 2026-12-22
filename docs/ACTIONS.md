# Actions (16 + Custom Effect)

Every action is drawn procedurally with Canvas 2D in `src/overlay/`. No copyrighted
memes, anime frames or sounds are included. The visuals are original placeholders;
sound always comes from the user's own SideTone library. Togi Sunflower is an original
placeholder visual (two original figures fading into a sunflower); use your own clip and
an own/free sound.

All 16 actions are implemented in `src/core/actions.ts` and `src/overlay/`, covered by
the core/overlay tests, and rendered by the Electron evidence scripts (`npm run build`
then `node_modules/electron/dist/electron.exe scripts/capture-evidence.cjs`, output in
`docs/evidence/`). Real OBS Studio verification is still pending (OBS is not installed
on the build PC).

| # | id | Action | Duration | Cooldown | Opt-in | Clean plate | Freeze | Second trigger | Original visual |
|---:|---|---|---:|---:|---|---|---|---|---|
| 1 | `flashbang` | Flashbang | 800 ms | 1200 ms | **yes, off by default** | no | no | restart | Original alpha explosion and bounded white flash: max 65% white, max 2 pulses |
| 2 | `element-of-surprise` | ELEMENT OF SURPRISE | 1500 ms | 0 | no | no | no | restart | Comic shock burst, big text stamp, short shake/zoom over the live camera |
| 3 | `naruto-disappear` | Naruto Disappear | 2000 ms | 0 | no | **yes** | yes | restart | Freeze, smoke puff, empty room via clean plate, live camera returns. Without clean plate: limited smoke puff over live camera |
| 4 | `wood-log` | Wood Log Substitution Jutsu | 2500 ms | 0 | no | **yes** | no | ignore | Smoke, original wooden log on the clean plate, smoke, camera returns. Without clean plate: limited smoke only |
| 5 | `instant-transmission` | Dragon Ball Instant Transmission | 1200 + hideSeconds×1000 + 800 ms (default 10000) | 0 | no | **yes** | no | ignore | Original two-finger gesture and aura, clean plate hides the person 2–8 s (`hideSeconds`, default 8), then pop back. Without clean plate: limited smoke/aura |
| 6 | `emergency-meeting` | Emergency Meeting | 3500 ms | 0 | no | no | yes | ignore | Freeze, red pulsing border, original alert banner with bean icon |
| 7 | `za-warudo` | ZA WARUDO (Time Stop) | 5000 ms | 0 | no | no | yes | ignore | Sepia freeze, original golden clock and scanlines |
| 8 | `you-died` | YOU DIED | 3000 ms | 0 | no | no | yes | ignore | Desaturated freeze, dark vignette, big original "YOU DIED" title |
| 9 | `fake-bsod` | Fake Blue Screen (BSOD) | 3000 ms | 0 | no | no | no | ignore | Full blue fake BSOD screen with sad face and fake progress bar; never touches the real system |
| 10 | `rage-quit` | Rage Quit / Table Flip | 2000 ms | 0 | no | no | no | restart | Screen shakes, red comic burst, original controller flies across |
| 11 | `anime-power-up` | Anime Power-Up (Speed Lines) | 2500 ms | 0 | no | no | no | ignore | Black-and-white speed lines, coloured aura, short zoom pulse |
| 12 | `buffering` | Buffering / Lag Spike | 2500 ms | 0 | no | no | yes | ignore | Pixelated freeze, spinner and fake "Buffering… 99%" label |
| 13 | `censored` | Censored! | 1800 ms | 0 | no | no | no | restart | Mosaic patch over a configurable box (`censoredBox`), black bar and CENSORED stamp |
| 14 | `shock-punch-in` | Shock Punch-In | 1200 ms | 0 | no | no | yes | restart | Last frame zooms to 1.35× with white border, exclamation burst and quick snap back |
| 15 | `boss-intro` | Boss Intro | 3000 ms | 0 | no | no | no | ignore | Letterbox bars, "BOSS: [name]" (default `STREAM BOSS`) and a draining health bar |
| 16 | `togi-sunflower` | Togi Sunflower | 3000 ms | 0 | no | no | no | restart | Original placeholder: two original figures (one in a red/black mask hood, one smiling and looking up) fading into an original sunflower |

## Rules

- **Duration and cap:** effective duration is `min(action duration, maxDurationMs)`.
  `maxDurationMs` defaults to 15000 ms (range 1000–15000). Instant Transmission is
  `1200 + hideSeconds*1000 + 800`; `hideSeconds` is clamped to 2–8 seconds. A per-sound
  `durationMs` override is clamped to 100–15000 ms and stays under the global cap.
- **Second trigger:** actions with `busyPolicy: restart` (short actions ≤ 2000 ms and
  Togi Sunflower) stop the previous action and start again. Actions with `ignore` ignore
  a second trigger while they run.
- **Cooldown:** only Flashbang has a cooldown (at least 1200 ms; a larger configured
  value is used).
- **Opt-in:** Flashbang is off by default. It only runs when the user enables it
  (`settings.flashbangEnabled` in extension mode, `actionSettings.flashbang.enabled` in
  standalone mode) after confirming the photosensitivity warning. Even then: max 65%
  white, max 2 pulses, at least 1.2 s between flashes.
- **Clean plate:** required for Naruto Disappear (3), Wood Log (4) and Instant
  Transmission (5). Without a clean plate the engine uses the safe fallback
  (`fallback: true`): a limited smoke/aura overlay over the live camera; the camera is
  never fully covered.
- **Freeze:** actions with `needsScreenshot` request one live screenshot of the camera
  source before start (`GetSourceScreenshot`, 400 ms timeout). If it fails or times out,
  the action still starts over the live camera without the frozen frame.
- **Sound:** the overlay never plays audio. SideTone plays the sound. In extension mode
  Camera FX only draws the effect for a mapped sound; in standalone mode SideTone's
  bridge gets `cue-result` (`blocked` drops the press, `unbound`/`unavailable` plays the
  sound normally).
- **Per-sound options (extension mode):** in the real branch contract the per-sound
  choice is a flat object from the manifest `soundSettings` schema:
  `{ action, durationMs, flashOpacity, flashPulses, hideSeconds, bossName,
  "censoredBox.x/y/w/h" }`. `action` picks one of the 16 actions; `durationMs` applies
  to every action; Flashbang uses `flashOpacity` (0.05–0.65) and `flashPulses` (1–2);
  Instant Transmission uses `hideSeconds` (2–8); Boss Intro uses `bossName`; Censored
  uses `censoredBox.x/y/w/h` (0–1, w/h > 0). The runtime maps this to the engine's
  `{ actionId, options }` shape and also accepts the older `{ actionId, options }`
  shape from the local simulation and panel. Without a choice no action runs. The
  Test button sends `choice: null` and runs the `testAction` setting; when a Test sound with a saved choice is picked, that choice runs instead.
- **User files:** if you use your own clip or sound, you are responsible for its rights.
  Nothing copyrighted is shipped.


## Custom Effect (17th choice)

On top of the 16 built-in actions, the manifest `soundSettings.action` enum accepts
`custom`. It is not a 17th built-in action (the core `ACTIONS` list stays at 16), so all
existing action counts, names, tests and overlay handlers stay compatible. A choice is
`{ "action": "custom", "preset": "preset-code" }`, optionally with `durationMs` and
`overlayOffsetMs`. Without a code the first saved preset is used; an unknown code draws a
plain "Preset missing" card instead of failing silently.

A preset has `id` (slug), `name` (up to 40 characters), plain `text` (48), plain
`subtext` (80), `style` (`banner`, `badge` or `green`), `background` (`dark`, `green` or
`transparent`, forced to `green` for the green layout), `color` and `accent`
(`#rrggbb`), `durationMs` (300-15000) and `offsetMs` (-500..500). The overlay draws it
with Canvas 2D only: banners, lower-third badges, and a full-frame solid `#00b140`
chroma green for the whole effect window with no fade on the green. User text is never
parsed as HTML or CSS. Negative `offsetMs` sends `advanceMs` so the visual starts partway
through and ends earlier; positive delays `startAt`. A per-sound `overlayOffsetMs` wins
over the preset offset, which wins over the global `overlayOffsetMs`.

Saved presets live in the extension data folder `camera-fx-presets.json`; the companion
stores them under `presets` in `camera-effects.json`. Three examples ship in the panel:
Green screen pop, Stream banner and Gold lower third. No third-party art, memes or
sounds are included.
