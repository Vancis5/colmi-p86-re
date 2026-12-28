/** P86 0x74 watch-face compiler & decompiler (exact port of tools/p86_compiler.py). */
import { decodeRleRaw, encodeRleRaw, type RawSprite } from './rle.ts';

export const V23_TRAILER = new Uint8Array([0x04, 0x00, 0x80, 0x00, 0x01, 0x00, 0x00, 0x00]);

export type WidgetSpec =
  | { type: 0x00; x: number; y: number; sprite: number }
  | { type: 0x02; groups: [number, number, number, number]; xy: number[] }
  | { type: 0x04; flag: number; x: number; y: number; sprites: number[] }
  | { type: 0x06 | 0x07 | 0x09 | 0x15; gid: number; align: number; x: number; y: number }
  | { type: 0x08; gid: number; align: number; x: number; y: number; dot: number }
  | { type: 0x0a; handId: number; x: number; y: number; sprite: number; pivot: [number, number] }
  | { type: 0x0d | 0x0f | 0x18; groups: [number, number]; xy: [number, number, number, number] }
  | { type: 0x0e; x: number; y: number; sprites: (number | null)[] }
  | { type: 0x11; flag: number; xy: [number, number, number, number]; sprites: [number, number] }
  | { type: 0x12 | 0x1a; unk: number; x: number; y: number; sprites: number[] }
  | { type: 0x1b; x: number; y: number; sprites: number[] }
  | { type: 0x1c; gid: number; align: number; x: number; y: number; sprites: [number, number, number] }
  | { type: 0x1e; x: number; y: number; w: number; h: number; flag: number }
  | { type: 0x1f; x: number; y: number; sprites: [number, number] }
  | { type: 0x23; sprite: number };

export interface FaceSpec {
  ver: number;
  reserved?: number;
  elemOff?: number;
  elemLen?: number;
  prefix?: Uint8Array;
  groups: Array<{ gid: number; digits: number[] }>;
  bg: { x: number; y: number; sprite: number };
  widgets: WidgetSpec[];
  layoutPad?: Uint8Array;
  hasV23LayoutTrailer?: boolean;
  v23LegacyU32?: boolean;
  sprites: RawSprite[];
  preview: RawSprite & { eofPad?: Uint8Array };
}

