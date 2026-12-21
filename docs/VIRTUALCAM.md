# Bundled OBS Virtual Camera

Camera FX 0.5.0 ships the OBS virtual camera filter itself, with full source
and licences, so the camera works without OBS Studio installed.

## Chosen route and why

The filter is OBS Studio's own `plugins/win-dshow/virtualcam-module`, built
from OBS Studio 33.0.3 source for x64 and x86. That is the same module OBS
Studio ships, so it speaks the exact `OBSVirtualCamVideo` shared-memory
protocol, appears as `OBS Virtual Camera` in DirectShow and registers the
same COM CLSID `{A3FCE0F5-3493-419F-958A-ABA1250EC20B}`. OBS Studio can use
the registration later without a second camera filter.

An own minimal DirectShow filter was rejected: it would have to reproduce the
COM registration, NV12/I420/YUY2 conversion and shared-memory ring layout
without the compatibility record of OBS's own module, for no gain in
reliability. A writer that fills the shared memory would still be needed.

There is one documented vendor change to the OBS source: upstream left
`obs_cx = 0` when no writer and no `obs-virtualcam.txt` existed, so the filter
exposed zero media types and no output pin. The bundled source defaults to
1280x720 @ 30 fps and always seeds the pin formats, so a fresh install shows
`placeholder.png` while no writer runs.

## What is in the release

- `virtualcam/bin/obs-virtualcam-module64.dll` and `obs-virtualcam-module32.dll`
  (GPL-2.0, built from the bundled source).
- `virtualcam/bin/placeholder.png` (from OBS 33.0.3, GPL-2.0).
- `virtualcam/obs-studio/` — complete corresponding source subset, with
  `COPYING` (GPL-2.0) and the libdshowcapture `COPYING` (LGPL-2.1).
- `virtualcam/writer/vcam-writer.cpp` and `bin/camera-fx-vcam-writer.exe` —
  SideTone frame writer (GPL-3.0-only): reads RGBA frames on stdin, converts
  to NV12 and writes the `OBSVirtualCamVideo` ring.
- `virtualcam/setup/vcam-setup.cpp` and `bin/camera-fx-vcam-setup.exe` —
  SideTone installer helper (GPL-3.0-only): status JSON, install, uninstall,
  UAC elevation.
- `virtualcam/install-vcam.cmd`, `uninstall-vcam.cmd`, `status-vcam.cmd`,
  `virtualcam/README.md`, `virtualcam/THIRD-PARTY-NOTICES.md` and the build
  script `scripts/build-virtualcam.ps1`.

The change list and licence details are in `virtualcam/README.md` and
`virtualcam/THIRD-PARTY-NOTICES.md`.

## Register, check and remove

Registration writes to HKLM and needs Administrator rights. The helper asks
Windows for elevation (UAC prompt) and prints a clear error when elevation is
denied; it never fails silently.

- Companion app: **Overview -> Virtual camera** -> **Install virtual camera**,
  **Uninstall**, **Refresh status**, and **Start direct camera** / **Stop**
  to run the bundled writer without OBS.
- Command prompt as Administrator inside the unpacked extension or repo:
  `virtualcam\install-vcam.cmd`, `uninstall-vcam.cmd`, `status-vcam.cmd`.
- Installed files go to `%ProgramFiles%\SideTone Camera FX\virtualcam`; the
  COM server is registered with `regsvr32` for 64-bit and 32-bit.

Apps that listed cameras (OBS, browsers, Logitech software, SideTone, chat
apps) may keep the filter DLL loaded. Windows then refuses to overwrite it.
The helper detects this, renames the old DLL aside, copies the new one and
schedules the old copy for deletion at the next reboot. Uninstall unregisters
the COM class and removes the folder; a DLL that is still loaded is renamed
aside and scheduled for deletion on reboot. Restart apps that listed cameras
to see a newly installed or removed device.

## Frames without OBS Studio

Without a writer the filter shows only `placeholder.png`. The companion's
**Start direct camera** button starts `camera-fx-vcam-writer.exe`; a hidden
Electron capture page runs the real camera `getUserMedia` and the same
overlay controller used in OBS, sends RGBA frames over IPC, and the native
writer converts them to NV12 and fills `OBSVirtualCamVideo`. Camera FX
actions, including the Test button and `sound.play` mappings, run on that
direct overlay path even when OBS is not connected.

OBS Studio and the companion cannot both be the writer of `OBSVirtualCamVideo`
at the same time; stop one writer before starting the other.

## Evidence (measured 20-21 December 2026)

- Native elevated install: `status --json` returned `installed:true`,
  `complete:true`, `dll64Exists:true`, `dll32Exists:true`,
  `directShow64:true`, `directShow32:true`; HKLM and WOW6432Node CLSID and
  DirectShow category keys were present.
- ffmpeg DirectShow enumeration listed `OBS Virtual Camera`; after the default
  format fix `-list_options true` showed Pin `Video Output` with
  `nv12/yuv420p/yuyv422 1280x720 fps=30`.
- Placeholder capture without writer: `docs/evidence/vcam-placeholder.png`.
- Real direct pipeline (Electron CameraHost + DirectVirtualCam, real Logitech
  StreamCam 1280x720 @ 15 fps, 61 frames total, 42 during `boss-intro`):
  `docs/evidence/vcam-live-camera.png` and
  `docs/evidence/vcam-boss-intro-effect.png` (real camera background with the
  BOSS / STREAM BOSS name card and health bar). Details in
  `docs/evidence/vcam-capture.json`; the physical camera reference capture is
  `docs/evidence/vcam-physical-camera.png`.
- Uninstall elevated: COM CLSID removed, target folder removed, ffmpeg no
  longer lists `OBS Virtual Camera`.
- Reinstall after uninstall: first failed with Windows error 32 because other
  running apps had loaded the DLL; fixed with rename-aside/replace and the
  elevated reinstall then succeeded with complete status and the device listed
  again.

## Not verified and limits

- Windows Camera app is not installed on this PC (`Get-AppxPackage *Camera*`
  returned nothing, and the Start-menu launch failed), so visibility inside
  the Camera app could not be checked here. DirectShow visibility is proven
  with ffmpeg. Check the Camera app on a Windows PC that has it.
- Binaries are not code-signed; Windows SmartScreen may warn on first run.
- The source is GPL-2.0 (OBS) and the helper tools are GPL-3.0-only; keep the
  bundled source and licence files with any redistribution and get legal
  review before shipping outside this project.
