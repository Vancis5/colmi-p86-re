#!/usr/bin/env python3
"""Pure-stdlib 368x448 preview renderer for Colmi P86 (0x74) watch face .bin files.

Usage: python3 render_preview.py <face.bin> [out.png]
Renders bg + the 4 time digits at 10:09 (plus optional live preview).
"""
import struct
import sys
import zlib
from pathlib import Path


def decode_rgba(b: bytes, off: int, w: int, h: int) -> list[list[tuple[int, int, int, int]]]:
    rows = []
    for y in range(h):
        rel, packed = struct.unpack_from("<HH", b, off + y * 4)
        p, end = off + rel, off + rel + (packed >> 5)
        row = []
        while p < end and len(row) < w:
            c = b[p]
            p += 1
            if c & 0x80:
                cnt = c & 0x7F
                a, v = b[p], (b[p + 1] << 8) | b[p + 2]
                p += 3
                px = ((v >> 11) * 255 // 31, ((v >> 5) & 63) * 255 // 63, (v & 31) * 255 // 31, a)
                row.extend([px] * cnt)
            else:
                for _ in range(c):
                    a, v = b[p], (b[p + 1] << 8) | b[p + 2]
                    p += 3
                    row.append(((v >> 11) * 255 // 31, ((v >> 5) & 63) * 255 // 63, (v & 31) * 255 // 31, a))
        rows.append(row[:w])
    return rows


def blend(canvas, sprite, ox: int, oy: int) -> None:
    ch, cw = len(canvas), len(canvas[0])
    for y, row in enumerate(sprite):
        ty = oy + y
        if 0 <= ty < ch:
            for x, (sr, sg, sb, sa) in enumerate(row):
                tx = ox + x
                if 0 <= tx < cw and sa:
                    dr, dg, db, da = canvas[ty][tx]
                    inv = 255 - sa
                    canvas[ty][tx] = (
                        (sr * sa + dr * inv) // 255,
                        (sg * sa + dg * inv) // 255,
                        (sb * sa + db * inv) // 255,
                        255,
                    )


def write_png(canvas, path: Path) -> None:
    h, w = len(canvas), len(canvas[0])
    raw = bytearray()
    for row in canvas:
        raw.append(0)
        for r, g, b, a in row:
            raw.extend((r, g, b, a))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw))) + chunk(b"IEND", b""))


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("Usage: python3 render_preview.py <face.bin> [out.png]")
    src = Path(sys.argv[1])
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else src.with_suffix(".preview.png")
    b = src.read_bytes()

    bg_off, bg_w, bg_h = struct.unpack_from("<IHH", b, 0x16E)
    canvas = decode_rgba(b, bg_off, bg_w, bg_h)

    # Draw telemetry/date elements so any shared-group collision is immediately visible
    for name, g, x, y, sample_digits in (
        ("date_m", 0, 45, 40, (1, 2)),
        ("date_d", 0, 89, 40, (2, 8)),
        ("batt",   0, 213, 40, (1, 0, 0)),
        ("stat_1", 1, 304, 136, (5, 4)),
        ("stat_2", 1, 305, 233, (7, 2)),
        ("stat_3", 1, 304, 334, (1, 2, 6)),
        ("stat_4", 2, 154, 386, (0, 6, 4)),
    ):
        cx = x
        for d in sample_digits:
            d_off, d_w, d_h = struct.unpack_from("<IHH", b, 0x13 + 0x53 * g + 8 * d)
            blend(canvas, decode_rgba(b, d_off, d_w, d_h), cx, y)
            cx += d_w

    # Draw main HH:MM clock (10:09)
    groups = b[0x2C4:0x2CA]  # [?, ?, h1_g, h2_g, m1_g, m2_g]
    xy = struct.unpack_from("<8H", b, 0x2CA)
    sample = (1, 0, 0, 9)  # 10:09
    for idx, digit in enumerate(sample):
        g = groups[2 + idx]
        d_off, d_w, d_h = struct.unpack_from("<IHH", b, 0x13 + 0x53 * g + 8 * digit)
        blend(canvas, decode_rgba(b, d_off, d_w, d_h), xy[idx * 2], xy[idx * 2 + 1])

    write_png(canvas, out)
    print(f"Rendered {out} ({bg_w}x{bg_h}) using groups={list(groups[2:6])}")


if __name__ == "__main__":
    main()
