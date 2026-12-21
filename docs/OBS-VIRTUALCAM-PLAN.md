# OBS Virtual Camera: how it works and whether to bundle it

Status: research note from 20 December 2026; **implemented in Camera FX 0.5.0**.
The chosen route, bundled contents, registration and real Windows evidence are in
[VIRTUALCAM.md](VIRTUALCAM.md). This file keeps the original research and
reasoning behind the choice.
Sources were fetched from `obsproject/obs-studio` (`master`, 2026-12-20) and the
OBS installer script from `obsproject/bouf` (`extra/nsis/mp-installer.nsi`,
2026-12-20). Release information is for OBS Studio 33.0.3.

## Why this note exists

- This PC has a Logitech StreamCam, but no OBS Studio install, no OBS Virtual
  Camera CLSID and no OBS process (`dev/obs-device-check.txt`).
- The official OBS Studio installer cannot install only the virtual camera: it
  has one mandatory `OBS Studio` section and no component selection
  (`dev/obs-installer-check.txt`). Installation was stopped before running it.
- The question for the next round: can Camera FX or its companion ship the
  virtual camera itself, write frames without OBS Studio, and what would that
  require legally and technically?

This is not legal advice. Get legal review before distributing OBS binaries.

## Which files make up the virtual camera

All paths below are under `plugins/win-dshow/` in `obsproject/obs-studio`
unless noted.

| File | Role |
| --- | --- |
| `virtualcam-module/virtualcam-module.cpp` | The COM/DirectShow DLL. Registers `CLSID_OBS_VirtualVideo` as "OBS Virtual Camera" and registers it in the DirectShow video input device category. The pin media type is NV12 (`AMSMediaTypesV`, `MEDIASUBTYPE_NV12`; lines 6-8). `DllRegisterServer` / `DllUnregisterServer` / `DllInstall` are at lines 204-240. |
| `virtualcam-module/virtualcam-filter.cpp` and `.hpp` | `VCamFilter`, the DirectShow output filter. Its worker thread opens the shared queue, reads NV12 frames, scales them to NV12, I420 or YUY2 for the consumer, and shows a placeholder when no frame is ready. |
| `virtualcam-module/placeholder.cpp` | Loads `placeholder.png` from beside the DLL with GDI+ and converts it to NV12. If no placeholder is loaded, `ShowDefaultFrame` fills the frame with byte 127 (gray). |
| `virtualcam-module/virtualcam-install.bat.in` and `virtualcam-uninstall.bat.in` | Admin check via `net session`; calls `regsvr32.exe /i /s` for the 32-bit and 64-bit DLLs; checks `HKLM\SOFTWARE\Classes\CLSID\{GUID}` and the `WOW6432Node` key. Uninstall uses `regsvr32 /u /s`. |
| `virtualcam-module/virtualcam-guid.h.in` and `CMakeLists.txt` | Generates the GUID header and builds `obs-virtualcam-module32.dll` / `obs-virtualcam-module64.dll` (plus ARM64 naming). Links `shared-memory-queue`, `tiny-nv12-scale`, `gdiplus` and DirectShow libraries. Installs the install/uninstall `.bat` files next to the DLL. |
| `virtualcam.c` | The OBS output `virtualcam_output` (`OBS_OUTPUT_VIDEO`). On start it reads the OBS output width/height and computes `interval = fps_den * 10000000 / fps_num` (100 ns units), writes `obs-virtualcam.txt` through OBS's config-path helper, calls `video_queue_create(width, height, interval)`, asks OBS to convert output to NV12, and calls `video_queue_write(...)` for every raw video frame (lines 35-63 and 109). On stop it closes the queue. |
| `shared-memory-queue.c` and `.h` | The named shared-memory ring used between OBS (writer) and the filter (reader). The protocol is below. |
| `dshow-plugin.cpp` | OBS module load. Calls `vcam_installed(false)` and registers `virtualcam_info` only when the virtual camera CLSID exists in the registry (lines 19-51). |
| `win-dshow.cpp` | DirectShow capture source/encoder. It is not the virtual camera output and has no virtual camera references. |

The CLSID value is not hard-coded in `virtualcam-module.cpp`. It comes from the
CMake cache variable `VIRTUALCAM_GUID` (`virtualcam-module/CMakeLists.txt:10-34`,
`virtualcam-guid.h.in`). The Windows x64 preset in `CMakePresets.json` sets it
to `A3FCE0F5-3493-419F-958A-ABA1250EC20B`, so the registered class is
`{A3FCE0F5-3493-419F-958A-ABA1250EC20B}`. `virtualcam-module.cpp` registers the
COM server with the name `OBS Virtual Camera`, threading model `Both`, and adds
the filter to `CLSID_VideoInputDeviceCategory` (lines 104-193).

