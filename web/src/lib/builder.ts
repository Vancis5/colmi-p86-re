/** Multi-mode Canvas watch-face generator for Colmi P86 (0x0002, 0x0004, 0x0009, 0x000A, 0x001A). */
import { compileFace, type FaceSpec, type WidgetSpec } from './compiler.ts';
import { imageDataToRaw, sha256Hex, type RawSprite } from './rle.ts';
import { simulateWatch, type VerifyReport } from './verifier.ts';

export const SCREEN_W = 368;
export const SCREEN_H = 448;
export const PREV_W = 200;
export const PREV_H = 243;
export const DIGIT_PAD = 4;

export type FaceMode = 'digital' | 'weekday' | 'telemetry' | 'analog' | 'animated';
export type ClockLayout = 'stacked' | 'inline';
export type HandStyle = 'baton' | 'blade' | 'needle';
export type BatteryStyle = 'none' | 'pill' | 'bar';

export const INLINE_COLON_W = 16;
export const INLINE_DIGIT_PAD = 1;

export function getInlineColonGap(colonGap?: number): number {
  return Math.max(0, Math.min(80, colonGap ?? INLINE_COLON_W));
}

export interface CustomHandLayer {
  handId: number;
  img: HTMLImageElement;
  x: number;
  y: number;
  w: number;
  h: number;
  pivot: [number, number];
}

export interface TwoToneConfig {
  bgColor: string;
  bgImage: HTMLImageElement | null;
  bgZoom?: number;
  bgOffsetX?: number;
  bgOffsetY?: number;
  bgExposure?: number;
  bgContrast?: number;
  bgSaturation?: number;
  bgBlur?: number;
  bgVignette?: number;
  bgFadeTop?: boolean;
  bgFadeBottom?: boolean;
  bgFadeLeft?: boolean;
  bgFadeRight?: boolean;
  bgFadeIntensity?: number;
  bgFadeLength?: number;
  textShadow?: number;
  fontFamily: string;
  fontWeight: number;
  fontSize: number;
  hourColor: string;
  minColor: string;
  colonColor?: string;
  digitW: number;
  digitH: number;
  clockLayout?: ClockLayout;
  timeX?: number;
  hourY: number;
  minY: number;
  digitGap: number;
  colonGap?: number;
  colonSize?: number;
  colonOffsetX?: number;
  colonOffsetY?: number;
}

export interface StudioConfig extends TwoToneConfig {
  mode: FaceMode;
  weekdayColor: string;
  weekdaySize: number;
  weekdayX?: number;
  weekdayY: number;
  weekdayFull: boolean;
  statColor: string;
  statSize: number;
  statIconSize: number;
  statIconGap: number;
  stepsX: number;
  stepsY: number;
  calX: number;
  calY: number;
  batteryStyle?: BatteryStyle;
  batteryColor?: string;
  batteryX?: number;
  batteryY?: number;
  batteryW?: number;
  batteryH?: number;
  handStyle?: HandStyle;
  customHands?: CustomHandLayer[] | null;
  dialStyle: 'typography' | 'ticks' | 'minimal' | 'none';
  dialColor: string;
  dialOffsetX?: number;
  dialOffsetY?: number;
  dialFontSize?: number;
  dialOpacity?: number;
  hourHandColor: string;
  minHandColor: string;
  secHandColor: string;
  centerDotColor: string;
  hourHandLen?: number;
  hourHandWidth?: number;
  minHandLen?: number;
  minHandWidth?: number;
  secHandLen?: number;
  secHandWidth?: number;
  centerDotSize?: number;
  showSecHand: boolean;
  animFrames: HTMLImageElement[];
  animAccent: string;
  animX: number;
  animY: number;
  animSize: number;
}

export interface BuildOutput {
  bin: Uint8Array;
  sha256: string;
  report: VerifyReport;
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

export const DAYS_SHORT = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
export const DAYS_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d', { willReadFrequently: true })!];
}

export function clampBgOffsets(
  imgW: number,
  imgH: number,
  w: number,
  h: number,
  zoom = 1,
  ox = 0,
  oy = 0,
): { dw: number; dh: number; ox: number; oy: number } {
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
    oy: Math.max(-maxY, Math.min(maxY, oy)),
  };
}

function buildContrastLut(contrast: number): Uint8Array {
  const c = Math.max(-1, Math.min(1, contrast / 100));
  const lut = new Uint8Array(256);
  const p = 0.45; // pivot slightly below sRGB middle gray
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let y = x;
    if (c > 0) {
      const power = 1 + c * 1.5;
      const s =
        x < p
          ? p * Math.pow(x / p, power)
          : 1 - (1 - p) * Math.pow((1 - x) / (1 - p), power);
      y = x + (s - x) * (c * 0.85);
    } else if (c < 0) {
      const flat = p + (x - p) * (1 + c * 0.6);
      const lift = 0.06 * -c; // slight lifted black floor for faded film vibe
      y = flat * (1 - lift) + lift;
    }
    lut[i] = Math.max(0, Math.min(255, Math.round(y * 255)));
  }
  return lut;
}

