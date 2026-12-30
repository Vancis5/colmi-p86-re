/** Versioned JSON project save/load for P86 Studio (zero dependencies). */
import type { ClockLayout, FaceMode, HandStyle, StudioConfig } from './builder.ts';

export const PROJECT_VERSION = 1;
export const MAX_ANIM_FRAMES = 12;

export type SerializableStudioConfig = Omit<StudioConfig, 'bgImage' | 'animFrames' | 'customHands'>;

export interface CustomFontAsset {
  label: string;
  mime: string;
  dataUrl: string;
}

export interface P86ProjectFile {
  version: 1;
  savedAt: string;
  config: SerializableStudioConfig;
  selectedFont: string;
  assets: {
    bgImage: string | null;
    animFrames: string[];
    customFont: CustomFontAsset | null;
  };
}

const VALID_MODES = new Set<FaceMode>(['digital', 'weekday', 'telemetry', 'analog', 'animated']);
const VALID_CLOCK_LAYOUTS = new Set<ClockLayout>(['stacked', 'inline']);
const VALID_DIAL_STYLES = new Set<StudioConfig['dialStyle']>(['typography', 'ticks', 'minimal', 'none']);
const VALID_HAND_STYLES = new Set<HandStyle>(['baton', 'blade', 'needle']);

const IMAGE_DATA_URL_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/;
const FONT_DATA_URL_RE = /^data:(?:font|application)\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/;

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isStr(v: unknown): v is string {
  return typeof v === 'string';
}

function isBool(v: unknown): v is boolean {
  return typeof v === 'boolean';
}

function reqNum(obj: Record<string, unknown>, key: string): number {
  const v = obj[key];
  if (!isFiniteNum(v)) throw new Error(`Invalid numeric field: config.${key}`);
  return v;
}

function optNum(obj: Record<string, unknown>, key: string): number | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (!isFiniteNum(v)) throw new Error(`Invalid numeric field: config.${key}`);
  return v;
}

function optStr(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (!isStr(v)) throw new Error(`Invalid string field: config.${key}`);
  return v;
}

function optBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  if (v === undefined) return undefined;
  if (!isBool(v)) throw new Error(`Invalid boolean field: config.${key}`);
  return v;
}

function reqStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (!isStr(v)) throw new Error(`Invalid string field: config.${key}`);
  return v;
}

function reqBool(obj: Record<string, unknown>, key: string): boolean {
  const v = obj[key];
  if (!isBool(v)) throw new Error(`Invalid boolean field: config.${key}`);
  return v;
}

export function serializeProject(
  cfg: StudioConfig,
  opts: {
    selectedFont: string;
    bgImageDataUrl?: string | null;
    animFrameDataUrls?: string[];
    customFont?: CustomFontAsset | null;
    savedAt?: string;
  },
): P86ProjectFile {
  const { bgImage: _bg, animFrames: _af, customHands: _ch, ...rest } = cfg;
  return {
    version: PROJECT_VERSION,
    savedAt: opts.savedAt ?? new Date().toISOString(),
    config: {
      ...rest,
      batteryStyle: 'none', // forced off until 0x0023 container emit is verified
    },
    selectedFont: opts.selectedFont,
    assets: {
      bgImage: opts.bgImageDataUrl ?? null,
      animFrames: (opts.animFrameDataUrls ?? []).slice(0, MAX_ANIM_FRAMES),
      customFont: opts.customFont ? { ...opts.customFont } : null,
    },
  };
}

