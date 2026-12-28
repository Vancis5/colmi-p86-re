#!/usr/bin/env python3
"""P86 0x74 watch-face compiler & decompiler (stdlib-only, zero dependencies).

Decompiles any supported P86 binary (0x0002/04/07/09/0A/0D/1A/23) into a
structured spec + raw 3-byte ARGB8565 pixel grids, and compiles it back from
scratch with 21-bit RLE row offsets (min_rep=3).

Usage:
  python3 tools/p86_compiler.py --roundtrip faces/*.bin archive/tpl141_samples/*.bin
"""
from __future__ import annotations

import argparse
import hashlib
import shutil
import struct
import subprocess
import sys
import zlib
from pathlib import Path

V23_TRAILER = b"\x04\x00\x80\x00\x01\x00\x00\x00"


def decode_rle_raw(b: bytes, off: int, w: int, h: int) -> tuple[list[list[bytes]], int]:
    """Decode one ARGB8565 RLE image into raw 3-byte pixels (a, rgb565_hi, rgb565_lo)."""
    rows: list[list[bytes]] = []
    rel = h * 4
    rlen = 0
    for y in range(h):
        rel_lo, packed = struct.unpack_from("<HH", b, off + y * 4)
        rel = rel_lo | ((packed & 0x1F) << 16)
        rlen = packed >> 5
        p, end = off + rel, off + rel + rlen
        row: list[bytes] = []
        while p < end:
            c = b[p]
            p += 1
            cnt = c & 0x7F
            if c & 0x80:
                px = b[p : p + 3]
                p += 3
                row.extend([px] * cnt)
            else:
                for _ in range(cnt):
                    row.append(b[p : p + 3])
                    p += 3
        rows.append(row)
    return rows, off + rel + rlen


def encode_rle_raw(rows: list[list[bytes]]) -> bytes:
    """Encode raw 3-byte ARGB8565 pixel rows using MoYoung PackBits RLE (min_rep=3, 21-bit rel)."""
    h = len(rows)
    rel = h * 4
    tbl = bytearray()
    body = bytearray()
    for row in rows:
        out = bytearray()
        i, n = 0, len(row)
        while i < n:
            j = i + 1
            while j < n and j - i < 127 and row[j] == row[i]:
                j += 1
            if j - i >= 3:
                out.append(0x80 | (j - i))
                out.extend(row[i])
                i = j
            else:
                start = i
                i += 1
                while i < n and i - start < 127:
                    if i - start < 125 and i + 2 < n and row[i] == row[i + 1] == row[i + 2]:
                        break
                    i += 1
                out.append(i - start)
                for px in row[start:i]:
                    out.extend(px)
        rlen = len(out)
        tbl.extend(struct.pack("<HH", rel & 0xFFFF, (rlen << 5) | (rel >> 16)))
        body.extend(out)
        rel += rlen
    return bytes(tbl + body)


def rgba_to_raw(rgba_rows: list[list[tuple[int, int, int, int]]]) -> list[list[bytes]]:
    """Convert (r, g, b, a) 8-bit tuples to 3-byte ARGB8565 pixels."""
    out = []
    for row in rgba_rows:
        r_out = []
        for r, g, b, a in row:
            v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
            r_out.append(bytes((a, (v >> 8) & 0xFF, v & 0xFF)))
        out.append(r_out)
    return out


