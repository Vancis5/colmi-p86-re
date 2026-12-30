// web/src/lib/rle.ts
async function sha256Hex(data) {
  const buf = new Uint8Array(data).buffer;
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}
function imageDataToRaw(img) {
  const { width: w, height: h, data } = img;
  const pixels = new Uint8Array(w * h * 3);
  for (let i = 0, o = 0; i < data.length; i += 4, o += 3) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    const v = r >> 3 << 11 | g >> 2 << 5 | b >> 3;
    pixels[o] = a;
    pixels[o + 1] = v >> 8 & 255;
    pixels[o + 2] = v & 255;
  }
  return { w, h, pixels };
}
function pxEq(pix, a, b) {
  const oa = a * 3;
  const ob = b * 3;
  return pix[oa] === pix[ob] && pix[oa + 1] === pix[ob + 1] && pix[oa + 2] === pix[ob + 2];
}
function encodeRleRaw(w, h, pixels) {
  const tbl = new Uint8Array(h * 4);
  const dv = new DataView(tbl.buffer);
  const chunks = [];
  let bodyLen = 0;
  let rel = h * 4;
  for (let y = 0; y < h; y++) {
    const rowBase = y * w;
    const rowBuf = new Uint8Array(w * 4 + 16);
    let ro = 0;
    let i = 0;
    while (i < w) {
      let j = i + 1;
      while (j < w && j - i < 127 && pxEq(pixels, rowBase + j, rowBase + i)) j++;
      if (j - i >= 3) {
        rowBuf[ro++] = 128 | j - i;
        const o = (rowBase + i) * 3;
        rowBuf[ro++] = pixels[o];
        rowBuf[ro++] = pixels[o + 1];
        rowBuf[ro++] = pixels[o + 2];
        i = j;
      } else {
        const start = i;
        i++;
        while (i < w && i - start < 127) {
          if (i - start < 125 && i + 2 < w && pxEq(pixels, rowBase + i, rowBase + i + 1) && pxEq(pixels, rowBase + i, rowBase + i + 2)) {
            break;
          }
          i++;
        }
        const cnt = i - start;
        rowBuf[ro++] = cnt;
        const src = (rowBase + start) * 3;
        rowBuf.set(pixels.subarray(src, src + cnt * 3), ro);
        ro += cnt * 3;
      }
    }
    dv.setUint16(y * 4, rel & 65535, true);
    dv.setUint16(y * 4 + 2, ro << 5 | rel >>> 16, true);
    chunks.push(rowBuf.subarray(0, ro));
    bodyLen += ro;
    rel += ro;
  }
  const out = new Uint8Array(tbl.length + bodyLen);
  out.set(tbl, 0);
  let p = tbl.length;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

// web/src/lib/compiler.ts
var V23_TRAILER = new Uint8Array([4, 0, 128, 0, 1, 0, 0, 0]);
var BufWriter = class {
  buf = new Uint8Array(4096);
  pos = 0;
  grow(n) {
    if (this.pos + n <= this.buf.length) return;
    let sz = this.buf.length;
    while (sz < this.pos + n) sz *= 2;
    const next = new Uint8Array(sz);
    next.set(this.buf);
    this.buf = next;
  }
  u8(v) {
    this.grow(1);
    this.buf[this.pos++] = v & 255;
  }
  u16(v) {
    this.grow(2);
    this.buf[this.pos++] = v & 255;
    this.buf[this.pos++] = v >>> 8 & 255;
  }
  u32(v) {
    this.grow(4);
    this.buf[this.pos++] = v & 255;
    this.buf[this.pos++] = v >>> 8 & 255;
    this.buf[this.pos++] = v >>> 16 & 255;
    this.buf[this.pos++] = v >>> 24 & 255;
  }
  bytes(a) {
    this.grow(a.length);
    this.buf.set(a, this.pos);
    this.pos += a.length;
  }
  zeros(n) {
    this.grow(n);
    this.pos += n;
  }
  get length() {
    return this.pos;
  }
  finish() {
    return this.buf.slice(0, this.pos);
  }
};
function compileFace(spec) {
  const ver = spec.ver;
  const res = spec.reserved ?? 65535;
  const elemOff = spec.elemOff ?? (spec.groups.length > 0 ? 16 : 0);
  const prefix = spec.prefix ?? new Uint8Array(0);
  const { groups, widgets, sprites } = spec;
  const encSprites = sprites.map((s) => encodeRleRaw(s.w, s.h, s.pixels));
  const encPrev = encodeRleRaw(spec.preview.w, spec.preview.h, spec.preview.pixels);
  const buildMeta = (sprOffs2, bgOff2, prevOff2) => {
    const w = new BufWriter();
    w.zeros(16);
    const writeRef = (sid) => {
      w.u32(sprOffs2[sid]);
      w.u16(sprites[sid].w);
      w.u16(sprites[sid].h);
    };
    if (elemOff === 0) {
      if (ver === 35) {
        const u32 = spec.v23LegacyU32 ? Math.max(0, bgOff2 - 8) : Math.max(0, prevOff2 - bgOff2);
        w.u8(1);
        w.u8(35);
        w.u32(u32);
        w.u16(1);
        w.u16(1);
      }
    } else {
      w.bytes(prefix);
      for (const g of groups) {
        w.u8(1);
        w.u8(1);
        w.u8(g.gid);
        for (const sid of g.digits) writeRef(sid);
      }
      w.u16(0);
      if (ver === 35) {
        const u32 = spec.v23LegacyU32 ? Math.max(0, bgOff2 - 8) : Math.max(0, prevOff2 - bgOff2);
        w.u8(1);
        w.u8(35);
        w.u32(u32);
        w.u16(1);
        w.u16(1);
      }
    }
    w.u8(1);
    w.u8(0);
    w.u16(spec.bg.x);
    w.u16(spec.bg.y);
    writeRef(spec.bg.sprite);
    for (const wd of widgets) {
      w.u8(1);
      w.u8(wd.type);
      switch (wd.type) {
        case 0:
          w.u16(wd.x);
          w.u16(wd.y);
          writeRef(wd.sprite);
          break;
        case 2:
          for (const g of wd.groups) w.u8(g);
          for (const c of wd.xy) w.u16(c);
          w.zeros(12);
          break;
        case 4:
          w.u8(wd.flag);
          w.u16(wd.x);
          w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 6:
        case 7:
          w.u8(wd.gid);
          w.u8(wd.align);
          w.u16(wd.x);
          w.u16(wd.y);
          w.zeros(18);
          break;
        case 8:
          w.u8(wd.gid);
          w.u8(wd.align);
          w.u16(wd.x);
          w.u16(wd.y);
          w.zeros(24);
          writeRef(wd.dot);
          w.u16(0);
          break;
        case 9:
          w.u8(wd.gid);
          w.u8(wd.align);
          w.u16(wd.x);
          w.u16(wd.y);
          w.zeros(9);
          break;
        case 10:
          w.u8(wd.handId);
          w.u16(wd.x);
          w.u16(wd.y);
          writeRef(wd.sprite);
          w.u16(wd.pivot[0]);
          w.u16(wd.pivot[1]);
          break;
        case 13:
        case 15:
        case 24:
          w.u8(wd.groups[0]);
          w.u8(wd.groups[1]);
          for (const c of wd.xy) w.u16(c);
          break;
        case 14:
          w.u16(wd.x);
          w.u16(wd.y);
          for (const sid of wd.sprites) {
            if (sid === null) w.zeros(8);
            else writeRef(sid);
          }
          break;
        case 17:
          w.u8(wd.flag);
          for (const c of wd.xy) w.u16(c);
          writeRef(wd.sprites[0]);
          writeRef(wd.sprites[1]);
          break;
        case 18:
        case 26:
          w.u8(wd.unk);
          w.u8(wd.sprites.length);
          w.u16(wd.x);
          w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 21:
          w.u8(wd.gid);
          w.u8(wd.align);
          w.u16(wd.x);
          w.u16(wd.y);
          break;
        case 27:
          w.u8(wd.sprites.length);
          w.u16(wd.x);
          w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 28:
          w.u8(wd.gid);
          w.u8(wd.align);
          w.u16(wd.x);
          w.u16(wd.y);
          for (const sid of wd.sprites) writeRef(sid);
          break;
        case 30:
          w.u16(wd.x);
          w.u16(wd.y);
          w.u16(wd.w);
          w.u16(wd.h);
          w.u16(wd.flag);
          break;
        case 31:
          w.u16(wd.x);
          w.u16(wd.y);
          writeRef(wd.sprites[0]);
          writeRef(wd.sprites[1]);
          break;
        case 35:
          writeRef(wd.sprite);
          break;
      }
    }
    if (spec.layoutPad !== void 0) {
      w.bytes(spec.layoutPad);
      if (spec.hasV23LayoutTrailer) w.bytes(V23_TRAILER);
    } else if (ver === 35) {
      w.zeros((4 - w.length % 4) % 4);
      w.bytes(V23_TRAILER);
    } else {
      w.zeros(4 - w.length % 4);
    }
    return w.finish();
  };
  const bgOff = buildMeta(new Array(sprites.length).fill(0), 0, 0).length;
  const sprOffs = [];
  const parts = [];
  let cur = bgOff;
  for (let i = 0; i < encSprites.length; i++) {
    sprOffs.push(cur);
    parts.push(encSprites[i]);
    cur += encSprites[i].length;
    const gap = sprites[i].gap ?? new Uint8Array((4 - cur % 4) % 4);
    if (gap.length) {
      parts.push(gap);
      cur += gap.length;
    }
  }
  const prevOff = cur;
  const meta = buildMeta(sprOffs, bgOff, prevOff);
  const elemLen = spec.elemLen ?? (elemOff === 0 ? 16 : prefix.length + groups.length * 83 + 18);
  const dv = new DataView(meta.buffer, meta.byteOffset, meta.byteLength);
  dv.setUint16(0, ver, true);
  dv.setUint16(2, res, true);
  dv.setUint32(4, prevOff, true);
  dv.setUint16(8, spec.preview.w, true);
  dv.setUint16(10, spec.preview.h, true);
  dv.setUint16(12, elemOff, true);
  dv.setUint16(14, elemLen, true);
  const eofPad = spec.preview.eofPad ?? new Uint8Array((4 - (prevOff + encPrev.length) % 4) % 4).fill(255);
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

// web/src/lib/verifier.ts
var SUPPORTED_VERSIONS = /* @__PURE__ */ new Set([2, 4, 7, 9, 10, 13, 26, 35]);
var MAX_SLOT7_BYTES = 1572864;
var V23_TRAILER2 = [4, 0, 128, 0, 1, 0, 0, 0];
function crc16Local(data) {
  let crc = 65258;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 32768 ? (crc << 1 ^ 4129) & 65535 : crc << 1 & 65535;
    }
  }
  return crc;
}
function decodeRleChecked(b, dv, off, w, h, label) {
  if (!(w > 0 && w <= 448 && h > 0 && h <= 448)) throw new Error(`${label}: invalid dims ${w}x${h}`);
  if (off < 0 || off + h * 4 > b.length) throw new Error(`${label}: row table out of bounds (off=0x${off.toString(16)})`);
  const expectedStart = h * 4;
  let prevEnd = expectedStart;
  for (let y = 0; y < h; y++) {
    const relLo = dv.getUint16(off + y * 4, true);
    const packed = dv.getUint16(off + y * 4 + 2, true);
    const rel = relLo | (packed & 31) << 16;
    const rlen = packed >> 5;
    if (rlen === 0) throw new Error(`${label}: row ${y} zero packed length 0x${packed.toString(16)}`);
    if (y === 0 && rel !== expectedStart) throw new Error(`${label}: row 0 rel=0x${rel.toString(16)} != h*4`);
    if (rel !== prevEnd) throw new Error(`${label}: row ${y} non-contiguous (0x${rel.toString(16)} != 0x${prevEnd.toString(16)})`);
    if (off + rel + rlen > b.length) throw new Error(`${label}: row ${y} exceeds EOF`);
    let p = off + rel;
    const end = p + rlen;
    let pxCount = 0;
    while (p < end) {
      const c = b[p++];
      const cnt = c & 127;
      if (cnt === 0) throw new Error(`${label}: row ${y} zero-length RLE run`);
      if (c & 128) {
        if (p + 3 > end) throw new Error(`${label}: row ${y} truncated RLE repeat`);
        p += 3;
      } else {
        if (p + 3 * cnt > end) throw new Error(`${label}: row ${y} truncated RLE literal`);
        p += 3 * cnt;
      }
      pxCount += cnt;
    }
    if (p !== end) throw new Error(`${label}: row ${y} length mismatch`);
    if (pxCount !== w) throw new Error(`${label}: row ${y} decoded ${pxCount} px != ${w}`);
    prevEnd = rel + rlen;
  }
  return off + prevEnd;
}
function matchBytes(b, pos, seq) {
  if (pos + seq.length > b.length) return false;
  for (let i = 0; i < seq.length; i++) if (b[pos + i] !== seq[i]) return false;
  return true;
}
function simulateWatch(b) {
  if (b.length < 32) throw new Error(`file too small (${b.length} B)`);
  if (b.length > MAX_SLOT7_BYTES) throw new Error(`file too large (${b.length} B > ${MAX_SLOT7_BYTES} B)`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ver = dv.getUint16(0, true);
  const prevOff = dv.getUint32(4, true);
  const prevW = dv.getUint16(8, true);
  const prevH = dv.getUint16(10, true);
  const elemOff = dv.getUint16(12, true);
  const elemLen = dv.getUint16(14, true);
  if (!SUPPORTED_VERSIONS.has(ver)) throw new Error(`unsupported watch face version 0x${ver.toString(16)}`);
  if (elemOff !== 0 && elemOff !== 16) throw new Error(`elem_off=0x${elemOff.toString(16)} not in (0x00, 0x10)`);
  if (elemOff === 0 && elemLen !== 16) throw new Error(`pure-analog elem_off=0x00 expects elem_len=0x10`);
  if (prevW !== 200 || prevH !== 243) throw new Error(`unexpected preview dims ${prevW}x${prevH} (expected 200x243)`);
  if (!(elemOff + elemLen < prevOff && prevOff < b.length)) throw new Error(`bad header offsets`);
  const groups = [];
  const assets = /* @__PURE__ */ new Map();
  const regAsset = (aoff, aw, ah, label, minOff) => {
    if (!(minOff <= aoff && aoff < prevOff)) throw new Error(`${label} offset 0x${aoff.toString(16)} out of range`);
    const prev = assets.get(aoff);
    if (prev && (prev[0] !== aw || prev[1] !== ah)) throw new Error(`${label} conflicting dims at 0x${aoff.toString(16)}`);
    if (!prev) assets.set(aoff, [aw, ah, label]);
  };
  const seenTypes = /* @__PURE__ */ new Set();
  let v23U32 = null;
  let pos;
  if (elemOff === 0) {
    pos = 16;
    if (ver === 35) {
      if (!matchBytes(b, pos, [1, 35]) || !matchBytes(b, pos + 6, [1, 0, 1, 0, 1, 0])) {
        throw new Error(`invalid pure-analog v0x0023 header at 0x${pos.toString(16)}`);
      }
      v23U32 = dv.getUint32(pos + 2, true);
      seenTypes.add(35);
      pos += 10;
    }
  } else {
    pos = elemOff;
    if (b[pos] !== 1 || b[pos + 1] !== 1) {
      if (ver === 26 && matchBytes(b, pos, [0, 2, 0, 0])) pos += 4;
      else throw new Error(`unexpected element table prefix at 0x${pos.toString(16)}`);
    }
    while (b[pos] === 1 && b[pos + 1] === 1) {
      const g = groups.length;
      pos += 3;
      const entries = [];
      for (let d = 0; d < 10; d++) {
        const aoff = dv.getUint32(pos, true), aw = dv.getUint16(pos + 4, true), ah = dv.getUint16(pos + 6, true);
        regAsset(aoff, aw, ah, `g${g}[${d}]`, elemOff + elemLen);
        entries.push([aoff, aw, ah]);
        pos += 8;
      }
      groups.push(entries);
    }
    if (groups.length === 0) throw new Error("no digit groups found");
    if (ver === 35) {
      if (!matchBytes(b, pos, [0, 0, 1, 35]) || !matchBytes(b, pos + 8, [1, 0, 1, 0, 1, 0])) {
        throw new Error(`invalid v0x0023 container header at 0x${pos.toString(16)}`);
      }
      v23U32 = dv.getUint32(pos + 4, true);
      seenTypes.add(35);
      pos += 12;
    } else {
      if (!matchBytes(b, pos, [0, 0, 1, 0])) throw new Error(`expected 00-00-01-00 at 0x${pos.toString(16)}`);
      pos += 2;
    }
  }
  if (!matchBytes(b, pos, [1, 0])) throw new Error(`expected 01-00 bg marker at 0x${pos.toString(16)}`);
  const bgX = dv.getUint16(pos + 2, true), bgY = dv.getUint16(pos + 4, true);
  const bgOff = dv.getUint32(pos + 6, true), bgW = dv.getUint16(pos + 10, true), bgH = dv.getUint16(pos + 12, true);
  pos += 14;
  if (bgX !== 0 || bgY !== 0 || bgW !== 368 || bgH !== 448 || !(elemOff + elemLen <= bgOff && bgOff < prevOff)) {
    throw new Error(`bad background descriptor: (${bgX},${bgY}) ${bgW}x${bgH} at 0x${bgOff.toString(16)}`);
  }
  if (bgOff % 4 !== 0) throw new Error(`background offset 0x${bgOff.toString(16)} not 4-byte aligned`);
  const existingBg = assets.get(bgOff);
  if (existingBg) throw new Error(`background and ${existingBg[2]} share offset 0x${bgOff.toString(16)}`);
  assets.set(bgOff, [bgW, bgH, "bg"]);
  const dataStart = bgOff;
  if (ver === 35 && v23U32 !== null && v23U32 !== prevOff - bgOff && v23U32 !== bgOff - 8) {
    throw new Error(`v0x0023 container u32=0x${v23U32.toString(16)} mismatch`);
  }
  const nGroups = groups.length;
  const allZero = (s, e) => {
    for (let i = s; i < e; i++) if (b[i] !== 0) return false;
    return true;
  };
  while (pos < bgOff) {
    if (allZero(pos, bgOff)) {
      if (bgOff - pos > 8) throw new Error(`excessive zero padding before bg at 0x${pos.toString(16)}`);
      break;
    }
    if (ver === 35 && bgOff - pos >= 8 && matchBytes(b, bgOff - 8, V23_TRAILER2) && allZero(pos, bgOff - 8)) {
      if (bgOff - 8 - pos > 8) throw new Error(`excessive zero padding before v0x0023 trailer`);
      break;
    }
    if (b[pos] !== 1) throw new Error(`expected widget marker 0x01 at 0x${pos.toString(16)}`);
    const wt = b[pos + 1];
    seenTypes.add(wt);
    pos += 2;
    if (wt === 0) {
      const ox = dv.getUint16(pos, true), oy = dv.getUint16(pos + 2, true);
      const aoff = dv.getUint32(pos + 4, true), aw = dv.getUint16(pos + 8, true), ah = dv.getUint16(pos + 10, true);
      if (ox + aw > 368 || oy + ah > 448) throw new Error(`overlay_00 leaves screen`);
      regAsset(aoff, aw, ah, `overlay_${pos.toString(16)}`, dataStart);
      pos += 12;
    } else if (wt === 2) {
      if (pos + 32 > bgOff || !allZero(pos + 20, pos + 32)) throw new Error(`bad clock_02 at 0x${pos.toString(16)}`);
      for (let i = 0; i < 4; i++) {
        const g = b[pos + i];
        if (g >= nGroups) throw new Error(`clock_02 missing group ${g}`);
        const x = dv.getUint16(pos + 4 + i * 4, true), y = dv.getUint16(pos + 6 + i * 4, true);
        for (const [, dw, dh] of groups[g]) {
          if (x + dw > 368 || y + dh > 448) throw new Error(`clock_02 digit ${i} leaves screen`);
        }
      }
      pos += 32;
    } else if (wt === 4) {
      const wx = dv.getUint16(pos + 1, true), wy = dv.getUint16(pos + 3, true);
      for (let i = 0; i < 7; i++) {
        const aoff = dv.getUint32(pos + 5 + i * 8, true), aw = dv.getUint16(pos + 9 + i * 8, true), ah = dv.getUint16(pos + 11 + i * 8, true);
        if (wx + aw > 368 || wy + ah > 448) throw new Error(`weekday[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `weekday[${i}]`, dataStart);
      }
      pos += 61;
    } else if (wt === 6 || wt === 7) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448 || !allZero(pos + 6, pos + 24)) throw new Error(`bad counter_0x${wt.toString(16)}`);
      pos += 24;
    } else if (wt === 8) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448 || !allZero(pos + 6, pos + 30) || !allZero(pos + 38, pos + 40)) throw new Error(`bad counter_08`);
      regAsset(dv.getUint32(pos + 30, true), dv.getUint16(pos + 34, true), dv.getUint16(pos + 36, true), "dist_dot", dataStart);
      pos += 40;
    } else if (wt === 9) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448 || !allZero(pos + 6, pos + 15)) throw new Error(`bad counter_09`);
      pos += 15;
    } else if (wt === 10) {
      const hid = b[pos], hx = dv.getUint16(pos + 1, true), hy = dv.getUint16(pos + 3, true);
      const aoff = dv.getUint32(pos + 5, true), aw = dv.getUint16(pos + 9, true), ah = dv.getUint16(pos + 11, true);
      const px = dv.getUint16(pos + 13, true), py = dv.getUint16(pos + 15, true);
      if (hid > 2 || (px !== 65535 || py !== 65535) && (px >= 368 || py >= 448)) throw new Error(`bad hand_0a`);
      if (hx + aw > 368 || hy + ah > 448) throw new Error(`hand_0a leaves screen`);
      regAsset(aoff, aw, ah, `hand[${hid}]`, dataStart);
      pos += 17;
    } else if (wt === 13 || wt === 15 || wt === 24) {
      const g1 = b[pos], g2 = b[pos + 1];
      if (g1 >= nGroups || g2 >= nGroups) throw new Error(`pair_0x${wt.toString(16)} missing group`);
      pos += 10;
    } else if (wt === 14) {
      const mx = dv.getUint16(pos, true), my = dv.getUint16(pos + 2, true);
      for (let i = 0; i < 24; i++) {
        const aoff = dv.getUint32(pos + 4 + i * 8, true), aw = dv.getUint16(pos + 8 + i * 8, true), ah = dv.getUint16(pos + 10 + i * 8, true);
        if (i < 12 || aoff !== 0) {
          if (mx + aw > 368 || my + ah > 448) throw new Error(`month[${i}] leaves screen`);
          regAsset(aoff, aw, ah, `month[${i}]`, dataStart);
        }
      }
      pos += 196;
    } else if (wt === 17) {
      const x1 = dv.getUint16(pos + 1, true), y1 = dv.getUint16(pos + 3, true);
      const x2 = dv.getUint16(pos + 5, true), y2 = dv.getUint16(pos + 7, true);
      for (const [i, ax, ay] of [[0, x1, y1], [1, x2, y2]]) {
        const aoff = dv.getUint32(pos + 9 + i * 8, true), aw = dv.getUint16(pos + 13 + i * 8, true), ah = dv.getUint16(pos + 15 + i * 8, true);
        if (ax + aw > 368 || ay + ah > 448) throw new Error(`ampm[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `ampm[${i}]`, dataStart);
      }
      pos += 25;
    } else if (wt === 18 || wt === 26) {
      const cnt = b[pos + 1], ax = dv.getUint16(pos + 2, true), ay = dv.getUint16(pos + 4, true);
      if (cnt === 0 || pos + 6 + cnt * 8 > bgOff) throw new Error(`bad 0x${wt.toString(16)} count`);
      for (let i = 0; i < cnt; i++) {
        const aoff = dv.getUint32(pos + 6 + i * 8, true), aw = dv.getUint16(pos + 10 + i * 8, true), ah = dv.getUint16(pos + 12 + i * 8, true);
        if (ax + aw > 368 || ay + ah > 448) throw new Error(`0x${wt.toString(16)}[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `w${wt.toString(16)}[${i}]`, dataStart);
      }
      pos += 6 + cnt * 8;
    } else if (wt === 21) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448) throw new Error(`bad batt_15`);
      pos += 6;
    } else if (wt === 27) {
      const cnt = b[pos], wx = dv.getUint16(pos + 1, true), wy = dv.getUint16(pos + 3, true);
      if (cnt === 0 || pos + 5 + cnt * 8 > bgOff) throw new Error(`bad weather_1b`);
      for (let i = 0; i < cnt; i++) {
        const aoff = dv.getUint32(pos + 5 + i * 8, true), aw = dv.getUint16(pos + 9 + i * 8, true), ah = dv.getUint16(pos + 11 + i * 8, true);
        if (wx + aw > 368 || wy + ah > 448) throw new Error(`weather[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `weather[${i}]`, dataStart);
      }
      pos += 5 + cnt * 8;
    } else if (wt === 28) {
      const gid = b[pos], fl = b[pos + 1], tx = dv.getUint16(pos + 2, true), ty = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || tx >= 368 || ty >= 448) throw new Error(`bad temp_1c`);
      for (let i = 0; i < 3; i++) {
        regAsset(dv.getUint32(pos + 6 + i * 8, true), dv.getUint16(pos + 10 + i * 8, true), dv.getUint16(pos + 12 + i * 8, true), `temp[${i}]`, dataStart);
      }
      pos += 30;
    } else if (wt === 30) {
      const rx = dv.getUint16(pos, true), ry = dv.getUint16(pos + 2, true), rw = dv.getUint16(pos + 4, true), rh = dv.getUint16(pos + 6, true);
      if (rx + rw > 368 || ry + rh > 448) throw new Error(`region_1e leaves screen`);
      pos += 10;
    } else if (wt === 31) {
      const sx = dv.getUint16(pos, true), sy = dv.getUint16(pos + 2, true);
      for (let i = 0; i < 2; i++) {
        const aoff = dv.getUint32(pos + 4 + i * 8, true), aw = dv.getUint16(pos + 8 + i * 8, true), ah = dv.getUint16(pos + 10 + i * 8, true);
        if (sx + aw > 368 || sy + ah > 448) throw new Error(`status_1f[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `status_1f[${i}]`, dataStart);
      }
      pos += 20;
    } else if (wt === 35) {
      regAsset(dv.getUint32(pos, true), dv.getUint16(pos + 4, true), dv.getUint16(pos + 6, true), "sep_23", dataStart);
      pos += 8;
    } else {
      throw new Error(`unmapped widget type 0x${wt.toString(16)}`);
    }
  }
  let maxWt = -1;
  for (const t of seenTypes) if (t > maxWt) maxWt = t;
  if (maxWt !== ver) throw new Error(`header ver=0x${ver.toString(16)} != max widget 0x${maxWt.toString(16)}`);
  const sortedOffs = Array.from(assets.keys()).sort((a, b2) => a - b2);
  const ranges = [];
  for (const aoff of sortedOffs) {
    if (aoff < dataStart) throw new Error(`asset offset 0x${aoff.toString(16)} < dataStart`);
    const [aw, ah, label] = assets.get(aoff);
    const aend = decodeRleChecked(b, dv, aoff, aw, ah, label);
    ranges.push([aoff, aend, label]);
  }
  if (ranges[0][0] !== dataStart) throw new Error(`first asset starts at 0x${ranges[0][0].toString(16)} != dataStart`);
  for (let i = 1; i < ranges.length; i++) {
    const gap = ranges[i][0] - ranges[i - 1][1];
    if (gap < 0) throw new Error(`asset overlap: ${ranges[i - 1][2]} > ${ranges[i][2]}`);
    if (gap > 0 && gap < 4) {
      for (let k = ranges[i - 1][1]; k < ranges[i][0]; k++) {
        if (b[k] !== 0 && b[k] !== 255) throw new Error(`junk padding before ${ranges[i][2]}`);
      }
    }
    if (ver !== 35 && gap >= 4) throw new Error(`unclaimed ${gap}-byte gap before ${ranges[i][2]}`);
  }
  let prePrevEnd = prevOff;
  if (prePrevEnd < ranges[ranges.length - 1][1]) throw new Error(`last sprite bleeds into preview`);
  if (ver === 35 && prePrevEnd - ranges[ranges.length - 1][1] >= 8 && matchBytes(b, prePrevEnd - 8, V23_TRAILER2)) {
    prePrevEnd -= 8;
  }
  const preGap = prePrevEnd - ranges[ranges.length - 1][1];
  if (preGap >= 4) throw new Error(`unclaimed bytes before preview`);
  for (let k = ranges[ranges.length - 1][1]; k < prePrevEnd; k++) {
    if (b[k] !== 0 && b[k] !== 255) throw new Error(`junk bytes before preview`);
  }
  const prevEnd = decodeRleChecked(b, dv, prevOff, prevW, prevH, "preview");
  const trail = b.length - prevEnd;
  if (!(trail >= 0 && trail < 4)) throw new Error(`preview ends at 0x${prevEnd.toString(16)} != EOF`);
  for (let k = prevEnd; k < b.length; k++) {
    if (b[k] !== 0 && b[k] !== 255) throw new Error(`dirty EOF padding`);
  }
  return {
    ver,
    size: b.length,
    groups: nGroups,
    uniqueSprites: ranges.length,
    chunks: Math.ceil(b.length / 10240),
    crc16: crc16Local(b)
  };
}

// web/src/lib/builder.ts
var SCREEN_W = 368;
var SCREEN_H = 448;
var PREV_W = 200;
var PREV_H = 243;
var DIGIT_PAD = 4;
var DAYS_SHORT = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
var DAYS_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d", { willReadFrequently: true })];
}
function clampBgOffsets(imgW, imgH, w, h, zoom = 1, ox = 0, oy = 0) {
  const z = Math.max(1, Math.min(3, zoom));
  const scale = Math.max(w / imgW, h / imgH) * z;
  const dw = imgW * scale;
  const dh = imgH * scale;
  const maxX = Math.max(0, (dw - w) / 2);
  const maxY = Math.max(0, (dh - h) / 2);
  return {
    dw,
    dh,
    ox: Math.max(-maxX, Math.min(maxX, ox)),
    oy: Math.max(-maxY, Math.min(maxY, oy))
  };
}
function buildContrastLut(contrast) {
  const c = Math.max(-1, Math.min(1, contrast / 100));
  const lut = new Uint8Array(256);
  const p = 0.45;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let y = x;
    if (c > 0) {
      const power = 1 + c * 1.5;
      const s = x < p ? p * Math.pow(x / p, power) : 1 - (1 - p) * Math.pow((1 - x) / (1 - p), power);
      y = x + (s - x) * (c * 0.85);
    } else if (c < 0) {
      const flat = p + (x - p) * (1 + c * 0.6);
      const lift = 0.06 * -c;
      y = flat * (1 - lift) + lift;
    }
    lut[i] = Math.max(0, Math.min(255, Math.round(y * 255)));
  }
  return lut;
}
function drawBackground(ctx, cfg, w, h) {
  ctx.fillStyle = cfg.bgColor;
  ctx.fillRect(0, 0, w, h);
  if (cfg.bgImage) {
    const img = cfg.bgImage;
    const { dw, dh, ox, oy } = clampBgOffsets(
      img.naturalWidth,
      img.naturalHeight,
      w,
      h,
      cfg.bgZoom ?? 1,
      cfg.bgOffsetX ?? 0,
      cfg.bgOffsetY ?? 0
    );
    const exp = cfg.bgExposure ?? 100;
    const con = cfg.bgContrast ?? 0;
    const sat = cfg.bgSaturation ?? 100;
    const blur = cfg.bgBlur ?? 0;
    const hasFilter = exp !== 100 || sat !== 100 || blur > 0;
    ctx.save();
    if (hasFilter) {
      ctx.filter = `brightness(${exp}%) saturate(${sat}%) blur(${blur}px)`;
    }
    ctx.drawImage(img, (w - dw) / 2 + ox, (h - dh) / 2 + oy, dw, dh);
    ctx.restore();
    if (con !== 0) {
      const lut = buildContrastLut(con);
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = lut[d[i]];
        d[i + 1] = lut[d[i + 1]];
        d[i + 2] = lut[d[i + 2]];
      }
      ctx.putImageData(imgData, 0, 0);
    }
    const vig = Math.max(0, Math.min(100, cfg.bgVignette ?? 0));
    if (vig > 0) {
      const strength = vig / 100 * 0.88;
      const stop = (t) => {
        const v = Math.round(255 * Math.pow(1 - strength * t, 1.35));
        return `rgb(${v},${v},${v})`;
      };
      ctx.save();
      ctx.globalCompositeOperation = "multiply";
      ctx.translate(w / 2, h / 2);
      ctx.scale(1, h / w);
      const r = w * 0.72;
      const grad = ctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r);
      grad.addColorStop(0, "rgb(255,255,255)");
      grad.addColorStop(0.45, stop(0.18));
      grad.addColorStop(0.76, stop(0.58));
      grad.addColorStop(1, stop(1));
      ctx.fillStyle = grad;
      ctx.fillRect(-w / 2, -w / 2, w, w);
      ctx.restore();
    }
  }
  if (cfg.mode === "analog") {
    drawAnalogDial(ctx, cfg, w, h);
  } else if (cfg.mode === "telemetry") {
    drawTelemetryIcons(ctx, cfg);
  }
}
function drawTelemetryIcons(ctx, cfg) {
  const sz = cfg.statIconSize ?? 20;
  const gap = cfg.statIconGap ?? 6;
  const drawIcon = (cx, bottomY, drawPath) => {
    ctx.save();
    ctx.translate(cx - sz / 2, bottomY - sz);
    ctx.scale(sz / 24, sz / 24);
    ctx.fillStyle = cfg.statColor;
    drawPath();
    ctx.restore();
  };
  drawIcon(cfg.stepsX, cfg.stepsY - gap, () => {
    ctx.beginPath();
    ctx.ellipse(8.2, 8.5, 2.7, 4.3, -0.15, 0, Math.PI * 2);
    ctx.ellipse(9.2, 16.2, 2, 2.6, 0.1, 0, Math.PI * 2);
    ctx.ellipse(15.8, 11.5, 2.7, 4.3, 0.15, 0, Math.PI * 2);
    ctx.ellipse(14.8, 19.2, 2, 2.6, -0.1, 0, Math.PI * 2);
    ctx.fill();
  });
  drawIcon(cfg.calX, cfg.calY - gap, () => {
    ctx.beginPath();
    ctx.moveTo(12, 2.5);
    ctx.bezierCurveTo(16.5, 7, 19, 10.5, 19, 14.5);
    ctx.arc(12, 14.5, 7, 0, Math.PI, false);
    ctx.bezierCurveTo(5, 11.5, 7.5, 9, 9, 7);
    ctx.bezierCurveTo(9, 9.5, 10.2, 10.5, 11, 10.5);
    ctx.bezierCurveTo(10.5, 7.5, 11, 5, 12, 2.5);
    ctx.closePath();
    ctx.fill();
  });
}
function drawAnalogDial(ctx, cfg, w, h) {
  const cx = w / 2 + (cfg.dialOffsetX ?? 0);
  const cy = h / 2 + (cfg.dialOffsetY ?? 0);
  const ox = cfg.dialOffsetX ?? 0;
  const oy = cfg.dialOffsetY ?? 0;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, (cfg.dialOpacity ?? 100) / 100));
  ctx.fillStyle = cfg.dialColor;
  ctx.strokeStyle = cfg.dialColor;
  if (cfg.dialStyle === "typography") {
    const dialFontSize = cfg.dialFontSize ?? 112;
    ctx.font = `700 ${dialFontSize}px ${cfg.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    const drawCentered = (text, x, y) => {
      const m = ctx.measureText(text);
      const asc = m.actualBoundingBoxAscent || dialFontSize * 0.72;
      const desc = m.actualBoundingBoxDescent || 0;
      const dx = ((m.actualBoundingBoxLeft || 0) - (m.actualBoundingBoxRight || 0)) / 2;
      ctx.fillText(text, x + dx, y + (asc - desc) / 2);
    };
    drawCentered("12", cx, 78 + oy);
    drawCentered("6", cx, h - 78 + oy);
    drawCentered("9", 64 + ox, cy);
    drawCentered("3", w - 64 + ox, cy);
  } else if (cfg.dialStyle === "ticks") {
    for (let i = 0; i < 60; i++) {
      const ang = i * Math.PI / 30 - Math.PI / 2;
      const major = i % 5 === 0;
      const r1 = major ? 138 : 148;
      const r2 = 160;
      ctx.lineWidth = major ? 4 : 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
      ctx.stroke();
    }
  } else if (cfg.dialStyle === "minimal") {
    for (let i = 0; i < 12; i++) {
      const ang = i * Math.PI / 6 - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * 150, cy + Math.sin(ang) * 150, i % 3 === 0 ? 5 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}
function computeClockCoords(cfg, cellW = cfg.digitW) {
  const pairW = cellW * 2 + cfg.digitGap;
  const x1 = Math.max(0, Math.min(SCREEN_W - pairW, Math.round((SCREEN_W - pairW) / 2) + (cfg.timeX ?? 0)));
  const x2 = x1 + cellW + cfg.digitGap;
  return [x1, cfg.hourY, x2, cfg.hourY, x1, cfg.minY, x2, cfg.minY];
}
function fitDigitLayout(cfg, measureDigit) {
  const maxCellW = Math.max(16, Math.floor((SCREEN_W - cfg.digitGap) / 2));
  const maxCellH = Math.max(16, SCREEN_H - Math.max(cfg.hourY, cfg.minY));
  const measureAll = (size2) => {
    let maxW = 0;
    let maxAscent = 0;
    let maxDescent = 0;
    for (let d = 0; d < 10; d++) {
      const m = measureDigit(size2, String(d));
      maxW = Math.max(maxW, m.left + m.right);
      maxAscent = Math.max(maxAscent, m.ascent);
      maxDescent = Math.max(maxDescent, m.descent);
    }
    return { maxW, maxAscent, maxDescent, maxH: maxAscent + maxDescent };
  };
  let size = cfg.fontSize;
  let box = measureAll(size);
  const cellW = Math.min(maxCellW, Math.max(cfg.digitW, Math.ceil(box.maxW) + DIGIT_PAD * 2));
  const cellH = Math.min(maxCellH, Math.max(cfg.digitH, Math.ceil(box.maxH) + DIGIT_PAD * 2));
  const availW = Math.max(1, cellW - DIGIT_PAD * 2);
  const availH = Math.max(1, cellH - DIGIT_PAD * 2);
  if (box.maxW > availW || box.maxH > availH) {
    const scale = Math.min(
      box.maxW > 0 ? availW / box.maxW : 1,
      box.maxH > 0 ? availH / box.maxH : 1
    );
    size = Math.max(8, Math.floor(size * scale));
    box = measureAll(size);
    while (size > 8 && (box.maxW > availW || box.maxH > availH)) {
      size--;
      box = measureAll(size);
    }
  }
  return { fontSize: size, cellW, cellH, maxAscent: box.maxAscent, maxDescent: box.maxDescent };
}
function measureCanvasDigit(ctx, cfg, size, ch) {
  ctx.font = `${cfg.fontWeight} ${size}px ${cfg.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const m = ctx.measureText(ch);
  return {
    left: m.actualBoundingBoxLeft || m.width / 2,
    right: m.actualBoundingBoxRight || m.width / 2,
    ascent: m.actualBoundingBoxAscent || size * 0.72,
    descent: m.actualBoundingBoxDescent || 0
  };
}
function computeDigitLayout(cfg) {
  const [, ctx] = makeCanvas(1, 1);
  return fitDigitLayout(cfg, (size, ch) => measureCanvasDigit(ctx, cfg, size, ch));
}
function renderDigitCanvas(digit, color, cfg, layout) {
  const [c, ctx] = makeCanvas(layout.cellW, layout.cellH);
  ctx.clearRect(0, 0, layout.cellW, layout.cellH);
  ctx.fillStyle = color;
  const m = measureCanvasDigit(ctx, cfg, layout.fontSize, digit);
  const x = layout.cellW / 2 + (m.left - m.right) / 2;
  const y = (layout.cellH + layout.maxAscent - layout.maxDescent) / 2;
  ctx.fillText(digit, x, y);
  return c;
}
function renderDigitSprite(digit, color, cfg, layout) {
  const c = renderDigitCanvas(String(digit), color, cfg, layout);
  return imageDataToRaw(c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, layout.cellW, layout.cellH));
}
function renderSimpleDigitSprite(digit, color, w, h, fontSize, cfg) {
  const [c, ctx] = makeCanvas(w, h);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = color;
  ctx.font = `600 ${fontSize}px ${cfg.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(digit), w / 2, h / 2);
  return imageDataToRaw(ctx.getImageData(0, 0, w, h));
}
function renderWeekdaySprites(cfg) {
  const labels = cfg.weekdayFull ? DAYS_FULL : DAYS_SHORT;
  const w = Math.min(SCREEN_W, cfg.weekdayFull ? Math.max(180, Math.round(cfg.weekdaySize * 7.5)) : Math.max(96, Math.round(cfg.weekdaySize * 4)));
  const h = Math.max(24, Math.round(cfg.weekdaySize * 1.35));
  const x = Math.max(0, Math.min(SCREEN_W - w, Math.round((SCREEN_W - w) / 2) + (cfg.weekdayX ?? 0)));
  const y = Math.min(SCREEN_H - h, Math.max(0, cfg.weekdayY));
  const sprites = labels.map((text) => {
    const [c, ctx] = makeCanvas(w, h);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = cfg.weekdayColor;
    ctx.font = `600 ${cfg.weekdaySize}px ${cfg.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, w / 2, h / 2);
    return imageDataToRaw(ctx.getImageData(0, 0, w, h));
  });
  return { x, y, sprites };
}
var HAND_TAIL = 16;
function drawHandShape(ctx, len, thick, color, style = "baton") {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (style === "blade") {
    const hw = thick / 2;
    const shoulderY = -Math.max(12, len * 0.22);
    ctx.moveTo(0, -len);
    ctx.lineTo(hw, shoulderY);
    ctx.lineTo(hw * 0.55, HAND_TAIL * 0.35);
    ctx.lineTo(0, HAND_TAIL);
    ctx.lineTo(-hw * 0.55, HAND_TAIL * 0.35);
    ctx.lineTo(-hw, shoulderY);
    ctx.closePath();
  } else if (style === "needle") {
    const tipHalf = Math.max(0.75, thick * 0.14);
    const baseHalf = Math.max(1.5, thick * 0.5);
    const tailHalf = Math.max(1, thick * 0.32);
    ctx.moveTo(-tipHalf, -len);
    ctx.lineTo(tipHalf, -len);
    ctx.lineTo(baseHalf, 0);
    ctx.lineTo(tailHalf, HAND_TAIL);
    ctx.lineTo(-tailHalf, HAND_TAIL);
    ctx.lineTo(-baseHalf, 0);
    ctx.closePath();
  } else {
    ctx.roundRect(-thick / 2, -len, thick, len + HAND_TAIL, thick / 2);
  }
  ctx.fill();
}
function renderHandSprite(len, thick, color, style = "baton") {
  const w = Math.max(6, Math.ceil(thick) + 4);
  const h = len + HAND_TAIL;
  const [c, ctx] = makeCanvas(w, h);
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2, len);
  drawHandShape(ctx, len, thick, color, style);
  ctx.restore();
  return imageDataToRaw(ctx.getImageData(0, 0, w, h));
}
function resolveBatteryBox(_cfg) {
  return null;
}
function drawBatteryFrame(ctx, x, y, w, h, style, color, level) {
  const frac = Math.max(0, Math.min(1, level / 10));
  ctx.save();
  ctx.translate(x, y);
  if (style === "bar") {
    const r = h / 2;
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, r);
    ctx.fill();
    if (frac > 0) {
      ctx.globalAlpha = 1;
      const fw = Math.max(h, Math.round(w * frac));
      ctx.beginPath();
      ctx.roundRect(0, 0, fw, h, r);
      ctx.fill();
    }
  } else {
    const stroke = Math.max(1.5, Math.min(2.5, h * 0.1));
    const nubW = Math.max(2.5, Math.min(5, w * 0.08));
    const nubGap = 1.5;
    const bodyW = w - nubW - nubGap;
    const r = Math.min(4.5, h * 0.22);
    const pad = stroke + 2;
    ctx.strokeStyle = color;
    ctx.lineWidth = stroke;
    ctx.beginPath();
    ctx.roundRect(stroke / 2, stroke / 2, bodyW - stroke, h - stroke, r);
    ctx.stroke();
    const nubH = h * 0.42;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(bodyW + nubGap, (h - nubH) / 2, nubW, nubH, Math.min(2, nubW / 2));
    ctx.fill();
    const innerMaxW = Math.max(0, bodyW - pad * 2);
    const innerH = Math.max(2, h - pad * 2);
    if (frac > 0 && innerMaxW > 0) {
      const fw = Math.max(2, Math.round(innerMaxW * frac));
      ctx.beginPath();
      ctx.roundRect(pad, pad, fw, innerH, Math.max(1, r - 2));
      ctx.fill();
    }
  }
  ctx.restore();
}
function renderBatterySprites(w, h, style, color) {
  const frames = [];
  for (let level = 0; level <= 10; level++) {
    const [c, ctx] = makeCanvas(w, h);
    ctx.clearRect(0, 0, w, h);
    drawBatteryFrame(ctx, 0, 0, w, h, style, color, level);
    frames.push(imageDataToRaw(ctx.getImageData(0, 0, w, h)));
  }
  return frames;
}
function renderCenterPin(color, radius = 7) {
  const r = Math.max(2, Math.min(24, radius));
  const sz = Math.max(18, r * 2 + 4);
  const [c, ctx] = makeCanvas(sz, sz);
  ctx.clearRect(0, 0, sz, sz);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(sz / 2, sz / 2, r, 0, Math.PI * 2);
  ctx.fill();
  return imageDataToRaw(ctx.getImageData(0, 0, sz, sz));
}
function drawDefaultAnimFrame(ctx, ax, ay, sz, accent, frameIdx) {
  const f = (frameIdx % 4 + 4) % 4;
  const cx = ax + sz / 2;
  const cy = ay + sz / 2;
  const r = sz * (0.22 + f * 0.07);
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  const ang = f * Math.PI / 2 - Math.PI / 2;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(cx + Math.cos(ang) * (sz * 0.36), cy + Math.sin(ang) * (sz * 0.36), 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
function renderDefaultAnimFrames(cfg) {
  const sz = cfg.animSize;
  const frames = [];
  for (let f = 0; f < 4; f++) {
    const [c, ctx] = makeCanvas(sz, sz);
    ctx.clearRect(0, 0, sz, sz);
    drawDefaultAnimFrame(ctx, 0, 0, sz, cfg.animAccent, f);
    frames.push(imageDataToRaw(ctx.getImageData(0, 0, sz, sz)));
  }
  return frames;
}
function renderMockFrame(canvas, cfg, timeStr = "1234", layout, animFrameIdx = 0, sec = 35) {
  const ctx = canvas.getContext("2d");
  drawBackground(ctx, cfg, SCREEN_W, SCREEN_H);
  const mode = cfg.mode ?? "digital";
  if (mode === "analog") {
    const sc = cfg;
    const hh = parseInt(timeStr.slice(0, 2), 10) % 12;
    const mm = parseInt(timeStr.slice(2), 10);
    const cx = SCREEN_W / 2;
    const cy = SCREEN_H / 2;
    const style = sc.handStyle ?? "baton";
    const drawHand = (deg, len, thick, color) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(deg * Math.PI / 180);
      drawHandShape(ctx, len, thick, color, style);
      ctx.restore();
    };
    drawHand(hh * 30 + mm * 0.5, sc.hourHandLen ?? 108, sc.hourHandWidth ?? 12, sc.hourHandColor);
    drawHand(mm * 6, sc.minHandLen ?? 152, sc.minHandWidth ?? 8, sc.minHandColor);
    if (sc.showSecHand) drawHand(sec % 60 * 6, sc.secHandLen ?? 166, sc.secHandWidth ?? 4, sc.secHandColor);
    ctx.fillStyle = sc.centerDotColor || (sc.showSecHand ? sc.secHandColor : sc.hourHandColor);
    ctx.beginPath();
    ctx.arc(cx, cy, sc.centerDotSize ?? 7, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (mode === "animated") {
    const sc = cfg;
    const sz = sc.animSize;
    const ax = Math.max(0, Math.min(SCREEN_W - sz, Math.round((SCREEN_W - sz) / 2) + (sc.animX ?? 0)));
    const ay = Math.min(SCREEN_H - sz, Math.max(0, sc.animY));
    if (sc.animFrames.length > 0) {
      ctx.drawImage(sc.animFrames[animFrameIdx % sc.animFrames.length], ax, ay, sz, sz);
    } else {
      drawDefaultAnimFrame(ctx, ax, ay, sz, sc.animAccent, animFrameIdx);
    }
  }
  if (mode === "weekday" || mode === "telemetry" || mode === "animated") {
    const sc = cfg;
    ctx.fillStyle = sc.weekdayColor;
    ctx.font = `600 ${sc.weekdaySize}px ${sc.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const w = Math.min(SCREEN_W, sc.weekdayFull ? Math.max(180, Math.round(sc.weekdaySize * 7.5)) : Math.max(96, Math.round(sc.weekdaySize * 4)));
    const h = Math.max(24, Math.round(sc.weekdaySize * 1.35));
    const wx = Math.max(0, Math.min(SCREEN_W - w, Math.round((SCREEN_W - w) / 2) + (sc.weekdayX ?? 0)));
    ctx.fillText(sc.weekdayFull ? DAYS_FULL[3] : DAYS_SHORT[3], wx + w / 2, sc.weekdayY + h / 2);
  }
  const resolved = layout ?? computeDigitLayout(cfg);
  const xy = computeClockCoords(cfg, resolved.cellW);
  for (let i = 0; i < 4; i++) {
    const color = i < 2 ? cfg.hourColor : cfg.minColor;
    const sprite = renderDigitCanvas(timeStr[i], color, cfg, resolved);
    ctx.drawImage(sprite, xy[i * 2], xy[i * 2 + 1]);
  }
  if (mode === "telemetry") {
    const sc = cfg;
    const bat = resolveBatteryBox(sc);
    if (bat) {
      drawBatteryFrame(ctx, bat.x, bat.y, bat.w, bat.h, bat.style, sc.batteryColor || sc.statColor, 7);
    }
    ctx.fillStyle = sc.statColor;
    ctx.font = `600 ${sc.statSize}px ${sc.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText("8420", sc.stepsX, sc.stepsY);
    ctx.fillText("312", sc.calX, sc.calY);
  }
}
async function buildFace(cfg) {
  const [bgCanvas, bgCtx] = makeCanvas(SCREEN_W, SCREEN_H);
  drawBackground(bgCtx, cfg, SCREEN_W, SCREEN_H);
  const bgSprite = imageDataToRaw(bgCtx.getImageData(0, 0, SCREEN_W, SCREEN_H));
  const layout = cfg.mode === "analog" ? void 0 : computeDigitLayout(cfg);
  const [mockCanvas] = makeCanvas(SCREEN_W, SCREEN_H);
  renderMockFrame(mockCanvas, cfg, "1009", layout);
  const [prevCanvas, prevCtx] = makeCanvas(PREV_W, PREV_H);
  prevCtx.drawImage(mockCanvas, 0, 0, PREV_W, PREV_H);
  const prevSprite = imageDataToRaw(prevCtx.getImageData(0, 0, PREV_W, PREV_H));
  const sprites = [bgSprite];
  const groups = [];
  const widgets = [];
  let ver = 2;
  let prefix;
  if (cfg.mode === "analog") {
    ver = 10;
    const cx = SCREEN_W / 2;
    const cy = SCREEN_H / 2;
    const hLen = cfg.hourHandLen ?? 108;
    const hW = cfg.hourHandWidth ?? 12;
    const mLen = cfg.minHandLen ?? 152;
    const mW = cfg.minHandWidth ?? 8;
    const sLen = cfg.secHandLen ?? 166;
    const sW = cfg.secHandWidth ?? 4;
    const hStyle = cfg.handStyle ?? "baton";
    const hSp = renderHandSprite(hLen, hW, cfg.hourHandColor, hStyle);
    const mSp = renderHandSprite(mLen, mW, cfg.minHandColor, hStyle);
    const hId = sprites.length;
    sprites.push(hSp);
    const mId = sprites.length;
    sprites.push(mSp);
    widgets.push({ type: 10, handId: 0, x: Math.round(cx - hSp.w / 2), y: cy - hLen, sprite: hId, pivot: [cx, cy] });
    widgets.push({ type: 10, handId: 1, x: Math.round(cx - mSp.w / 2), y: cy - mLen, sprite: mId, pivot: [cx, cy] });
    if (cfg.showSecHand) {
      const sSp = renderHandSprite(sLen, sW, cfg.secHandColor, hStyle);
      const sId = sprites.length;
      sprites.push(sSp);
      widgets.push({ type: 10, handId: 2, x: Math.round(cx - sSp.w / 2), y: cy - sLen, sprite: sId, pivot: [cx, cy] });
    }
    const pinSp = renderCenterPin(cfg.centerDotColor || (cfg.showSecHand ? cfg.secHandColor : cfg.hourHandColor), cfg.centerDotSize ?? 7);
    const pinId = sprites.length;
    sprites.push(pinSp);
    widgets.push({ type: 0, x: Math.round(cx - pinSp.w / 2), y: Math.round(cy - pinSp.h / 2), sprite: pinId });
  } else {
    const g0 = [];
    for (let d = 0; d < 10; d++) {
      g0.push(sprites.length);
      sprites.push(renderDigitSprite(d, cfg.hourColor, cfg, layout));
    }
    const g1 = [];
    for (let d = 0; d < 10; d++) {
      g1.push(sprites.length);
      sprites.push(renderDigitSprite(d, cfg.minColor, cfg, layout));
    }
    groups.push({ gid: 0, digits: g0 }, { gid: 1, digits: g1 });
    if (cfg.mode === "weekday" || cfg.mode === "telemetry" || cfg.mode === "animated") {
      const wd = renderWeekdaySprites(cfg);
      const wdIds = wd.sprites.map((sp) => {
        const id = sprites.length;
        sprites.push(sp);
        return id;
      });
      widgets.push({ type: 4, flag: 1, x: wd.x, y: wd.y, sprites: wdIds });
      ver = 4;
    }
    if (cfg.mode === "animated") {
      ver = 26;
      prefix = new Uint8Array([0, 2, 0, 0]);
      const sz = cfg.animSize;
      const frameSprites = cfg.animFrames.length > 0 ? cfg.animFrames.map((img) => {
        const [c, ctx] = makeCanvas(sz, sz);
        ctx.clearRect(0, 0, sz, sz);
        ctx.drawImage(img, 0, 0, sz, sz);
        return imageDataToRaw(ctx.getImageData(0, 0, sz, sz));
      }) : renderDefaultAnimFrames(cfg);
      const animIds = frameSprites.map((sp) => {
        const id = sprites.length;
        sprites.push(sp);
        return id;
      });
      widgets.push({
        type: 26,
        unk: 0,
        x: Math.max(0, Math.min(SCREEN_W - sz, Math.round((SCREEN_W - sz) / 2) + (cfg.animX ?? 0))),
        y: Math.min(SCREEN_H - sz, Math.max(0, cfg.animY)),
        sprites: animIds
      });
    }
    widgets.push({ type: 2, groups: [0, 0, 1, 1], xy: computeClockCoords(cfg, layout.cellW) });
    if (cfg.mode === "telemetry") {
      ver = 9;
      const sw = Math.max(12, Math.round(cfg.statSize * 0.65));
      const sh = Math.max(16, Math.round(cfg.statSize * 1.15));
      const g2 = [];
      for (let d = 0; d < 10; d++) {
        g2.push(sprites.length);
        sprites.push(renderSimpleDigitSprite(d, cfg.statColor, sw, sh, cfg.statSize, cfg));
      }
      groups.push({ gid: 2, digits: g2 });
      widgets.push({ type: 7, gid: 2, align: 2, x: cfg.stepsX, y: cfg.stepsY });
      widgets.push({ type: 9, gid: 2, align: 2, x: cfg.calX, y: cfg.calY });
      const bat = resolveBatteryBox(cfg);
      if (bat) {
        ver = 18;
        const batSprites = renderBatterySprites(bat.w, bat.h, bat.style, cfg.batteryColor || cfg.statColor);
        const batIds = batSprites.map((sp) => {
          const id = sprites.length;
          sprites.push(sp);
          return id;
        });
        widgets.push({ type: 18, unk: 6, x: bat.x, y: bat.y, sprites: batIds });
      }
    }
  }
  const spec = {
    ver,
    prefix,
    groups,
    bg: { x: 0, y: 0, sprite: 0 },
    widgets,
    sprites,
    preview: prevSprite
  };
  const bin = compileFace(spec);
  const report = simulateWatch(bin);
  const sha256 = await sha256Hex(bin);
  return { bin, sha256, report };
}

// archive/entry_hand.ts
function defaultConfig(mode) {
  const cfg = {
    mode,
    bgColor: "#080808",
    bgImage: null,
    bgZoom: 1,
    bgOffsetX: 0,
    bgOffsetY: 0,
    bgExposure: 100,
    bgContrast: 0,
    bgSaturation: 100,
    bgBlur: 0,
    bgVignette: 0,
    fontFamily: '"Unbounded", sans-serif',
    fontWeight: 700,
    fontSize: 136,
    hourColor: "#f4f4f5",
    minColor: "#f59e0b",
    digitW: 136,
    digitH: 144,
    timeX: 0,
    hourY: 92,
    minY: 226,
    digitGap: 14,
    weekdayColor: "#a1a1aa",
    weekdaySize: 24,
    weekdayY: 24,
    weekdayFull: true,
    statColor: "#4ade80",
    statSize: 24,
    statIconSize: 20,
    statIconGap: 6,
    stepsX: 110,
    stepsY: 376,
    calX: 258,
    calY: 376,
    dialStyle: "typography",
    dialColor: "#27272a",
    hourHandColor: "#f4f4f5",
    minHandColor: "#f4f4f5",
    secHandColor: "#f59e0b",
    centerDotColor: "#f59e0b",
    showSecHand: true,
    animFrames: [],
    animAccent: "#f59e0b",
    animX: 0,
    animY: 24,
    animSize: 120
  };
  if (mode === "animated") {
    cfg.fontSize = 96;
    cfg.digitW = 76;
    cfg.digitH = 104;
    cfg.weekdayY = 160;
    cfg.weekdaySize = 24;
    cfg.hourY = 204;
    cfg.minY = 316;
    cfg.animX = 0;
    cfg.animY = 24;
    cfg.animSize = 120;
  } else if (mode === "telemetry") {
    cfg.fontSize = 112;
    cfg.digitW = 88;
    cfg.digitH = 120;
    cfg.weekdayY = 26;
    cfg.weekdaySize = 24;
    cfg.hourY = 78;
    cfg.minY = 208;
    cfg.statSize = 24;
    cfg.statIconSize = 20;
    cfg.statIconGap = 6;
    cfg.stepsX = 110;
    cfg.stepsY = 376;
    cfg.calX = 258;
    cfg.calY = 376;
  } else if (mode === "weekday") {
    cfg.fontSize = 120;
    cfg.digitW = 94;
    cfg.digitH = 130;
    cfg.weekdayY = 30;
    cfg.weekdaySize = 24;
    cfg.hourY = 86;
    cfg.minY = 248;
  }
  return cfg;
}
function toBase64(bytes) {
  let s = "";
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
  }
  return btoa(s);
}
async function main() {
  const mode = new URLSearchParams(location.search).get("mode") || "digital";
  try {
    let fontLoaded = false;
    try {
      await document.fonts?.load('700 136px "Unbounded"', "0123456789");
      await document.fonts?.ready;
      fontLoaded = Array.from(document.fonts || []).some(
        (f) => f.family.replace(/["']/g, "") === "Unbounded" && f.status === "loaded"
      );
    } catch {
      fontLoaded = false;
    }
    const cfg = defaultConfig(mode);
    const hand = new URLSearchParams(location.search).get("hand");
    if (hand === "blade" || hand === "needle" || hand === "baton") cfg.handStyle = hand;
    const out = await buildFace(cfg);
    const report = simulateWatch(out.bin);
    const canvas = document.createElement("canvas");
    canvas.width = SCREEN_W;
    canvas.height = SCREEN_H;
    renderMockFrame(canvas, cfg, "1234");
    const previewDataUrl = canvas.toDataURL("image/png");
    await fetch("/__save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ok: true,
        mode,
        builder: "web/src/lib/builder.ts#buildFace",
        fontLoaded,
        fontFamily: cfg.fontFamily,
        userAgent: navigator.userAgent,
        sha256: out.sha256,
        report,
        binBase64: toBase64(out.bin),
        previewDataUrl
      })
    });
  } catch (err) {
    await fetch("/__save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ok: false,
        mode,
        error: err instanceof Error ? err.stack || err.message : String(err)
      })
    });
  }
}
void main();