export function parseProject(rawJson: string): P86ProjectFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Project file is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Project file must be a JSON object.');
  }
  const root = parsed as Record<string, unknown>;
  if (root.version !== PROJECT_VERSION) {
    throw new Error(`Unsupported project version: ${String(root.version)} (expected ${PROJECT_VERSION}).`);
  }
  if (!root.config || typeof root.config !== 'object' || Array.isArray(root.config)) {
    throw new Error('Project file is missing config object.');
  }
  const c = root.config as Record<string, unknown>;
  if (!isStr(c.mode) || !VALID_MODES.has(c.mode as FaceMode)) {
    throw new Error(`Invalid mode: ${String(c.mode)}`);
  }
  if (!isStr(c.dialStyle) || !VALID_DIAL_STYLES.has(c.dialStyle as StudioConfig['dialStyle'])) {
    throw new Error(`Invalid dialStyle: ${String(c.dialStyle)}`);
  }
  const handStyle = c.handStyle === undefined ? undefined : (c.handStyle as HandStyle);
  if (handStyle !== undefined && !VALID_HAND_STYLES.has(handStyle)) {
    throw new Error(`Invalid handStyle: ${String(c.handStyle)}`);
  }
  const clockLayout = c.clockLayout === undefined ? undefined : (c.clockLayout as ClockLayout);
  if (clockLayout !== undefined && !VALID_CLOCK_LAYOUTS.has(clockLayout)) {
    throw new Error(`Invalid clockLayout: ${String(c.clockLayout)}`);
  }

  const config: SerializableStudioConfig = {
    mode: c.mode as FaceMode,
    bgColor: reqStr(c, 'bgColor'),
    bgZoom: optNum(c, 'bgZoom'),
    bgOffsetX: optNum(c, 'bgOffsetX'),
    bgOffsetY: optNum(c, 'bgOffsetY'),
    bgExposure: optNum(c, 'bgExposure'),
    bgContrast: optNum(c, 'bgContrast'),
    bgSaturation: optNum(c, 'bgSaturation'),
    bgBlur: optNum(c, 'bgBlur'),
    bgVignette: optNum(c, 'bgVignette'),
    bgFadeTop: optBool(c, 'bgFadeTop'),
    bgFadeBottom: optBool(c, 'bgFadeBottom'),
    bgFadeLeft: optBool(c, 'bgFadeLeft'),
    bgFadeRight: optBool(c, 'bgFadeRight'),
    bgFadeIntensity: optNum(c, 'bgFadeIntensity'),
    bgFadeLength: optNum(c, 'bgFadeLength'),
    textShadow: optNum(c, 'textShadow'),
    fontFamily: reqStr(c, 'fontFamily'),
    fontWeight: reqNum(c, 'fontWeight'),
    fontSize: reqNum(c, 'fontSize'),
    hourColor: reqStr(c, 'hourColor'),
    minColor: reqStr(c, 'minColor'),
    colonColor: optStr(c, 'colonColor'),
    digitW: reqNum(c, 'digitW'),
    digitH: reqNum(c, 'digitH'),
    clockLayout,
    timeX: optNum(c, 'timeX'),
    hourY: reqNum(c, 'hourY'),
    minY: reqNum(c, 'minY'),
    digitGap: reqNum(c, 'digitGap'),
    colonGap: optNum(c, 'colonGap'),
    colonSize: optNum(c, 'colonSize'),
    colonOffsetX: optNum(c, 'colonOffsetX'),
    colonOffsetY: optNum(c, 'colonOffsetY'),
    weekdayColor: reqStr(c, 'weekdayColor'),
    weekdaySize: reqNum(c, 'weekdaySize'),
    weekdayX: optNum(c, 'weekdayX'),
    weekdayY: reqNum(c, 'weekdayY'),
    weekdayFull: reqBool(c, 'weekdayFull'),
    statColor: reqStr(c, 'statColor'),
    statSize: reqNum(c, 'statSize'),
    statIconSize: reqNum(c, 'statIconSize'),
    statIconGap: reqNum(c, 'statIconGap'),
    stepsX: reqNum(c, 'stepsX'),
    stepsY: reqNum(c, 'stepsY'),
    calX: reqNum(c, 'calX'),
    calY: reqNum(c, 'calY'),
    batteryStyle: 'none', // forced off until 0x0023 container emit is verified
    batteryX: optNum(c, 'batteryX'),
    batteryY: optNum(c, 'batteryY'),
    handStyle,
    dialStyle: c.dialStyle as StudioConfig['dialStyle'],
    dialColor: reqStr(c, 'dialColor'),
    dialOffsetX: optNum(c, 'dialOffsetX'),
    dialOffsetY: optNum(c, 'dialOffsetY'),
    dialFontSize: optNum(c, 'dialFontSize'),
    dialOpacity: optNum(c, 'dialOpacity'),
    hourHandColor: reqStr(c, 'hourHandColor'),
    minHandColor: reqStr(c, 'minHandColor'),
    secHandColor: reqStr(c, 'secHandColor'),
    centerDotColor: reqStr(c, 'centerDotColor'),
    hourHandLen: optNum(c, 'hourHandLen'),
    hourHandWidth: optNum(c, 'hourHandWidth'),
    minHandLen: optNum(c, 'minHandLen'),
    minHandWidth: optNum(c, 'minHandWidth'),
    secHandLen: optNum(c, 'secHandLen'),
    secHandWidth: optNum(c, 'secHandWidth'),
    centerDotSize: optNum(c, 'centerDotSize'),
    showSecHand: reqBool(c, 'showSecHand'),
    animAccent: reqStr(c, 'animAccent'),
    animX: reqNum(c, 'animX'),
    animY: reqNum(c, 'animY'),
    animSize: reqNum(c, 'animSize'),
  };

  const selectedFont = isStr(root.selectedFont) ? root.selectedFont : '';
  const savedAt = isStr(root.savedAt) ? root.savedAt : '';

  const assetsObj = (root.assets && typeof root.assets === 'object' && !Array.isArray(root.assets))
    ? (root.assets as Record<string, unknown>)
    : {};

  let bgImage: string | null = null;
  if (assetsObj.bgImage !== undefined && assetsObj.bgImage !== null) {
    if (!isStr(assetsObj.bgImage) || !IMAGE_DATA_URL_RE.test(assetsObj.bgImage)) {
      throw new Error('Invalid assets.bgImage data URL.');
    }
    bgImage = assetsObj.bgImage;
  }

  const animFrames: string[] = [];
  if (assetsObj.animFrames !== undefined && assetsObj.animFrames !== null) {
    if (!Array.isArray(assetsObj.animFrames)) {
      throw new Error('assets.animFrames must be an array.');
    }
    if (assetsObj.animFrames.length > MAX_ANIM_FRAMES) {
      throw new Error(`Too many animFrames (${assetsObj.animFrames.length} > ${MAX_ANIM_FRAMES}).`);
    }
    for (let i = 0; i < assetsObj.animFrames.length; i++) {
      const f = assetsObj.animFrames[i];
      if (!isStr(f) || !IMAGE_DATA_URL_RE.test(f)) {
        throw new Error(`Invalid assets.animFrames[${i}] data URL.`);
      }
      animFrames.push(f);
    }
  }

  let customFont: CustomFontAsset | null = null;
  if (assetsObj.customFont !== undefined && assetsObj.customFont !== null) {
    if (typeof assetsObj.customFont !== 'object' || Array.isArray(assetsObj.customFont)) {
      throw new Error('Invalid assets.customFont object.');
    }
    const cf = assetsObj.customFont as Record<string, unknown>;
    if (!isStr(cf.label) || !cf.label.trim()) {
      throw new Error('Invalid assets.customFont.label.');
    }
    if (!isStr(cf.mime) || !cf.mime.trim()) {
      throw new Error('Invalid assets.customFont.mime.');
    }
    if (!isStr(cf.dataUrl) || !FONT_DATA_URL_RE.test(cf.dataUrl)) {
      throw new Error('Invalid assets.customFont.dataUrl.');
    }
    customFont = { label: cf.label, mime: cf.mime, dataUrl: cf.dataUrl };
  }

  return {
    version: PROJECT_VERSION,
    savedAt,
    config,
    selectedFont,
    assets: { bgImage, animFrames, customFont },
  };
}
