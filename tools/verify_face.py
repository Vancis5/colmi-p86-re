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

SUPPORTED_VERSIONS = frozenset({0x0002, 0x0023})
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
        rel, packed = struct.unpack_from("<HH", b, off + y * 4)
        rlen = packed >> 5
        if packed & 0x1F:  # zero in the official faces we measured
            raise ValueError(f"{label}: row {y} has unknown low bits set (0x{packed & 0x1F:x})")
        if y == 0 and rel != expected_start:
            raise ValueError(f"{label}: row 0 rel=0x{rel:x} != h*4 (0x{expected_start:x})")
        if rel < prev_end:
            raise ValueError(f"{label}: row {y} backwards/overlap (rel=0x{rel:x} < 0x{prev_end:x})")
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

    # 2. Dynamic element table parsing (no hardcoded offsets)
    tbl = b[elem_off : elem_off + elem_len]
    if ver == 0x0023:
        if len(tbl) < 18 or tbl[-16:-14] != b"\x01\x23":
            raise ValueError(f"invalid v0x0023 element table footer: {tbl[-16:].hex('-')}")
        n_groups = (elem_len - 18) // 83
        if n_groups * 83 + 18 != elem_len:
            raise ValueError(f"v0x0023 elem_len={elem_len} does not match {n_groups}*83+18")
    else:  # 0x0002
        n_groups = (elem_len - 18) // 83
        if n_groups <= 0 or n_groups * 83 + 18 != elem_len:
            raise ValueError(f"v0x0002 elem_len={elem_len} does not match N*83+18")
        # Observed official 0x0002 footer ends with screen dims (368x448 LE) + 01 02
        if tbl[-6:] != b"\x70\x01\xc0\x01\x01\x02":
            raise ValueError(f"invalid v0x0002 element table footer: {tbl[-16:].hex('-')}")

    groups: list[list[tuple[int, int, int]]] = []
    assets: dict[int, tuple[int, int, str]] = {}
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

    # 2b. v0x0002 keeps its background descriptor at the end of the element table
    if ver == 0x0002:
        aoff, aw, ah = struct.unpack_from("<IHH", tbl, len(tbl) - 10)
        if (aw, ah) != (368, 448) or not (elem_off + elem_len <= aoff < prev_off):
            raise ValueError(f"bad background descriptor: {aw}x{ah} at 0x{aoff:x}")
        if aoff in assets:
            raise ValueError(f"background and {assets[aoff][2]} share offset 0x{aoff:x}")
        assets[aoff] = (aw, ah, "bg")

    # 3. Decode every single digit sprite row-by-row & verify monotonicity
    decoded: dict[int, list] = {}
    ranges = []
    for aoff in sorted(assets):
        aw, ah, label = assets[aoff]
        rows, aend = _decode_rle_rgba(b, aoff, aw, ah, label)
        decoded[aoff] = rows
        ranges.append((aoff, aend, label))

    for i in range(1, len(ranges)):
        if ranges[i][0] < ranges[i - 1][1]:
            raise ValueError(f"asset overlap: {ranges[i-1][2]} ends 0x{ranges[i-1][1]:x} > {ranges[i][2]} starts 0x{ranges[i][0]:x}")
    if ranges[-1][1] > prev_off:
        raise ValueError(f"last sprite {ranges[-1][2]} bleeds into preview (0x{ranges[-1][1]:x} > 0x{prev_off:x})")

    # 4. Decode preview image row-by-row & verify EOF
    _prev_rows, prev_end = _decode_rle_rgba(b, prev_off, prev_w, prev_h, "preview")
    trail = len(b) - prev_end
    if not (0 <= trail < 4):
        raise ValueError(f"preview ends at 0x{prev_end:x} != EOF 0x{len(b):x} ({trail} trailing bytes)")

    # 4b. For 0x0023, always decode background image too (not just when --sim-png is set)
    bg_rows = None
    if ver == 0x0023:
        # Only the 4-group layout of store_face_0.bin is mapped; refuse to guess others
        if n_groups != 4:
            raise ValueError(f"unmapped v0x0023 layout ({n_groups} groups, only 4 is supported)")
        bg_off, bg_w, bg_h = struct.unpack_from("<IHH", b, 0x16E)
        bg_rows, _ = _decode_rle_rgba(b, bg_off, bg_w, bg_h, "bg")

    # 4c. Clock layout: group numbers must exist and every digit must fit on screen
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
        canvas = [[(0, 0, 0, 255) for _ in range(368)] for _ in range(448)]
        if ver == 0x0023 and bg_rows is not None:
            canvas = bg_rows
            tgroups = b[0x2C4:0x2CA]
            txy = struct.unpack_from("<8H", b, 0x2CA)
            for idx, digit in enumerate((1, 2, 3, 4)):
                g_idx = tgroups[2 + idx]
                d_off = groups[g_idx][digit][0]
                _blend(canvas, decoded[d_off], txy[idx * 2], txy[idx * 2 + 1])
        else:
            for idx, (g_idx, digit) in enumerate(((0, 1), (0, 2), (min(1, n_groups - 1), 3), (min(1, n_groups - 1), 4))):
                d_off, dw, dh = groups[g_idx][digit]
                _blend(canvas, decoded[d_off], 74 + (idx % 2) * (dw + 14), 58 + (idx // 2) * (dh + 44))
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
