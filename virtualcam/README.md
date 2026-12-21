# Bundled virtual camera

This folder holds the DirectShow virtual camera filter that SideTone Camera FX
registers as **OBS Virtual Camera**, plus the native frame writer and installer
helper.

## Why this route

The filter is OBS Studio's own `plugins/win-dshow/virtualcam-module`, built from
source at tag `33.0.3` for x64 and x86. That is the same module OBS Studio ships,
so it speaks the exact `OBSVirtualCamVideo` shared-memory protocol, appears as
`OBS Virtual Camera` in DirectShow and the Windows Camera app, and works with OBS
Studio later. A hand-written filter would have to match that protocol and COM
registration without a compatibility record.

## What is in this folder

| Path | What it is | Licence |
| --- | --- | --- |
| `obs-studio/` | OBS virtual camera module source, shared-memory queue, NV12 scaler, libdshowcapture dependency and libobs utility headers | GPL-2.0 (`obs-studio/COPYING`); libdshowcapture LGPL-2.1 (`obs-studio/deps/libdshowcapture/src/COPYING`) |
| `bin/obs-virtualcam-module64.dll` | Built x64 COM/DirectShow filter | GPL-2.0 |
| `bin/obs-virtualcam-module32.dll` | Built x86 COM/DirectShow filter | GPL-2.0 |
| `bin/placeholder.png` | Image shown when no frame writer runs | from OBS 33.0.3 (GPL-2.0) |
| `writer/vcam-writer.cpp` | SideTone frame writer: RGBA frames on stdin -> NV12 in `OBSVirtualCamVideo` | GPL-3.0-only (project) |
| `setup/vcam-setup.cpp` | SideTone installer helper: status, install, uninstall, UAC elevation | GPL-3.0-only (project) |
| `bin/camera-fx-vcam-writer.exe`, `bin/camera-fx-vcam-setup.exe` | Built helpers | GPL-3.0-only (project) |
| `install-vcam.cmd`, `uninstall-vcam.cmd`, `status-vcam.cmd` | Double-click wrappers around the setup helper | GPL-3.0-only (project) |
| `../scripts/build-virtualcam.ps1` | Rebuilds both DLLs and both helpers with MSVC | GPL-3.0-only (project) |

The OBS code in `obs-studio/` is upstream OBS 33.0.3 with these changes:

1. `plugins/win-dshow/virtualcam-module/virtualcam-guid.h` is generated from
   `virtualcam-guid.h.in` and carries the fixed filter CLSID
   `{A3FCE0F5-3493-419F-958A-ABA1250EC20B}`.
2. `plugins/win-dshow/virtualcam-module/virtualcam-filter.hpp` and
   `virtualcam-filter.cpp` set a default 1280x720 @ 30 fps format and always
   seed the pin formats on first construction. Upstream leaves `obs_cx = 0`
   when no writer and no `obs-virtualcam.txt` exist, which made the filter
   expose zero media types (no output pin) instead of the placeholder.

Upstream build files (`CMakeLists.txt`, `.def` and `.bat.in` files) are
included for reference; the build script calls `cl.exe` directly instead of
CMake.

## Register, check and remove

Registration writes to HKLM and needs Administrator rights. The helper checks
this and shows a clear message or a Windows UAC prompt; it never fails silently.

- In the companion app: **Overview -> Virtual camera -> Install virtual camera**
  (UAC prompt) / **Uninstall** / **Refresh status**.
- From a command prompt as Administrator, in this folder:
  `install-vcam.cmd`, `uninstall-vcam.cmd` or `status-vcam.cmd`.
- From the SideTone extension host log or panel (when the host supports panel
  messages): `vcamStatus`, `vcamInstall`, `vcamUninstall`.

Install copies the DLLs and placeholder to
`%ProgramFiles%\SideTone Camera FX\virtualcam` and registers the COM filter with
`regsvr32` (64- and 32-bit). Uninstall unregisters both DLLs and removes that
folder. Installing again repairs a partial registration.

If another app has the filter DLL loaded (OBS, a browser, Logitech software,
SideTone), Windows refuses to overwrite it. The helper renames the loaded DLL
aside to a `.old<pid>` file, copies the new one and schedules the old copy for
deletion at the next reboot. Uninstall does the same when a file is still
loaded. Restart any app that listed cameras after an install or removal.

## Frame writer

`camera-fx-vcam-writer.exe` reads a 24-byte header (`CFXW`, version, width,
height, fps, format) followed by RGBA frames from stdin, converts them to NV12
and writes them into the `OBSVirtualCamVideo` shared-memory ring. The companion's
**Start direct camera** button starts this writer and feeds it the live camera
plus the Camera FX overlay, so the virtual camera works without OBS Studio.
Without a writer, the filter shows only `placeholder.png`.