def raw_to_rgba(raw_rows: list[list[bytes]]) -> list[list[tuple[int, int, int, int]]]:
    """Convert 3-byte ARGB8565 pixels back to (r, g, b, a) 8-bit tuples."""
    out = []
    for row in raw_rows:
        r_out = []
        for px in row:
            a, v = px[0], (px[1] << 8) | px[2]
            r_out.append(((v >> 11) * 255 // 31, ((v >> 5) & 63) * 255 // 63, (v & 31) * 255 // 31, a))
        out.append(r_out)
    return out


def _bytes_to_rgba_rows(raw: bytes, w: int, h: int, opaque: bool = True) -> list[list[tuple[int, int, int, int]]]:
    if len(raw) != w * h * 4:
        raise RuntimeError(f"decoded RGBA size mismatch: got {len(raw)}, expected {w * h * 4}")
    rows = []
    stride = w * 4
    for y in range(h):
        base = y * stride
        if opaque:
            rows.append([(raw[base + x * 4], raw[base + x * 4 + 1], raw[base + x * 4 + 2], 255) for x in range(w)])
        else:
            rows.append([(raw[base + x * 4], raw[base + x * 4 + 1], raw[base + x * 4 + 2], raw[base + x * 4 + 3]) for x in range(w)])
    return rows


def load_image_cover_rgba(img_path: Path, w: int, h: int) -> list[list[tuple[int, int, int, int]]]:
    """Load any PNG/JPG image and center-crop to fill w x h (opaque RGBA)."""
    try:
        from PIL import Image, ImageOps
        with Image.open(img_path) as im:
            im = ImageOps.exif_transpose(im).convert("RGB")
            im = ImageOps.fit(im, (w, h), method=Image.LANCZOS, centering=(0.5, 0.5))
            return _bytes_to_rgba_rows(im.convert("RGBA").tobytes(), w, h, opaque=True)
    except ImportError:
        pass

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("Need either Pillow (PIL) or ffmpeg installed to decode PNG/JPG backgrounds")
    vf = f"scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h},format=rgba"
    proc = subprocess.run(
        [ffmpeg, "-v", "error", "-i", str(img_path), "-vf", vf, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
        capture_output=True,
        check=True,
    )
    return _bytes_to_rgba_rows(proc.stdout, w, h, opaque=True)


def resize_rgba_rows(rows: list[list[tuple[int, int, int, int]]], dst_w: int, dst_h: int) -> list[list[tuple[int, int, int, int]]]:
    """Resize an RGBA pixel grid to dst_w x dst_h with Lanczos (Pillow or ffmpeg)."""
    src_h, src_w = len(rows), len(rows[0])
    flat = bytes(c for row in rows for px in row for c in px)
    try:
        from PIL import Image
        im = Image.frombytes("RGBA", (src_w, src_h), flat).resize((dst_w, dst_h), Image.LANCZOS)
        return _bytes_to_rgba_rows(im.tobytes(), dst_w, dst_h, opaque=True)
    except ImportError:
        pass

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        # Pure-Python nearest/box fallback if neither PIL nor ffmpeg exists
        out = []
        for y in range(dst_h):
            sy = y * src_h // dst_h
            out.append([rows[sy][x * src_w // dst_w][:3] + (255,) for x in range(dst_w)])
        return out
    proc = subprocess.run(
        [
            ffmpeg, "-v", "error",
            "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{src_w}x{src_h}", "-i", "-",
            "-vf", f"scale={dst_w}:{dst_h}:flags=lanczos,format=rgba",
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "-",
        ],
        input=flat,
        capture_output=True,
        check=True,
    )
    return _bytes_to_rgba_rows(proc.stdout, dst_w, dst_h, opaque=True)


def composite_rgba(canvas: list[list[tuple[int, int, int, int]]], sprite: list[list[tuple[int, int, int, int]]], ox: int, oy: int) -> None:
    """Alpha-composite sprite onto canvas in-place, preserving transparent digit edges."""
    ch, cw = len(canvas), len(canvas[0])
    for y, row in enumerate(sprite):
        ty = oy + y
        if 0 <= ty < ch:
            dst_row = canvas[ty]
            for x, (sr, sg, sb, sa) in enumerate(row):
                tx = ox + x
                if 0 <= tx < cw and sa:
                    if sa == 255:
                        dst_row[tx] = (sr, sg, sb, 255)
                    else:
                        dr, dg, db, _ = dst_row[tx]
                        inv = 255 - sa
                        dst_row[tx] = (
                            (sr * sa + dr * inv) // 255,
                            (sg * sa + dg * inv) // 255,
                            (sb * sa + db * inv) // 255,
                            255,
                        )


def write_png(rows: list[list[tuple[int, int, int, int]]], path: Path) -> None:
    """Write RGBA rows to a PNG file (pure stdlib)."""
    h, w = len(rows), len(rows[0])
    raw = bytearray()
    for row in rows:
        raw.append(0)
        for r, g, b, a in row:
            raw.extend((r, g, b, a))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw))) + chunk(b"IEND", b""))


def set_background(spec: dict, bg_path: Path, sample_time: tuple[int, int, int, int] = (1, 0, 0, 9)) -> list[list[tuple[int, int, int, int]]]:
    """Replace the 0x00 background layer with a center-cropped 368x448 PNG/JPG and regenerate the 200x243 thumbnail.

    Keeps all digit/widget sprites (and their transparent alpha edges) intact.
    Returns the composited 368x448 RGBA preview frame.
    """
    bg_sid = spec["bg"]["sprite"]
    bg_w, bg_h = spec["sprites"][bg_sid]["w"], spec["sprites"][bg_sid]["h"]
    bg_rgba = load_image_cover_rgba(bg_path, bg_w, bg_h)
    spec["sprites"][bg_sid]["rows"] = rgba_to_raw(bg_rgba)

    # Clear cached per-sprite alignment gaps & EOF pad so compile_face recomputes clean 4-byte alignment
    for s in spec["sprites"]:
        s.pop("gap", None)
    spec["preview"].pop("eof_pad", None)

    # Render composited preview (background + active widgets with transparent edges)
    canvas = [row[:] for row in bg_rgba]
    gid_map = {gid: ds for gid, ds in spec["groups"]}
    for w in spec["widgets"]:
        wt = w["type"]
        if wt == 0x00:
            composite_rgba(canvas, raw_to_rgba(spec["sprites"][w["sprite"]]["rows"]), w["x"], w["y"])
        elif wt == 0x02:
            for idx, digit in enumerate(sample_time):
                gid = w["groups"][idx]
                if gid in gid_map:
                    sid = gid_map[gid][digit]
                    composite_rgba(canvas, raw_to_rgba(spec["sprites"][sid]["rows"]), w["xy"][idx * 2], w["xy"][idx * 2 + 1])

    prev_w, prev_h = spec["preview"]["w"], spec["preview"]["h"]
    thumb_rgba = resize_rgba_rows(canvas, prev_w, prev_h)
    spec["preview"]["rows"] = rgba_to_raw(thumb_rgba)
    return canvas


def decompile_face(b: bytes) -> dict:
    """Decompile a P86 0x74 watch face binary into a structured spec + raw pixel sprites."""
    ver, res, prev_off, prev_w, prev_h, elem_off, elem_len = struct.unpack_from("<HHIHHHH", b, 0)

    # Map original byte offset -> sprite_id (assigned in ascending offset order later)
    raw_refs: dict[int, tuple[int, int]] = {}  # orig_off -> (w, h)

    def ref(off: int, w: int, h: int) -> int:
        raw_refs.setdefault(off, (w, h))
        return off

    prefix = b""
    groups: list[tuple[int, list[int]]] = []  # [(gid, [orig_off x 10])]
    v23_u32: int | None = None

    if elem_off == 0x00:
        pos = 0x10
        if ver == 0x0023:
            v23_u32 = struct.unpack_from("<I", b, pos + 2)[0]
            pos += 10
    else:
        pos = elem_off
        if b[pos : pos + 2] != b"\x01\x01":
            prefix = b[pos : pos + 4]
            pos += 4
        while b[pos : pos + 2] == b"\x01\x01":
            gid = b[pos + 2]
            pos += 3
            digits = []
            for _ in range(10):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos)
                digits.append(ref(aoff, aw, ah))
                pos += 8
            groups.append((gid, digits))
        if ver == 0x0023:
            v23_u32 = struct.unpack_from("<I", b, pos + 4)[0]
            pos += 12
        else:
            pos += 2

    # Background (01 00)
    bg_x, bg_y, bg_off, bg_w, bg_h = struct.unpack_from("<HHIHH", b, pos + 2)
    ref(bg_off, bg_w, bg_h)
    pos += 14

    widgets: list[dict] = []
    layout_pad = b""
    has_v23_layout_trailer = False

    while pos < bg_off:
        rem = b[pos:bg_off]
        if all(x == 0 for x in rem):
            layout_pad = rem
            break
        if ver == 0x0023 and rem.endswith(V23_TRAILER) and all(x == 0 for x in rem[: -len(V23_TRAILER)]):
            layout_pad = rem[: -len(V23_TRAILER)]
            has_v23_layout_trailer = True
            break
        wtype = b[pos + 1]
        pos += 2
        if wtype == 0x00:
            ox, oy, aoff, aw, ah = struct.unpack_from("<HHIHH", b, pos)
            widgets.append({"type": 0x00, "x": ox, "y": oy, "sprite": ref(aoff, aw, ah)})
            pos += 12
        elif wtype == 0x02:
            gids = list(b[pos : pos + 4])
            xy = list(struct.unpack_from("<8H", b, pos + 4))
            widgets.append({"type": 0x02, "groups": gids, "xy": xy})
            pos += 32
        elif wtype == 0x04:
            fl, wx, wy = struct.unpack_from("<BHH", b, pos)
            days = [ref(*struct.unpack_from("<IHH", b, pos + 5 + i * 8)) for i in range(7)]
            widgets.append({"type": 0x04, "flag": fl, "x": wx, "y": wy, "sprites": days})
            pos += 61
        elif wtype in (0x06, 0x07):
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            widgets.append({"type": wtype, "gid": gid, "align": fl, "x": cx, "y": cy})
            pos += 24
        elif wtype == 0x08:
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 30)
            widgets.append({"type": 0x08, "gid": gid, "align": fl, "x": cx, "y": cy, "dot": ref(aoff, aw, ah)})
            pos += 40
        elif wtype == 0x09:
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            widgets.append({"type": 0x09, "gid": gid, "align": fl, "x": cx, "y": cy})
            pos += 15
        elif wtype == 0x0A:
            hid, hx, hy, aoff, aw, ah, px, py = struct.unpack_from("<BHHIHHHH", b, pos)
            widgets.append({"type": 0x0A, "hand_id": hid, "x": hx, "y": hy, "sprite": ref(aoff, aw, ah), "pivot": (px, py)})
            pos += 17
        elif wtype in (0x0D, 0x0F, 0x18):
            g1, g2, x1, y1, x2, y2 = struct.unpack_from("<BBHHHH", b, pos)
            widgets.append({"type": wtype, "groups": [g1, g2], "xy": [x1, y1, x2, y2]})
            pos += 10
        elif wtype == 0x0E:
            mx, my = struct.unpack_from("<HH", b, pos)
            slots = []
            for i in range(24):
                aoff, aw, ah = struct.unpack_from("<IHH", b, pos + 4 + i * 8)
                slots.append(ref(aoff, aw, ah) if (i < 12 or aoff != 0) else None)
            widgets.append({"type": 0x0E, "x": mx, "y": my, "sprites": slots})
            pos += 196
        elif wtype == 0x11:
            fl, x1, y1, x2, y2 = struct.unpack_from("<BHHHH", b, pos)
            sps = [ref(*struct.unpack_from("<IHH", b, pos + 9 + i * 8)) for i in range(2)]
            widgets.append({"type": 0x11, "flag": fl, "xy": [x1, y1, x2, y2], "sprites": sps})
            pos += 25
        elif wtype == 0x12:
            unk, cnt, bx, by = struct.unpack_from("<BBHH", b, pos)
            sps = [ref(*struct.unpack_from("<IHH", b, pos + 6 + i * 8)) for i in range(cnt)]
            widgets.append({"type": 0x12, "unk": unk, "x": bx, "y": by, "sprites": sps})
            pos += 6 + cnt * 8
        elif wtype == 0x15:
            gid, fl, cx, cy = struct.unpack_from("<BBHH", b, pos)
            widgets.append({"type": 0x15, "gid": gid, "align": fl, "x": cx, "y": cy})
            pos += 6
        elif wtype == 0x1A:
            unk, cnt, ax, ay = struct.unpack_from("<BBHH", b, pos)
            sps = [ref(*struct.unpack_from("<IHH", b, pos + 6 + i * 8)) for i in range(cnt)]
            widgets.append({"type": 0x1A, "unk": unk, "x": ax, "y": ay, "sprites": sps})
            pos += 6 + cnt * 8
        elif wtype == 0x1B:
            cnt, wx, wy = struct.unpack_from("<BHH", b, pos)
            sps = [ref(*struct.unpack_from("<IHH", b, pos + 5 + i * 8)) for i in range(cnt)]
            widgets.append({"type": 0x1B, "x": wx, "y": wy, "sprites": sps})
            pos += 5 + cnt * 8
        elif wtype == 0x1C:
            gid, fl, tx, ty = struct.unpack_from("<BBHH", b, pos)
            sps = [ref(*struct.unpack_from("<IHH", b, pos + 6 + i * 8)) for i in range(3)]
            widgets.append({"type": 0x1C, "gid": gid, "align": fl, "x": tx, "y": ty, "sprites": sps})
            pos += 30
        elif wtype == 0x1E:
            rx, ry, rw, rh, fl = struct.unpack_from("<HHHHH", b, pos)
            widgets.append({"type": 0x1E, "x": rx, "y": ry, "w": rw, "h": rh, "flag": fl})
            pos += 10
        elif wtype == 0x1F:
            sx, sy = struct.unpack_from("<HH", b, pos)
            sps = [ref(*struct.unpack_from("<IHH", b, pos + 4 + i * 8)) for i in range(2)]
            widgets.append({"type": 0x1F, "x": sx, "y": sy, "sprites": sps})
            pos += 20
        elif wtype == 0x23:
            aoff, aw, ah = struct.unpack_from("<IHH", b, pos)
            widgets.append({"type": 0x23, "sprite": ref(aoff, aw, ah)})
            pos += 8
        else:
            raise ValueError(f"unmapped widget 0x{wtype:02x}")

    # Decode all unique sprites in ascending offset order & record exact inter-sprite gaps
    sorted_offs = sorted(raw_refs)
    off_to_id = {o: idx for idx, o in enumerate(sorted_offs)}
    sprites: list[dict] = []
    for i, o in enumerate(sorted_offs):
        w, h = raw_refs[o]
        rows, end = decode_rle_raw(b, o, w, h)
        next_o = sorted_offs[i + 1] if i + 1 < len(sorted_offs) else prev_off
        gap = b[end:next_o]
        sprites.append({"w": w, "h": h, "rows": rows, "gap": gap})

    # Remap all orig_off references to sprite indices
    groups_remapped = [(gid, [off_to_id[o] for o in ds]) for gid, ds in groups]
    for w in widgets:
        if "sprite" in w:
            w["sprite"] = off_to_id[w["sprite"]]
        if "dot" in w:
            w["dot"] = off_to_id[w["dot"]]
        if "sprites" in w:
            w["sprites"] = [off_to_id[o] if o is not None else None for o in w["sprites"]]

    prev_rows, prev_end = decode_rle_raw(b, prev_off, prev_w, prev_h)
    eof_pad = b[prev_end:]

    return {
        "ver": ver,
        "reserved": res,
        "elem_off": elem_off,
        "elem_len": elem_len,
        "prefix": prefix,
        "groups": groups_remapped,
        "bg": {"x": bg_x, "y": bg_y, "sprite": off_to_id[bg_off]},
        "widgets": widgets,
        "layout_pad": layout_pad,
        "has_v23_layout_trailer": has_v23_layout_trailer,
        "v23_legacy_u32": (v23_u32 == bg_off - 8) if (ver == 0x0023 and v23_u32 is not None) else False,
        "sprites": sprites,
        "preview": {"w": prev_w, "h": prev_h, "rows": prev_rows, "eof_pad": eof_pad},
    }