## Shared-memory protocol

Verified from `plugins/win-dshow/shared-memory-queue.h` and
`shared-memory-queue.c`:

- **Name:** `OBSVirtualCamVideo` (`#define VIDEO_NAME L"OBSVirtualCamVideo"`,
  `shared-memory-queue.c:5`). There is no `Global\` prefix, so the mapping is in
  the current Windows session. The writer uses `CreateFileMappingW(..., PAGE_READWRITE,
  ..., VIDEO_NAME)` (`:85`); readers use `OpenFileMappingW` and map it read-only
  (`:115-120`).
- **One writer:** `video_queue_create` first tries `OpenFileMappingW` on the same
  name and returns `NULL` if it already exists (`:78-83`). OBS Studio and a
  companion therefore cannot both be the writer at the same time.
- **Header** (`struct queue_header`, `:11-25`): `write_idx`, `read_idx`, `state`
  (all `uint32_t`), `offsets[3]`, `type`, `cx`, `cy`, `uint64_t interval`,
  `reserved[8]`. The header is aligned to 32 bytes (`ALIGN_SIZE`). States are
  `SHARED_QUEUE_STATE_INVALID`, `STARTING`, `READY`, `STOPPING` (`:67-70`;
  `.h` enum). A new queue starts as `STARTING`; a successful write sets `READY`;
  closing the writer sets `STOPPING` (`:140-142`).
- **Frame slots:** three slots. Each slot starts with a 32-byte frame header
  (`FRAME_HEADER_SIZE 32`, `:39`). The first 8 bytes of that header hold the
  frame timestamp (`uint64_t`); the image data starts 32 bytes after the slot
  offset (`:98-101`). Each frame is `cx * cy * 3 / 2` bytes (`:45`), i.e. one
  NV12 frame. Slot offsets and the total size are aligned to 32 bytes.
- **Write sequence** (`video_queue_write`, `:159-173`): increment `write_idx`,
  choose slot `inc % 3`, write the timestamp, copy the Y plane of
  `linesize[0] * cy` bytes and then the interleaved UV plane of `size / 2` bytes
  (`memcpy` at `:168-169`), then set `read_idx = inc` and `state = READY`. There
  is no lock; the writer overwrites older ring slots, so the reader can see a
  frame slot change while it reads. A writer should use tightly packed NV12
  (`linesize[0] == cx`) because the slot size is derived from `cx * cy * 3 / 2`.
- **Read sequence** (`video_queue_read`, `:194-218`): take `read_idx`; if the
  state is `STOPPING`, return false; if the same index is seen 10 times in a
  row, return false (the filter then closes the queue and falls back to the
  placeholder); otherwise read the slot timestamp and scale its NV12 data to
  the consumer's format. In `virtualcam-filter.cpp`, when the state becomes
  `READY` the filter reads `cx`, `cy` and `interval` from the queue header
  (`:220-227`); when the state is not `READY`, it draws the placeholder
  (`:298-303`).
- **Format conversion:** the queue carries NV12. The filter uses
  `tiny-nv12-scale` to output NV12, I420 or YUY2 depending on what the consuming
  app negotiated (`:87-90`, `:262-286`). Live output-format changes are only
  applied when the filter runs inside `obs64.exe`/`obs32.exe` (`in_obs`,
  `virtualcam-filter.cpp:32-43`, `:246-253`). Outside OBS the filter keeps the
  format negotiated by the consuming app and scales the queue frame to it.
- **Resolution hint:** OBS writes the chosen `WxHxinterval` string to
  `obs-virtualcam.txt` via its config path (`virtualcam.c:48-50`). When the
  filter is constructed without an open queue it reads
  `%APPDATA%\obs-virtualcam.txt` (`virtualcam-filter.cpp:61-79`). When the queue
  is present, the header values win.

## Can the companion write the frames without OBS Studio?

Yes, technically. The filter has no direct link to the OBS process. It only
opens the named mapping `OBSVirtualCamVideo` and displays its frames once the
state is `READY`. A standalone helper could be the single writer and the
DirectShow filter would show those frames in any DirectShow camera consumer.

What it would take:

1. Build the virtual camera DLLs from `obsproject/obs-studio` (source is public;
   no decompiling is needed) or reuse the official DLLs. Both 32-bit and 64-bit
   DLLs are needed for 32-bit and 64-bit consumer apps.
2. Register the DLLs once with Administrator rights, or ship an installer that
   does this like the official one.
3. Add a native helper or addon to the companion that can create the named file
   mapping with the exact header and three-slot layout above. Electron/Node has
   no built-in API for this, so it would be a small native executable or addon.
4. Have the helper write NV12 frames at a steady interval, set the state to
   `READY` after each frame, and set `STOPPING` on exit. It must be the only
   writer, so OBS's virtual camera output cannot run at the same time.
5. Handle resolution/fps, frame drops and the 10-duplicate-frame fallback.
   While the writer is not ready, consumers see the `placeholder.png` image or
   gray, not a Camera FX frame.

Limits and risks:

- This only replaces the virtual camera output stage. Camera FX today depends on
  OBS for the scene, the camera image, the Browser Source overlay, OBS WebSocket,
  scene setup and screenshots. A companion that writes the virtual camera itself
  would also have to capture the physical camera, composite the effect, and
  keep timing, or Camera FX still needs OBS Studio for its current feature set.
- Consumer support depends on DirectShow. Apps that only support Media
  Foundation cameras may not show or use a DirectShow-only virtual camera, so
  each target app (for example Discord or a camera test tool) needs a real test.
- The virtual camera is in the user's session. It is not a machine-wide service.
- If the writer stops without setting `STOPPING`, the filter falls back to the
  placeholder after repeated reads.

## Registration rights

- The official installer requests Administrator rights
  (`mp-installer.nsi:51`), and `virtualcam-install.bat.in` rejects a session
  without admin rights (`net session`). Uninstall does the same.
- `regsvr32` writes the COM CLSID under `HKLM\SOFTWARE\Classes\CLSID\{GUID}`
  (plus `WOW6432Node` for 32-bit) and registers the filter in the DirectShow
  video input category through `IFilterMapper2`. That is a machine-level
  registration, so it needs elevation.
- The official installer registers both the 32-bit and 64-bit DLLs
  (`mp-installer.nsi:363-366`). A per-user `HKCU` registration is not the
  official route and directshow enumeration may not use it reliably; plan for an
  admin installer.

## GPL-2.0 obligations if we ship the filter

OBS Studio is GPL-2.0 (the official installer includes
`data/obs-studio/license/gplv2.txt`), and the virtual camera sources above are
part of obs-studio. If we distribute those DLLs, unmodified or modified, with
our companion:

- We must provide the complete corresponding source for the GPL-covered work
  (including any changes we make), the GPL-2.0 license text and copyright
  notices, and we must not add restrictions on the GPL rights.
- Shipping the OBS DLLs inside our product installer can be seen as combining
  them into one distributed work. Whether the companion stays a separate work is
  a fact question; keeping a clear process boundary (a separate helper process
  writing shared memory) helps but does not guarantee it, especially if one
  installer bundles both. The safe path is to make the bundled parts and their
  source available under GPL-2.0-compatible terms, and to have counsel review
  the product boundary before release.
- We cannot ship the DLLs as closed-source code or strip their notices. This
  note is not legal advice.

## Options, pros and cons

| Option | Pros | Cons |
| --- | --- | --- |
| **A. Require full OBS Studio** (official installer) | First-party path; installer registers the virtual camera; updates come from OBS; all Camera FX pieces (scene, Browser Source, WebSocket, screenshots) work. | User must install full OBS Studio with admin rights; not a camera-only install. This is the current blocker for the real test. |
| **B. Bundle OBS virtual camera DLLs and a companion writer** | Virtual camera output works without OBS Studio; no OBS dependency for the camera stage. | GPL-2.0 source/notice/combined-work work and legal review; admin registration installer; native helper; 32/64-bit builds; single-writer conflict with OBS; DirectShow-only app coverage; still does not supply OBS scenes/overlay/WebSocket, so Camera FX would need a second renderer path. |
| **C. Build a new virtual camera filter ourselves** | Full control of license and behavior. | DirectShow COM filter, kernel-adjacent camera compatibility, signing, installer and maintenance; same admin and consumer-app testing work; no clear gain over A or B now. |

## Recommendation for the next round

1. **Do not bundle the OBS virtual camera yet.** Nothing in this round changes
   the Camera FX requirement for OBS Studio. The real OBS test stays blocked
   until full OBS Studio may be installed on this PC and the OBS scene,
   Browser Source and WebSocket are set up.
2. Keep option A as the default for Camera FX. It is the only option that makes
   the existing camera + overlay + effect pipeline testable end to end.
3. Revisit option B only if a camera-only product (Camera FX output without OBS
   Studio) becomes an explicit requirement. If so, start with a small
   proof-of-concept helper that writes NV12 frames to `OBSVirtualCamVideo`
   against an already registered OBS filter (technical validation only), then get
   legal review and write the GPL source/notice packaging plan before shipping
   any DLLs. That work is not part of this round.
