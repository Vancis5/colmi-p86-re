#!/usr/bin/env python3
"""Strict standalone read-back gatekeeper & fake P86 watch renderer.

Implements:
  1. Dynamic header & version validation (0x0002 / 0x0023 only, size ceiling).
  2. Strict bounds, monotonicity, and zero-gap offset assertions.
  3. Standalone simulate_watch(bin_bytes) row-by-row RGBA decoder + 12:34 compositor.
  4. SHA-256 verification token printed on PASS for hard-locking the uploader.

Never imports builder code. Never touches Bluetooth.
Usage: python3 verify_face.py <face.bin> [--sim-png out.png]
"""
import argparse
import hashlib
import struct
import sys
import zlib
from pathlib import Path

SUPPORTED_VERSIONS = frozenset({0x0002, 0x0004, 0x0007, 0x0009, 0x000A, 0x000D, 0x0012, 0x001A, 0x0023})
MAX_SLOT7_BYTES = 1_572_864  # exact watchFaceMaxSize (1.5 MB) reported by P86 over BLE
CHUNK_SIZE = 10240


def crc16_moyoung(data: bytes) -> int:
    crc = 0xFEEA
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if (crc & 0x8000) else (crc << 1) & 0xFFFF
    return crc


def _decode_rle_rgba(b: bytes, off: int, w: int, h: int, label: str) -> tuple[list[list[tuple[int, int, int, int]]], int]:
    """Decode one ARGB8565 RLE image from byte offset `off`. Raises ValueError on any defect."""
    if not (0 < w <= 448 and 0 < h <= 448):
        raise ValueError(f"{label}: invalid dims {w}x{h}")
    if off < 0 or off + h * 4 > len(b):
        raise ValueError(f"{label}: row table out of bounds (off=0x{off:x}, h={h})")

    expected_start = h * 4
    prev_end = expected_start
    rows = []
    for y in range(h):
        rel_lo, packed = struct.unpack_from("<HH", b, off + y * 4)
        rel = rel_lo | ((packed & 0x1F) << 16)  # 21-bit relative offset
        rlen = packed >> 5                       # 11-bit compressed row length
        if rlen == 0:
            raise ValueError(f"{label}: row {y} zero packed length 0x{packed:x}")
        if y == 0 and rel != expected_start:
            raise ValueError(f"{label}: row 0 rel=0x{rel:x} != h*4 (0x{expected_start:x})")
        if rel != prev_end:
            raise ValueError(f"{label}: row {y} non-contiguous (rel=0x{rel:x} != expected 0x{prev_end:x})")
        if off + rel + rlen > len(b):
            raise ValueError(f"{label}: row {y} exceeds EOF (0x{off+rel+rlen:x} > 0x{len(b):x})")

        p, end = off + rel, off + rel + rlen
        row = []
        while p < end:
            c = b[p]
            p += 1
            cnt = c & 0x7F
            if cnt == 0:
                raise ValueError(f"{label}: row {y} zero-length RLE run")
            if c & 0x80:
                if p + 3 > end:
                    raise ValueError(f"{label}: row {y} truncated RLE repeat")
                a, v = b[p], (b[p + 1] << 8) | b[p + 2]
                p += 3
                px = ((v >> 11) * 255 // 31, ((v >> 5) & 63) * 255 // 63, (v & 31) * 255 // 31, a)
                row.extend([px] * cnt)
            else:
                if p + 3 * cnt > end:
                    raise ValueError(f"{label}: row {y} truncated RLE literal ({cnt} px)")
                for _ in range(cnt):
                    a, v = b[p], (b[p + 1] << 8) | b[p + 2]
                    p += 3
                    row.append(((v >> 11) * 255 // 31, ((v >> 5) & 63) * 255 // 63, (v & 31) * 255 // 31, a))
        if p != end:
            raise ValueError(f"{label}: row {y} consumed {p-(off+rel)} B != {rlen} B")
        if len(row) != w:
            raise ValueError(f"{label}: row {y} decoded {len(row)} px != width {w}")
        rows.append(row)
        prev_end = rel + rlen
    return rows, off + prev_end


def _write_png(canvas, path: Path) -> None:
    h, w = len(canvas), len(canvas[0])
    raw = bytearray()
    for row in canvas:
        raw.append(0)
        for px in row:
            raw.extend(px)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw))) + chunk(b"IEND", b""))