def compile_face(spec: dict) -> bytes:
    """Compile a structured watch-face spec + raw pixel sprites into a P86 0x74 binary."""
    ver = spec["ver"]
    res = spec.get("reserved", 0xFFFF)
    elem_off = spec.get("elem_off", 0x10 if spec["groups"] else 0x00)
    prefix = spec.get("prefix", b"")
    groups = spec["groups"]
    widgets = spec["widgets"]
    sprites = spec["sprites"]

    # 1. Encode all sprites from raw pixels first so we know exact sizes
    enc_sprites = [encode_rle_raw(s["rows"]) for s in sprites]
    enc_prev = encode_rle_raw(spec["preview"]["rows"])

    # 2. Measure header + element table + widget stream size to compute bg_off
    def build_meta(spr_offs: list[int], bg_off: int, prev_off: int) -> bytes:
        out = bytearray()
        # Placeholder 16-byte header (patched at end)
        out.extend(bytes(16))
        if elem_off == 0x00:
            if ver == 0x0023:
                u32 = max(0, bg_off - 8) if spec.get("v23_legacy_u32") else max(0, prev_off - bg_off)
                out.extend(b"\x01\x23" + struct.pack("<I", u32) + b"\x01\x00\x01\x00")
        else:
            out.extend(prefix)
            for gid, ds in groups:
                out.extend(bytes((0x01, 0x01, gid)))
                for sid in ds:
                    s = sprites[sid]
                    out.extend(struct.pack("<IHH", spr_offs[sid], s["w"], s["h"]))
            out.extend(b"\x00\x00")
            if ver == 0x0023:
                u32 = max(0, bg_off - 8) if spec.get("v23_legacy_u32") else max(0, prev_off - bg_off)
                out.extend(b"\x01\x23" + struct.pack("<I", u32) + b"\x01\x00\x01\x00")

        # Background 01 00
        bg_sid = spec["bg"]["sprite"]
        out.extend(b"\x01\x00" + struct.pack("<HHIHH", spec["bg"]["x"], spec["bg"]["y"], spr_offs[bg_sid], sprites[bg_sid]["w"], sprites[bg_sid]["h"]))

        # Widgets
        for w in widgets:
            wt = w["type"]
            out.extend(bytes((0x01, wt)))
            if wt == 0x00:
                s = sprites[w["sprite"]]
                out.extend(struct.pack("<HHIHH", w["x"], w["y"], spr_offs[w["sprite"]], s["w"], s["h"]))
            elif wt == 0x02:
                out.extend(bytes(w["groups"]) + struct.pack("<8H", *w["xy"]) + bytes(12))
            elif wt == 0x04:
                out.extend(struct.pack("<BHH", w["flag"], w["x"], w["y"]))
                for sid in w["sprites"]:
                    out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt in (0x06, 0x07):
                out.extend(struct.pack("<BBHH", w["gid"], w["align"], w["x"], w["y"]) + bytes(18))
            elif wt == 0x08:
                dsid = w["dot"]
                out.extend(struct.pack("<BBHH", w["gid"], w["align"], w["x"], w["y"]) + bytes(24))
                out.extend(struct.pack("<IHH", spr_offs[dsid], sprites[dsid]["w"], sprites[dsid]["h"]) + b"\x00\x00")
            elif wt == 0x09:
                out.extend(struct.pack("<BBHH", w["gid"], w["align"], w["x"], w["y"]) + bytes(9))
            elif wt == 0x0A:
                sid = w["sprite"]
                px, py = w["pivot"]
                out.extend(struct.pack("<BHHIHHHH", w["hand_id"], w["x"], w["y"], spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"], px, py))
            elif wt in (0x0D, 0x0F, 0x18):
                out.extend(struct.pack("<BBHHHH", w["groups"][0], w["groups"][1], *w["xy"]))
            elif wt == 0x0E:
                out.extend(struct.pack("<HH", w["x"], w["y"]))
                for sid in w["sprites"]:
                    if sid is None:
                        out.extend(bytes(8))
                    else:
                        out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt == 0x11:
                out.extend(struct.pack("<BHHHH", w["flag"], *w["xy"]))
                for sid in w["sprites"]:
                    out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt == 0x12:
                out.extend(struct.pack("<BBHH", w["unk"], len(w["sprites"]), w["x"], w["y"]))
                for sid in w["sprites"]:
                    out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt == 0x15:
                out.extend(struct.pack("<BBHH", w["gid"], w["align"], w["x"], w["y"]))
            elif wt == 0x1A:
                out.extend(struct.pack("<BBHH", w["unk"], len(w["sprites"]), w["x"], w["y"]))
                for sid in w["sprites"]:
                    out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt == 0x1B:
                out.extend(struct.pack("<BHH", len(w["sprites"]), w["x"], w["y"]))
                for sid in w["sprites"]:
                    out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt == 0x1C:
                out.extend(struct.pack("<BBHH", w["gid"], w["align"], w["x"], w["y"]))
                for sid in w["sprites"]:
                    out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt == 0x1E:
                out.extend(struct.pack("<HHHHH", w["x"], w["y"], w["w"], w["h"], w["flag"]))
            elif wt == 0x1F:
                out.extend(struct.pack("<HH", w["x"], w["y"]))
                for sid in w["sprites"]:
                    out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))
            elif wt == 0x23:
                sid = w["sprite"]
                out.extend(struct.pack("<IHH", spr_offs[sid], sprites[sid]["w"], sprites[sid]["h"]))

        if "layout_pad" in spec:
            out.extend(spec["layout_pad"])
            if spec.get("has_v23_layout_trailer"):
                out.extend(V23_TRAILER)
        else:
            if ver == 0x0023:
                pad_len = (4 - (len(out) % 4)) % 4
                out.extend(bytes(pad_len) + V23_TRAILER)
            else:
                pad_len = 4 - (len(out) % 4)
                out.extend(bytes(pad_len))
        return bytes(out)

    # First pass to get exact bg_off
    meta_len = len(build_meta([0] * len(sprites), 0, 0))
    bg_off = meta_len

    # Layout sprite data block
    spr_offs: list[int] = []
    sprite_blob = bytearray()
    cur = bg_off
    for i, enc in enumerate(enc_sprites):
        spr_offs.append(cur)
        sprite_blob.extend(enc)
        cur += len(enc)
        if "gap" in sprites[i]:
            gap = sprites[i]["gap"]
        else:
            gap = bytes((4 - (cur % 4)) % 4)
        sprite_blob.extend(gap)
        cur += len(gap)

    prev_off = cur
    meta = bytearray(build_meta(spr_offs, bg_off, prev_off))

    # Compute elem_len if not explicitly provided
    if "elem_len" in spec:
        elem_len = spec["elem_len"]
    elif elem_off == 0x00:
        elem_len = 0x10
    else:
        elem_len = len(prefix) + len(groups) * 83 + 18

    struct.pack_into(
        "<HHIHHHH",
        meta,
        0,
        ver,
        res,
        prev_off,
        spec["preview"]["w"],
        spec["preview"]["h"],
        elem_off,
        elem_len,
    )

    eof_pad = spec["preview"].get("eof_pad")
    if eof_pad is None:
        eof_pad = b"\xff" * ((4 - ((prev_off + len(enc_prev)) % 4)) % 4)

    return bytes(meta) + bytes(sprite_blob) + enc_prev + eof_pad


