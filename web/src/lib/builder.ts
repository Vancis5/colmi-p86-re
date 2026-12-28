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

export function computeClockCoords(cfg: TwoToneConfig): [number, number, number, number, number, number, number, number] {
  const pairW = cfg.digitW * 2 + cfg.digitGap;
  const x1 = Math.max(0, Math.min(SCREEN_W - pairW, Math.round((SCREEN_W - pairW) / 2)));
  const x2 = x1 + cfg.digitW + cfg.digitGap;
  return [x1, cfg.hourY, x2, cfg.hourY, x1, cfg.minY, x2, cfg.minY];
}

function renderDigitSprite(digit: number, color: string, cfg: TwoToneConfig): RawSprite {
  const [c, ctx] = makeCanvas(cfg.digitW, cfg.digitH);
  ctx.clearRect(0, 0, cfg.digitW, cfg.digitH);
  ctx.fillStyle = color;
  ctx.font = `${cfg.fontWeight} ${cfg.fontSize}px ${cfg.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(digit), cfg.digitW / 2, cfg.digitH / 2 + cfg.fontSize * 0.04);
  return imageDataToRaw(ctx.getImageData(0, 0, cfg.digitW, cfg.digitH));
}

export function renderMockFrame(canvas: HTMLCanvasElement, cfg: TwoToneConfig, timeStr = '1234') {
  const ctx = canvas.getContext('2d')!;
  drawBackground(ctx, cfg, SCREEN_W, SCREEN_H);
  const xy = computeClockCoords(cfg);
  ctx.font = `${cfg.fontWeight} ${cfg.fontSize}px ${cfg.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i < 2 ? cfg.hourColor : cfg.minColor;
    ctx.fillText(timeStr[i], xy[i * 2] + cfg.digitW / 2, xy[i * 2 + 1] + cfg.digitH / 2 + cfg.fontSize * 0.04);
  }
}

export async function buildTwoToneFace(cfg: TwoToneConfig): Promise<BuildOutput> {
  // 1. Background 368x448
  const [bgCanvas, bgCtx] = makeCanvas(SCREEN_W, SCREEN_H);
  drawBackground(bgCtx, cfg, SCREEN_W, SCREEN_H);
  const bgSprite = imageDataToRaw(bgCtx.getImageData(0, 0, SCREEN_W, SCREEN_H));

  // 2. Two digit groups (g0 = hours, g1 = minutes)
  const sprites: RawSprite[] = [bgSprite];
  const g0: number[] = [];
  for (let d = 0; d < 10; d++) {
    g0.push(sprites.length);
    sprites.push(renderDigitSprite(d, cfg.hourColor, cfg));
  }
  const g1: number[] = [];
  for (let d = 0; d < 10; d++) {
    g1.push(sprites.length);
    sprites.push(renderDigitSprite(d, cfg.minColor, cfg));
  }

  // 3. Preview 200x243 (scaled down from mock 12:34 frame)
  const [mockCanvas] = makeCanvas(SCREEN_W, SCREEN_H);
  renderMockFrame(mockCanvas, cfg, '1009');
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
    widgets: [{ type: 0x02, groups: [0, 0, 1, 1], xy: computeClockCoords(cfg) }],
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