function bytesEq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function decompileFace(b: Uint8Array): FaceSpec {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ver = dv.getUint16(0, true);
  const reserved = dv.getUint16(2, true);
  const prevOff = dv.getUint32(4, true);
  const prevW = dv.getUint16(8, true);
  const prevH = dv.getUint16(10, true);
  const elemOff = dv.getUint16(12, true);
  const elemLen = dv.getUint16(14, true);

  const rawRefs = new Map<number, [number, number]>();
  const ref = (off: number, w: number, h: number): number => {
    if (!rawRefs.has(off)) rawRefs.set(off, [w, h]);
    return off;
  };
  const readRef = (p: number): number => ref(dv.getUint32(p, true), dv.getUint16(p + 4, true), dv.getUint16(p + 6, true));

  let prefix = new Uint8Array(0);
  const groups: Array<{ gid: number; digits: number[] }> = [];
  let v23U32: number | null = null;
  let pos: number;

  if (elemOff === 0x00) {
    pos = 0x10;
    if (ver === 0x0023) {
      v23U32 = dv.getUint32(pos + 2, true);
      pos += 10;
    }
  } else {
    pos = elemOff;
    if (b[pos] !== 0x01 || b[pos + 1] !== 0x01) {
      prefix = b.slice(pos, pos + 4);
      pos += 4;
    }
    while (b[pos] === 0x01 && b[pos + 1] === 0x01) {
      const gid = b[pos + 2];
      pos += 3;
      const digits: number[] = [];
      for (let d = 0; d < 10; d++) {
        digits.push(readRef(pos));
        pos += 8;
      }
      groups.push({ gid, digits });
    }
    if (ver === 0x0023) {
      v23U32 = dv.getUint32(pos + 4, true);
      pos += 12;
    } else {
      pos += 2;
    }
  }

  const bgX = dv.getUint16(pos + 2, true);
  const bgY = dv.getUint16(pos + 4, true);
  const bgOff = readRef(pos + 6);
  pos += 14;

  const widgets: WidgetSpec[] = [];
  let layoutPad = new Uint8Array(0);
  let hasV23LayoutTrailer = false;

  while (pos < bgOff) {
    const rem = b.subarray(pos, bgOff);
    if (rem.every((x) => x === 0)) {
      layoutPad = rem.slice();
      break;
    }
    if (
      ver === 0x0023 &&
      rem.length >= V23_TRAILER.length &&
      bytesEq(rem.subarray(rem.length - V23_TRAILER.length), V23_TRAILER) &&
      rem.subarray(0, rem.length - V23_TRAILER.length).every((x) => x === 0)
    ) {
      layoutPad = rem.slice(0, rem.length - V23_TRAILER.length);
      hasV23LayoutTrailer = true;
      break;
    }
    const wt = b[pos + 1];
    pos += 2;
    if (wt === 0x00) {
      widgets.push({ type: 0x00, x: dv.getUint16(pos, true), y: dv.getUint16(pos + 2, true), sprite: readRef(pos + 4) });
      pos += 12;
    } else if (wt === 0x02) {
      const xy = Array.from({ length: 8 }, (_, i) => dv.getUint16(pos + 4 + i * 2, true));
      widgets.push({ type: 0x02, groups: [b[pos], b[pos + 1], b[pos + 2], b[pos + 3]], xy });
      pos += 32;
    } else if (wt === 0x04) {
      const sps = Array.from({ length: 7 }, (_, i) => readRef(pos + 5 + i * 8));
      widgets.push({ type: 0x04, flag: b[pos], x: dv.getUint16(pos + 1, true), y: dv.getUint16(pos + 3, true), sprites: sps });
      pos += 61;
    } else if (wt === 0x06 || wt === 0x07) {
      widgets.push({ type: wt, gid: b[pos], align: b[pos + 1], x: dv.getUint16(pos + 2, true), y: dv.getUint16(pos + 4, true) });
      pos += 24;
    } else if (wt === 0x08) {
      widgets.push({ type: 0x08, gid: b[pos], align: b[pos + 1], x: dv.getUint16(pos + 2, true), y: dv.getUint16(pos + 4, true), dot: readRef(pos + 30) });
      pos += 40;
    } else if (wt === 0x09) {
      widgets.push({ type: 0x09, gid: b[pos], align: b[pos + 1], x: dv.getUint16(pos + 2, true), y: dv.getUint16(pos + 4, true) });
      pos += 15;
    } else if (wt === 0x0a) {
      widgets.push({
        type: 0x0a,
        handId: b[pos],
        x: dv.getUint16(pos + 1, true),
        y: dv.getUint16(pos + 3, true),
        sprite: readRef(pos + 5),
        pivot: [dv.getUint16(pos + 13, true), dv.getUint16(pos + 15, true)],
      });
      pos += 17;
    } else if (wt === 0x0d || wt === 0x0f || wt === 0x18) {
      widgets.push({
        type: wt,
        groups: [b[pos], b[pos + 1]],
        xy: [dv.getUint16(pos + 2, true), dv.getUint16(pos + 4, true), dv.getUint16(pos + 6, true), dv.getUint16(pos + 8, true)],
      });
      pos += 10;
    } else if (wt === 0x0e) {
      const slots: (number | null)[] = [];
      for (let i = 0; i < 24; i++) {
        const o = dv.getUint32(pos + 4 + i * 8, true);
        slots.push(i < 12 || o !== 0 ? readRef(pos + 4 + i * 8) : null);
      }
      widgets.push({ type: 0x0e, x: dv.getUint16(pos, true), y: dv.getUint16(pos + 2, true), sprites: slots });
      pos += 196;
    } else if (wt === 0x11) {
      widgets.push({
        type: 0x11,
        flag: b[pos],
        xy: [dv.getUint16(pos + 1, true), dv.getUint16(pos + 3, true), dv.getUint16(pos + 5, true), dv.getUint16(pos + 7, true)],
        sprites: [readRef(pos + 9), readRef(pos + 17)],
      });
      pos += 25;
    } else if (wt === 0x12 || wt === 0x1a) {
      const cnt = b[pos + 1];
      const sps = Array.from({ length: cnt }, (_, i) => readRef(pos + 6 + i * 8));
      widgets.push({ type: wt, unk: b[pos], x: dv.getUint16(pos + 2, true), y: dv.getUint16(pos + 4, true), sprites: sps });
      pos += 6 + cnt * 8;
    } else if (wt === 0x15) {
      widgets.push({ type: 0x15, gid: b[pos], align: b[pos + 1], x: dv.getUint16(pos + 2, true), y: dv.getUint16(pos + 4, true) });
      pos += 6;
    } else if (wt === 0x1b) {
      const cnt = b[pos];
      const sps = Array.from({ length: cnt }, (_, i) => readRef(pos + 5 + i * 8));
      widgets.push({ type: 0x1b, x: dv.getUint16(pos + 1, true), y: dv.getUint16(pos + 3, true), sprites: sps });
      pos += 5 + cnt * 8;
    } else if (wt === 0x1c) {
      widgets.push({
        type: 0x1c,
        gid: b[pos],
        align: b[pos + 1],
        x: dv.getUint16(pos + 2, true),
        y: dv.getUint16(pos + 4, true),
        sprites: [readRef(pos + 6), readRef(pos + 14), readRef(pos + 22)],
      });
      pos += 30;
    } else if (wt === 0x1e) {
      widgets.push({
        type: 0x1e,
        x: dv.getUint16(pos, true),
        y: dv.getUint16(pos + 2, true),
        w: dv.getUint16(pos + 4, true),
        h: dv.getUint16(pos + 6, true),
        flag: dv.getUint16(pos + 8, true),
      });
      pos += 10;
    } else if (wt === 0x1f) {
      widgets.push({ type: 0x1f, x: dv.getUint16(pos, true), y: dv.getUint16(pos + 2, true), sprites: [readRef(pos + 4), readRef(pos + 12)] });
      pos += 20;
    } else if (wt === 0x23) {
      widgets.push({ type: 0x23, sprite: readRef(pos) });
      pos += 8;
    } else {
      throw new Error(`unmapped widget 0x${wt.toString(16)}`);
    }
  }

  const sortedOffs = Array.from(rawRefs.keys()).sort((a, b) => a - b);
  const offToId = new Map(sortedOffs.map((o, idx) => [o, idx]));
  const sprites: RawSprite[] = sortedOffs.map((o, i) => {
    const [w, h] = rawRefs.get(o)!;
    const { pixels, end } = decodeRleRaw(b, o, w, h);
    const nextO = i + 1 < sortedOffs.length ? sortedOffs[i + 1] : prevOff;
    return { w, h, pixels, gap: b.slice(end, nextO) };
  });

  const remappedGroups = groups.map((g) => ({ gid: g.gid, digits: g.digits.map((o) => offToId.get(o)!) }));
  for (const w of widgets) {
    if ('sprite' in w) w.sprite = offToId.get(w.sprite)!;
    if ('dot' in w) w.dot = offToId.get(w.dot)!;
    if ('sprites' in w) {
      w.sprites = (w.sprites as (number | null)[]).map((o) => (o === null ? null : offToId.get(o)!)) as never;
    }
  }

  const prev = decodeRleRaw(b, prevOff, prevW, prevH);
  return {
    ver,
    reserved,
    elemOff,
    elemLen,
    prefix,
    groups: remappedGroups,
    bg: { x: bgX, y: bgY, sprite: offToId.get(bgOff)! },
    widgets,
    layoutPad,
    hasV23LayoutTrailer,
    v23LegacyU32: ver === 0x0023 && v23U32 !== null ? v23U32 === bgOff - 8 : false,
    sprites,
    preview: { w: prevW, h: prevH, pixels: prev.pixels, eofPad: b.slice(prev.end) },
  };
}

