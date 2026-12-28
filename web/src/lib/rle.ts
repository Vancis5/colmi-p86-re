/** MoYoung P86 PackBits ARGB8565 RLE codec (min_rep=3, 21-bit row offsets) + CRC-16. */

export interface RawSprite {
  w: number;
  h: number;
  /** Flat array of w * h * 3 bytes: [alpha, rgb565_hi, rgb565_lo] per pixel. */
  pixels: Uint8Array;
  gap?: Uint8Array;
}

export function crc16Moyoung(data: Uint8Array): number {
  let crc = 0xfeea;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = new Uint8Array(data).buffer;
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function imageDataToRaw(img: { width: number; height: number; data: Uint8ClampedArray }): RawSprite {
  const { width: w, height: h, data } = img;
  const pixels = new Uint8Array(w * h * 3);
  for (let i = 0, o = 0; i < data.length; i += 4, o += 3) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const a = data[i + 3];
    const v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    pixels[o] = a;
    pixels[o + 1] = (v >> 8) & 0xff;
    pixels[o + 2] = v & 0xff;
  }
  return { w, h, pixels };
}

export function decodeRleRaw(b: Uint8Array, off: number, w: number, h: number): { pixels: Uint8Array; end: number } {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const pixels = new Uint8Array(w * h * 3);
  let out = 0;
  let rel = h * 4;
  let rlen = 0;
  for (let y = 0; y < h; y++) {
    const relLo = dv.getUint16(off + y * 4, true);
    const packed = dv.getUint16(off + y * 4 + 2, true);
    rel = relLo | ((packed & 0x1f) << 16);
    rlen = packed >> 5;
    let p = off + rel;
    const end = p + rlen;
    while (p < end) {
      const c = b[p++];
      const cnt = c & 0x7f;
      if (c & 0x80) {
        const a = b[p++], hi = b[p++], lo = b[p++];
        for (let k = 0; k < cnt; k++) {
          pixels[out++] = a;
          pixels[out++] = hi;
          pixels[out++] = lo;
        }
      } else {
        const bytes = cnt * 3;
        pixels.set(b.subarray(p, p + bytes), out);
        p += bytes;
        out += bytes;
      }
    }
  }
  return { pixels, end: off + rel + rlen };
}

function pxEq(pix: Uint8Array, a: number, b: number): boolean {
  const oa = a * 3;
  const ob = b * 3;
  return pix[oa] === pix[ob] && pix[oa + 1] === pix[ob + 1] && pix[oa + 2] === pix[ob + 2];
}

export function encodeRleRaw(w: number, h: number, pixels: Uint8Array): Uint8Array {
  const tbl = new Uint8Array(h * 4);
  const dv = new DataView(tbl.buffer);
  const chunks: Uint8Array[] = [];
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
        rowBuf[ro++] = 0x80 | (j - i);
        const o = (rowBase + i) * 3;
        rowBuf[ro++] = pixels[o];
        rowBuf[ro++] = pixels[o + 1];
        rowBuf[ro++] = pixels[o + 2];
        i = j;
      } else {
        const start = i;
        i++;
        while (i < w && i - start < 127) {
          if (
            i - start < 125 &&
            i + 2 < w &&
            pxEq(pixels, rowBase + i, rowBase + i + 1) &&
            pxEq(pixels, rowBase + i, rowBase + i + 2)
          ) {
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
    dv.setUint16(y * 4, rel & 0xffff, true);
    dv.setUint16(y * 4 + 2, (ro << 5) | (rel >>> 16), true);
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
