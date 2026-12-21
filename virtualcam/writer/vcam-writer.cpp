/*
 * SideTone Camera FX virtual camera frame writer.
 *
 * This is our own helper, not part of OBS Studio. It writes RGBA frames from
 * stdin into the OBSVirtualCamVideo shared-memory ring that the bundled OBS
 * virtual camera filter reads. It links the unmodified OBS shared-memory-queue.c
 * and tiny-nv12-scale.c so the ring layout and scaling stay identical.
 *
 * stdin protocol (little-endian):
 *   24-byte header: "CFXW", uint32 version=1, uint32 width, uint32 height,
 *                   uint32 fps, uint32 format=0 (RGBA, 4 bytes per pixel)
 *   then width * height * 4 raw RGBA bytes per frame, tightly packed.
 *
 * stdout: one line "READY <w>x<h> <fps>" after the ring is created, and
 *         "STOPPING frames=<n>" on clean exit.
 * stderr: one "ERROR: ..." line on failure. Exit codes: 2 protocol, 3 writer
 *         already active, 1 other.
 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <io.h>
#include <fcntl.h>

extern "C" {
#include "shared-memory-queue.h"
}

#include <vector>

namespace {

const uint32_t kMagic = 0x57465843; // "CFXW" little-endian
const uint32_t kVersion = 1;

bool read_exact(FILE *f, void *dst, size_t bytes) {
    uint8_t *p = static_cast<uint8_t *>(dst);
    while (bytes > 0) {
        size_t got = fread(p, 1, bytes, f);
        if (got == 0) return false;
        p += got;
        bytes -= got;
    }
    return true;
}

inline uint8_t clamp_u8(int v) {
    if (v < 0) return 0;
    if (v > 255) return 255;
    return static_cast<uint8_t>(v);
}

// BT.601 limited-range RGBA -> NV12, tightly packed (width and height even).
void rgba_to_nv12(const uint8_t *rgba, uint8_t *y_plane, uint8_t *uv_plane, int width, int height) {
    for (int y = 0; y < height; ++y) {
        const uint8_t *row = rgba + static_cast<size_t>(y) * width * 4;
        uint8_t *yrow = y_plane + static_cast<size_t>(y) * width;
        for (int x = 0; x < width; ++x) {
            const uint8_t *px = row + static_cast<size_t>(x) * 4;
            int r = px[0], g = px[1], b = px[2];
            yrow[x] = clamp_u8(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
        }
    }
    const int cw = width / 2;
    for (int y = 0; y < height; y += 2) {
        const uint8_t *row0 = rgba + static_cast<size_t>(y) * width * 4;
        const uint8_t *row1 = rgba + static_cast<size_t>(y + 1) * width * 4;
        uint8_t *uvrow = uv_plane + static_cast<size_t>(y / 2) * cw * 2;
        for (int x = 0; x < width; x += 2) {
            int r = row0[x * 4] + row0[(x + 1) * 4] + row1[x * 4] + row1[(x + 1) * 4];
            int g = row0[x * 4 + 1] + row0[(x + 1) * 4 + 1] + row1[x * 4 + 1] + row1[(x + 1) * 4 + 1];
            int b = row0[x * 4 + 2] + row0[(x + 1) * 4 + 2] + row1[x * 4 + 2] + row1[(x + 1) * 4 + 2];
            r = (r + 2) >> 2;
            g = (g + 2) >> 2;
            b = (b + 2) >> 2;
            int u = ((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128;
            int v = ((112 * r - 94 * g - 18 * b + 128) >> 8) + 128;
            uvrow[x] = clamp_u8(u);
            uvrow[x + 1] = clamp_u8(v);
        }
    }
}

} // namespace

int main() {
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);

    uint32_t header[6] = {0};
    if (fread(header, sizeof(uint32_t), 6, stdin) != 6) {
        fprintf(stderr, "ERROR: missing 24-byte frame header on stdin\n");
        return 2;
    }
    if (header[0] != kMagic || header[1] != kVersion) {
        fprintf(stderr, "ERROR: unsupported frame header\n");
        return 2;
    }
    const int width = static_cast<int>(header[2]);
    const int height = static_cast<int>(header[3]);
    const int fps = static_cast<int>(header[4]);
    const uint32_t format = header[5];
    if (format != 0 || width < 16 || height < 16 || width > 3840 || height > 2160 ||
        (width & 1) != 0 || (height & 1) != 0 || fps < 1 || fps > 60) {
        fprintf(stderr, "ERROR: invalid frame geometry or format\n");
        return 2;
    }

    const uint64_t interval = 10000000ULL / static_cast<uint64_t>(fps);
    video_queue_t *vq = video_queue_create(static_cast<uint32_t>(width), static_cast<uint32_t>(height), interval);
    if (!vq) {
        fprintf(stderr, "ERROR: OBSVirtualCamVideo is already in use by another writer (for example OBS Studio or another Camera FX). Close it and retry.\n");
        return 3;
    }

    const size_t y_size = static_cast<size_t>(width) * static_cast<size_t>(height);
    const size_t uv_size = y_size / 2;
    const size_t frame_bytes = y_size * 4;
    std::vector<uint8_t> rgba(frame_bytes);
    std::vector<uint8_t> y_plane(y_size);
    std::vector<uint8_t> uv_plane(uv_size);
    uint8_t *planes[2] = {y_plane.data(), uv_plane.data()};
    uint32_t linesizes[2] = {static_cast<uint32_t>(width), static_cast<uint32_t>(width / 2)};

    printf("READY %dx%d %d\n", width, height, fps);
    fflush(stdout);

    uint64_t frames = 0;
    while (read_exact(stdin, rgba.data(), frame_bytes)) {
        rgba_to_nv12(rgba.data(), y_plane.data(), uv_plane.data(), width, height);
        LARGE_INTEGER counter;
        LARGE_INTEGER freq;
        QueryPerformanceCounter(&counter);
        QueryPerformanceFrequency(&freq);
        uint64_t ts = static_cast<uint64_t>((static_cast<double>(counter.QuadPart) * 10000000.0) / static_cast<double>(freq.QuadPart));
        video_queue_write(vq, planes, linesizes, ts);
        ++frames;
    }

    video_queue_close(vq);
    printf("STOPPING frames=%llu\n", static_cast<unsigned long long>(frames));
    fflush(stdout);
    return 0;
}