class BufWriter {
  private buf = new Uint8Array(4096);
  private pos = 0;

  private grow(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let sz = this.buf.length;
    while (sz < this.pos + n) sz *= 2;
    const next = new Uint8Array(sz);
    next.set(this.buf);
    this.buf = next;
  }

  u8(v: number) { this.grow(1); this.buf[this.pos++] = v & 0xff; }
  u16(v: number) { this.grow(2); this.buf[this.pos++] = v & 0xff; this.buf[this.pos++] = (v >>> 8) & 0xff; }
  u32(v: number) {
    this.grow(4);
    this.buf[this.pos++] = v & 0xff;
    this.buf[this.pos++] = (v >>> 8) & 0xff;
    this.buf[this.pos++] = (v >>> 16) & 0xff;
    this.buf[this.pos++] = (v >>> 24) & 0xff;
  }
  bytes(a: Uint8Array) { this.grow(a.length); this.buf.set(a, this.pos); this.pos += a.length; }
  zeros(n: number) { this.grow(n); this.pos += n; }
  get length() { return this.pos; }
  finish(): Uint8Array { return this.buf.slice(0, this.pos); }
}

export function compileFace(spec: FaceSpec): Uint8Array {
  const ver = spec.ver;
  const res = spec.reserved ?? 0xffff;
  const elemOff = spec.elemOff ?? (spec.groups.length > 0 ? 0x10 : 0x00);
  const prefix = spec.prefix ?? new Uint8Array(0);
  const { groups, widgets, sprites } = spec;

  const encSprites = sprites.map((s) => encodeRleRaw(s.w, s.h, s.pixels));
  const encPrev = encodeRleRaw(spec.preview.w, spec.preview.h, spec.preview.pixels);

  const buildMeta = (sprOffs: number[], bgOff: number, prevOff: number): Uint8Array => {
    const w = new BufWriter();
    w.zeros(16);
    const writeRef = (sid: number) => {
      w.u32(sprOffs[sid]);
      w.u16(sprites[sid].w);
      w.u16(sprites[sid].h);
    };

    if (elemOff === 0x00) {
      if (ver === 0x0023) {
        const u32 = spec.v23LegacyU32 ? Math.max(0, bgOff - 8) : Math.max(0, prevOff - bgOff);
        w.u8(0x01); w.u8(0x23); w.u32(u32); w.u16(1); w.u16(1);
      }
    } else {
      w.bytes(prefix);
      for (const g of groups) {
        w.u8(0x01); w.u8(0x01); w.u8(g.gid);
        for (const sid of g.digits) writeRef(sid);
      }
      w.u16(0);
      if (ver === 0x0023) {
        const u32 = spec.v23LegacyU32 ? Math.max(0, bgOff - 8) : Math.max(0, prevOff - bgOff);
        w.u8(0x01); w.u8(0x23); w.u32(u32); w.u16(1); w.u16(1);
      }
    }

    w.u8(0x01); w.u8(0x00); w.u16(spec.bg.x); w.u16(spec.bg.y); writeRef(spec.bg.sprite);

    for (const wd of widgets) {
      w.u8(0x01); w.u8(wd.type);
      switch (wd.type) {
        case 0x00:
          w.u16(wd.x); w.u16(wd.y); writeRef(wd.sprite);
          break;
        case 0x02:
          for (const g of wd.groups) w.u8(g);
          for (const c of wd.xy) w.u16(c);
          w.zeros(12);
          break;
        case 0x04:
          w.u8(wd.flag); w.u16(wd.x); w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 0x06:
        case 0x07:
          w.u8(wd.gid); w.u8(wd.align); w.u16(wd.x); w.u16(wd.y); w.zeros(18);
          break;
        case 0x08:
          w.u8(wd.gid); w.u8(wd.align); w.u16(wd.x); w.u16(wd.y); w.zeros(24);
          writeRef(wd.dot); w.u16(0);
          break;
        case 0x09:
          w.u8(wd.gid); w.u8(wd.align); w.u16(wd.x); w.u16(wd.y); w.zeros(9);
          break;
        case 0x0a:
          w.u8(wd.handId); w.u16(wd.x); w.u16(wd.y); writeRef(wd.sprite);
          w.u16(wd.pivot[0]); w.u16(wd.pivot[1]);
          break;
        case 0x0d:
        case 0x0f:
        case 0x18:
          w.u8(wd.groups[0]); w.u8(wd.groups[1]);
          for (const c of wd.xy) w.u16(c);
          break;
        case 0x0e:
          w.u16(wd.x); w.u16(wd.y);
          for (const sid of wd.sprites) {
            if (sid === null) w.zeros(8); else writeRef(sid);
          }
          break;
        case 0x11:
          w.u8(wd.flag);
          for (const c of wd.xy) w.u16(c);
          writeRef(wd.sprites[0]); writeRef(wd.sprites[1]);
          break;
        case 0x12:
        case 0x1a:
          w.u8(wd.unk); w.u8(wd.sprites.length); w.u16(wd.x); w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 0x15:
          w.u8(wd.gid); w.u8(wd.align); w.u16(wd.x); w.u16(wd.y);
          break;
        case 0x1b:
          w.u8(wd.sprites.length); w.u16(wd.x); w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 0x1c:
          w.u8(wd.gid); w.u8(wd.align); w.u16(wd.x); w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 0x1e:
          w.u16(wd.x); w.u16(wd.y); w.u16(wd.w); w.u16(wd.h); w.u16(wd.flag);
          break;
        case 0x1f:
          w.u16(wd.x); w.u16(wd.y); writeRef(wd.sprites[0]); writeRef(wd.sprites[1]);
          break;
        case 0x23:
          writeRef(wd.sprite);
          break;
      }
    }

    if (spec.layoutPad !== undefined) {
      w.bytes(spec.layoutPad);
      if (spec.hasV23LayoutTrailer) w.bytes(V23_TRAILER);
    } else if (ver === 0x0023) {
      w.zeros((4 - (w.length % 4)) % 4);
      w.bytes(V23_TRAILER);
    } else {
      w.zeros(4 - (w.length % 4));
    }
    return w.finish();
  };

  const bgOff = buildMeta(new Array(sprites.length).fill(0), 0, 0).length;
  const sprOffs: number[] = [];
  const parts: Uint8Array[] = [];
  let cur = bgOff;
  for (let i = 0; i < encSprites.length; i++) {
    sprOffs.push(cur);
    parts.push(encSprites[i]);
    cur += encSprites[i].length;
    const gap = sprites[i].gap ?? new Uint8Array((4 - (cur % 4)) % 4);
    if (gap.length) {
      parts.push(gap);
      cur += gap.length;
    }
  }
  const prevOff = cur;
  const meta = buildMeta(sprOffs, bgOff, prevOff);
  const elemLen = spec.elemLen ?? (elemOff === 0x00 ? 0x10 : prefix.length + groups.length * 83 + 18);

  const dv = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
  dv.setUint16(0, ver, true);
  dv.setUint16(2, res, true);
  dv.setUint32(4, prevOff, true);
  dv.setUint16(8, spec.preview.w, true);
  dv.setUint16(10, spec.preview.h, true);
  dv.setUint16(12, elemOff, true);
  dv.setUint16(14, elemLen, true);

  const eofPad =
    spec.preview.eofPad ??
    new Uint8Array((4 - ((prevOff + encPrev.length) % 4)) % 4).fill(0xff);

  const totalLen = meta.length + (prevOff - bgOff) + encPrev.length + eofPad.length;
  const out = new Uint8Array(totalLen);
  out.set(meta, 0);
  let p = meta.length;
  for (const part of parts) {
    out.set(part, p);
    p += part.length;
  }
  out.set(encPrev, p);
  p += encPrev.length;
  out.set(eofPad, p);
  return out;
}
