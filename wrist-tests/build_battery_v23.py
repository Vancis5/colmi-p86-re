#!/usr/bin/env python3
"""Build a custom original ver=0x0023 battery test face under wrist-tests/out/.

Follows exact official P86 0x0023 container, trailer, and alignment rules:
  - Container header: 00 00 01 23 <u32 = prev_off - bg_off> 01 00 01 00
  - layout_pad: lp_len = 2 + ((-w_end) % 4) zero bytes (2..5 B: 00 00 terminator + align)
  - V23_TRAILER (04 00 80 00 01 00 00 00) right before bg_off (bg_off % 4 == 0)
  - Inter-sprite padding: 0..3 B of 0xFF for 4-byte alignment
  - Second V23_TRAILER right before prev_off (matching u32 == prev_off - bg_off)
  - Preview EOF pad: 0..3 B of 0xFF

100% original procedural pixel art. Zero copied assets. No changes to web/src or verifiers.
"""
from __future__ import annotations

import hashlib
import json
import struct
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT_DIR = HERE / "out"
sys.path.insert(0, str(ROOT / "tools"))
from p86_compiler import V23_TRAILER, composite_rgba, encode_rle_raw, resize_rgba_rows, rgba_to_raw, write_png  # noqa: E402

W, H = 368, 448
PW, PH = 200, 243

# Original 5x7 pixel font for crisp geometric digits & weekday labels
FONT_5X7 = {
    "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
    "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
    "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
    "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
    "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
    "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
    "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "D": ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "F": ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
    "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
    "I": ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
    "M": ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
    "N": ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
    "O": ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "W": ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
    "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
    "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
    "V": ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
    "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
    "%": ["11001", "11010", "00100", "00100", "01011", "10011", "00000"],
    "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
    ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
    " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
}


def make_canvas(w: int, h: int, color=(0, 0, 0, 0)):
    return [[color for _ in range(w)] for _ in range(h)]


def fill_rect(canvas, x0: int, y0: int, w: int, h: int, color):
    ch, cw = len(canvas), len(canvas[0])
    for y in range(max(0, y0), min(ch, y0 + h)):
        row = canvas[y]
        for x in range(max(0, x0), min(cw, x0 + w)):
            row[x] = color


def draw_rounded_rect_border(canvas, x0: int, y0: int, w: int, h: int, r: int, t: int, color):
    for y in range(y0, y0 + h):
        for x in range(x0, x0 + w):
            # distance to inner rounded box
            dx = max(x0 + r - x, 0, x - (x0 + w - 1 - r))
            dy = max(y0 + r - y, 0, y - (y0 + h - 1 - r))
            if r > 0 and (dx > 0 and dy > 0):
                d2 = dx * dx + dy * dy
                if d2 <= r * r and d2 >= (r - t) * (r - t):
                    canvas[y][x] = color
            else:
                if x < x0 + t or x >= x0 + w - t or y < y0 + t or y >= y0 + h - t:
                    canvas[y][x] = color


def render_text_sprite(text: str, scale: int, color, pad: int = 2, gap: int = 1):
    glyph_w = 5 * scale
    glyph_h = 7 * scale
    step = (5 + gap) * scale
    w = len(text) * step - gap * scale + pad * 2
    h = glyph_h + pad * 2
    c = make_canvas(w, h, (0, 0, 0, 0))
    for i, ch in enumerate(text):
        rows = FONT_5X7.get(ch, FONT_5X7[" "])
        ox = pad + i * step
        for ry, bits in enumerate(rows):
            for rx, bit in enumerate(bits):
                if bit == "1":
                    fill_rect(c, ox + rx * scale, pad + ry * scale, scale, scale, color)
    return c


