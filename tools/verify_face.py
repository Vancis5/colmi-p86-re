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

SUPPORTED_VERSIONS = frozenset({0x0002, 0x0004, 0x0007, 0x0009, 0x001A, 0x0023})
MAX_SLOT7_BYTES = 400_000  # conservative ceiling (largest captured store face: 335,868 B)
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
    if elem_off != 0x10:
        raise ValueError(f"elem_off=0x{elem_off:x} != 0x10")
    if prev_w != 200 or prev_h != 243:
        raise ValueError(f"unexpected preview dims {prev_w}x{prev_h} (expected 200x243)")
    if not (elem_off + elem_len < prev_off < len(b)):
        raise ValueError(f"bad offsets: elem_end=0x{elem_off+elem_len:x}, prev_off=0x{prev_off:x}, EOF=0x{len(b):x}")

    # 2. Dynamic element table & widget stream parsing (no hardcoded offsets)
    tbl = b[elem_off : elem_off + elem_len]
    groups: list[list[tuple[int, int, int]]] = []
    assets: dict[int, tuple[int, int, str]] = {}
    widgets: list[tuple] = []

    if ver == 0x0023:
        if len(tbl) < 18 or tbl[-16:-14] != b"\x01\x23":
            raise ValueError(f"invalid v0x0023 element table footer: {tbl[-16:].hex('-')}")
        n_groups = (elem_len - 18) // 83
        if n_groups * 83 + 18 != elem_len:
            raise ValueError(f"v0x0023 elem_len={elem_len} does not match {n_groups}*83+18")
        pos = 0
        for g in range(n_groups):
            t, fl, gid = tbl[pos], tbl[pos + 1], tbl[pos + 2]
            if t != 0x01 or fl != 0x01:
                raise ValueError(f"group {g} bad header [{t:02x},{fl:02x},{gid:02x}]")
            pos += 3
            entries = []
            for d in range(10):
                aoff, aw, ah = struct.unpack_from("<IHH", tbl, pos)
                if not (elem_off + elem_len <= aoff < prev_off):
                    raise ValueError(f"g{g}[{d}] offset 0x{aoff:x} outside [0x{elem_off+elem_len:x}..0x{prev_off:x})")
                if aoff in assets and assets[aoff][:2] != (aw, ah):
                    raise ValueError(f"g{g}[{d}] conflicting dims at 0x{aoff:x}")
                assets.setdefault(aoff, (aw, ah, f"g{g}[{d}]"))
                entries.append((aoff, aw, ah))
                pos += 8
            groups.append(entries)

        if n_groups != 4:
            raise ValueError(f"unmapped v0x0023 layout ({n_groups} groups, only 4 is supported)")
        data_start = 0x2F0
        layout_descs = (
            [(0x16E, "bg"), (0x17C, "icon_17c"), (0x184, "icon_184"), (0x24D, "icon_24d"), (0x2BA, "icon_2ba")]
            + [(0x1AB + 8 * i, f"weekday[{i}]") for i in range(7)]
            + [(0x1F3 + 8 * i, f"battery[{i}]") for i in range(11)]
        )
        for doff, label in layout_descs:
            aoff, aw, ah = struct.unpack_from("<IHH", b, doff)
            if not (data_start <= aoff < prev_off):
                raise ValueError(f"{label} offset 0x{aoff:x} outside [0x{data_start:x}..0x{prev_off:x})")
            if aoff in assets and assets[aoff][:2] != (aw, ah):
                raise ValueError(f"{label} conflicting dims at 0x{aoff:x}")
            assets.setdefault(aoff, (aw, ah, label))
    else:
        # Widget-stream format (0x0002 / 0x0004 / 0x0007 / 0x0009 / 0x001A)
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
                if not (elem_off + elem_len <= aoff < prev_off):
                    raise ValueError(f"g{g}[{d}] offset 0x{aoff:x} outside [0x{elem_off+elem_len:x}..0x{prev_off:x})")
                if aoff in assets and assets[aoff][:2] != (aw, ah):
                    raise ValueError(f"g{g}[{d}] conflicting dims at 0x{aoff:x}")
                assets.setdefault(aoff, (aw, ah, f"g{g}[{d}]"))
                entries.append((aoff, aw, ah))
                pos += 8
            groups.append(entries)
        n_groups = len(groups)
        if n_groups == 0:
            raise ValueError("no digit groups found in element table")
        if b[pos : pos + 4] != b"\x00\x00\x01\x00":
            raise ValueError(f"expected 00-00-01-00 bg marker at 0x{pos:x}, got {b[pos:pos+4].hex('-')}")
        bg_x, bg_y, bg_off, bg_w, bg_h = struct.unpack_from("<HHIHH", b, pos + 4)
        pos += 16  # 2 (00-00) + 14 (01-00 + xy + off/w/h)
        if (bg_x, bg_y, bg_w, bg_h) != (0, 0, 368, 448) or not (elem_off + elem_len <= bg_off < prev_off):
            raise ValueError(f"bad background descriptor: ({bg_x},{bg_y}) {bg_w}x{bg_h} at 0x{bg_off:x}")
        if bg_off % 4 != 0:
            raise ValueError(f"background offset 0x{bg_off:x} is not 4-byte aligned")
        if bg_off in assets:
            raise ValueError(f"background and {assets[bg_off][2]} share offset 0x{bg_off:x}")
        assets[bg_off] = (bg_w, bg_h, "bg")
        data_start = bg_off

        seen_types: set[int] = set()
        while pos < bg_off:
            if all(x == 0 for x in b[pos:bg_off]):
                if bg_off - pos > 4:
                    raise ValueError(f"excessive zero padding ({bg_off - pos} B) before bg at 0x{pos:x}")
                break
            if b[pos] != 0x01:
                raise ValueError(f"expected widget marker 0x01 at 0x{pos:x}, got 0x{b[pos]:02x}")
            wtype = b[pos + 1]
            seen_types.add(wtype)
            pos += 2
            if wtype == 0x02:  # 4-digit clock (32 B payload)
                if pos + 32 > bg_off:
                    raise ValueError(f"truncated clock_02 widget at 0x{pos:x}")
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
            elif wtype == 0x04:  # 7-day weekday sprites (61 B payload)
                if pos + 61 > bg_off:
                    raise ValueError(f"truncated weekday_04 widget at 0x{pos:x}")
                _fl, wx, wy = struct.unpack_from("<BHH", b, pos)
                days = []
                for i in range(7):
                    aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 5 + i * 8)
                    if not (data_start <= aoff < prev_off):
                        raise ValueError(f"weekday[{i}] offset 0x{aoff:x} outside [0x{data_start:x}..0x{prev_off:x})")
                    if wx + aw > 368 or wy + ah > 448:
                        raise ValueError(f"weekday[{i}] at ({wx},{wy}) size {aw}x{ah} leaves 368x448 screen")
                    if aoff in assets and assets[aoff][:2] != (aw, ah):
                        raise ValueError(f"weekday[{i}] conflicting dims at 0x{aoff:x}")
                    assets.setdefault(aoff, (aw, ah, f"weekday[{i}]"))
                    days.append((aoff, aw, ah))
                widgets.append(("weekday_04", wx, wy, days))
                pos += 61
            elif wtype == 0x07:  # numeric counter (24 B payload)
                if pos + 24 > bg_off:
                    raise ValueError(f"truncated counter_07 widget at 0x{pos:x}")
                gid, _fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
                if gid >= n_groups or cx >= 368 or cy >= 448:
                    raise ValueError(f"counter_07 invalid gid={gid} or pos=({cx},{cy})")
                if b[pos + 6 : pos + 24] != bytes(18):
                    raise ValueError(f"counter_07 unexpected trailing bytes: {b[pos+6:pos+24].hex('-')}")
                widgets.append(("counter_07", gid, cx, cy))
                pos += 24
            elif wtype == 0x09:  # numeric counter (15 B payload)
                if pos + 15 > bg_off:
                    raise ValueError(f"truncated counter_09 widget at 0x{pos:x}")
                gid, _fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
                if gid >= n_groups or cx >= 368 or cy >= 448:
                    raise ValueError(f"counter_09 invalid gid={gid} or pos=({cx},{cy})")
                if b[pos + 6 : pos + 15] != bytes(9):
                    raise ValueError(f"counter_09 unexpected trailing bytes: {b[pos+6:pos+15].hex('-')}")
                widgets.append(("counter_09", gid, cx, cy))
                pos += 15
            elif wtype == 0x1A:  # frame animation (6 + count*8 B payload)
                if pos + 6 > bg_off:
                    raise ValueError(f"truncated anim_1a widget at 0x{pos:x}")
                _unk, cnt, ax, ay = struct.unpack_from("<BBHH", b, pos)
                if cnt == 0 or pos + 6 + cnt * 8 > bg_off:
                    raise ValueError(f"invalid anim_1a count={cnt} at 0x{pos:x}")
                frames = []
                for i in range(cnt):
                    aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 6 + i * 8)
                    if not (data_start <= aoff < prev_off):
                        raise ValueError(f"anim[{i}] offset 0x{aoff:x} outside [0x{data_start:x}..0x{prev_off:x})")
                    if ax + aw > 368 or ay + ah > 448:
                        raise ValueError(f"anim[{i}] at ({ax},{ay}) size {aw}x{ah} leaves 368x448 screen")
                    if aoff in assets and assets[aoff][:2] != (aw, ah):
                        raise ValueError(f"anim[{i}] conflicting dims at 0x{aoff:x}")
                    assets.setdefault(aoff, (aw, ah, f"anim[{i}]"))
                    frames.append((aoff, aw, ah))
                widgets.append(("anim_1a", ax, ay, frames))
                pos += 6 + cnt * 8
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
    pre_prev_gap = prev_off - ranges[-1][1]
    if pre_prev_gap < 0:
        raise ValueError(f"last sprite {ranges[-1][2]} bleeds into preview (0x{ranges[-1][1]:x} > 0x{prev_off:x})")
    if pre_prev_gap >= 4 or (pre_prev_gap > 0 and not all(x in (0x00, 0xFF) for x in b[ranges[-1][1] : prev_off])):
        raise ValueError(f"unclaimed/junk bytes before preview (0x{ranges[-1][1]:x}..0x{prev_off:x})")

    # 4. Decode preview image row-by-row & verify EOF alignment padding
    _prev_rows, prev_end = _decode_rle_rgba(b, prev_off, prev_w, prev_h, "preview")
    trail = len(b) - prev_end
    if not (0 <= trail < 4) or not all(x in (0x00, 0xFF) for x in b[prev_end:]):
        raise ValueError(f"preview ends at 0x{prev_end:x} != EOF 0x{len(b):x} (trail={b[prev_end:].hex('-')})")

    # 4b. Clock layout checks for 0x0023 (stream widgets were already checked during parse)
    if ver == 0x0023:
        idx = b[0x2C4:0x2CA]
        if any(g >= n_groups for g in idx):
            raise ValueError(f"layout uses a missing digit group: {list(idx)}")
        xy = struct.unpack_from("<8H", b, 0x2CA)
        for i in range(4):
            x, y = xy[i * 2], xy[i * 2 + 1]
            for _off, w, h in groups[idx[2 + i]]:
                if x + w > 368 or y + h > 448:
                    raise ValueError(f"clock digit {i} at ({x},{y}) size {w}x{h} leaves the 368x448 screen")

    # 5. Composite mock 12:34 frame if requested
    if sim_png is not None:
        if ver == 0x0023:
            bg_off_sim = struct.unpack_from("<I", b, 0x16E)[0]
            canvas = [list(row) for row in decoded[bg_off_sim]]
            tgroups = b[0x2C4:0x2CA]
            txy = struct.unpack_from("<8H", b, 0x2CA)
            for i, digit in enumerate((1, 2, 3, 4)):
                d_off = groups[tgroups[2 + i]][digit][0]
                _blend(canvas, decoded[d_off], txy[i * 2], txy[i * 2 + 1])
        else:
            canvas = [list(row) for row in decoded[data_start]]
            for w in widgets:
                if w[0] == "anim_1a":
                    _blend(canvas, decoded[w[3][0][0]], w[1], w[2])
                elif w[0] == "weekday_04":
                    _blend(canvas, decoded[w[3][2][0]], w[1], w[2])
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
