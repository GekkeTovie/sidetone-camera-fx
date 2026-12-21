# Third-party notices

## OBS Studio virtual camera module

The files under `obs-studio/` come from OBS Studio tag `33.0.3`
(https://github.com/obsproject/obs-studio):

- `COPYING` - GNU General Public License version 2 (GPL-2.0)
- `plugins/win-dshow/virtualcam-module/`
- `plugins/win-dshow/shared-memory-queue.{c,h}`
- `plugins/win-dshow/tiny-nv12-scale.{c,h}`
- `plugins/win-dshow/data/placeholder.png`
- `libobs/util/threading-windows.h`, `libobs/util/windows/{WinHandle,ComPtr}.hpp`
- `deps/libdshowcapture/src/` from libdshowcapture commit
  `8878638324393815512f802640b0d5ce940161f1`
  (https://github.com/obsproject/libdshowcapture), including its `COPYING`
  (GNU Lesser General Public License version 2.1, LGPL-2.1)

Changes to the OBS source:

- `plugins/win-dshow/virtualcam-module/virtualcam-guid.h` is generated from the
  included `virtualcam-guid.h.in`.
- `plugins/win-dshow/virtualcam-module/virtualcam-filter.hpp` and
  `virtualcam-filter.cpp`: default 1280x720 @ 30 fps format and always seed the
  pin formats on first construction, so a fresh install without a writer still
  exposes an output pin and shows `placeholder.png`.

The DLLs in `bin/` were built from this source with MSVC 14.44 and Windows SDK
10.0.26100.0.

This folder is a separate component (a DirectShow filter and its source) and is
distributed next to the SideTone Camera FX application, which is licensed under
GPL-3.0-only. The source and licence of each part are included in this package.

## SideTone Camera FX helpers

`writer/vcam-writer.cpp`, `setup/vcam-setup.cpp`, the wrapper `.cmd` files and
`../scripts/build-virtualcam.ps1` are part of SideTone Camera FX and licensed
under GPL-3.0-only (see the root `LICENSE`).
