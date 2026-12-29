/** Standalone read-back gatekeeper (exact TypeScript port of tools/verify_face.py).
 *  Zero compiler imports — parses raw bytes from offset 0 independently. */

export const SUPPORTED_VERSIONS = new Set([0x0002, 0x0004, 0x0007, 0x0009, 0x000a, 0x000d, 0x0012, 0x001a, 0x0023]);
export const MAX_SLOT7_BYTES = 1_572_864;
const V23_TRAILER = [0x04, 0x00, 0x80, 0x00, 0x01, 0x00, 0x00, 0x00];

export interface VerifyReport {
  ver: number;
  size: number;
  groups: number;
  uniqueSprites: number;
  chunks: number;
  crc16: number;
}

function crc16Local(data: Uint8Array): number {
  let crc = 0xfeea;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function decodeRleChecked(b: Uint8Array, dv: DataView, off: number, w: number, h: number, label: string): number {
  if (!(w > 0 && w <= 448 && h > 0 && h <= 448)) throw new Error(`${label}: invalid dims ${w}x${h}`);
  if (off < 0 || off + h * 4 > b.length) throw new Error(`${label}: row table out of bounds (off=0x${off.toString(16)})`);

  const expectedStart = h * 4;
  let prevEnd = expectedStart;
  for (let y = 0; y < h; y++) {
    const relLo = dv.getUint16(off + y * 4, true);
    const packed = dv.getUint16(off + y * 4 + 2, true);
    const rel = relLo | ((packed & 0x1f) << 16);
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
      const cnt = c & 0x7f;
      if (cnt === 0) throw new Error(`${label}: row ${y} zero-length RLE run`);
      if (c & 0x80) {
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

function matchBytes(b: Uint8Array, pos: number, seq: number[]): boolean {
  if (pos + seq.length > b.length) return false;
  for (let i = 0; i < seq.length; i++) if (b[pos + i] !== seq[i]) return false;
  return true;
}

export function simulateWatch(b: Uint8Array): VerifyReport {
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
  if (elemOff !== 0x00 && elemOff !== 0x10) throw new Error(`elem_off=0x${elemOff.toString(16)} not in (0x00, 0x10)`);
  if (elemOff === 0x00 && elemLen !== 0x10) throw new Error(`pure-analog elem_off=0x00 expects elem_len=0x10`);
  if (prevW !== 200 || prevH !== 243) throw new Error(`unexpected preview dims ${prevW}x${prevH} (expected 200x243)`);
  if (!(elemOff + elemLen < prevOff && prevOff < b.length)) throw new Error(`bad header offsets`);

  const groups: Array<Array<[number, number, number]>> = [];
  const assets = new Map<number, [number, number, string]>();
  const regAsset = (aoff: number, aw: number, ah: number, label: string, minOff: number) => {
    if (!(minOff <= aoff && aoff < prevOff)) throw new Error(`${label} offset 0x${aoff.toString(16)} out of range`);
    const prev = assets.get(aoff);
    if (prev && (prev[0] !== aw || prev[1] !== ah)) throw new Error(`${label} conflicting dims at 0x${aoff.toString(16)}`);
    if (!prev) assets.set(aoff, [aw, ah, label]);
  };

  const seenTypes = new Set<number>();
  let v23U32: number | null = null;
  let pos: number;

  if (elemOff === 0x00) {
    pos = 0x10;
    if (ver === 0x0023) {
      if (!matchBytes(b, pos, [0x01, 0x23]) || !matchBytes(b, pos + 6, [0x01, 0x00, 0x01, 0x00, 0x01, 0x00])) {
        throw new Error(`invalid pure-analog v0x0023 header at 0x${pos.toString(16)}`);
      }
      v23U32 = dv.getUint32(pos + 2, true);
      seenTypes.add(0x23);
      pos += 10;
    }
  } else {
    pos = elemOff;
    if (b[pos] !== 0x01 || b[pos + 1] !== 0x01) {
      if (ver === 0x001a && matchBytes(b, pos, [0x00, 0x02, 0x00, 0x00])) pos += 4;
      else throw new Error(`unexpected element table prefix at 0x${pos.toString(16)}`);
    }
    while (b[pos] === 0x01 && b[pos + 1] === 0x01) {
      const g = groups.length;
      pos += 3;
      const entries: Array<[number, number, number]> = [];
      for (let d = 0; d < 10; d++) {
        const aoff = dv.getUint32(pos, true), aw = dv.getUint16(pos + 4, true), ah = dv.getUint16(pos + 6, true);
        regAsset(aoff, aw, ah, `g${g}[${d}]`, elemOff + elemLen);
        entries.push([aoff, aw, ah]);
        pos += 8;
      }
      groups.push(entries);
    }
    if (groups.length === 0) throw new Error('no digit groups found');
    if (ver === 0x0023) {
      if (!matchBytes(b, pos, [0x00, 0x00, 0x01, 0x23]) || !matchBytes(b, pos + 8, [0x01, 0x00, 0x01, 0x00, 0x01, 0x00])) {
        throw new Error(`invalid v0x0023 container header at 0x${pos.toString(16)}`);
      }
      v23U32 = dv.getUint32(pos + 4, true);
      seenTypes.add(0x23);
      pos += 12;
    } else {
      if (!matchBytes(b, pos, [0x00, 0x00, 0x01, 0x00])) throw new Error(`expected 00-00-01-00 at 0x${pos.toString(16)}`);
      pos += 2;
    }
  }

  if (!matchBytes(b, pos, [0x01, 0x00])) throw new Error(`expected 01-00 bg marker at 0x${pos.toString(16)}`);
  const bgX = dv.getUint16(pos + 2, true), bgY = dv.getUint16(pos + 4, true);
  const bgOff = dv.getUint32(pos + 6, true), bgW = dv.getUint16(pos + 10, true), bgH = dv.getUint16(pos + 12, true);
  pos += 14;
  if (bgX !== 0 || bgY !== 0 || bgW !== 368 || bgH !== 448 || !(elemOff + elemLen <= bgOff && bgOff < prevOff)) {
    throw new Error(`bad background descriptor: (${bgX},${bgY}) ${bgW}x${bgH} at 0x${bgOff.toString(16)}`);
  }
  if (bgOff % 4 !== 0) throw new Error(`background offset 0x${bgOff.toString(16)} not 4-byte aligned`);
  const existingBg = assets.get(bgOff);
  if (existingBg) throw new Error(`background and ${existingBg[2]} share offset 0x${bgOff.toString(16)}`);
  assets.set(bgOff, [bgW, bgH, 'bg']);
  const dataStart = bgOff;

  if (ver === 0x0023 && v23U32 !== null && v23U32 !== prevOff - bgOff && v23U32 !== bgOff - 8) {
    throw new Error(`v0x0023 container u32=0x${v23U32.toString(16)} mismatch`);
  }

  const nGroups = groups.length;
  const allZero = (s: number, e: number) => {
    for (let i = s; i < e; i++) if (b[i] !== 0) return false;
    return true;
  };

  while (pos < bgOff) {
    if (allZero(pos, bgOff)) {
      if (bgOff - pos > 8) throw new Error(`excessive zero padding before bg at 0x${pos.toString(16)}`);
      break;
    }
    if (ver === 0x0023 && bgOff - pos >= 8 && matchBytes(b, bgOff - 8, V23_TRAILER) && allZero(pos, bgOff - 8)) {
      if (bgOff - 8 - pos > 8) throw new Error(`excessive zero padding before v0x0023 trailer`);
      break;
    }
    if (b[pos] !== 0x01) throw new Error(`expected widget marker 0x01 at 0x${pos.toString(16)}`);
    const wt = b[pos + 1];
    seenTypes.add(wt);
    pos += 2;

    if (wt === 0x00) {
      const ox = dv.getUint16(pos, true), oy = dv.getUint16(pos + 2, true);
      const aoff = dv.getUint32(pos + 4, true), aw = dv.getUint16(pos + 8, true), ah = dv.getUint16(pos + 10, true);
      if (ox + aw > 368 || oy + ah > 448) throw new Error(`overlay_00 leaves screen`);
      regAsset(aoff, aw, ah, `overlay_${pos.toString(16)}`, dataStart);
      pos += 12;
    } else if (wt === 0x02) {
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
    } else if (wt === 0x04) {
      const wx = dv.getUint16(pos + 1, true), wy = dv.getUint16(pos + 3, true);
      for (let i = 0; i < 7; i++) {
        const aoff = dv.getUint32(pos + 5 + i * 8, true), aw = dv.getUint16(pos + 9 + i * 8, true), ah = dv.getUint16(pos + 11 + i * 8, true);
        if (wx + aw > 368 || wy + ah > 448) throw new Error(`weekday[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `weekday[${i}]`, dataStart);
      }
      pos += 61;
    } else if (wt === 0x06 || wt === 0x07) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448 || !allZero(pos + 6, pos + 24)) throw new Error(`bad counter_0x${wt.toString(16)}`);
      pos += 24;
    } else if (wt === 0x08) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448 || !allZero(pos + 6, pos + 30) || !allZero(pos + 38, pos + 40)) throw new Error(`bad counter_08`);
      regAsset(dv.getUint32(pos + 30, true), dv.getUint16(pos + 34, true), dv.getUint16(pos + 36, true), 'dist_dot', dataStart);
      pos += 40;
    } else if (wt === 0x09) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448 || !allZero(pos + 6, pos + 15)) throw new Error(`bad counter_09`);
      pos += 15;
    } else if (wt === 0x0a) {
      const hid = b[pos], hx = dv.getUint16(pos + 1, true), hy = dv.getUint16(pos + 3, true);
      const aoff = dv.getUint32(pos + 5, true), aw = dv.getUint16(pos + 9, true), ah = dv.getUint16(pos + 11, true);
      const px = dv.getUint16(pos + 13, true), py = dv.getUint16(pos + 15, true);
      if (hid > 2 || ((px !== 0xffff || py !== 0xffff) && (px >= 368 || py >= 448))) throw new Error(`bad hand_0a`);
      if (hx + aw > 368 || hy + ah > 448) throw new Error(`hand_0a leaves screen`);
      regAsset(aoff, aw, ah, `hand[${hid}]`, dataStart);
      pos += 17;
    } else if (wt === 0x0d || wt === 0x0f || wt === 0x18) {
      const g1 = b[pos], g2 = b[pos + 1];
      if (g1 >= nGroups || g2 >= nGroups) throw new Error(`pair_0x${wt.toString(16)} missing group`);
      pos += 10;
    } else if (wt === 0x0e) {
      const mx = dv.getUint16(pos, true), my = dv.getUint16(pos + 2, true);
      for (let i = 0; i < 24; i++) {
        const aoff = dv.getUint32(pos + 4 + i * 8, true), aw = dv.getUint16(pos + 8 + i * 8, true), ah = dv.getUint16(pos + 10 + i * 8, true);
        if (i < 12 || aoff !== 0) {
          if (mx + aw > 368 || my + ah > 448) throw new Error(`month[${i}] leaves screen`);
          regAsset(aoff, aw, ah, `month[${i}]`, dataStart);
        }
      }
      pos += 196;
    } else if (wt === 0x11) {
      const x1 = dv.getUint16(pos + 1, true), y1 = dv.getUint16(pos + 3, true);
      const x2 = dv.getUint16(pos + 5, true), y2 = dv.getUint16(pos + 7, true);
      for (const [i, ax, ay] of [[0, x1, y1], [1, x2, y2]] as const) {
        const aoff = dv.getUint32(pos + 9 + i * 8, true), aw = dv.getUint16(pos + 13 + i * 8, true), ah = dv.getUint16(pos + 15 + i * 8, true);
        if (ax + aw > 368 || ay + ah > 448) throw new Error(`ampm[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `ampm[${i}]`, dataStart);
      }
      pos += 25;
    } else if (wt === 0x12 || wt === 0x1a) {
      const cnt = b[pos + 1], ax = dv.getUint16(pos + 2, true), ay = dv.getUint16(pos + 4, true);
      if (cnt === 0 || pos + 6 + cnt * 8 > bgOff) throw new Error(`bad 0x${wt.toString(16)} count`);
      for (let i = 0; i < cnt; i++) {
        const aoff = dv.getUint32(pos + 6 + i * 8, true), aw = dv.getUint16(pos + 10 + i * 8, true), ah = dv.getUint16(pos + 12 + i * 8, true);
        if (ax + aw > 368 || ay + ah > 448) throw new Error(`0x${wt.toString(16)}[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `w${wt.toString(16)}[${i}]`, dataStart);
      }
      pos += 6 + cnt * 8;
    } else if (wt === 0x15) {
      const gid = b[pos], fl = b[pos + 1], cx = dv.getUint16(pos + 2, true), cy = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || cx >= 368 || cy >= 448) throw new Error(`bad batt_15`);
      pos += 6;
    } else if (wt === 0x1b) {
      const cnt = b[pos], wx = dv.getUint16(pos + 1, true), wy = dv.getUint16(pos + 3, true);
      if (cnt === 0 || pos + 5 + cnt * 8 > bgOff) throw new Error(`bad weather_1b`);
      for (let i = 0; i < cnt; i++) {
        const aoff = dv.getUint32(pos + 5 + i * 8, true), aw = dv.getUint16(pos + 9 + i * 8, true), ah = dv.getUint16(pos + 11 + i * 8, true);
        if (wx + aw > 368 || wy + ah > 448) throw new Error(`weather[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `weather[${i}]`, dataStart);
      }
      pos += 5 + cnt * 8;
    } else if (wt === 0x1c) {
      const gid = b[pos], fl = b[pos + 1], tx = dv.getUint16(pos + 2, true), ty = dv.getUint16(pos + 4, true);
      if (gid >= nGroups || fl > 2 || tx >= 368 || ty >= 448) throw new Error(`bad temp_1c`);
      for (let i = 0; i < 3; i++) {
        regAsset(dv.getUint32(pos + 6 + i * 8, true), dv.getUint16(pos + 10 + i * 8, true), dv.getUint16(pos + 12 + i * 8, true), `temp[${i}]`, dataStart);
      }
      pos += 30;
    } else if (wt === 0x1e) {
      const rx = dv.getUint16(pos, true), ry = dv.getUint16(pos + 2, true), rw = dv.getUint16(pos + 4, true), rh = dv.getUint16(pos + 6, true);
      if (rx + rw > 368 || ry + rh > 448) throw new Error(`region_1e leaves screen`);
      pos += 10;
    } else if (wt === 0x1f) {
      const sx = dv.getUint16(pos, true), sy = dv.getUint16(pos + 2, true);
      for (let i = 0; i < 2; i++) {
        const aoff = dv.getUint32(pos + 4 + i * 8, true), aw = dv.getUint16(pos + 8 + i * 8, true), ah = dv.getUint16(pos + 10 + i * 8, true);
        if (sx + aw > 368 || sy + ah > 448) throw new Error(`status_1f[${i}] leaves screen`);
        regAsset(aoff, aw, ah, `status_1f[${i}]`, dataStart);
      }
      pos += 20;
    } else if (wt === 0x23) {
      regAsset(dv.getUint32(pos, true), dv.getUint16(pos + 4, true), dv.getUint16(pos + 6, true), 'sep_23', dataStart);
      pos += 8;
    } else {
      throw new Error(`unmapped widget type 0x${wt.toString(16)}`);
    }
  }

  let maxWt = -1;
  for (const t of seenTypes) if (t > maxWt) maxWt = t;
  if (maxWt !== ver) throw new Error(`header ver=0x${ver.toString(16)} != max widget 0x${maxWt.toString(16)}`);

  const sortedOffs = Array.from(assets.keys()).sort((a, b) => a - b);
  const ranges: Array<[number, number, string]> = [];
  for (const aoff of sortedOffs) {
    if (aoff < dataStart) throw new Error(`asset offset 0x${aoff.toString(16)} < dataStart`);
    const [aw, ah, label] = assets.get(aoff)!;
    const aend = decodeRleChecked(b, dv, aoff, aw, ah, label);
    ranges.push([aoff, aend, label]);
  }
  if (ranges[0][0] !== dataStart) throw new Error(`first asset starts at 0x${ranges[0][0].toString(16)} != dataStart`);
  for (let i = 1; i < ranges.length; i++) {
    const gap = ranges[i][0] - ranges[i - 1][1];
    if (gap < 0) throw new Error(`asset overlap: ${ranges[i - 1][2]} > ${ranges[i][2]}`);
    if (gap > 0 && gap < 4) {
      for (let k = ranges[i - 1][1]; k < ranges[i][0]; k++) {
        if (b[k] !== 0x00 && b[k] !== 0xff) throw new Error(`junk padding before ${ranges[i][2]}`);
      }
    }
    if (ver !== 0x0023 && gap >= 4) throw new Error(`unclaimed ${gap}-byte gap before ${ranges[i][2]}`);
  }

  let prePrevEnd = prevOff;
  if (prePrevEnd < ranges[ranges.length - 1][1]) throw new Error(`last sprite bleeds into preview`);
  if (ver === 0x0023 && prePrevEnd - ranges[ranges.length - 1][1] >= 8 && matchBytes(b, prePrevEnd - 8, V23_TRAILER)) {
    prePrevEnd -= 8;
  }
  const preGap = prePrevEnd - ranges[ranges.length - 1][1];
  if (preGap >= 4) throw new Error(`unclaimed bytes before preview`);
  for (let k = ranges[ranges.length - 1][1]; k < prePrevEnd; k++) {
    if (b[k] !== 0x00 && b[k] !== 0xff) throw new Error(`junk bytes before preview`);
  }

  const prevEnd = decodeRleChecked(b, dv, prevOff, prevW, prevH, 'preview');
  const trail = b.length - prevEnd;
  if (!(trail >= 0 && trail < 4)) throw new Error(`preview ends at 0x${prevEnd.toString(16)} != EOF`);
  for (let k = prevEnd; k < b.length; k++) {
    if (b[k] !== 0x00 && b[k] !== 0xff) throw new Error(`dirty EOF padding`);
  }

  return {
    ver,
    size: b.length,
    groups: nGroups,
    uniqueSprites: ranges.length,
    chunks: Math.ceil(b.length / 10240),
    crc16: crc16Local(b),
  };
}