function applyShadow(ctx: CanvasRenderingContext2D, cfg: Partial<TwoToneConfig & StudioConfig>) {
  const amt = Math.max(0, Math.min(100, cfg.textShadow ?? 0));
  if (amt <= 0) return;
  const t = amt / 100;
  ctx.shadowColor = `rgba(0, 0, 0, ${(0.25 + t * 0.65).toFixed(3)})`;
  ctx.shadowBlur = Math.round(2 + t * 14);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.round(1 + t * 4);
}

let bgCacheCanvas: HTMLCanvasElement | null = null;
let bgCacheImg: HTMLImageElement | null = null;
let bgCacheKey = '';

export function drawBackground(ctx: CanvasRenderingContext2D, cfg: TwoToneConfig & Partial<StudioConfig>, w: number, h: number) {
  ctx.fillStyle = cfg.bgColor;
  ctx.fillRect(0, 0, w, h);
  if (cfg.bgImage) {
    const img = cfg.bgImage;
    const key = [
      w, h, cfg.bgColor,
      cfg.bgZoom ?? 1, cfg.bgOffsetX ?? 0, cfg.bgOffsetY ?? 0,
      cfg.bgExposure ?? 100, cfg.bgContrast ?? 0, cfg.bgSaturation ?? 100,
      cfg.bgBlur ?? 0, cfg.bgVignette ?? 0,
      cfg.bgFadeTop ? 1 : 0, cfg.bgFadeBottom ? 1 : 0,
      cfg.bgFadeLeft ? 1 : 0, cfg.bgFadeRight ? 1 : 0,
      cfg.bgFadeIntensity ?? 0, cfg.bgFadeLength ?? 35,
    ].join('|');

    if (bgCacheCanvas && bgCacheImg === img && bgCacheKey === key) {
      ctx.drawImage(bgCacheCanvas, 0, 0);
    } else {
      const [c, bctx] = makeCanvas(w, h);
      bctx.fillStyle = cfg.bgColor;
      bctx.fillRect(0, 0, w, h);
      const { dw, dh, ox, oy } = clampBgOffsets(
        img.naturalWidth,
        img.naturalHeight,
        w,
        h,
        cfg.bgZoom ?? 1,
        cfg.bgOffsetX ?? 0,
        cfg.bgOffsetY ?? 0,
      );
      const exp = cfg.bgExposure ?? 100;
      const con = cfg.bgContrast ?? 0; // -100..+100 Lightroom-style S-curve
      const sat = cfg.bgSaturation ?? 100;
      const blur = cfg.bgBlur ?? 0;
      const hasFilter = exp !== 100 || sat !== 100 || blur > 0;
      bctx.save();
      if (hasFilter) {
        bctx.filter = `brightness(${exp}%) saturate(${sat}%) blur(${blur}px)`;
      }
      bctx.drawImage(img, (w - dw) / 2 + ox, (h - dh) / 2 + oy, dw, dh);
      bctx.restore();

      // Per-channel photographic S-curve contrast (smooth endpoint roll-off + natural saturation boost)
      if (con !== 0) {
        const lut = buildContrastLut(con);
        const imgData = bctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          d[i] = lut[d[i]];
          d[i + 1] = lut[d[i + 1]];
          d[i + 2] = lut[d[i + 2]];
        }
        bctx.putImageData(imgData, 0, 0);
      }

      // Lightroom-style exposure-drop vignette via multiplicative darkening (preserves image hue & chroma)
      const vig = Math.max(0, Math.min(100, cfg.bgVignette ?? 0));
      if (vig > 0) {
        const strength = (vig / 100) * 0.88;
        const stop = (t: number) => {
          const v = Math.round(255 * Math.pow(1 - strength * t, 1.35));
          return `rgb(${v},${v},${v})`;
        };
        bctx.save();
        bctx.globalCompositeOperation = 'multiply';
        // Elliptical gradient matched to the watch aspect ratio
        bctx.translate(w / 2, h / 2);
        bctx.scale(1, h / w);
        const r = w * 0.72;
        const grad = bctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r);
        grad.addColorStop(0.0, 'rgb(255,255,255)');
        grad.addColorStop(0.45, stop(0.18));
        grad.addColorStop(0.76, stop(0.58));
        grad.addColorStop(1.0, stop(1.0));
        bctx.fillStyle = grad;
        bctx.fillRect(-w / 2, -w / 2, w, w);
        bctx.restore();
      }

      // Directional edge shadow linear gradients to frame background photos
      const fadeAmt = Math.max(0, Math.min(100, cfg.bgFadeIntensity ?? 0));
      if (fadeAmt > 0 && (cfg.bgFadeTop || cfg.bgFadeBottom || cfg.bgFadeLeft || cfg.bgFadeRight)) {
        const a = (fadeAmt / 100) * 0.92;
        const frac = Math.max(0.05, Math.min(1, (cfg.bgFadeLength ?? 35) / 100));
        const drawEdge = (x0: number, y0: number, x1: number, y1: number) => {
          const g = bctx.createLinearGradient(x0, y0, x1, y1);
          g.addColorStop(0, `rgba(0,0,0,${a.toFixed(3)})`);
          g.addColorStop(0.5, `rgba(0,0,0,${(a * 0.35).toFixed(3)})`);
          g.addColorStop(1, 'rgba(0,0,0,0)');
          bctx.fillStyle = g;
          bctx.fillRect(0, 0, w, h);
        };
        bctx.save();
        if (cfg.bgFadeTop) drawEdge(0, 0, 0, h * frac);
        if (cfg.bgFadeBottom) drawEdge(0, h, 0, h * (1 - frac));
        if (cfg.bgFadeLeft) drawEdge(0, 0, w * frac, 0);
        if (cfg.bgFadeRight) drawEdge(w, 0, w * (1 - frac), 0);
        bctx.restore();
      }

      bgCacheCanvas = c;
      bgCacheImg = img;
      bgCacheKey = key;
      ctx.drawImage(c, 0, 0);
    }
  }
  if (cfg.mode === 'analog') {
    drawAnalogDial(ctx, cfg as StudioConfig, w, h);
  } else {
    if (cfg.clockLayout === 'inline') {
      drawInlineColon(ctx, cfg);
    }
    if (cfg.mode === 'telemetry') {
      drawTelemetryIcons(ctx, cfg as StudioConfig);
    }
  }
}