def _blend(canvas, sprite, ox: int, oy: int) -> None:
    ch, cw = len(canvas), len(canvas[0])
    for y, row in enumerate(sprite):
        ty = oy + y
        if 0 <= ty < ch:
            for x, (sr, sg, sb, sa) in enumerate(row):
                tx = ox + x
                if 0 <= tx < cw and sa:
                    dr, dg, db, _ = canvas[ty][tx]
                    inv = 255 - sa
                    canvas[ty][tx] = ((sr * sa + dr * inv) // 255, (sg * sa + dg * inv) // 255, (sb * sa + db * inv) // 255, 255)


def simulate_watch(b: bytes, sim_png: Path | None = None) -> dict:
    """Standalone fake P86 renderer. Reads raw bytes from 0 with zero builder assumptions."""
    # 1. Header & magic validation
    if len(b) < 32:
        raise ValueError(f"file too small ({len(b)} B)")
    if len(b) > MAX_SLOT7_BYTES:
        raise ValueError(f"file too large ({len(b)} B > {MAX_SLOT7_BYTES} B)")

    ver, _res, prev_off, prev_w, prev_h, elem_off, elem_len = struct.unpack_from("<HHIHHHH", b, 0)
    if ver not in SUPPORTED_VERSIONS:
        raise ValueError(f"unsupported watch face version 0x{ver:04x} (allowed: {sorted(hex(v) for v in SUPPORTED_VERSIONS)})")
    if elem_off not in (0x00, 0x10):
        raise ValueError(f"elem_off=0x{elem_off:x} not in (0x00, 0x10)")
    if elem_off == 0x00 and elem_len != 0x10:
        raise ValueError(f"pure-analog elem_off=0x00 expects elem_len=0x10, got 0x{elem_len:x}")
    if prev_w != 200 or prev_h != 243:
        raise ValueError(f"unexpected preview dims {prev_w}x{prev_h} (expected 200x243)")
    if not (elem_off + elem_len < prev_off < len(b)):
        raise ValueError(f"bad offsets: elem_end=0x{elem_off+elem_len:x}, prev_off=0x{prev_off:x}, EOF=0x{len(b):x}")

    # 2. Unified element table & widget stream parser (no hardcoded offsets)
    groups: list[list[tuple[int, int, int]]] = []
    assets: dict[int, tuple[int, int, str]] = {}
    widgets: list[tuple] = []

    def _reg_asset(aoff: int, aw: int, ah: int, label: str, min_off: int) -> None:
        if not (min_off <= aoff < prev_off):
            raise ValueError(f"{label} offset 0x{aoff:x} outside [0x{min_off:x}..0x{prev_off:x})")
        if aoff in assets and assets[aoff][:2] != (aw, ah):
            raise ValueError(f"{label} conflicting dims at 0x{aoff:x}")
        assets.setdefault(aoff, (aw, ah, label))

    seen_types: set[int] = set()
    v23_u32: int | None = None
    if elem_off == 0x00:
        # Pure analog face (0 digit groups): widget stream starts at 0x10
        pos = 0x10
        n_groups = 0
        if ver == 0x0023:
            if b[pos : pos + 2] != b"\x01\x23" or b[pos + 6 : pos + 12] != b"\x01\x00\x01\x00\x01\x00":
                raise ValueError(f"invalid pure-analog v0x0023 container header at 0x{pos:x}: {b[pos:pos+12].hex('-')}")
            v23_u32 = struct.unpack_from("<I", b, pos + 2)[0]
            seen_types.add(0x23)
            pos += 10  # skip 01-23 <u32> 01-00 01-00; now at 01-00 bg marker
    else:
        pos = elem_off
        if b[pos : pos + 2] != b"\x01\x01":
            if ver == 0x001A and b[pos : pos + 4] == b"\x00\x02\x00\x00":
                pos += 4
            else:
                raise ValueError(f"unexpected element table prefix at 0x{pos:x}: {b[pos:pos+4].hex('-')}")
        while b[pos : pos + 2] == b"\x01\x01":
            g = len(groups)
            pos += 3
            entries = []
            for d in range(10):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos)
                _reg_asset(aoff, aw, ah, f"g{g}[{d}]", elem_off + elem_len)
                entries.append((aoff, aw, ah))
                pos += 8
            groups.append(entries)
        n_groups = len(groups)
        if n_groups == 0:
            raise ValueError("no digit groups found in element table")

        if ver == 0x0023:
            if b[pos : pos + 4] != b"\x00\x00\x01\x23" or b[pos + 8 : pos + 14] != b"\x01\x00\x01\x00\x01\x00":
                raise ValueError(f"invalid v0x0023 container header at 0x{pos:x}: {b[pos:pos+18].hex('-')}")
            v23_u32 = struct.unpack_from("<I", b, pos + 4)[0]
            seen_types.add(0x23)
            pos += 12  # skip 00-00 + 01-23 <u32> 01-00 01-00; now at 01-00 bg marker
        else:
            if b[pos : pos + 4] != b"\x00\x00\x01\x00":
                raise ValueError(f"expected 00-00-01-00 bg marker at 0x{pos:x}, got {b[pos:pos+4].hex('-')}")
            pos += 2  # skip 00-00; now at 01-00 bg marker

    if b[pos : pos + 2] != b"\x01\x00":
        raise ValueError(f"expected 01-00 bg marker at 0x{pos:x}, got {b[pos:pos+2].hex('-')}")
    bg_x, bg_y, bg_off, bg_w, bg_h = struct.unpack_from("<HHIHH", b, pos + 2)
    pos += 14
    if (bg_x, bg_y, bg_w, bg_h) != (0, 0, 368, 448) or not (elem_off + elem_len <= bg_off < prev_off):
        raise ValueError(f"bad background descriptor: ({bg_x},{bg_y}) {bg_w}x{bg_h} at 0x{bg_off:x}")
    if bg_off % 4 != 0:
        raise ValueError(f"background offset 0x{bg_off:x} is not 4-byte aligned")
    if bg_off in assets:
        raise ValueError(f"background and {assets[bg_off][2]} share offset 0x{bg_off:x}")
    assets[bg_off] = (bg_w, bg_h, "bg")
    data_start = bg_off

    V23_TRAILER = b"\x04\x00\x80\x00\x01\x00\x00\x00"
    if ver == 0x0023 and v23_u32 is not None:
        if v23_u32 not in (prev_off - bg_off, bg_off - 8):
            raise ValueError(f"v0x0023 container u32=0x{v23_u32:x} != prev_off-bg_off (0x{prev_off-bg_off:x}) or bg_off-8 (0x{bg_off-8:x})")
    while pos < bg_off:
        rem = b[pos:bg_off]
        if all(x == 0 for x in rem):
            if len(rem) > 8:
                raise ValueError(f"excessive zero padding ({len(rem)} B) before bg at 0x{pos:x}")
            break
        if ver == 0x0023 and rem.endswith(V23_TRAILER) and all(x == 0 for x in rem[: -len(V23_TRAILER)]):
            if len(rem) - len(V23_TRAILER) > 8:
                raise ValueError(f"excessive zero padding before v0x0023 trailer at 0x{pos:x}")
            break
        if b[pos] != 0x01:
            raise ValueError(f"expected widget marker 0x01 at 0x{pos:x}, got 0x{b[pos]:02x}")
        wtype = b[pos + 1]
        seen_types.add(wtype)
        pos += 2
        if wtype == 0x00:  # Static overlay image layer (12 B)
            if pos + 12 > bg_off:
                raise ValueError(f"truncated overlay_00 at 0x{pos:x}")
            ox, oy, aoff, aw, ah = struct.unpack_from("<HHIHH", b, pos)
            if ox + aw > 368 or oy + ah > 448:
                raise ValueError(f"overlay_00 at ({ox},{oy}) size {aw}x{ah} leaves 368x448 screen")
            _reg_asset(aoff, aw, ah, f"overlay_{pos:x}", data_start)
            widgets.append(("overlay_00", ox, oy, aoff))
            pos += 12
        elif wtype == 0x02:  # 4-digit clock (32 B)
            if pos + 32 > bg_off:
                raise ValueError(f"truncated clock_02 at 0x{pos:x}")
            idx = b[pos : pos + 4]
            if any(g >= n_groups for g in idx):
                raise ValueError(f"clock_02 uses missing digit group: {list(idx)}")
            xy = struct.unpack_from("<8H", b, pos + 4)
            if b[pos + 20 : pos + 32] != bytes(12):
                raise ValueError(f"clock_02 unexpected trailing bytes: {b[pos+20:pos+32].hex('-')}")
            for i in range(4):
                x, y = xy[i * 2], xy[i * 2 + 1]
                for _off, w, h in groups[idx[i]]:
                    if x + w > 368 or y + h > 448:
                        raise ValueError(f"clock_02 digit {i} at ({x},{y}) size {w}x{h} leaves 368x448 screen")
            widgets.append(("clock_02", idx, xy))
            pos += 32
        elif wtype == 0x04:  # 7-day weekday sprites (61 B)
            if pos + 61 > bg_off:
                raise ValueError(f"truncated weekday_04 at 0x{pos:x}")
            _fl, wx, wy = struct.unpack_from("<BHH", b, pos)
            days = []
            for i in range(7):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 5 + i * 8)
                if wx + aw > 368 or wy + ah > 448:
                    raise ValueError(f"weekday[{i}] at ({wx},{wy}) size {aw}x{ah} leaves 368x448 screen")
                _reg_asset(aoff, aw, ah, f"weekday[{i}]", data_start)
                days.append((aoff, aw, ah))
            widgets.append(("weekday_04", wx, wy, days))
            pos += 61
        elif wtype in (0x06, 0x07):  # HR / Steps counter (24 B; flag: 0=left, 1=right, 2=center)
            if pos + 24 > bg_off:
                raise ValueError(f"truncated counter_0x{wtype:02x} at 0x{pos:x}")
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            if gid >= n_groups or fl not in (0, 1, 2) or cx >= 368 or cy >= 448:
                raise ValueError(f"counter_0x{wtype:02x} invalid gid={gid}, align={fl}, pos=({cx},{cy})")
            if b[pos + 6 : pos + 24] != bytes(18):
                raise ValueError(f"counter_0x{wtype:02x} unexpected trailing bytes: {b[pos+6:pos+24].hex('-')}")
            widgets.append((f"counter_{wtype:02x}", gid, cx, cy))
            pos += 24
        elif wtype == 0x08:  # Distance counter + dot sprite (40 B; flag: 0=left, 1=right, 2=center)
            if pos + 40 > bg_off:
                raise ValueError(f"truncated counter_08 at 0x{pos:x}")
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            if gid >= n_groups or fl not in (0, 1, 2) or cx >= 368 or cy >= 448:
                raise ValueError(f"counter_08 invalid gid={gid}, align={fl}, pos=({cx},{cy})")
            if b[pos + 6 : pos + 30] != bytes(24) or b[pos + 38 : pos + 40] != b"\x00\x00":
                raise ValueError(f"counter_08 unexpected padding at 0x{pos:x}")
            aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 30)
            _reg_asset(aoff, aw, ah, "dist_dot", data_start)
            widgets.append(("counter_08", gid, cx, cy, (aoff, aw, ah)))
            pos += 40
        elif wtype == 0x09:  # Calories counter (15 B; flag: 0=left, 1=right, 2=center)
            if pos + 15 > bg_off:
                raise ValueError(f"truncated counter_09 at 0x{pos:x}")
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            if gid >= n_groups or fl not in (0, 1, 2) or cx >= 368 or cy >= 448:
                raise ValueError(f"counter_09 invalid gid={gid}, align={fl}, pos=({cx},{cy})")
            if b[pos + 6 : pos + 15] != bytes(9):
                raise ValueError(f"counter_09 unexpected trailing bytes: {b[pos+6:pos+15].hex('-')}")
            widgets.append(("counter_09", gid, cx, cy))
            pos += 15
        elif wtype == 0x0A:  # Analog clock hand (17 B: hand_id, x, y, off, w, h, pivot_xy or ffffffff)
            if pos + 17 > bg_off:
                raise ValueError(f"truncated hand_0a at 0x{pos:x}")
            hid, hx, hy, aoff, aw, ah, piv_x, piv_y = struct.unpack_from("<BHHIHHHH", b, pos)
            if hid not in (0, 1, 2):
                raise ValueError(f"hand_0a invalid hand_id={hid} at 0x{pos:x}")
            if (piv_x, piv_y) != (0xFFFF, 0xFFFF) and not (piv_x < 368 and piv_y < 448):
                raise ValueError(f"hand_0a[{hid}] invalid pivot=({piv_x},{piv_y}) at 0x{pos:x}")
            if hx + aw > 368 or hy + ah > 448:
                raise ValueError(f"hand_0a[{hid}] at ({hx},{hy}) size {aw}x{ah} leaves 368x448 screen")
            _reg_asset(aoff, aw, ah, f"hand[{hid}]", data_start)
            widgets.append(("hand_0a", hid, hx, hy, aoff))
            pos += 17
        elif wtype in (0x0D, 0x0F, 0x18):  # 2-digit Month / Day / Seconds (10 B)
            if pos + 10 > bg_off:
                raise ValueError(f"truncated pair_0x{wtype:02x} at 0x{pos:x}")
            g1, g2, x1, y1, x2, y2 = struct.unpack_from("<BBHHHH", b, pos)
            if g1 >= n_groups or g2 >= n_groups:
                raise ValueError(f"pair_0x{wtype:02x} invalid groups ({g1},{g2})")
            for g, x, y in ((g1, x1, y1), (g2, x2, y2)):
                for _off, w, h in groups[g]:
                    if x + w > 368 or y + h > 448:
                        raise ValueError(f"pair_0x{wtype:02x} digit at ({x},{y}) size {w}x{h} leaves 368x448 screen")
            widgets.append((f"pair_{wtype:02x}", (g1, g2), (x1, y1, x2, y2)))
            pos += 10
        elif wtype == 0x0E:  # 12-month name sprites (196 B: x, y, 12*(off,w,h), 12 alt/zero slots)
            if pos + 196 > bg_off:
                raise ValueError(f"truncated month_0e at 0x{pos:x}")
            mx, my = struct.unpack_from("<HH", b, pos)
            for i in range(24):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 4 + i * 8)
                if i < 12 or aoff != 0:
                    if mx + aw > 368 or my + ah > 448:
                        raise ValueError(f"month[{i}] at ({mx},{my}) size {aw}x{ah} leaves 368x448 screen")
                    _reg_asset(aoff, aw, ah, f"month[{i}]", data_start)
            widgets.append(("month_0e", mx, my))
            pos += 196
        elif wtype == 0x11:  # AM/PM 2-state sprites (25 B: flag, x1, y1, x2, y2, 2*(off,w,h))
            if pos + 25 > bg_off:
                raise ValueError(f"truncated ampm_11 at 0x{pos:x}")
            _fl, x1, y1, x2, y2 = struct.unpack_from("<BHHHH", b, pos)
            for i, (ax, ay) in enumerate(((x1, y1), (x2, y2))):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 9 + i * 8)
                if ax + aw > 368 or ay + ah > 448:
                    raise ValueError(f"ampm[{i}] at ({ax},{ay}) size {aw}x{ah} leaves 368x448 screen")
                _reg_asset(aoff, aw, ah, f"ampm[{i}]", data_start)
            widgets.append(("ampm_11", x1, y1))
            pos += 25
        elif wtype == 0x12:  # Battery icon levels (6 + count*8 B)
            if pos + 6 > bg_off:
                raise ValueError(f"truncated batt_12 at 0x{pos:x}")
            _unk, cnt, bx, by = struct.unpack_from("<BBHH", b, pos)
            if cnt == 0 or pos + 6 + cnt * 8 > bg_off:
                raise ValueError(f"invalid batt_12 count={cnt} at 0x{pos:x}")
            for i in range(cnt):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 6 + i * 8)
                if bx + aw > 368 or by + ah > 448:
                    raise ValueError(f"battery[{i}] at ({bx},{by}) size {aw}x{ah} leaves 368x448 screen")
                _reg_asset(aoff, aw, ah, f"battery[{i}]", data_start)
            widgets.append(("batt_12", bx, by, cnt))
            pos += 6 + cnt * 8
        elif wtype == 0x15:  # Battery % counter (6 B; flag: 0=left, 1=right, 2=center)
            if pos + 6 > bg_off:
                raise ValueError(f"truncated batt_15 at 0x{pos:x}")
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            if gid >= n_groups or fl not in (0, 1, 2) or cx >= 368 or cy >= 448:
                raise ValueError(f"batt_15 invalid gid={gid}, align={fl}, pos=({cx},{cy})")
            widgets.append(("batt_15", gid, cx, cy))
            pos += 6
        elif wtype == 0x1A:  # Frame animation (6 + count*8 B)
            if pos + 6 > bg_off:
                raise ValueError(f"truncated anim_1a at 0x{pos:x}")
            _unk, cnt, ax, ay = struct.unpack_from("<BBHH", b, pos)
            if cnt == 0 or pos + 6 + cnt * 8 > bg_off:
                raise ValueError(f"invalid anim_1a count={cnt} at 0x{pos:x}")
            frames = []
            for i in range(cnt):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 6 + i * 8)
                if ax + aw > 368 or ay + ah > 448:
                    raise ValueError(f"anim[{i}] at ({ax},{ay}) size {aw}x{ah} leaves 368x448 screen")
                _reg_asset(aoff, aw, ah, f"anim[{i}]", data_start)
                frames.append((aoff, aw, ah))
            widgets.append(("anim_1a", ax, ay, frames))
            pos += 6 + cnt * 8
        elif wtype == 0x1B:  # Weather icon (5 + count*8 B)
            if pos + 5 > bg_off:
                raise ValueError(f"truncated weather_1b at 0x{pos:x}")
            cnt, wx, wy = struct.unpack_from("<BHH", b, pos)
            if cnt == 0 or pos + 5 + cnt * 8 > bg_off:
                raise ValueError(f"invalid weather_1b count={cnt} at 0x{pos:x}")
            for i in range(cnt):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 5 + i * 8)
                if wx + aw > 368 or wy + ah > 448:
                    raise ValueError(f"weather[{i}] at ({wx},{wy}) size {aw}x{ah} leaves 368x448 screen")
                _reg_asset(aoff, aw, ah, f"weather[{i}]", data_start)
            widgets.append(("weather_1b", wx, wy, cnt))
            pos += 5 + cnt * 8
        elif wtype == 0x1C:  # Temp counter + 3 symbols -, °C, °F (30 B: gid, align, x, y, 3*(off,w,h))
            if pos + 30 > bg_off:
                raise ValueError(f"truncated temp_1c at 0x{pos:x}")
            gid, fl, tx, ty = struct.unpack_from("<BBHH", b, pos)
            if gid >= n_groups or fl not in (0, 1, 2) or tx >= 368 or ty >= 448:
                raise ValueError(f"temp_1c invalid gid={gid}, align={fl}, pos=({tx},{ty})")
            for i in range(3):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 6 + i * 8)
                _reg_asset(aoff, aw, ah, f"temp_sym[{i}]", data_start)
            widgets.append(("temp_1c", gid, tx, ty))
            pos += 30
        elif wtype == 0x1E:  # Interactive/region rect (10 B: x, y, w, h, flag)
            if pos + 10 > bg_off:
                raise ValueError(f"truncated region_1e at 0x{pos:x}")
            rx, ry, rw, rh, _fl = struct.unpack_from("<HHHHH", b, pos)
            if rx + rw > 368 or ry + rh > 448:
                raise ValueError(f"region_1e rect ({rx},{ry},{rw},{rh}) leaves 368x448 screen")
            widgets.append(("region_1e", rx, ry, rw, rh))
            pos += 10
        elif wtype == 0x1F:  # 2-state status/BT icon (20 B)
            if pos + 20 > bg_off:
                raise ValueError(f"truncated status_1f at 0x{pos:x}")
            sx, sy = struct.unpack_from("<HH", b, pos)
            for i in range(2):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 4 + i * 8)
                if sx + aw > 368 or sy + ah > 448:
                    raise ValueError(f"status_1f[{i}] at ({sx},{sy}) size {aw}x{ah} leaves 368x448 screen")
                _reg_asset(aoff, aw, ah, f"status_1f[{i}]", data_start)
            widgets.append(("status_1f", sx, sy))
            pos += 20
        elif wtype == 0x23:  # Separator/unit sprite (8 B)
            if pos + 8 > bg_off:
                raise ValueError(f"truncated sep_23 at 0x{pos:x}")
            aoff, aw, ah = struct.unpack_from("<IHH", b, pos)
            _reg_asset(aoff, aw, ah, "sep_23", data_start)
            widgets.append(("sep_23", aoff, aw, ah))
            pos += 8
        else:
            raise ValueError(f"unmapped widget type 0x{wtype:02x} at 0x{pos-2:x}")

    if not seen_types or max(seen_types) != ver:
        raise ValueError(f"header ver=0x{ver:04x} != max widget type {sorted(hex(x) for x in seen_types)}")

    # 3. Decode every single asset row-by-row & verify monotonicity + padding
    decoded: dict[int, list] = {}
    ranges = []
    for aoff in sorted(assets):
        if aoff < data_start:
            raise ValueError(f"{assets[aoff][2]} offset 0x{aoff:x} < data_start 0x{data_start:x}")
        aw, ah, label = assets[aoff]
        rows, aend = _decode_rle_rgba(b, aoff, aw, ah, label)
        decoded[aoff] = rows
        ranges.append((aoff, aend, label))

    if ranges[0][0] != data_start:
        raise ValueError(f"first asset {ranges[0][2]} starts at 0x{ranges[0][0]:x} != data_start 0x{data_start:x}")
    for i in range(1, len(ranges)):
        gap = ranges[i][0] - ranges[i - 1][1]
        if gap < 0:
            raise ValueError(f"asset overlap: {ranges[i-1][2]} ends 0x{ranges[i-1][1]:x} > {ranges[i][2]} starts 0x{ranges[i][0]:x}")
        if 0 < gap < 4 and not all(x in (0x00, 0xFF) for x in b[ranges[i - 1][1] : ranges[i][0]]):
            raise ValueError(f"junk padding before {ranges[i][2]} at 0x{ranges[i-1][1]:x}")
        if ver != 0x0023 and gap >= 4:
            raise ValueError(f"unclaimed {gap}-byte gap before {ranges[i][2]} at 0x{ranges[i-1][1]:x}")
    pre_prev = b[ranges[-1][1] : prev_off]
    if len(pre_prev) < 0 or prev_off < ranges[-1][1]:
        raise ValueError(f"last sprite {ranges[-1][2]} bleeds into preview (0x{ranges[-1][1]:x} > 0x{prev_off:x})")
    if ver == 0x0023 and pre_prev.endswith(V23_TRAILER):
        pre_prev = pre_prev[: -len(V23_TRAILER)]
    if len(pre_prev) >= 4 or (len(pre_prev) > 0 and not all(x in (0x00, 0xFF) for x in pre_prev)):
        raise ValueError(f"unclaimed/junk bytes before preview (0x{ranges[-1][1]:x}..0x{prev_off:x})")

    # 4. Decode preview image row-by-row & verify EOF alignment padding
    _prev_rows, prev_end = _decode_rle_rgba(b, prev_off, prev_w, prev_h, "preview")
    trail = len(b) - prev_end
    if not (0 <= trail < 4) or not all(x in (0x00, 0xFF) for x in b[prev_end:]):
        raise ValueError(f"preview ends at 0x{prev_end:x} != EOF 0x{len(b):x} (trail={b[prev_end:].hex('-')})")

    # 5. Composite mock 12:34 frame if requested
    if sim_png is not None:
        canvas = [list(row) for row in decoded[data_start]]
        for w in widgets:
            if w[0] == "anim_1a":
                _blend(canvas, decoded[w[3][0][0]], w[1], w[2])
            elif w[0] == "weekday_04":
                _blend(canvas, decoded[w[3][2][0]], w[1], w[2])
            elif w[0] == "hand_0a":
                _blend(canvas, decoded[w[4]], w[2], w[3])
            elif w[0] == "overlay_00":
                _blend(canvas, decoded[w[3]], w[1], w[2])
            elif w[0] == "clock_02":
                tgroups, txy = w[1], w[2]
                for i, digit in enumerate((1, 2, 3, 4)):
                    d_off = groups[tgroups[i]][digit][0]
                    _blend(canvas, decoded[d_off], txy[i * 2], txy[i * 2 + 1])
        _write_png(canvas, sim_png)

    return {
        "ver": ver,
        "size": len(b),
        "groups": n_groups,
        "unique_sprites": len(assets),
        "crc16": crc16_moyoung(b),
        "sha256": hashlib.sha256(b).hexdigest(),
        "chunks": (len(b) + CHUNK_SIZE - 1) // CHUNK_SIZE,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("faces", nargs="+", type=Path)
    ap.add_argument("--sim-png", type=Path, default=None)
    args = ap.parse_args()
    for p in args.faces:
        try:
            info = simulate_watch(p.read_bytes(), args.sim_png if len(args.faces) == 1 else None)
            print(
                f"PASS: {p.name} | ver=0x{info['ver']:04x} | {info['size']} B | "
                f"{info['groups']} groups, {info['unique_sprites']} unique sprites + preview exact"
            )
            print(f"      TOKEN sha256={info['sha256']} | CRC-16=0x{info['crc16']:04X} | chunks={info['chunks']}")
        except Exception as e:
            print(f"REJECTED: {p.name} -> {e}")
            sys.exit(1)


if __name__ == "__main__":
    main()
