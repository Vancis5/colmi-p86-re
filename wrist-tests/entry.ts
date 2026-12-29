import {
  buildFace,
  renderMockFrame,
  SCREEN_H,
  SCREEN_W,
  type FaceMode,
  type StudioConfig,
} from '../web/src/lib/builder.ts';
import { simulateWatch } from '../web/src/lib/verifier.ts';

function defaultConfig(mode: FaceMode): StudioConfig {
  const cfg: StudioConfig = {
    mode,
    bgColor: '#080808',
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
    hourColor: '#f4f4f5',
    minColor: '#f59e0b',
    digitW: 136,
    digitH: 144,
    timeX: 0,
    hourY: 92,
    minY: 226,
    digitGap: 14,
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
    secHandColor: '#f59e0b',
    centerDotColor: '#f59e0b',
    showSecHand: true,
    animFrames: [],
    animAccent: '#f59e0b',
    animX: 0,
    animY: 24,
    animSize: 120,
  };

  if (mode === 'animated') {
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
  } else if (mode === 'telemetry') {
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
  } else if (mode === 'weekday') {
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

function toBase64(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 8192;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, Math.min(i + CHUNK, bytes.length)));
  }
  return btoa(s);
}

async function main() {
  const mode = (new URLSearchParams(location.search).get('mode') || 'digital') as FaceMode;
  try {
    let fontLoaded = false;
    try {
      await document.fonts?.load('700 136px "Unbounded"', '0123456789');
      await document.fonts?.ready;
      fontLoaded = Array.from(document.fonts || []).some(
        (f) => f.family.replace(/["']/g, '') === 'Unbounded' && f.status === 'loaded',
      );
    } catch {
      fontLoaded = false;
    }

    const cfg = defaultConfig(mode);
    const out = await buildFace(cfg);
    // Double-check standalone verifier inside the browser runtime too
    const report = simulateWatch(out.bin);

    const canvas = document.createElement('canvas');
    canvas.width = SCREEN_W;
    canvas.height = SCREEN_H;
    renderMockFrame(canvas, cfg, '1234');
    const previewDataUrl = canvas.toDataURL('image/png');

    await fetch('/__save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ok: true,
        mode,
        builder: 'web/src/lib/builder.ts#buildFace',
        fontLoaded,
        fontFamily: cfg.fontFamily,
        userAgent: navigator.userAgent,
        sha256: out.sha256,
        report,
        binBase64: toBase64(out.bin),
        previewDataUrl,
      }),
    });
  } catch (err) {
    await fetch('/__save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ok: false,
        mode,
        error: err instanceof Error ? err.stack || err.message : String(err),
      }),
    });
  }
}

void main();