function drawInlineColon(ctx: CanvasRenderingContext2D, cfg: TwoToneConfig) {
  const layout = computeDigitLayout(cfg);
  const xy = computeClockCoords(cfg, layout.cellW);
  const colonGap = getInlineColonGap(cfg.colonGap);
  const colonScale = Math.max(0.25, Math.min(2, (cfg.colonSize ?? 100) / 100));
  const colonFontSize = Math.max(8, Math.round(layout.fontSize * colonScale));
  const cx = xy[2] + layout.cellW + colonGap / 2 + (cfg.colonOffsetX ?? 0);
  ctx.save();
  applyShadow(ctx, cfg);
  ctx.fillStyle = cfg.colonColor || cfg.hourColor;
  ctx.font = `${cfg.fontWeight} ${colonFontSize}px ${cfg.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText(':');
  const asc = m.actualBoundingBoxAscent || colonFontSize * 0.55;
  const desc = m.actualBoundingBoxDescent || 0;
  const dx = ((m.actualBoundingBoxLeft || 0) - (m.actualBoundingBoxRight || 0)) / 2;
  const cy = xy[1] + layout.cellH / 2 + (asc - desc) / 2 + (cfg.colonOffsetY ?? 0);
  ctx.fillText(':', cx + dx, cy);
  ctx.restore();
}

function drawTelemetryIcons(ctx: CanvasRenderingContext2D, cfg: StudioConfig) {
  const sz = cfg.statIconSize ?? 20;
  const gap = cfg.statIconGap ?? 6;
  const drawIcon = (cx: number, bottomY: number, drawPath: () => void) => {
    ctx.save();
    applyShadow(ctx, cfg);
    ctx.translate(cx - sz / 2, bottomY - sz);
    ctx.scale(sz / 24, sz / 24);
    ctx.fillStyle = cfg.statColor;
    drawPath();
    ctx.restore();
  };

  // Steps: two staggered minimal footprints
  drawIcon(cfg.stepsX, cfg.stepsY - gap, () => {
    ctx.beginPath();
    ctx.ellipse(8.2, 8.5, 2.7, 4.3, -0.15, 0, Math.PI * 2);
    ctx.ellipse(9.2, 16.2, 2.0, 2.6, 0.1, 0, Math.PI * 2);
    ctx.ellipse(15.8, 11.5, 2.7, 4.3, 0.15, 0, Math.PI * 2);
    ctx.ellipse(14.8, 19.2, 2.0, 2.6, -0.1, 0, Math.PI * 2);
    ctx.fill();
  });

  // Calories: minimal flame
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

function drawAnalogDial(ctx: CanvasRenderingContext2D, cfg: StudioConfig, w: number, h: number) {
  const cx = w / 2 + (cfg.dialOffsetX ?? 0);
  const cy = h / 2 + (cfg.dialOffsetY ?? 0);
  const ox = cfg.dialOffsetX ?? 0;
  const oy = cfg.dialOffsetY ?? 0;
  ctx.save();
  applyShadow(ctx, cfg);
  ctx.globalAlpha = Math.max(0, Math.min(1, (cfg.dialOpacity ?? 100) / 100));
  ctx.fillStyle = cfg.dialColor;
  ctx.strokeStyle = cfg.dialColor;

  if (cfg.dialStyle === 'typography') {
    const dialFontSize = cfg.dialFontSize ?? 112;
    ctx.font = `700 ${dialFontSize}px ${cfg.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const drawCentered = (text: string, x: number, y: number) => {
      const m = ctx.measureText(text);
      const asc = m.actualBoundingBoxAscent || dialFontSize * 0.72;
      const desc = m.actualBoundingBoxDescent || 0;
      const dx = ((m.actualBoundingBoxLeft || 0) - (m.actualBoundingBoxRight || 0)) / 2;
      ctx.fillText(text, x + dx, y + (asc - desc) / 2);
    };
    drawCentered('12', cx, 78 + oy);
    drawCentered('6', cx, h - 78 + oy);
    drawCentered('9', 64 + ox, cy);
    drawCentered('3', w - 64 + ox, cy);
  } else if (cfg.dialStyle === 'ticks') {
    for (let i = 0; i < 60; i++) {
      const ang = (i * Math.PI) / 30 - Math.PI / 2;
      const major = i % 5 === 0;
      const r1 = major ? 138 : 148;
      const r2 = 160;
      ctx.lineWidth = major ? 4 : 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
      ctx.stroke();
    }
  } else if (cfg.dialStyle === 'minimal') {
    for (let i = 0; i < 12; i++) {
      const ang = (i * Math.PI) / 6 - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * 150, cy + Math.sin(ang) * 150, i % 3 === 0 ? 5 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function computeClockCoords(
  cfg: Pick<TwoToneConfig, 'digitW' | 'digitGap' | 'colonGap' | 'hourY' | 'minY' | 'timeX' | 'clockLayout'>,
  cellW = cfg.digitW,
): [number, number, number, number, number, number, number, number] {
  if (cfg.clockLayout === 'inline') {
    const colonGap = getInlineColonGap(cfg.colonGap);
    const rowW = cellW * 4 + cfg.digitGap * 2 + colonGap;
    const x1 = Math.max(0, Math.min(SCREEN_W - rowW, Math.round((SCREEN_W - rowW) / 2) + (cfg.timeX ?? 0)));
    const x2 = x1 + cellW + cfg.digitGap;
    const x3 = x2 + cellW + colonGap;
    const x4 = x3 + cellW + cfg.digitGap;
    return [x1, cfg.hourY, x2, cfg.hourY, x3, cfg.hourY, x4, cfg.hourY];
  }
  const pairW = cellW * 2 + cfg.digitGap;
  const x1 = Math.max(0, Math.min(SCREEN_W - pairW, Math.round((SCREEN_W - pairW) / 2) + (cfg.timeX ?? 0)));
  const x2 = x1 + cellW + cfg.digitGap;
  return [x1, cfg.hourY, x2, cfg.hourY, x1, cfg.minY, x2, cfg.minY];
}

export function fitDigitLayout(
  cfg: Pick<TwoToneConfig, 'fontSize' | 'digitW' | 'digitH' | 'digitGap' | 'colonGap' | 'hourY' | 'minY' | 'clockLayout'>,
  measureDigit: (fontSize: number, ch: string) => DigitMetrics,
): DigitLayout {
  const inline = cfg.clockLayout === 'inline';
  const pad = inline ? INLINE_DIGIT_PAD : DIGIT_PAD;
  const colonGap = inline ? getInlineColonGap(cfg.colonGap) : 0;
  const maxCellW = inline
    ? Math.max(16, Math.floor((SCREEN_W - cfg.digitGap * 2 - colonGap) / 4))
    : Math.max(16, Math.floor((SCREEN_W - cfg.digitGap) / 2));
  const maxCellH = inline
    ? Math.max(16, SCREEN_H - cfg.hourY)
    : Math.max(16, SCREEN_H - Math.max(cfg.hourY, cfg.minY));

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
  const cellW = inline
    ? Math.min(maxCellW, Math.max(16, cfg.digitW))
    : Math.min(maxCellW, Math.max(cfg.digitW, Math.ceil(box.maxW) + pad * 2));
  const cellH = inline
    ? Math.min(maxCellH, Math.max(16, cfg.digitH))
    : Math.min(maxCellH, Math.max(cfg.digitH, Math.ceil(box.maxH) + pad * 2));
  const availW = Math.max(1, cellW - pad * 2);
  const availH = Math.max(1, cellH - pad * 2);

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
  return {
    left: m.actualBoundingBoxLeft || m.width / 2,
    right: m.actualBoundingBoxRight || m.width / 2,
    ascent: m.actualBoundingBoxAscent || size * 0.72,
    descent: m.actualBoundingBoxDescent || 0,
  };
}

let measureCtxCache: CanvasRenderingContext2D | null = null;
let digitLayoutCacheKey = '';
let digitLayoutCacheVal: DigitLayout | null = null;

function computeDigitLayout(cfg: TwoToneConfig): DigitLayout {
  const fontsReady = typeof document !== 'undefined' ? document.fonts?.status ?? '' : '';
  const key = [
    cfg.fontFamily, cfg.fontWeight, cfg.fontSize,
    cfg.digitW, cfg.digitH, cfg.digitGap, cfg.colonGap ?? '',
    cfg.hourY, cfg.minY, cfg.clockLayout ?? 'stacked', fontsReady,
  ].join('|');
  if (digitLayoutCacheVal && digitLayoutCacheKey === key) return digitLayoutCacheVal;
  if (!measureCtxCache) {
    [, measureCtxCache] = makeCanvas(1, 1);
  }
  const ctx = measureCtxCache;
  const layout = fitDigitLayout(cfg, (size, ch) => measureCanvasDigit(ctx, cfg, size, ch));
  digitLayoutCacheKey = key;
  digitLayoutCacheVal = layout;
  return layout;
}

let digitScratchCanvas: HTMLCanvasElement | null = null;
let digitScratchCtx: CanvasRenderingContext2D | null = null;

function renderDigitCanvas(digit: string, color: string, cfg: TwoToneConfig, layout: DigitLayout, reuseScratch = false): HTMLCanvasElement {
  let c: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D;
  if (reuseScratch) {
    if (!digitScratchCanvas) {
      [digitScratchCanvas, digitScratchCtx] = makeCanvas(layout.cellW, layout.cellH);
    } else if (digitScratchCanvas.width !== layout.cellW || digitScratchCanvas.height !== layout.cellH) {
      digitScratchCanvas.width = layout.cellW;
      digitScratchCanvas.height = layout.cellH;
    }
    c = digitScratchCanvas;
    ctx = digitScratchCtx!;
  } else {
    [c, ctx] = makeCanvas(layout.cellW, layout.cellH);
  }
  ctx.clearRect(0, 0, layout.cellW, layout.cellH);
  ctx.save();
  applyShadow(ctx, cfg);
  ctx.fillStyle = color;
  const m = measureCanvasDigit(ctx, cfg, layout.fontSize, digit);
  const x = layout.cellW / 2 + (m.left - m.right) / 2;
  const y = (layout.cellH + layout.maxAscent - layout.maxDescent) / 2;
  ctx.fillText(digit, x, y);
  ctx.restore();
  return c;
}

function renderDigitSprite(digit: number, color: string, cfg: TwoToneConfig, layout: DigitLayout): RawSprite {
  const c = renderDigitCanvas(String(digit), color, cfg, layout);
  return imageDataToRaw(c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, layout.cellW, layout.cellH));
}

function renderSimpleDigitSprite(digit: number, color: string, w: number, h: number, fontSize: number, cfg: StudioConfig): RawSprite {
  const [c, ctx] = makeCanvas(w, h);
  ctx.clearRect(0, 0, w, h);
  applyShadow(ctx, cfg);
  ctx.fillStyle = color;
  ctx.font = `600 ${fontSize}px ${cfg.fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(digit), w / 2, h / 2);
  return imageDataToRaw(ctx.getImageData(0, 0, w, h));
}

function renderWeekdaySprites(cfg: StudioConfig): { x: number; y: number; sprites: RawSprite[] } {
  const labels = cfg.weekdayFull ? DAYS_FULL : DAYS_SHORT;
  const w = Math.min(SCREEN_W, cfg.weekdayFull ? Math.max(180, Math.round(cfg.weekdaySize * 7.5)) : Math.max(96, Math.round(cfg.weekdaySize * 4)));
  const h = Math.max(24, Math.round(cfg.weekdaySize * 1.35));
  const x = Math.max(0, Math.min(SCREEN_W - w, Math.round((SCREEN_W - w) / 2) + (cfg.weekdayX ?? 0)));
  const y = Math.min(SCREEN_H - h, Math.max(0, cfg.weekdayY));
  const sprites = labels.map((text) => {
    const [c, ctx] = makeCanvas(w, h);
    ctx.clearRect(0, 0, w, h);
    applyShadow(ctx, cfg);
    ctx.fillStyle = cfg.weekdayColor;
    ctx.font = `600 ${cfg.weekdaySize}px ${cfg.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, w / 2, h / 2);
    return imageDataToRaw(ctx.getImageData(0, 0, w, h));
  });
  return { x, y, sprites };
}