def main() -> None:
    ap = argparse.ArgumentParser(description="P86 0x74 watch-face compiler, background swapper & SHA-256 round-trip verifier")
    ap.add_argument("--roundtrip", nargs="+", metavar="BIN", help="Decompile and recompile from raw pixels, asserting exact SHA-256")
    ap.add_argument("--base", type=Path, help="Base verified 0x74 .bin face (e.g. faces/minimal_face_fixed.bin)")
    ap.add_argument("--bg", type=Path, help="PNG/JPG background image (center-cropped to fill 368x448)")
    ap.add_argument("--out", type=Path, help="Output .bin path when using --base + --bg")
    ap.add_argument("--preview", type=Path, help="Optional composited 368x448 preview PNG output path")
    ap.add_argument("--time", default="1009", help="4-digit preview/thumbnail time (default: 1009)")
    args = ap.parse_args()

    if args.base or args.bg:
        if not (args.base and args.bg and args.out):
            ap.error("--base, --bg, and --out are all required together")
        if len(args.time) != 4 or not args.time.isdigit():
            ap.error("--time must be 4 digits, e.g. 1009 or 1234")
        orig = args.base.read_bytes()
        spec = decompile_face(orig)
        sample_time = tuple(int(c) for c in args.time)
        canvas = set_background(spec, args.bg, sample_time=sample_time)
        out_bytes = compile_face(spec)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_bytes(out_bytes)
        if args.preview:
            write_png(canvas, args.preview)
        delta = len(out_bytes) - len(orig)
        print(
            f"Wrote {args.out} ({len(out_bytes):,} B vs {args.base.name} {len(orig):,} B, "
            f"delta {delta:+,} B) sha256={hashlib.sha256(out_bytes).hexdigest()}"
        )
        if args.preview:
            print(f"Preview {args.preview} ({len(canvas[0])}x{len(canvas)})")
        return

    if not args.roundtrip:
        ap.print_help()
        sys.exit(2)

    ok_cnt = 0
    fail_cnt = 0
    for p_str in args.roundtrip:
        p = Path(p_str)
        orig = p.read_bytes()
        try:
            spec = decompile_face(orig)
            rebuilt = compile_face(spec)
            h_orig = hashlib.sha256(orig).hexdigest()
            h_new = hashlib.sha256(rebuilt).hexdigest()
            if orig == rebuilt:
                ok_cnt += 1
            else:
                fail_cnt += 1
                # Find first differing byte
                diff = next((i for i in range(min(len(orig), len(rebuilt))) if orig[i] != rebuilt[i]), min(len(orig), len(rebuilt)))
                print(f"[MISMATCH] {p.name}: orig={len(orig)} B, rebuilt={len(rebuilt)} B, first_diff=0x{diff:x}")
        except Exception as e:
            fail_cnt += 1
            print(f"[ERROR] {p.name}: {e}")

    print(f"ROUND-TRIP RESULT: {ok_cnt}/{ok_cnt + fail_cnt} EXACT SHA-256 MATCH ({fail_cnt} failed)")
    sys.exit(0 if fail_cnt == 0 else 1)


if __name__ == "__main__":
    main()
