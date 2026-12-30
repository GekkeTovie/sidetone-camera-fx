# Camera FX back in the public extension index

Status: 30 December 2026. Upstream `Dolfijn004/Sidetone` `main` is `6753a38` (`v1.5.0`).
`extensions/index.json` on `main` still lists only Webhook (`v0.3.0`). The Camera FX
repo and release `v0.6.0` are public.

## What is ready

The one-entry change is prepared as a local commit on fork branch
`feat/extensions-index-camera-fx` in `GekkeTovie/soundboard`, based on upstream
`main` at `6753a38`. It is not pushed.

```diff
@@ extensions/index.json
       "sha256": "a9eb009db317cf4568b74cd6e909a91439af5ffcdb6a5667609c7c201b050350"
-    }
+    },
+    {
+      "id": "sidetone-camera-fx",
+      "name": "Camera FX",
+      "description": "OBS camera effects triggered by sounds, with bundled OBS Virtual Camera source, filter and installer",
+      "iconUrl": "https://raw.githubusercontent.com/GekkeTovie/sidetone-camera-fx/main/icon.png",
+      "repo": "GekkeTovie/sidetone-camera-fx",
+      "releaseTag": "v0.6.0",
+      "asset": "sidetone-camera-fx-0.6.0.zip",
+      "sha256": "31d19465e073e3d3b9b610c242760f7b6393b8ab59f40c2ffc20827023ed520b"
+    }
   ]
```

Checks on this entry:

- `validateIndex` from `scripts/lib/package-verify.mjs` returns `{ "ok": true, "errors": [] }`.
- `release/sidetone-camera-fx-0.6.0.zip` has sha256
  `31d19465e073e3d3b9b610c242760f7b6393b8ab59f40c2ffc20827023ed520b`, the same value as
  the public `v0.6.0` release asset.
- `repo` owner `GekkeTovie` is in the upstream `EXTENSION_TRUSTED_OWNERS`.
- `iconUrl` follows the upstream rule: HTTPS, `raw.githubusercontent.com`, path in the
  extension's own repo, ends in `.png`. The same file is the manifest icon on `main`.

## Two options

1. **Now with `v0.6.0`.** The public zip works with SideTone 1.3.0 and later, but its
   panel still has the earlier detail-dialog copy and does not use the `sidetone.*`
   host requests.
2. **After a new release.** Branch `feat/panel-host-requests` has the panel wired to the
   host requests and the 1.3.0 copy. A new release (for example `v0.7.0`) would need
   Merlijn's release decision, a new zip and a new sha256, then this entry updates to
   that tag and zip. This is the cleaner first public entry.

## What is needed from Dolfijn

1. A yes or no to re-adding Camera FX to the public index.
2. If yes now: does Dolfijn merge the one-entry change from a PR opened from
   `GekkeTovie/soundboard:feat/extensions-index-camera-fx`, or does he add the entry
   himself?
3. If wait: confirm that a new release from `GekkeTovie/sidetone-camera-fx` is the
   preferred path, and that the `iconUrl` field is wanted.

Nothing was pushed or posted. Merlijn must first approve the branch push and the PR
(or the message below).

## Ready message to send Dolfijn

> Hi Dolfijn, the `sidetone-camera-fx` repo and release v0.6.0 are public. SideTone
> 1.3.0 has the sidebar panel and the `sidetone.*` panel requests. PR #26 put Camera
> FX in the index, then `3b3693a` removed it while it was still in development.
>
> Can Camera FX go back into the public `extensions/index.json` now? I have a
> one-entry change ready for v0.6.0 (zip sha256 `31d19465...`, same as the public
> release, `validateIndex` passes). Or do you prefer to wait for a new release that
> includes the panel wired to `getSoundLibrary` / `saveChoice` / `settings` and the
> 1.3.0 panel copy? If you want the v0.6.0 entry now, should I open a PR from my
> fork or do you add the entry yourself?
