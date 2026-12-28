/** Canvas-based ver=0x0002 two-tone digital watch-face generator. */
import { compileFace, type FaceSpec } from './compiler.ts';
import { imageDataToRaw, sha256Hex, type RawSprite } from './rle.ts';
import { simulateWatch, type VerifyReport } from './verifier.ts';

export const SCREEN_W = 368;
export const SCREEN_H = 448;
export const PREV_W = 200;
export const PREV_H = 243;

export interface TwoToneConfig {
  bgColor: string;
  bgImage: HTMLImageElement | null;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  hourColor: string;
  minColor: string;
  digitW: number;
  digitH: number;
  hourY: number;
  minY: number;
  digitGap: number;
}

export interface BuildOutput {
  bin: Uint8Array;
  sha256: string;
  report: VerifyReport;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

export function drawBackground(ctx: CanvasRenderingContext2D, cfg: TwoToneConfig, w: number, h: number) {
  ctx.fillStyle = cfg.bgColor;
  ctx.fillRect(0, 0, w, h);
  if (cfg.bgImage) {
    const img = cfg.bgImage;
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
}

export function computeClockCoords(
  cfg: Pick<TwoToneConfig, 'digitW' | 'digitGap' | 'hourY' | 'minY'>,
  cellW = cfg.digitW,
): [number, number, number, number, number, number, number, number] {
  const pairW = cellW * 2 + cfg.digitGap;
  const x1 = Math.max(0, Math.min(SCREEN_W - pairW, Math.round((SCREEN_W - pairW) / 2)));
  const x2 = x1 + cellW + cfg.digitGap;
  return [x1, cfg.hourY, x2, cfg.hourY, x1, cfg.minY, x2, cfg.minY];
}

export interface DigitMetrics {
  left: number;
  right: number;
  ascent: number;
  descent: number;
}

export interface DigitLayout {
  fontSize: number;
  cellW: number;
  cellH: number;
  maxAscent: number;
  maxDescent: number;
}

export const DIGIT_PAD = 4;

export function fitDigitLayout(
  cfg: Pick<TwoToneConfig, 'fontSize' | 'digitW' | 'digitH' | 'digitGap' | 'hourY' | 'minY'>,
  measureDigit: (fontSize: number, ch: string) => DigitMetrics,
): DigitLayout {
  const maxCellW = Math.max(16, Math.floor((SCREEN_W - cfg.digitGap) / 2));
  const maxCellH = Math.max(16, SCREEN_H - Math.max(cfg.hourY, cfg.minY));

  const measureAll = (size: number) => {
    let maxW = 0;
    let maxAscent = 0;
    let maxDescent = 0;
    for (let d = 0; d < 10; d++) {
      const m = measureDigit(size, String(d));
      maxW = Math.max(maxW, m.left + m.right);
      maxAscent = Math.max(maxAscent, m.ascent);
      maxDescent = Math.max(maxDescent, m.descent);
    }
    return { maxW, maxAscent, maxDescent, maxH: maxAscent + maxDescent };
  };

  let size = cfg.fontSize;
  let box = measureAll(size);

  // Size cell from widest/tallest rendered digit across 0-9 + padding, clamped to screen.
  const cellW = Math.min(maxCellW, Math.max(cfg.digitW, Math.ceil(box.maxW) + DIGIT_PAD * 2));
  const cellH = Math.min(maxCellH, Math.max(cfg.digitH, Math.ceil(box.maxH) + DIGIT_PAD * 2));
  const availW = Math.max(1, cellW - DIGIT_PAD * 2);
  const availH = Math.max(1, cellH - DIGIT_PAD * 2);

  // Only scale down if the glyph overflows even the screen-clamped cell.
  if (box.maxW > availW || box.maxH > availH) {
    const scale = Math.min(
      box.maxW > 0 ? availW / box.maxW : 1,
      box.maxH > 0 ? availH / box.maxH : 1,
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

function measureCanvasDigit(ctx: CanvasRenderingContext2D, cfg: TwoToneConfig, size: number, ch: string): DigitMetrics {
  ctx.font = `${cfg.fontWeight} ${size}px ${cfg.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText(ch);
  const left = m.actualBoundingBoxLeft || m.width / 2;
  const right = m.actualBoundingBoxRight || m.width / 2;
  const ascent = m.actualBoundingBoxAscent || size * 0.72;
  const descent = m.actualBoundingBoxDescent || 0;
  return { left, right, ascent, descent };
}

function computeDigitLayout(cfg: TwoToneConfig): DigitLayout {
  const [, ctx] = makeCanvas(1, 1);
  return fitDigitLayout(cfg, (size, ch) => measureCanvasDigit(ctx, cfg, size, ch));
}

function renderDigitCanvas(digit: string, color: string, cfg: TwoToneConfig, layout: DigitLayout): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(layout.cellW, layout.cellH);
  ctx.clearRect(0, 0, layout.cellW, layout.cellH);
  ctx.fillStyle = color;
  const m = measureCanvasDigit(ctx, cfg, layout.fontSize, digit);
  const x = layout.cellW / 2 + (m.left - m.right) / 2;
  const y = (layout.cellH + layout.maxAscent - layout.maxDescent) / 2;
  ctx.fillText(digit, x, y);
  return c;
}

function renderDigitSprite(digit: number, color: string, cfg: TwoToneConfig, layout: DigitLayout): RawSprite {
  const c = renderDigitCanvas(String(digit), color, cfg, layout);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  return imageDataToRaw(ctx.getImageData(0, 0, layout.cellW, layout.cellH));
}

export function renderMockFrame(canvas: HTMLCanvasElement, cfg: TwoToneConfig, timeStr = '1234', layout?: DigitLayout) {
  const ctx = canvas.getContext('2d')!;
  drawBackground(ctx, cfg, SCREEN_W, SCREEN_H);
  const resolved = layout ?? computeDigitLayout(cfg);
  const xy = computeClockCoords(cfg, resolved.cellW);
  for (let i = 0; i < 4; i++) {
    const color = i < 2 ? cfg.hourColor : cfg.minColor;
    const sprite = renderDigitCanvas(timeStr[i], color, cfg, resolved);
    ctx.drawImage(sprite, xy[i * 2], xy[i * 2 + 1]);
  }
}

export async function buildTwoToneFace(cfg: TwoToneConfig): Promise<BuildOutput> {
  // 1. Background 368x448
  const [bgCanvas, bgCtx] = makeCanvas(SCREEN_W, SCREEN_H);
  drawBackground(bgCtx, cfg, SCREEN_W, SCREEN_H);
  const bgSprite = imageDataToRaw(bgCtx.getImageData(0, 0, SCREEN_W, SCREEN_H));

  // 2. Two digit groups (g0 = hours, g1 = minutes)
  const layout = computeDigitLayout(cfg);
  const sprites: RawSprite[] = [bgSprite];
  const g0: number[] = [];
  for (let d = 0; d < 10; d++) {
    g0.push(sprites.length);
    sprites.push(renderDigitSprite(d, cfg.hourColor, cfg, layout));
  }
  const g1: number[] = [];
  for (let d = 0; d < 10; d++) {
    g1.push(sprites.length);
    sprites.push(renderDigitSprite(d, cfg.minColor, cfg, layout));
  }

  // 3. Preview 200x243 (scaled down from mock 10:09 frame)
  const [mockCanvas] = makeCanvas(SCREEN_W, SCREEN_H);
  renderMockFrame(mockCanvas, cfg, '1009', layout);
  const [prevCanvas, prevCtx] = makeCanvas(PREV_W, PREV_H);
  prevCtx.drawImage(mockCanvas, 0, 0, PREV_W, PREV_H);
  const prevSprite = imageDataToRaw(prevCtx.getImageData(0, 0, PREV_W, PREV_H));

  // 4. Compile ver=0x0002 binary & run independent read-back gatekeeper
  const spec: FaceSpec = {
    ver: 0x0002,
    groups: [
      { gid: 0, digits: g0 },
      { gid: 1, digits: g1 },
    ],
    bg: { x: 0, y: 0, sprite: 0 },
    widgets: [{ type: 0x02, groups: [0, 0, 1, 1], xy: computeClockCoords(cfg, layout.cellW) }],
    sprites,
    preview: prevSprite,
  };

  const bin = compileFace(spec);
  const report = simulateWatch(bin);
  const sha256 = await sha256Hex(bin);
  return { bin, sha256, report };
}

export function createBuildCoordinator(
  build: (cfg: TwoToneConfig) => Promise<BuildOutput> = buildTwoToneFace,
  verify: (bin: Uint8Array) => VerifyReport = simulateWatch,
) {
  let seq = 0;
  return {
    invalidate() {
      seq++;
    },
    async run(cfg: TwoToneConfig): Promise<BuildOutput | null> {
      const mySeq = ++seq;
      const snapshot = { ...cfg };
      const out = await build(snapshot);
      if (mySeq !== seq) return null;
      const report = verify(out.bin);
      if (mySeq !== seq) return null;
      return { bin: out.bin, sha256: out.sha256, report };
    },
  };
}