const HAND_TAIL = 16;

function drawHandShape(
  ctx: CanvasRenderingContext2D,
  len: number,
  thick: number,
  color: string,
  style: HandStyle = 'baton',
) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (style === 'blade') {
    const hw = thick / 2;
    const shoulderY = -Math.max(12, len * 0.22);
    ctx.moveTo(0, -len);
    ctx.lineTo(hw, shoulderY);
    ctx.lineTo(hw * 0.55, HAND_TAIL * 0.35);
    ctx.lineTo(0, HAND_TAIL);
    ctx.lineTo(-hw * 0.55, HAND_TAIL * 0.35);
    ctx.lineTo(-hw, shoulderY);
    ctx.closePath();
  } else if (style === 'needle') {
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

function renderHandSprite(len: number, thick: number, color: string, style: HandStyle = 'baton'): RawSprite {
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

function resolveBatteryBox(_cfg: Partial<StudioConfig>): { style: Exclude<BatteryStyle, 'none'>; w: number; h: number; x: number; y: number } | null {
  // Disabled until 0x12 is emitted inside a verified 0x0023 container (no official P86 face uses ver=0x0012).
  return null;
}

function drawBatteryFrame(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  style: Exclude<BatteryStyle, 'none'>,
  color: string,
  level: number,
) {
  const frac = Math.max(0, Math.min(1, level / 10));
  ctx.save();
  ctx.translate(x, y);
  if (style === 'bar') {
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
    // Outer body outline
    ctx.strokeStyle = color;
    ctx.lineWidth = stroke;
    ctx.beginPath();
    ctx.roundRect(stroke / 2, stroke / 2, bodyW - stroke, h - stroke, r);
    ctx.stroke();
    // Terminal nub
    const nubH = h * 0.42;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(bodyW + nubGap, (h - nubH) / 2, nubW, nubH, Math.min(2, nubW / 2));
    ctx.fill();
    // Inner charge fill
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

function renderBatterySprites(
  w: number,
  h: number,
  style: Exclude<BatteryStyle, 'none'>,
  color: string,
): RawSprite[] {
  const frames: RawSprite[] = [];
  for (let level = 0; level <= 10; level++) {
    const [c, ctx] = makeCanvas(w, h);
    ctx.clearRect(0, 0, w, h);
    drawBatteryFrame(ctx, 0, 0, w, h, style, color, level);
    frames.push(imageDataToRaw(ctx.getImageData(0, 0, w, h)));
  }
  return frames;
}

function renderCenterPin(color: string, radius = 7): RawSprite {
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

function drawDefaultAnimFrame(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  sz: number,
  accent: string,
  frameIdx: number,
) {
  const f = ((frameIdx % 4) + 4) % 4;
  const cx = ax + sz / 2;
  const cy = ay + sz / 2;
  const r = sz * (0.22 + f * 0.07);
  ctx.save();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  const ang = (f * Math.PI) / 2 - Math.PI / 2;
  ctx.fillStyle = accent;
  ctx.beginPath();
  ctx.arc(cx + Math.cos(ang) * (sz * 0.36), cy + Math.sin(ang) * (sz * 0.36), 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function renderDefaultAnimFrames(cfg: StudioConfig): RawSprite[] {
  const sz = cfg.animSize;
  const frames: RawSprite[] = [];
  for (let f = 0; f < 4; f++) {
    const [c, ctx] = makeCanvas(sz, sz);
    ctx.clearRect(0, 0, sz, sz);
    drawDefaultAnimFrame(ctx, 0, 0, sz, cfg.animAccent, f);
    frames.push(imageDataToRaw(ctx.getImageData(0, 0, sz, sz)));
  }
  return frames;
}

export function renderMockFrame(
  canvas: HTMLCanvasElement,
  cfg: TwoToneConfig & Partial<StudioConfig>,
  timeStr = '1234',
  layout?: DigitLayout,
  animFrameIdx = 0,
  sec = 35,
  weekdayIdx = 3,
) {
  const ctx = canvas.getContext('2d')!;
  drawBackground(ctx, cfg, SCREEN_W, SCREEN_H);
  const mode = cfg.mode ?? 'digital';

  if (mode === 'analog') {
    const sc = cfg as StudioConfig;
    const hh = parseInt(timeStr.slice(0, 2), 10) % 12;
    const mm = parseInt(timeStr.slice(2), 10);
    const cx = SCREEN_W / 2;
    const cy = SCREEN_H / 2;
    const angles = [hh * 30 + mm * 0.5, mm * 6, (sec % 60) * 6];
    if (sc.customHands?.length) {
      for (const ch of sc.customHands) {
        if (ch.handId === 2 && !sc.showSecHand) continue;
        const [px, py] = ch.pivot;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(((angles[ch.handId] ?? 0) * Math.PI) / 180);
        ctx.drawImage(ch.img, ch.x - px, ch.y - py, ch.w, ch.h);
        ctx.restore();
      }
    } else {
      const style = sc.handStyle ?? 'baton';
      const drawHand = (deg: number, len: number, thick: number, color: string) => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((deg * Math.PI) / 180);
        drawHandShape(ctx, len, thick, color, style);
        ctx.restore();
      };
      drawHand(angles[0], sc.hourHandLen ?? 108, sc.hourHandWidth ?? 12, sc.hourHandColor);
      drawHand(angles[1], sc.minHandLen ?? 152, sc.minHandWidth ?? 8, sc.minHandColor);
      if (sc.showSecHand) drawHand(angles[2], sc.secHandLen ?? 166, sc.secHandWidth ?? 4, sc.secHandColor);
    }
    ctx.fillStyle = sc.centerDotColor || (sc.showSecHand ? sc.secHandColor : sc.hourHandColor);
    ctx.beginPath();
    ctx.arc(cx, cy, sc.centerDotSize ?? 7, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  if (mode === 'animated') {
    const sc = cfg as StudioConfig;
    const sz = sc.animSize;
    const ax = Math.max(0, Math.min(SCREEN_W - sz, Math.round((SCREEN_W - sz) / 2) + (sc.animX ?? 0)));
    const ay = Math.min(SCREEN_H - sz, Math.max(0, sc.animY));
    if (sc.animFrames.length > 0) {
      ctx.drawImage(sc.animFrames[animFrameIdx % sc.animFrames.length], ax, ay, sz, sz);
    } else {
      drawDefaultAnimFrame(ctx, ax, ay, sz, sc.animAccent, animFrameIdx);
    }
  }

  if (mode === 'weekday' || mode === 'telemetry' || mode === 'animated') {
    const sc = cfg as StudioConfig;
    ctx.save();
    applyShadow(ctx, sc);
    ctx.fillStyle = sc.weekdayColor;
    ctx.font = `600 ${sc.weekdaySize}px ${sc.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = Math.min(SCREEN_W, sc.weekdayFull ? Math.max(180, Math.round(sc.weekdaySize * 7.5)) : Math.max(96, Math.round(sc.weekdaySize * 4)));
    const h = Math.max(24, Math.round(sc.weekdaySize * 1.35));
    const wx = Math.max(0, Math.min(SCREEN_W - w, Math.round((SCREEN_W - w) / 2) + (sc.weekdayX ?? 0)));
    ctx.fillText(sc.weekdayFull ? DAYS_FULL[weekdayIdx] : DAYS_SHORT[weekdayIdx], wx + w / 2, sc.weekdayY + h / 2);
    ctx.restore();
  }

  const resolved = layout ?? computeDigitLayout(cfg);
  const xy = computeClockCoords(cfg, resolved.cellW);
  for (let i = 0; i < 4; i++) {
    const color = i < 2 ? cfg.hourColor : cfg.minColor;
    const sprite = renderDigitCanvas(timeStr[i], color, cfg, resolved, true);
    ctx.drawImage(sprite, xy[i * 2], xy[i * 2 + 1]);
  }

  if (mode === 'telemetry') {
    const sc = cfg as StudioConfig;
    const bat = resolveBatteryBox(sc);
    if (bat) {
      drawBatteryFrame(ctx, bat.x, bat.y, bat.w, bat.h, bat.style, sc.batteryColor || sc.statColor, 7);
    }
    ctx.save();
    applyShadow(ctx, sc);
    ctx.fillStyle = sc.statColor;
    ctx.font = `600 ${sc.statSize}px ${sc.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('8420', sc.stepsX, sc.stepsY);
    ctx.fillText('312', sc.calX, sc.calY);
    ctx.restore();
  }
}

export async function buildFace(cfg: StudioConfig): Promise<BuildOutput> {
  const [bgCanvas, bgCtx] = makeCanvas(SCREEN_W, SCREEN_H);
  drawBackground(bgCtx, cfg, SCREEN_W, SCREEN_H);
  const bgSprite = imageDataToRaw(bgCtx.getImageData(0, 0, SCREEN_W, SCREEN_H));

  const layout = cfg.mode === 'analog' ? undefined : computeDigitLayout(cfg);
  const [mockCanvas] = makeCanvas(SCREEN_W, SCREEN_H);
  renderMockFrame(mockCanvas, cfg, '1009', layout);
  const [prevCanvas, prevCtx] = makeCanvas(PREV_W, PREV_H);
  prevCtx.drawImage(mockCanvas, 0, 0, PREV_W, PREV_H);
  const prevSprite = imageDataToRaw(prevCtx.getImageData(0, 0, PREV_W, PREV_H));

  const sprites: RawSprite[] = [bgSprite];
  const groups: Array<{ gid: number; digits: number[] }> = [];
  const widgets: WidgetSpec[] = [];
  let ver = 0x0002;
  let prefix: Uint8Array | undefined;

  if (cfg.mode === 'analog') {
    ver = 0x000a;
    const cx = SCREEN_W / 2;
    const cy = SCREEN_H / 2;
    const hLen = cfg.hourHandLen ?? 108;
    const hW = cfg.hourHandWidth ?? 12;
    const mLen = cfg.minHandLen ?? 152;
    const mW = cfg.minHandWidth ?? 8;
    const sLen = cfg.secHandLen ?? 166;
    const sW = cfg.secHandWidth ?? 4;
    if (cfg.customHands?.length) {
      for (const ch of cfg.customHands) {
        if (ch.handId === 2 && !cfg.showSecHand) continue;
        const [c, ctx] = makeCanvas(ch.w, ch.h);
        ctx.clearRect(0, 0, ch.w, ch.h);
        ctx.drawImage(ch.img, 0, 0, ch.w, ch.h);
        const sid = sprites.length;
        sprites.push(imageDataToRaw(ctx.getImageData(0, 0, ch.w, ch.h)));
        widgets.push({ type: 0x0a, handId: ch.handId, x: ch.x, y: ch.y, sprite: sid, pivot: ch.pivot });
      }
    } else {
      const hStyle = cfg.handStyle ?? 'baton';
      const hSp = renderHandSprite(hLen, hW, cfg.hourHandColor, hStyle);
      const mSp = renderHandSprite(mLen, mW, cfg.minHandColor, hStyle);
      const hId = sprites.length; sprites.push(hSp);
      const mId = sprites.length; sprites.push(mSp);
      widgets.push({ type: 0x0a, handId: 0, x: Math.round(cx - hSp.w / 2), y: cy - hLen, sprite: hId, pivot: [cx, cy] });
      widgets.push({ type: 0x0a, handId: 1, x: Math.round(cx - mSp.w / 2), y: cy - mLen, sprite: mId, pivot: [cx, cy] });
      if (cfg.showSecHand) {
        const sSp = renderHandSprite(sLen, sW, cfg.secHandColor, hStyle);
        const sId = sprites.length; sprites.push(sSp);
        widgets.push({ type: 0x0a, handId: 2, x: Math.round(cx - sSp.w / 2), y: cy - sLen, sprite: sId, pivot: [cx, cy] });
      }
    }
    const pinSp = renderCenterPin(cfg.centerDotColor || (cfg.showSecHand ? cfg.secHandColor : cfg.hourHandColor), cfg.centerDotSize ?? 7);
    const pinId = sprites.length; sprites.push(pinSp);
    widgets.push({ type: 0x00, x: Math.round(cx - pinSp.w / 2), y: Math.round(cy - pinSp.h / 2), sprite: pinId });
  } else {
    const g0: number[] = [];
    for (let d = 0; d < 10; d++) {
      g0.push(sprites.length);
      sprites.push(renderDigitSprite(d, cfg.hourColor, cfg, layout!));
    }
    const g1: number[] = [];
    for (let d = 0; d < 10; d++) {
      g1.push(sprites.length);
      sprites.push(renderDigitSprite(d, cfg.minColor, cfg, layout!));
    }
    groups.push({ gid: 0, digits: g0 }, { gid: 1, digits: g1 });

    if (cfg.mode === 'weekday' || cfg.mode === 'telemetry' || cfg.mode === 'animated') {
      const wd = renderWeekdaySprites(cfg);
      const wdIds = wd.sprites.map((sp) => {
        const id = sprites.length;
        sprites.push(sp);
        return id;
      });
      widgets.push({ type: 0x04, flag: 1, x: wd.x, y: wd.y, sprites: wdIds });
      ver = 0x0004;
    }

    if (cfg.mode === 'animated') {
      ver = 0x001a;
      prefix = new Uint8Array([0x00, 0x02, 0x00, 0x00]);
      const sz = cfg.animSize;
      const frameSprites: RawSprite[] =
        cfg.animFrames.length > 0
          ? cfg.animFrames.map((img) => {
              const [c, ctx] = makeCanvas(sz, sz);
              ctx.clearRect(0, 0, sz, sz);
              ctx.drawImage(img, 0, 0, sz, sz);
              return imageDataToRaw(ctx.getImageData(0, 0, sz, sz));
            })
          : renderDefaultAnimFrames(cfg);
      const animIds = frameSprites.map((sp) => {
        const id = sprites.length;
        sprites.push(sp);
        return id;
      });
      widgets.push({
        type: 0x1a,
        unk: 0,
        x: Math.max(0, Math.min(SCREEN_W - sz, Math.round((SCREEN_W - sz) / 2) + (cfg.animX ?? 0))),
        y: Math.min(SCREEN_H - sz, Math.max(0, cfg.animY)),
        sprites: animIds,
      });
    }

    widgets.push({ type: 0x02, groups: [0, 0, 1, 1], xy: computeClockCoords(cfg, layout!.cellW) });

    if (cfg.mode === 'telemetry') {
      ver = 0x0009;
      const sw = Math.max(12, Math.round(cfg.statSize * 0.65));
      const sh = Math.max(16, Math.round(cfg.statSize * 1.15));
      const g2: number[] = [];
      for (let d = 0; d < 10; d++) {
        g2.push(sprites.length);
        sprites.push(renderSimpleDigitSprite(d, cfg.statColor, sw, sh, cfg.statSize, cfg));
      }
      groups.push({ gid: 2, digits: g2 });
      widgets.push({ type: 0x07, gid: 2, align: 2, x: cfg.stepsX, y: cfg.stepsY });
      widgets.push({ type: 0x09, gid: 2, align: 2, x: cfg.calX, y: cfg.calY });
      const bat = resolveBatteryBox(cfg);
      if (bat) {
        ver = 0x0012;
        const batSprites = renderBatterySprites(bat.w, bat.h, bat.style, cfg.batteryColor || cfg.statColor);
        const batIds = batSprites.map((sp) => {
          const id = sprites.length;
          sprites.push(sp);
          return id;
        });
        widgets.push({ type: 0x12, unk: 6, x: bat.x, y: bat.y, sprites: batIds });
      }
    }
  }

  const spec: FaceSpec = {
    ver,
    prefix,
    groups,
    bg: { x: 0, y: 0, sprite: 0 },
    widgets,
    sprites,
    preview: prevSprite,
  };

  const bin = compileFace(spec);
  const report = simulateWatch(bin);
  const sha256 = await sha256Hex(bin);
  return { bin, sha256, report };
}

export async function buildTwoToneFace(cfg: TwoToneConfig): Promise<BuildOutput> {
  return buildFace({
    ...cfg,
    mode: 'digital',
    weekdayColor: '#a1a1aa',
    weekdaySize: 24,
    weekdayY: 24,
    weekdayFull: true,
    statColor: '#4ade80',
    statSize: 24,
    statIconSize: 20,
    statIconGap: 6,
    stepsX: 110,
    stepsY: 376,
    calX: 258,
    calY: 376,
    dialStyle: 'typography',
    dialColor: '#27272a',
    hourHandColor: '#f4f4f5',
    minHandColor: '#f4f4f5',
    secHandColor: '#ff9f0a',
    centerDotColor: '#ff9f0a',
    showSecHand: true,
    animFrames: [],
    animAccent: '#ff9f0a',
    animX: 0,
    animY: 24,
    animSize: 120,
  });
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
