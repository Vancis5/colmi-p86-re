#!/usr/bin/env python3
"""Rebuild store_face_0.bin with a custom font and colors for the Colmi P86.

Usage: python build_face.py store_face_0.bin Montserrat-SemiBold.ttf out.bin preview.png
Needs Pillow. Never touches Bluetooth.
"""
import colorsys
import struct
import sys
from PIL import Image, ImageDraw, ImageFont

TEXT, MINUTES = (0xF2, 0xF9, 0xFF), (0xC2, 0xD4, 0xE6)
TOP, BOTTOM = (0x0C, 0x1A, 0x28), (0x02, 0x05, 0x09)  # background gradient
DIGIT_H, GAP = 100, 16          # big digit height and space between rows
TRACKING = 6                    # space between the two digits, as measured on "0"
CENTER_X, CENTER_Y = 184, 224   # middle of the 368x448 screen


def decode(b, off, w, h):
    im = Image.new("RGBA", (w, h))
    for y in range(h):
        rel, packed = struct.unpack_from("<HH", b, off + y * 4)
        p, end, row = off + rel, off + rel + (packed >> 5), []
        while p < end:
            c = b[p]
            p += 1
            for _ in range(c & 127):
                a, v = b[p], b[p + 1] << 8 | b[p + 2]
                row.append(((v >> 11) * 255 // 31, (v >> 5 & 63) * 255 // 63, (v & 31) * 255 // 31, a))
                if c < 128:
                    p += 3
            if c >= 128:
                p += 3
        assert len(row) == w
        for x, px in enumerate(row):
            im.putpixel((x, y), px)
    return im


def encode(im):
    w, h = im.size
    table, body = bytearray(), bytearray()
    for y in range(h):
        px = []
        for x in range(w):
            r, g, b, a = im.getpixel((x, y))
            v = (r * 31 + 127) // 255 << 11 | (g * 63 + 127) // 255 << 5 | (b * 31 + 127) // 255
            px.append(bytes((a, v >> 8, v & 255)))
        row, i = bytearray(), 0
        while i < w:
            n = 1
            while i + n < w and n < 127 and px[i + n] == px[i]:
                n += 1
            if n > 1:
                row += bytes([128 | n]) + px[i]
            else:
                while i + n < w and n < 127 and (i + n + 1 >= w or px[i + n] != px[i + n + 1]):
                    n += 1
                row += bytes([n]) + b"".join(px[i:i + n])
            i += n
        rel = h * 4 + len(body)
        assert rel < 65536 and len(row) < 2048
        table += struct.pack("<HH", rel, len(row) << 5)
        body += row
    return bytes(table + body)


def gradient():
    """Vertical gradient, dithered by row so it stays small and bands less."""
    im = Image.new("RGBA", (368, 448))
    draw = ImageDraw.Draw(im)
    pattern = (0.125, 0.625, 0.375, 0.875)
    for y in range(448):
        color = []
        for a, b, levels in zip(TOP, BOTTOM, (31, 63, 31)):
            exact = (a + (b - a) * y / 447) * levels / 255
            color.append(round((int(exact) + (exact - int(exact) > pattern[y % 4])) * 255 / levels))
        draw.line((0, y, 367, y), fill=tuple(color) + (255,))
    return im


def font_digits(path, color):
    size = 100
    while True:
        font = ImageFont.truetype(path, size)
        top, bottom = font.getbbox("0", anchor="ls")[1::2]
        if bottom - top >= DIGIT_H:
            break
        size += 1
    boxes = [font.getbbox(str(d), anchor="ls") for d in range(10)]
    # measure real ink: getbbox alone includes the side padding of the font
    def ink_width(d):
        mask = Image.new("L", (size * 2, size * 2))
        ImageDraw.Draw(mask).text((size // 2, size * 3 // 2), str(d), font=font, fill=255, anchor="ls")
        left, _, right, _ = mask.getbbox()
        return left - size // 2, right - size // 2

    inks = [ink_width(d) for d in range(10)]
    boxes = [(l, t, r, bt) for (l, r), (_, t, _, bt) in zip(inks, boxes)]
    w = inks[0][1] - inks[0][0] + TRACKING
    top = min(t for l, t, r, bt in boxes)
    h = max(bt for l, t, r, bt in boxes) - top
    glyphs = []
    for d, (l, t, r, bt) in enumerate(boxes):
        mask = Image.new("L", (r - l, h))
        ImageDraw.Draw(mask).text((-l, -top), str(d), font=font, fill=255, anchor="ls")
        if r - l > w:  # squeeze the few wide digits instead of clipping them
            mask = mask.resize((w, h), Image.LANCZOS)
        alpha = Image.new("L", (w, h))
        alpha.paste(mask, ((w - mask.width) // 2, 0))
        im = Image.new("RGBA", (w, h), color + (0,))
        im.putalpha(alpha)
        glyphs.append(im)
    return glyphs


def main(src, ttf, out, preview_png):
    b = open(src, "rb").read()
    preview_off = struct.unpack_from("<I", b, 4)[0]
    groups = [[0x13 + 0x53 * g + 8 * i for i in range(10)] for g in range(4)]
    layout = [0x16E, 0x17C, 0x184, 0x24D, 0x2BA]
    layout += [0x1AB + 8 * i for i in range(7)] + [0x1F3 + 8 * i for i in range(11)]
    descs = [d for g in groups for d in g] + layout
    assets = {}
    for d in descs:
        assets.setdefault(struct.unpack_from("<I", b, d)[0], []).append(d)

    # every byte of image data must be owned by exactly one asset
    pos = 0x2F0
    for off in sorted(assets):
        w, h = struct.unpack_from("<HH", b, assets[off][0] + 4)
        assert 0 <= off - pos < 4, f"unexplained gap before 0x{off:x} (ends 0x{pos:x})"
        rel, packed = struct.unpack_from("<HH", b, off + (h - 1) * 4)
        pos = off + rel + (packed >> 5)
    assert 0 <= preview_off - pos < 4

    # hide everything except the time: same slots, fully see-through
    new = {}
    for off, ds in assets.items():
        new[off] = Image.new("RGBA", struct.unpack_from("<HH", b, ds[0] + 4))
    new[struct.unpack_from("<I", b, 0x16E)[0]] = gradient()
    hours, minutes = font_digits(ttf, TEXT), font_digits(ttf, MINUTES)
    for i in range(10):
        new[struct.unpack_from("<I", b, groups[3][i])[0]] = hours[i]
        # group 1 is used by live telemetry on the watch; leave it transparent

    head = bytearray(b[:0x2F0])
    data = bytearray()
    for off in sorted(assets):
        data += bytes(-len(data) % 4)
        for d in assets[off]:
            struct.pack_into("<IHH", head, d, 0x2F0 + len(data), *new[off].size)
        data += encode(new[off])
    data += bytes(-len(data) % 4)

    w, h = hours[0].size
    x1, x2 = CENTER_X - w, CENTER_X
    y1, y2 = CENTER_Y - GAP // 2 - h, CENTER_Y + GAP // 2
    assert head[0x2C4:0x2CA] == bytes([1, 2, 3, 3, 3, 3])
    # keep head[0x2C8:0x2CA] as bytes([3, 3]) so minutes share group 3
    struct.pack_into("<8H", head, 0x2CA, x1, y1, x2, y1, x1, y2, x2, y2)

    # full render for the thumbnail and for you to judge
    blob = bytes(head + data)
    get = lambda d: decode(blob, *struct.unpack_from("<IHH", blob, d))
    screen = get(0x16E)
    put = lambda im, x, y: screen.alpha_composite(im, (x, y))

    for im, x, y in ((get(groups[3][1]), x1, y1), (get(groups[3][0]), x2, y1),
                     (get(groups[3][0]), x1, y2), (get(groups[3][9]), x2, y2)):
        put(im, x, y)
    screen.save(preview_png)

    thumb = screen.convert("RGB").resize((200, 243), Image.LANCZOS).convert("RGBA")
    struct.pack_into("<I", head, 4, 0x2F0 + len(data))
    result = bytes(head + data) + encode(thumb)
    open(out, "wb").write(result)
    print(f"{out}: {len(result)} B, digit cell {w}x{h}, time block x {x1}..{x2 + w}, y {y1}..{y2 + h}")


if __name__ == "__main__":
    main(*sys.argv[1:5])