def render_7seg_digit(digit: str, w: int, h: int, t: int, color):
    """Crisp original beveled 7-segment digit."""
    c = make_canvas(w, h, (0, 0, 0, 0))
    segs = {
        "0": "ABCDEF",
        "1": "BC",
        "2": "ABGED",
        "3": "ABGCD",
        "4": "FGBC",
        "5": "AFGCD",
        "6": "AFGECD",
        "7": "ABC",
        "8": "ABCDEFG",
        "9": "AFGBCD",
    }[digit]
    g = 3
    mid = h // 2
    if "A" in segs:
        fill_rect(c, g, 2, w - 2 * g, t, color)
    if "D" in segs:
        fill_rect(c, g, h - t - 2, w - 2 * g, t, color)
    if "G" in segs:
        fill_rect(c, g, mid - t // 2, w - 2 * g, t, color)
    if "F" in segs:
        fill_rect(c, 2, g, t, mid - g - 1, color)
    if "B" in segs:
        fill_rect(c, w - t - 2, g, t, mid - g - 1, color)
    if "E" in segs:
        fill_rect(c, 2, mid + 2, t, h - mid - g - 2, color)
    if "C" in segs:
        fill_rect(c, w - t - 2, mid + 2, t, h - mid - g - 2, color)
    return c


def render_battery_frame(level: int) -> list:
    """Original 96x44 battery capsule icon for level 0..10 (11 frames)."""
    w, h = 96, 44
    c = make_canvas(w, h, (0, 0, 0, 0))
    body_w = 84
    border = (210, 224, 240, 255)
    dark_bg = (22, 30, 42, 255)
    # Fill interior
    fill_rect(c, 4, 4, body_w - 8, h - 8, dark_bg)
    # Outer capsule border + terminal nub
    draw_rounded_rect_border(c, 0, 0, body_w, h, 8, 4, border)
    fill_rect(c, body_w + 2, 13, 8, 18, border)

    # Color tier by level
    if level <= 2:
        col = (244, 63, 94, 255)   # coral red
    elif level <= 4:
        col = (245, 158, 11, 255)  # amber
    else:
        col = (16, 185, 129, 255)  # emerald

    # 10 crisp inner bars (level=0 -> 0 bars, level=10 -> 10 bars)
    inner_x = 8
    inner_y = 8
    bar_w = 5
    bar_gap = 2
    bar_h = h - 16
    for i in range(level):
        fill_rect(c, inner_x + i * (bar_w + bar_gap), inner_y, bar_w, bar_h, col)
    return c


def render_background():
    """Original obsidian + subtle teal/emerald tech dial background (368x448)."""
    bg = make_canvas(W, H, (10, 14, 20, 255))
    # Subtle horizontal scanline texture
    for y in range(0, H, 4):
        for x in range(W):
            bg[y][x] = (14, 20, 28, 255)
    # Outer subtle frame
    draw_rounded_rect_border(bg, 14, 14, W - 28, H - 28, 52, 2, (30, 46, 66, 255))
    # Top battery card panel
    fill_rect(bg, 38, 48, W - 76, 112, (16, 24, 34, 255))
    draw_rounded_rect_border(bg, 38, 48, W - 76, 112, 18, 2, (34, 78, 84, 255))
    # Static "BATTERY" label + "%" glyph next to 0x15 counter
    lbl = render_text_sprite("BATTERY", 2, (100, 145, 160, 255), pad=0, gap=1)
    composite_rgba(bg, lbl, 64, 62)
    pct = render_text_sprite("%", 4, (16, 185, 129, 255), pad=0, gap=1)
    composite_rgba(bg, pct, 286, 98)
    # Subtle divider above weekday
    fill_rect(bg, 68, 354, W - 136, 2, (30, 50, 62, 255))
    # Static colon between HH and MM
    col_spr = render_text_sprite(":", 8, (16, 185, 129, 255), pad=0, gap=0)
    composite_rgba(bg, col_spr, 164, 224)
    # Tiny "V23" tag at bottom so watch test is unmistakable
    tag = render_text_sprite("V23", 2, (64, 96, 112, 255), pad=0, gap=1)
    composite_rgba(bg, tag, (W - len(tag[0])) // 2, 412)
    return bg


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    sprites: list[dict] = []  # {"w","h","rows"}

    def add_sprite(rgba_rows) -> int:
        sid = len(sprites)
        sprites.append({"w": len(rgba_rows[0]), "h": len(rgba_rows), "rows": rgba_to_raw(rgba_rows), "rgba": rgba_rows})
        return sid

    # 0. Background (368x448)
    bg_rgba = render_background()
    bg_sid = add_sprite(bg_rgba)

    # 1. Group 0: Clock digits (60x104, 7-seg crisp emerald/ice-white)
    g0_sids = [add_sprite(render_7seg_digit(str(d), 60, 104, 12, (236, 244, 252, 255))) for d in range(10)]

    # 2. Group 1: Battery % counter digits (20x32, emerald-white)
    g1_sids = [add_sprite(render_text_sprite(str(d), 4, (236, 253, 245, 255), pad=1, gap=1)) for d in range(10)]

    # 3. Weekday 0x04: SUN..SAT (exact hardware-verified order!)
    wk_names = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]
    wk_sids = [add_sprite(render_text_sprite(name, 3, (148, 220, 210, 255), pad=2, gap=1)) for name in wk_names]

    # 4. Battery icon 0x12 (unk=6, 11 frames: empty -> full)
    batt_sids = [add_sprite(render_battery_frame(lvl)) for lvl in range(11)]

    # 5. Separator/no-data dash 0x23 (12x24 original minus glyph)
    sep_rgba = render_text_sprite("-", 2, (148, 163, 184, 255), pad=1, gap=0)
    sep_sid = add_sprite(sep_rgba)

    # Build composited 368x448 preview (showing 10:23, TUE, 80% battery)
    canvas = [row[:] for row in bg_rgba]
    clock_xy = [36, 200, 102, 200, 206, 200, 272, 200]
    for i, d in enumerate([1, 0, 2, 3]):
        composite_rgba(canvas, sprites[g0_sids[d]]["rgba"], clock_xy[i * 2], clock_xy[i * 2 + 1])
    wk_x = (W - sprites[wk_sids[0]]["w"]) // 2
    wk_y = 368
    composite_rgba(canvas, sprites[wk_sids[2]]["rgba"], wk_x, wk_y)  # TUE
    batt_x, batt_y = 64, 92
    composite_rgba(canvas, sprites[batt_sids[8]]["rgba"], batt_x, batt_y)  # 80%
    pct_x, pct_y = 254, 97  # center-aligned (align=2)
    # Show "80" centered around pct_x in preview
    s8 = sprites[g1_sids[8]]["rgba"]
    s0 = sprites[g1_sids[0]]["rgba"]
    tw = len(s8[0]) + len(s0[0])
    composite_rgba(canvas, s8, pct_x - tw // 2, pct_y)
    composite_rgba(canvas, s0, pct_x - tw // 2 + len(s8[0]), pct_y)

    prev_rgba = resize_rgba_rows(canvas, PW, PH)
    prev_raw = rgba_to_raw(prev_rgba)

    # Encode all sprites & preview with MoYoung 21-bit RLE
    enc_sprites = [encode_rle_raw(s["rows"]) for s in sprites]
    enc_prev = encode_rle_raw(prev_raw)

    # Compute exact widget stream & offsets with official 0x0023 rules:
    # lp_len = 2 + ((-w_end) % 4) zero bytes + V23_TRAILER before bg_off
    # and 2nd V23_TRAILER before prev_off, u32 = prev_off - bg_off
    def build_meta(spr_offs: list[int], bg_off: int, prev_off: int) -> tuple[bytes, int]:
        out = bytearray(16)
        # Groups: 0 and 1
        for gid, ds in ((0, g0_sids), (1, g1_sids)):
            out.extend(bytes((0x01, 0x01, gid)))
            for sid in ds:
                s = sprites[sid]
                out.extend(struct.pack("<IHH", spr_offs[sid], s["w"], s["h"]))
        elem_len = len(out) - 16
        # Container header (12 B including 00 00)
        u32 = prev_off - bg_off
        out.extend(b"\x00\x00\x01\x23" + struct.pack("<I", u32) + b"\x01\x00\x01\x00")
        # Background 01 00
        out.extend(b"\x01\x00" + struct.pack("<HHIHH", 0, 0, spr_offs[bg_sid], W, H))
        # 0x02 Clock (32 B payload)
        out.extend(b"\x01\x02" + bytes([0, 0, 0, 0]) + struct.pack("<8H", *clock_xy) + bytes(12))
        # 0x04 Weekday (61 B payload)
        out.extend(b"\x01\x04" + struct.pack("<BHH", 1, wk_x, wk_y))
        for sid in wk_sids:
            out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
        # 0x12 Battery icon (unk=6, count=11)
        out.extend(b"\x01\x12" + struct.pack("<BBHH", 6, len(batt_sids), batt_x, batt_y))
        for sid in batt_sids:
            out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
        # 0x15 Battery % counter (gid=1, align=2 center)
        out.extend(b"\x01\x15" + struct.pack("<BBHH", 1, 2, pct_x, pct_y))
        # 0x23 Separator/no-data glyph
        out.extend(b"\x01\x23" + struct.pack("<IHH", spr_offs[sep_sid], sprites[sep_sid]["w"], sprites[sep_sid]["h"]))

        # Official layout_pad: 2 + ((-w_end) % 4) zero bytes + 8 B V23_TRAILER
        w_end = len(out)
        lp_len = 2 + ((2 - w_end) % 4)
        out.extend(bytes(lp_len) + V23_TRAILER)
        assert len(out) % 4 == 0, f"bg_off not 4-byte aligned: {len(out)}"
        return bytes(out), elem_len

    # Pass 1: measure bg_off
    dummy_meta, elem_len = build_meta([0] * len(sprites), 0, 0)
    bg_off = len(dummy_meta)
    assert bg_off % 4 == 0

    # Place sprites sequentially, 4-byte aligned with 0xFF pad
    spr_offs: list[int] = []
    data_blob = bytearray()
    cur = bg_off
    for i, enc in enumerate(enc_sprites):
        spr_offs.append(cur)
        data_blob.extend(enc)
        cur += len(enc)
        pad = (-cur) % 4
        data_blob.extend(b"\xff" * pad)
        cur += pad

    # 2nd V23_TRAILER right before prev_off (matches official u32 == prev_off - bg_off faces!)
    data_blob.extend(V23_TRAILER)
    cur += len(V23_TRAILER)
    prev_off = cur
    assert prev_off - bg_off == len(data_blob)

    meta, _ = build_meta(spr_offs, bg_off, prev_off)
    assert len(meta) == bg_off

    eof_pad_len = (-len(enc_prev)) % 4
    header = struct.pack("<HHIHHHH", 0x0023, 0xFFFF, prev_off, PW, PH, 0x10, elem_len)
    final_bin = header + meta[16:] + bytes(data_blob) + enc_prev + (b"\xff" * eof_pad_len)

    bin_path = OUT_DIR / "battery_v23.bin"
    prev_path = OUT_DIR / "battery_v23.preview.png"
    meta_path = OUT_DIR / "battery_v23.json"

    bin_path.write_bytes(final_bin)
    write_png(prev_rgba, prev_path)
    sha = hashlib.sha256(final_bin).hexdigest()
    info = {
        "ver": "0x0023",
        "size": len(final_bin),
        "sha256": sha,
        "bg_off": bg_off,
        "prev_off": prev_off,
        "u32": prev_off - bg_off,
        "elem_len": elem_len,
        "groups": 2,
        "sprites": len(sprites),
        "widgets": ["0x02", "0x04", "0x12(unk=6,11)", "0x15(align=2)", "0x23"],
    }
    meta_path.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    print(f"BUILT battery_v23.bin: {len(final_bin)} B | ver=0x0023 | bg_off=0x{bg_off:x} | prev_off=0x{prev_off:x} | sprites={len(sprites)} | sha256={sha}")
    print(f"PREVIEW: {prev_path}")


if __name__ == "__main__":
    main()
