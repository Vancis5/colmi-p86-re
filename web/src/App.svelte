<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    buildFace,
    clampBgOffsets,
    createBuildCoordinator,
    renderMockFrame,
    SCREEN_H,
    SCREEN_W,
    type BuildOutput,
    type FaceMode,
    type StudioConfig,
  } from './lib/builder.ts';
  import { generateFlasherScript } from './lib/flasher.ts';
  import { simulateWatch, type VerifyReport } from './lib/verifier.ts';
  import { parseProject, serializeProject, type CustomFontAsset } from './lib/project.ts';
  import { OFFICIAL_HAND_SETS } from './lib/officialHands.ts';
  import { type CustomHandLayer } from './lib/builder.ts';
  import { sha256Hex } from './lib/rle.ts';

  type GoogleFont = { name: string; weight: number; group: string };

  const GOOGLE_FONTS: GoogleFont[] = [
    // Geometric / Modern Sans (12)
    { name: 'Inter', weight: 600, group: 'Sans' },
    { name: 'Space Grotesk', weight: 700, group: 'Sans' },
    { name: 'Plus Jakarta Sans', weight: 700, group: 'Sans' },
    { name: 'DM Sans', weight: 700, group: 'Sans' },
    { name: 'Outfit', weight: 600, group: 'Sans' },
    { name: 'Sora', weight: 600, group: 'Sans' },
    { name: 'Syne', weight: 700, group: 'Sans' },
    { name: 'Manrope', weight: 700, group: 'Sans' },
    { name: 'Montserrat', weight: 700, group: 'Sans' },
    { name: 'Poppins', weight: 600, group: 'Sans' },
    { name: 'Rubik', weight: 600, group: 'Sans' },
    { name: 'Work Sans', weight: 600, group: 'Sans' },
    // Condensed / Tall Watch (10)
    { name: 'Bebas Neue', weight: 400, group: 'Condensed' },
    { name: 'Oswald', weight: 600, group: 'Condensed' },
    { name: 'Barlow Condensed', weight: 700, group: 'Condensed' },
    { name: 'Antonio', weight: 700, group: 'Condensed' },
    { name: 'Big Shoulders Display', weight: 700, group: 'Condensed' },
    { name: 'Fjalla One', weight: 400, group: 'Condensed' },
    { name: 'Staatliches', weight: 400, group: 'Condensed' },
    { name: 'Teko', weight: 600, group: 'Condensed' },
    { name: 'Anton', weight: 400, group: 'Condensed' },
    { name: 'Archivo Narrow', weight: 700, group: 'Condensed' },
    // Display / Sci-Fi / Retro (10)
    { name: 'Orbitron', weight: 700, group: 'Display' },
    { name: 'Chakra Petch', weight: 700, group: 'Display' },
    { name: 'Oxanium', weight: 700, group: 'Display' },
    { name: 'Russo One', weight: 400, group: 'Display' },
    { name: 'Audiowide', weight: 400, group: 'Display' },
    { name: 'Michroma', weight: 400, group: 'Display' },
    { name: 'Righteous', weight: 400, group: 'Display' },
    { name: 'Bungee', weight: 400, group: 'Display' },
    { name: 'Black Ops One', weight: 400, group: 'Display' },
    { name: 'Wallpoet', weight: 400, group: 'Display' },
    // Monospace / Pixel (8)
    { name: 'JetBrains Mono', weight: 700, group: 'Mono & Pixel' },
    { name: 'Space Mono', weight: 700, group: 'Mono & Pixel' },
    { name: 'IBM Plex Mono', weight: 600, group: 'Mono & Pixel' },
    { name: 'Roboto Mono', weight: 600, group: 'Mono & Pixel' },
    { name: 'Major Mono Display', weight: 400, group: 'Mono & Pixel' },
    { name: 'VT323', weight: 400, group: 'Mono & Pixel' },
    { name: 'Silkscreen', weight: 400, group: 'Mono & Pixel' },
    { name: 'Press Start 2P', weight: 400, group: 'Mono & Pixel' },
    // Serif / Editorial (6)
    { name: 'Playfair Display', weight: 700, group: 'Serif' },
    { name: 'Fraunces', weight: 700, group: 'Serif' },
    { name: 'Instrument Serif', weight: 400, group: 'Serif' },
    { name: 'DM Serif Display', weight: 400, group: 'Serif' },
    { name: 'Cormorant Garamond', weight: 700, group: 'Serif' },
    { name: 'Bodoni Moda', weight: 700, group: 'Serif' },
    // Rounded / Heavy (4)
    { name: 'Unbounded', weight: 700, group: 'Rounded & Heavy' },
    { name: 'Fredoka', weight: 600, group: 'Rounded & Heavy' },
    { name: 'Comfortaa', weight: 700, group: 'Rounded & Heavy' },
    { name: 'Alfa Slab One', weight: 400, group: 'Rounded & Heavy' },
  ];

  const FONT_GROUPS = [...new Set(GOOGLE_FONTS.map((f) => f.group))];
  const loadedFonts = new Set<string>();
  const pendingFonts = new Map<string, Promise<void>>();

  function ensureGoogleFont(font: GoogleFont): Promise<void> {
    const key = `${font.name}:${font.weight}`;
    if (loadedFonts.has(key)) return Promise.resolve();
    const existing = pendingFonts.get(key);
    if (existing) return existing;

    const p = (async () => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      const familyParam = encodeURIComponent(font.name).replace(/%20/g, '+');
      link.href = `https://fonts.googleapis.com/css2?family=${familyParam}:wght@${font.weight}&display=swap`;
      document.head.appendChild(link);
      await new Promise<void>((resolve) => {
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => resolve(), { once: true });
      });
      try {
        await document.fonts.load(`${font.weight} 20px "${font.name}"`, font.name);
      } catch {
        // Ignore offline/font load errors.
      }
      loadedFonts.add(key);
      pendingFonts.delete(key);
    })();

    pendingFonts.set(key, p);
    return p;
  }

  // Lazy-load dropdown fonts as they scroll into view
  let fontObserver: IntersectionObserver | null = null;
  function setupFontObserver(sc: HTMLElement) {
    fontObserver?.disconnect();
    fontObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const name = (entry.target as HTMLElement).dataset.font;
          if (!name) continue;
          const font = GOOGLE_FONTS.find((f) => f.name === name);
          if (font) ensureGoogleFont(font);
          fontObserver?.unobserve(entry.target);
        }
      },
      { root: sc, rootMargin: '140px 0px' }
    );
    sc.querySelectorAll<HTMLElement>('[data-font]').forEach((el) => {
      fontObserver?.observe(el);
    });
    return () => {
      fontObserver?.disconnect();
      fontObserver = null;
    };
  }

  function normalizeHex(raw: string): string | null {
    const clean = raw.trim().replace(/^#/, '');
    if (/^[0-9a-f]{3}$/i.test(clean)) {
      return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toLowerCase();
    }
    if (/^[0-9a-f]{6}$/i.test(clean)) {
      return `#${clean.toLowerCase()}`;
    }
    return null;
  }

  type ColorKey = 'hourColor' | 'minColor' | 'colonColor' | 'bgColor' | 'weekdayColor' | 'statColor' | 'dialColor' | 'hourHandColor' | 'minHandColor' | 'secHandColor' | 'centerDotColor' | 'animAccent';

  function onHexInput(key: ColorKey, e: Event) {
    const v = normalizeHex((e.currentTarget as HTMLInputElement).value);
    if (v) {
      cfg[key] = v;
      markEdited();
    }
  }

  function onHexBlur(key: ColorKey, e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    input.value = cfg[key];
  }

  const MODES: Array<{ id: FaceMode; label: string }> = [
    { id: 'digital', label: 'Digital' },
    { id: 'weekday', label: 'Weekday' },
    { id: 'telemetry', label: 'Telemetry' },
    { id: 'analog', label: 'Analog' },
    { id: 'animated', label: 'Tap Cycle' },
  ];

  const DEFAULT_PRESET = 'Two-Tone Minimal';

  const PRESETS: Record<string, { selectedFont: string; config: Partial<StudioConfig> }> = {
    'Two-Tone Minimal': {
      selectedFont: 'Unbounded',
      config: {
        mode: 'digital',
        bgColor: '#110a03',
        bgZoom: 1,
        bgOffsetX: 0,
        bgOffsetY: 0,
        bgExposure: 100,
        bgContrast: 0,
        bgSaturation: 100,
        bgBlur: 0,
        bgVignette: 0,
        bgFadeTop: false,
        bgFadeBottom: false,
        bgFadeLeft: false,
        bgFadeRight: false,
        bgFadeIntensity: 0,
        bgFadeLength: 35,
        textShadow: 0,
        fontFamily: '"Unbounded", sans-serif',
        fontWeight: 700,
        fontSize: 136,
        hourColor: '#ffe9d6',
        minColor: '#fcaa1d',
        colonColor: '#f4f4f5',
        digitW: 113,
        digitH: 144,
        clockLayout: 'stacked',
        timeX: 0,
        hourY: 100,
        minY: 220,
        digitGap: -9,
        colonGap: 16,
        colonSize: 100,
        colonOffsetX: 0,
        colonOffsetY: 0,
        weekdayColor: '#c9a27a',
        weekdaySize: 24,
        weekdayX: 0,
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
        batteryStyle: 'none',
        batteryX: 0,
        batteryY: 14,
        handStyle: 'baton',
        dialStyle: 'typography',
        dialColor: '#27272a',
        dialOffsetX: 0,
        dialOffsetY: 0,
        dialFontSize: 112,
        dialOpacity: 100,
        hourHandColor: '#f4f4f5',
        minHandColor: '#f4f4f5',
        secHandColor: '#f59e0b',
        centerDotColor: '#f59e0b',
        hourHandLen: 108,
        hourHandWidth: 12,
        minHandLen: 152,
        minHandWidth: 8,
        secHandLen: 166,
        secHandWidth: 4,
        centerDotSize: 7,
        showSecHand: true,
        animAccent: '#f59e0b',
        animX: 0,
        animY: 24,
        animSize: 120,
      },
    },
    'Pure Mono': {
      selectedFont: '',
      config: {
        mode: 'digital',
        bgColor: '#0d0d0d',
        bgZoom: 1,
        bgOffsetX: 0,
        bgOffsetY: 0,
        bgExposure: 100,
        bgContrast: 0,
        bgSaturation: 100,
        bgBlur: 0,
        bgVignette: 0,
        bgFadeTop: false,
        bgFadeBottom: false,
        bgFadeLeft: false,
        bgFadeRight: false,
        bgFadeIntensity: 0,
        bgFadeLength: 35,
        textShadow: 0,
        fontFamily: 'ui-monospace, SFMono-Regular, monospace',
        fontWeight: 700,
        fontSize: 130,
        hourColor: '#ffffff',
        minColor: '#71717a',
        colonColor: '#f4f4f5',
        digitW: 103,
        digitH: 180,
        clockLayout: 'stacked',
        timeX: 3,
        hourY: 85,
        minY: 187,
        digitGap: -28,
        colonGap: 16,
        colonSize: 100,
        colonOffsetX: 0,
        colonOffsetY: 0,
        weekdayColor: '#a1a1aa',
        weekdaySize: 24,
        weekdayX: 0,
        weekdayY: 26,
        weekdayFull: true,
        statColor: '#4ade80',
        statSize: 24,
        statIconSize: 20,
        statIconGap: 6,
        stepsX: 110,
        stepsY: 376,
        calX: 258,
        calY: 376,
        batteryStyle: 'none',
        batteryX: 0,
        batteryY: 14,
        handStyle: 'baton',
        dialStyle: 'typography',
        dialColor: '#27272a',
        dialOffsetX: 0,
        dialOffsetY: 0,
        dialFontSize: 112,
        dialOpacity: 100,
        hourHandColor: '#f4f4f5',
        minHandColor: '#f4f4f5',
        secHandColor: '#f59e0b',
        centerDotColor: '#f59e0b',
        hourHandLen: 108,
        hourHandWidth: 12,
        minHandLen: 152,
        minHandWidth: 8,
        secHandLen: 166,
        secHandWidth: 4,
        centerDotSize: 7,
        showSecHand: true,
        animAccent: '#f59e0b',
        animX: 0,
        animY: 24,
        animSize: 120,
      },
    },
    'Warm Editorial': {
      selectedFont: 'DM Serif Display',
      config: {
        mode: 'digital',
        bgColor: '#18181b',
        bgZoom: 1,
        bgOffsetX: 0,
        bgOffsetY: 0,
        bgExposure: 100,
        bgContrast: 0,
        bgSaturation: 100,
        bgBlur: 0,
        bgVignette: 0,
        bgFadeTop: false,
        bgFadeBottom: false,
        bgFadeLeft: false,
        bgFadeRight: false,
        bgFadeIntensity: 0,
        bgFadeLength: 35,
        textShadow: 0,
        fontFamily: '"DM Serif Display", sans-serif',
        fontWeight: 400,
        fontSize: 160,
        hourColor: '#fef3c7',
        minColor: '#fb7185',
        colonColor: '#f4f4f5',
        digitW: 112,
        digitH: 130,
        clockLayout: 'stacked',
        timeX: 0,
        hourY: 97,
        minY: 228,
        digitGap: -19,
        colonGap: 16,
        colonSize: 100,
        colonOffsetX: 0,
        colonOffsetY: 0,
        weekdayColor: '#a1a1aa',
        weekdaySize: 24,
        weekdayX: 0,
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
        batteryStyle: 'none',
        batteryX: 0,
        batteryY: 14,
        handStyle: 'baton',
        dialStyle: 'typography',
        dialColor: '#27272a',
        dialOffsetX: 0,
        dialOffsetY: 0,
        dialFontSize: 112,
        dialOpacity: 100,
        hourHandColor: '#f4f4f5',
        minHandColor: '#f4f4f5',
        secHandColor: '#f59e0b',
        centerDotColor: '#f59e0b',
        hourHandLen: 108,
        hourHandWidth: 12,
        minHandLen: 152,
        minHandWidth: 8,
        secHandLen: 166,
        secHandWidth: 4,
        centerDotSize: 7,
        showSecHand: true,
        animAccent: '#f59e0b',
        animX: 0,
        animY: 24,
        animSize: 120,
      },
    },
    'Bungee': {
      selectedFont: 'Bungee',
      config: {
        mode: 'digital',
        bgColor: '#1a1309',
        bgZoom: 1,
        bgOffsetX: 0,
        bgOffsetY: 0,
        bgExposure: 100,
        bgContrast: 0,
        bgSaturation: 100,
        bgBlur: 0,
        bgVignette: 0,
        bgFadeTop: false,
        bgFadeBottom: false,
        bgFadeLeft: false,
        bgFadeRight: false,
        bgFadeIntensity: 0,
        bgFadeLength: 35,
        textShadow: 0,
        fontFamily: '"Bungee", sans-serif',
        fontWeight: 400,
        fontSize: 136,
        hourColor: '#ffe5c7',
        minColor: '#d1901f',
        colonColor: '#f4f4f5',
        digitW: 64,
        digitH: 160,
        clockLayout: 'stacked',
        timeX: 0,
        hourY: 92,
        minY: 205,
        digitGap: -5,
        colonGap: 16,
        colonSize: 100,
        colonOffsetX: 0,
        colonOffsetY: 0,
        weekdayColor: '#a1a1aa',
        weekdaySize: 24,
        weekdayX: 0,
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
        batteryStyle: 'none',
        batteryX: 0,
        batteryY: 14,
        handStyle: 'baton',
        dialStyle: 'typography',
        dialColor: '#27272a',
        dialOffsetX: 0,
        dialOffsetY: 0,
        dialFontSize: 112,
        dialOpacity: 100,
        hourHandColor: '#f4f4f5',
        minHandColor: '#f4f4f5',
        secHandColor: '#f59e0b',
        centerDotColor: '#f59e0b',
        hourHandLen: 108,
        hourHandWidth: 12,
        minHandLen: 152,
        minHandWidth: 8,
        secHandLen: 166,
        secHandWidth: 4,
        centerDotSize: 7,
        showSecHand: true,
        animAccent: '#f59e0b',
        animX: 0,
        animY: 24,
        animSize: 120,
      },
    },
    'Sports Telemetry': {
      selectedFont: 'JetBrains Mono',
      config: {
        mode: 'telemetry',
        bgColor: '#eeebe7',
        bgZoom: 1,
        bgOffsetX: 0,
        bgOffsetY: 0,
        bgExposure: 100,
        bgContrast: 0,
        bgSaturation: 100,
        bgBlur: 0,
        bgVignette: 0,
        bgFadeTop: false,
        bgFadeBottom: false,
        bgFadeLeft: false,
        bgFadeRight: false,
        bgFadeIntensity: 0,
        bgFadeLength: 35,
        textShadow: 0,
        fontFamily: '"JetBrains Mono", sans-serif',
        fontWeight: 700,
        fontSize: 114,
        hourColor: '#283cd7',
        minColor: '#11123b',
        colonColor: '#11123b',
        digitW: 88,
        digitH: 106,
        clockLayout: 'stacked',
        timeX: 0,
        hourY: 110,
        minY: 208,
        digitGap: -22,
        colonGap: 35,
        colonSize: 100,
        colonOffsetX: 0,
        colonOffsetY: 0,
        weekdayColor: '#11123b',
        weekdaySize: 24,
        weekdayX: 0,
        weekdayY: 51,
        weekdayFull: true,
        statColor: '#11123b',
        statSize: 24,
        statIconSize: 36,
        statIconGap: 6,
        stepsX: 110,
        stepsY: 382,
        calX: 258,
        calY: 382,
        batteryStyle: 'none',
        batteryX: 0,
        batteryY: 14,
        handStyle: 'baton',
        dialStyle: 'typography',
        dialColor: '#27272a',
        dialOffsetX: 0,
        dialOffsetY: 0,
        dialFontSize: 112,
        dialOpacity: 100,
        hourHandColor: '#f4f4f5',
        minHandColor: '#f4f4f5',
        secHandColor: '#f59e0b',
        centerDotColor: '#f59e0b',
        hourHandLen: 108,
        hourHandWidth: 12,
        minHandLen: 152,
        minHandWidth: 8,
        secHandLen: 166,
        secHandWidth: 4,
        centerDotSize: 7,
        showSecHand: true,
        animAccent: '#f59e0b',
        animX: 0,
        animY: 24,
        animSize: 120,
      },
    },
    'Pulse Orbit': {
      selectedFont: 'Fredoka',
      config: {
        mode: 'animated',
        bgColor: '#0b0a14',
        bgZoom: 1,
        bgOffsetX: 0,
        bgOffsetY: 0,
        bgExposure: 100,
        bgContrast: 0,
        bgSaturation: 100,
        bgBlur: 0,
        bgVignette: 0,
        bgFadeTop: false,
        bgFadeBottom: false,
        bgFadeLeft: false,
        bgFadeRight: false,
        bgFadeIntensity: 0,
        bgFadeLength: 35,
        textShadow: 0,
        fontFamily: '"Fredoka", sans-serif',
        fontWeight: 600,
        fontSize: 104,
        hourColor: '#f4f2ff',
        minColor: '#a78bfa',
        colonColor: '#a78bfa',
        digitW: 52,
        digitH: 88,
        clockLayout: 'inline',
        timeX: 0,
        hourY: 326,
        minY: 314,
        digitGap: 1,
        colonGap: 30,
        colonSize: 100,
        colonOffsetX: 0,
        colonOffsetY: 0,
        weekdayColor: '#8e8aa8',
        weekdaySize: 27,
        weekdayX: 0,
        weekdayY: 290,
        weekdayFull: false,
        statColor: '#4ade80',
        statSize: 24,
        statIconSize: 20,
        statIconGap: 6,
        stepsX: 110,
        stepsY: 376,
        calX: 258,
        calY: 376,
        batteryStyle: 'none',
        batteryX: 0,
        batteryY: 14,
        handStyle: 'baton',
        dialStyle: 'typography',
        dialColor: '#27272a',
        dialOffsetX: 0,
        dialOffsetY: 0,
        dialFontSize: 112,
        dialOpacity: 100,
        hourHandColor: '#f4f4f5',
        minHandColor: '#f4f4f5',
        secHandColor: '#f59e0b',
        centerDotColor: '#f59e0b',
        hourHandLen: 108,
        hourHandWidth: 12,
        minHandLen: 152,
        minHandWidth: 8,
        secHandLen: 166,
        secHandWidth: 4,
        centerDotSize: 7,
        showSecHand: true,
        animAccent: '#c4b5fd',
        animX: 0,
        animY: 51,
        animSize: 214,
      },
    },
  };

  let cfg = $state<StudioConfig>({
    ...(PRESETS[DEFAULT_PRESET].config as StudioConfig),
    bgImage: null,
    animFrames: [],
  });

  type SidebarTab = 'style' | 'layout' | 'image' | 'presets';
  const TABS: Array<{ id: SidebarTab; label: string }> = [
    { id: 'style', label: 'Style' },
    { id: 'layout', label: 'Layout' },
    { id: 'image', label: 'Image' },
    { id: 'presets', label: 'Presets' },
  ];

  let activeTab = $state<SidebarTab>('style');
  let openLayoutGroup = $state<string | null>('time');
  const PREVIEW_TIMES = ['1234', '1009', '0856', '2359'] as const;

  function toggleLayoutGroup(id: string, e: MouseEvent) {
    e.preventDefault();
    openLayoutGroup = openLayoutGroup === id ? null : id;
  }

  function validLayoutGroups(mode: FaceMode): string[] {
    if (mode === 'analog') return ['dial', 'hands', 'second'];
    const g = ['time', 'cells'];
    if (mode !== 'digital') g.push('weekday');
    if (mode === 'telemetry') g.push('stats');
    if (mode === 'animated') g.push('cycle');
    return g;
  }
  let activePreset = $state<string | null>(DEFAULT_PRESET);
  let selectedFont = $state(PRESETS[DEFAULT_PRESET].selectedFont);
  let fontMenuOpen = $state(false);
  let fontLoading = $state(false);
  let customFontLabel = $state<string | null>(null);
  let customFontAsset = $state<CustomFontAsset | null>(null);
  let bgImageDataUrl = $state<string | null>(null);
  let animFrameDataUrls = $state<string[]>([]);
  let selectedOfficialHandSet = $state('');

  async function onHandSelect(value: string) {
    if (value.startsWith('official:')) {
      const id = value.slice('official:'.length);
      const set = OFFICIAL_HAND_SETS.find((s) => s.id === id);
      if (!set) return;
      try {
        const layers: CustomHandLayer[] = [];
        for (const h of set.hands) {
          const res = await fetch(`/official/hands/${h.file}`);
          if (!res.ok) throw new Error(`HTTP ${res.status} loading ${h.file}`);
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => { URL.revokeObjectURL(url); resolve(el); };
            el.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Decode failed: ${h.file}`)); };
            el.src = url;
          });
          layers.push({ handId: h.handId, img, x: h.x, y: h.y, w: h.w, h: h.h, pivot: h.pivot });
        }
        selectedOfficialHandSet = id;
        cfg.customHands = layers;
        markEdited();
      } catch (e) {
        buildError = `Hand set load failed: ${e instanceof Error ? e.message : String(e)}`;
        logOpen = true;
      }
      return;
    }
    selectedOfficialHandSet = '';
    cfg.customHands = null;
    cfg.handStyle = value as StudioConfig['handStyle'];
    markEdited();
  }



  let canvasEl: HTMLCanvasElement;
  let dotsEl: HTMLCanvasElement;
  let ddEl: HTMLDivElement;
  let tabEls = $state<Partial<Record<SidebarTab, HTMLButtonElement>>>({});

  function onTabKeydown(e: KeyboardEvent) {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = TABS.length - 1;
    if (nextIdx === -1) return;
    e.preventDefault();
    const next = TABS[nextIdx].id;
    activeTab = next;
    tabEls[next]?.focus();
  }

  let mockTime = $state('2359');
  let mockSec = $state(35);
  let mockWeekday = $state(3);
  let liveTime = $state(false);
  let activeTimeIdx = $derived(
    liveTime ? PREVIEW_TIMES.length : PREVIEW_TIMES.indexOf(mockTime as (typeof PREVIEW_TIMES)[number])
  );
  let animFrameIdx = $state(0);

  function syncLiveClock() {
    const d = new Date();
    mockTime = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
    mockSec = d.getSeconds();
    mockWeekday = d.getDay();
  }
  let building = $state(false);
  let buildDirty = $state(false);
  let buildResult = $state<BuildOutput | null>(null);
  let buildError = $state<string | null>(null);
  const buildCoord = createBuildCoordinator((c) => buildFace(c as StudioConfig));
  let activeBuildToken = 0;

  let inspectResult = $state<{ name: string; report: VerifyReport; sha256: string; bin: Uint8Array } | null>(null);
  let inspectError = $state<string | null>(null);

  let logOpen = $state(false);
  let dockHeight = $state(0);
  let notice = $state<string | null>(null);
  let replaceDialog = $state<HTMLDialogElement | undefined>(undefined);
  let pendingProjectName = $state('');
  let replaceResolve: ((ok: boolean) => void) | null = null;

  function confirmReplaceProject(name: string): Promise<boolean> {
    if (!replaceDialog) return Promise.resolve(false);
    pendingProjectName = name;
    return new Promise((resolve) => {
      replaceResolve = resolve;
      replaceDialog!.showModal();
    });
  }

  function onReplaceDialogClose() {
    if (!replaceDialog) return;
    const confirmed = replaceDialog.returnValue === 'replace';
    replaceDialog.returnValue = '';
    replaceResolve?.(confirmed);
    replaceResolve = null;
  }

  let activeBin = $derived(inspectResult ? inspectResult.bin : buildResult?.bin ?? null);
  let activeReport = $derived(inspectResult ? inspectResult.report : buildResult?.report ?? null);
  let activeSha = $derived(inspectResult ? inspectResult.sha256 : buildResult?.sha256 ?? null);
  let activeError = $derived(buildError || inspectError);
  let activeModeIdx = $derived(Math.max(0, MODES.findIndex((m) => m.id === cfg.mode)));
  let activeTabIdx = $derived(Math.max(0, TABS.findIndex((t) => t.id === activeTab)));
  let isVerified = $derived(!building && !buildDirty && !activeError && !!activeReport && !!activeSha);
  let canDownload = $derived(!building && !buildDirty && !buildError && !inspectResult && !!buildResult);

  let fontButtonLabel = $derived(
    fontLoading
      ? 'Loading font…'
      : selectedFont || customFontLabel || 'Pick a Google Font'
  );

  function parseHexRgb(hex: string): [number, number, number] {
    const clean = hex.replace('#', '');
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0,
    ];
  }

  function relLuminance(r: number, g: number, b: number): number {
    const lin = (c: number) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  let dialContrast = $derived.by(() => {
    const [br, bg, bb] = parseHexRgb(cfg.bgColor);
    const [dr, dg, db] = parseHexRgb(cfg.dialColor);
    const a = Math.max(0, Math.min(1, (cfg.dialOpacity ?? 100) / 100));
    const l1 = relLuminance(br, bg, bb);
    const l2 = relLuminance(dr * a + br * (1 - a), dg * a + bg * (1 - a), db * a + bb * (1 - a));
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  });

  function pct(val: number, min: number, max: number): string {
    return `${(((val - min) / (max - min)) * 100).toFixed(2)}%`;
  }

  const MAX_HISTORY = 50;

  type HistoryEntry = {
    cfg: StudioConfig;
    activePreset: string | null;
    selectedFont: string;
    customFontLabel: string | null;
    customFontAsset: CustomFontAsset | null;
    bgImageDataUrl: string | null;
    animFrameDataUrls: string[];
    selectedOfficialHandSet: string;
  };

  function captureSnapshot(): HistoryEntry {
    return {
      cfg: {
        ...cfg,
        animFrames: [...cfg.animFrames],
        customHands: cfg.customHands ? [...cfg.customHands] : cfg.customHands,
      },
      activePreset,
      selectedFont,
      customFontLabel,
      customFontAsset: customFontAsset ? { ...customFontAsset } : null,
      bgImageDataUrl,
      animFrameDataUrls: [...animFrameDataUrls],
      selectedOfficialHandSet,
    };
  }

  function snapshotKey(entry: HistoryEntry): string {
    return JSON.stringify({
      cfg: {
        ...entry.cfg,
        bgImage: entry.cfg.bgImage ? entry.bgImageDataUrl ?? 'img' : null,
        animFrames: entry.cfg.animFrames.length,
        customHands: entry.selectedOfficialHandSet,
      },
      activePreset: entry.activePreset,
      selectedFont: entry.selectedFont,
      customFontLabel: entry.customFontLabel,
      animFrameDataUrls: entry.animFrameDataUrls,
      selectedOfficialHandSet: entry.selectedOfficialHandSet,
    });
  }

  let past = $state<HistoryEntry[]>([]);
  let future = $state<HistoryEntry[]>([]);
  let lastCommitted: HistoryEntry = captureSnapshot();
  let pendingUndoBase: HistoryEntry | null = null;
  let historyTimer: ReturnType<typeof setTimeout> | null = null;

  function commitHistory() {
    if (historyTimer !== null) {
      clearTimeout(historyTimer);
      historyTimer = null;
    }
    if (!pendingUndoBase) return;
    const snap = captureSnapshot();
    if (snapshotKey(snap) !== snapshotKey(pendingUndoBase)) {
      past = [...past.slice(-(MAX_HISTORY - 1)), pendingUndoBase];
      future = [];
    }
    lastCommitted = snap;
    pendingUndoBase = null;
  }

  function scheduleHistory() {
    if (!pendingUndoBase) pendingUndoBase = lastCommitted;
    if (historyTimer !== null) clearTimeout(historyTimer);
    historyTimer = setTimeout(commitHistory, 300);
  }

  function restoreSnapshot(snap: HistoryEntry) {
    inspectResult = null;
    inspectError = null;
    Object.assign(cfg, {
      ...snap.cfg,
      animFrames: [...snap.cfg.animFrames],
      customHands: snap.cfg.customHands ? [...snap.cfg.customHands] : snap.cfg.customHands,
    });
    activePreset = snap.activePreset;
    selectedFont = snap.selectedFont;
    customFontLabel = snap.customFontLabel;
    customFontAsset = snap.customFontAsset ? { ...snap.customFontAsset } : null;
    bgImageDataUrl = snap.bgImageDataUrl;
    animFrameDataUrls = [...snap.animFrameDataUrls];
    selectedOfficialHandSet = snap.selectedOfficialHandSet;
    lastCommitted = captureSnapshot();
    markDirty(false);
  }

  let canUndo = $derived(past.length > 0 || pendingUndoBase !== null);
  let canRedo = $derived(future.length > 0);

  function undo() {
    if (historyTimer !== null) {
      clearTimeout(historyTimer);
      historyTimer = null;
    }
    if (pendingUndoBase) {
      const current = captureSnapshot();
      const base = pendingUndoBase;
      pendingUndoBase = null;
      if (snapshotKey(current) !== snapshotKey(base)) {
        future = [...future, current];
        restoreSnapshot(base);
        return;
      }
    }
    if (!past.length) return;
    const prev = past[past.length - 1];
    past = past.slice(0, -1);
    future = [...future, captureSnapshot()];
    restoreSnapshot(prev);
  }

  function redo() {
    if (!future.length) return;
    if (historyTimer !== null) {
      clearTimeout(historyTimer);
      historyTimer = null;
    }
    pendingUndoBase = null;
    const next = future[future.length - 1];
    future = future.slice(0, -1);
    past = [...past, captureSnapshot()];
    restoreSnapshot(next);
  }

  function markDirty(record = true) {
    buildCoord.invalidate();
    activeBuildToken++;
    building = false;
    buildDirty = true;
    buildError = null;
    notice = null;
    if (record) scheduleHistory();
  }

  function renderPresetThumb(name: string) {
    return (canvas: HTMLCanvasElement) => {
      const preset = PRESETS[name];
      const draw = () => {
        const presetCfg: StudioConfig = untrack(() => ({
          ...cfg,
          bgImage: null,
          animFrames: [],
          customHands: null,
          ...preset.config,
        }));
        renderMockFrame(canvas, presetCfg, '1009', undefined, 0, 35, 3);
      };
      draw();
      document.fonts?.ready.then(draw);
      const gf = preset.selectedFont ? GOOGLE_FONTS.find((f) => f.name === preset.selectedFont) : undefined;
      if (gf) ensureGoogleFont(gf).then(draw);
    };
  }

  async function applyPreset(name: string) {
    const preset = PRESETS[name];
    activePreset = name;
    inspectResult = null;
    inspectError = null;
    selectedFont = preset.selectedFont;
    customFontLabel = null;
    customFontAsset = null;
    Object.assign(cfg, preset.config);
    markDirty();
    if (preset.selectedFont) {
      const font = GOOGLE_FONTS.find((f) => f.name === preset.selectedFont);
      if (font) {
        fontLoading = true;
        await ensureGoogleFont(font);
        try {
          await document.fonts.load(`${font.weight} 120px "${font.name}"`, '0123456789:');
        } catch {
          // Fall back silently if offline.
        }
        fontLoading = false;
        markDirty(false);
      }
    }
  }

  function markEdited() {
    activePreset = null;
    markDirty();
  }

  async function selectGoogleFont(name: string) {
    const font = GOOGLE_FONTS.find((f) => f.name === name);
    if (!font) return;
    fontMenuOpen = false;
    selectedFont = name;
    customFontLabel = null;
    customFontAsset = null;
    activePreset = null;
    markDirty();
    fontLoading = true;
    await ensureGoogleFont(font);
    try {
      await document.fonts.load(`${font.weight} 120px "${font.name}"`, '0123456789:');
    } catch {
      // Fall back silently if offline.
    }
    cfg.fontFamily = `"${font.name}", sans-serif`;
    cfg.fontWeight = font.weight;
    markDirty();
    fontLoading = false;
  }

  function applyModeLayoutDefaults(mode: FaceMode) {
    cfg.clockLayout = 'stacked';
    cfg.timeX = 0;
    cfg.weekdayX = 0;
    cfg.digitGap = 14;
    if (mode === 'animated') {
      cfg.fontSize = 96;
      cfg.digitW = 76;
      cfg.digitH = 104;
      cfg.digitGap = -6;
      cfg.weekdayY = 185;
      cfg.weekdaySize = 24;
      cfg.weekdayFull = true;
      cfg.hourY = 217;
      cfg.minY = 306;
      cfg.animX = 0;
      cfg.animY = 34;
      cfg.animSize = 125;
    } else if (mode === 'telemetry') {
      cfg.fontSize = 103;
      cfg.digitW = 88;
      cfg.digitH = 122;
      cfg.digitGap = -9;
      cfg.weekdayY = 48;
      cfg.weekdaySize = 24;
      cfg.weekdayFull = true;
      cfg.hourY = 100;
      cfg.minY = 195;
      cfg.statSize = 24;
      cfg.statIconSize = 36;
      cfg.statIconGap = 6;
      cfg.stepsX = 110;
      cfg.stepsY = 376;
      cfg.calX = 258;
      cfg.calY = 376;
      cfg.batteryStyle = 'none';
      cfg.batteryX = 0;
      cfg.batteryY = 14;
    } else if (mode === 'weekday') {
      cfg.fontSize = 120;
      cfg.digitW = 94;
      cfg.digitH = 171;
      cfg.digitGap = -10;
      cfg.weekdayY = 94;
      cfg.weekdaySize = 24;
      cfg.weekdayFull = true;
      cfg.hourY = 107;
      cfg.minY = 219;
    } else if (mode === 'digital') {
      cfg.fontSize = 136;
      cfg.digitW = 113;
      cfg.digitH = 144;
      cfg.hourY = 100;
      cfg.minY = 220;
      cfg.digitGap = -9;
    } else if (mode === 'analog') {
      cfg.handStyle = 'baton';
      cfg.dialStyle = 'typography';
      cfg.dialOffsetX = 0;
      cfg.dialOffsetY = 0;
      cfg.dialFontSize = 112;
      cfg.dialOpacity = 100;
      cfg.hourHandLen = 108;
      cfg.hourHandWidth = 14;
      cfg.minHandLen = 155;
      cfg.minHandWidth = 10;
      cfg.secHandLen = 166;
      cfg.secHandWidth = 4;
      cfg.centerDotSize = 7;
      cfg.showSecHand = true;
    }
  }

  function setClockLayout(layout: 'stacked' | 'inline') {
    if ((cfg.clockLayout ?? 'stacked') === layout) return;
    if (layout === 'inline') {
      cfg.clockLayout = 'inline';
      cfg.timeX = 0;
      cfg.fontSize = 76;
      cfg.digitW = 68;
      cfg.digitH = 88;
      cfg.digitGap = 0;
      cfg.colonGap = 16;
      cfg.hourY = 326;
    } else {
      applyModeLayoutDefaults(cfg.mode);
    }
    markEdited();
  }

  function centerLayout() {
    cfg.timeX = 0;
    cfg.weekdayX = 0;
    cfg.animX = 0;
    if (cfg.mode === 'telemetry') {
      cfg.stepsX = 110;
      cfg.calX = 258;
    }
    markEdited();
  }

  function getSliderDefault(label: string): number | null {
    const m = cfg.mode;
    const byMode = <T,>(d: T, w: T, t: T, a: T) => (m === 'digital' ? d : m === 'weekday' ? w : m === 'telemetry' ? t : a);
    const inline = cfg.clockLayout === 'inline';
    const map: Record<string, number> = {
      'Time X': 0,
      'Font size': inline ? 76 : byMode(136, 120, 112, 96),
      'Digit gap': inline ? 0 : 14,
      'Colon gap': 16,
      'Colon size': 100,
      'Colon X': 0,
      'Colon Y': 0,
      'Line gap': byMode(134, 162, 130, 112),
      'Hours Y': byMode(92, 86, 78, 204),
      'Time Y': 326,
      'Minutes Y': byMode(226, 248, 208, 316),
      'Digit cell width': inline ? 68 : byMode(136, 94, 88, 76),
      'Digit cell height': inline ? 88 : byMode(144, 130, 120, 104),
      'Weekday size': 24,
      'Weekday X': 0,
      'Weekday Y': byMode(24, 30, 26, 160),
      'Steps X': 110,
      'Steps Y': 376,
      'Calories X': 258,
      'Calories Y': 376,
      'Stat size': 24,
      'Icon size': 20,
      'Icon gap': 6,
      'Anim X': 0,
      'Anim Y': 24,
      'Anim size': 120,
      'Dial X': 0,
      'Dial Y': 0,
      'Numeral size': 112,
      'Dial opacity': 100,
      'Hour length': 108,
      'Hour width': 12,
      'Min length': 152,
      'Min width': 8,
      'Sec length': 166,
      'Sec width': 4,
      'Center dot': 7,
      'Crop zoom': 1,
      'Vignette': 0,
      'Exposure': 100,
      'Contrast': 0,
      'Saturation': 100,
      'Blur': 0,
      'Shadow': 0,
      'Intensity': 0,
      'Fade length': 35,
    };
    return label in map ? map[label] : null;
  }

  function onPanelDblClick(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (!target || target.tagName !== 'INPUT' || (target as HTMLInputElement).type !== 'range') return;
    const field = target.closest('.slider-field');
    const label = field?.querySelector('.slider-label')?.textContent?.trim();
    if (!label) return;
    const def = getSliderDefault(label);
    if (def === null) return;
    const range = target as HTMLInputElement;
    range.value = String(def);
    range.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function onPanelClick(e: MouseEvent) {
    const valEl = (e.target as HTMLElement | null)?.closest('.slider-val') as HTMLElement | null;
    if (!valEl || valEl.querySelector('input')) return;
    const field = valEl.closest('.slider-field');
    const range = field?.querySelector('input[type="range"]') as HTMLInputElement | null;
    if (!range) return;
    e.preventDefault();
    const min = Number(range.min);
    const max = Number(range.max);
    const step = range.step || '1';
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'slider-val-input';
    input.min = range.min;
    input.max = range.max;
    input.step = step;
    input.value = range.value;
    const prev = valEl.textContent ?? '';
    valEl.textContent = '';
    valEl.appendChild(input);
    input.focus();
    input.select();

    let done = false;
    const finish = (commit: boolean) => {
      if (done) return;
      done = true;
      const raw = Number(input.value);
      input.remove();
      valEl.textContent = prev;
      if (commit && Number.isFinite(raw)) {
        const clamped = Math.max(min, Math.min(max, raw));
        range.value = String(clamped);
        range.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    input.addEventListener('blur', () => finish(true), { once: true });
    input.addEventListener('keydown', (ke) => {
      if (ke.key === 'Enter') { ke.preventDefault(); finish(true); }
      else if (ke.key === 'Escape') { ke.preventDefault(); finish(false); }
    });
  }

  function resetLayout() {
    applyModeLayoutDefaults(cfg.mode);
    markEdited();
  }

  function selectMode(mode: FaceMode) {
    activePreset = null;
    inspectResult = null;
    inspectError = null;
    cfg.mode = mode;
    applyModeLayoutDefaults(mode);
    if (mode === 'weekday') {
      cfg.weekdayColor = '#c9a27a';
    } else if (mode === 'telemetry') {
      cfg.weekdayColor = '#c9a27a';
      cfg.statColor = '#c9a27a';
    } else if (mode === 'analog') {
      cfg.dialColor = '#513d2a';
      cfg.hourHandColor = '#ffecc2';
      cfg.minHandColor = '#ffecc2';
      cfg.secHandColor = '#f59e0b';
      cfg.centerDotColor = '#f59e0b';
    } else if (mode === 'animated') {
      cfg.weekdayColor = '#c9a27a';
      cfg.animAccent = '#f59e0b';
    }
    const valid = validLayoutGroups(mode);
    if (openLayoutGroup !== null && !valid.includes(openLayoutGroup)) {
      openLayoutGroup = valid[0];
    }
    markDirty();
  }

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((res, rej) => {
      const reader = new FileReader();
      reader.onload = () => res(String(reader.result));
      reader.onerror = () => rej(reader.error ?? new Error(`Failed to read ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  function decodeImageDataUrl(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((res, rej) => {
      const el = new Image();
      el.onload = () => res(el);
      el.onerror = () => rej(new Error('Failed to decode image asset.'));
      el.src = dataUrl;
    });
  }

  async function onAnimFramesUpload(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (!files.length) return;
    const imgs: HTMLImageElement[] = [];
    const urls: string[] = [];
    for (const file of files.slice(0, 12)) {
      const dataUrl = await readFileAsDataUrl(file);
      const img = await decodeImageDataUrl(dataUrl);
      urls.push(dataUrl);
      imgs.push(img);
    }
    cfg.animFrames = imgs;
    animFrameDataUrls = urls;
    markDirty();
    input.value = '';
  }

  $effect(() => {
    if (!canvasEl) return;
    void [
      cfg.mode,
      cfg.bgColor,
      cfg.bgImage,
      cfg.bgZoom,
      cfg.bgOffsetX,
      cfg.bgOffsetY,
      cfg.bgExposure,
      cfg.bgContrast,
      cfg.bgSaturation,
      cfg.bgBlur,
      cfg.bgVignette,
      cfg.bgFadeTop,
      cfg.bgFadeBottom,
      cfg.bgFadeLeft,
      cfg.bgFadeRight,
      cfg.bgFadeIntensity,
      cfg.bgFadeLength,
      cfg.textShadow,
      cfg.fontFamily,
      cfg.fontWeight,
      cfg.fontSize,
      cfg.hourColor,
      cfg.minColor,
      cfg.colonColor,
      cfg.digitW,
      cfg.digitH,
      cfg.clockLayout,
      cfg.timeX,
      cfg.hourY,
      cfg.minY,
      cfg.digitGap,
      cfg.colonGap,
      cfg.colonSize,
      cfg.colonOffsetX,
      cfg.colonOffsetY,
      cfg.weekdayColor,
      cfg.weekdaySize,
      cfg.weekdayX,
      cfg.weekdayY,
      cfg.weekdayFull,
      cfg.statColor,
      cfg.statSize,
      cfg.statIconSize,
      cfg.statIconGap,
      cfg.stepsX,
      cfg.stepsY,
      cfg.calX,
      cfg.calY,
      cfg.batteryStyle,
      cfg.batteryColor,
      cfg.batteryX,
      cfg.batteryY,
      cfg.handStyle,
      cfg.customHands,
      cfg.dialStyle,
      cfg.dialColor,
      cfg.dialOffsetX,
      cfg.dialOffsetY,
      cfg.dialFontSize,
      cfg.dialOpacity,
      cfg.hourHandColor,
      cfg.minHandColor,
      cfg.secHandColor,
      cfg.centerDotColor,
      cfg.hourHandLen,
      cfg.hourHandWidth,
      cfg.minHandLen,
      cfg.minHandWidth,
      cfg.secHandLen,
      cfg.secHandWidth,
      cfg.centerDotSize,
      cfg.showSecHand,
      cfg.animFrames,
      cfg.animAccent,
      cfg.animX,
      cfg.animY,
      cfg.animSize,
      mockTime,
      mockSec,
      mockWeekday,
      animFrameIdx,
    ];
    const el = canvasEl;
    const raf = requestAnimationFrame(() => {
      renderMockFrame(el, cfg, mockTime, undefined, animFrameIdx, mockSec, mockWeekday);
    });
    return () => cancelAnimationFrame(raf);
  });

  $effect(() => {
    const animateSec = cfg.mode === 'analog' && cfg.showSecHand;
    if (!liveTime && !animateSec) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!liveTime && reduced) return;
    if (liveTime) syncLiveClock();
    const id = setInterval(() => {
      if (liveTime) {
        syncLiveClock();
      } else {
        mockSec = (mockSec + 1) % 60;
      }
    }, 1000);
    return () => clearInterval(id);
  });

  $effect(() => {
    if (cfg.mode !== 'animated') {
      animFrameIdx = 0;
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const id = setInterval(() => {
      animFrameIdx = (animFrameIdx + 1) % Math.max(1, cfg.animFrames.length || 4);
    }, 250);
    return () => clearInterval(id);
  });

  async function runBuild(): Promise<BuildOutput | null> {
    const token = ++activeBuildToken;
    inspectResult = null;
    inspectError = null;
    buildError = null;
    notice = null;
    building = true;
    try {
      const out = await buildCoord.run(cfg);
      if (!out || token !== activeBuildToken) return null;
      buildResult = out;
      buildDirty = false;
      return out;
    } catch (e) {
      if (token !== activeBuildToken) return null;
      buildResult = null;
      buildError = e instanceof Error ? e.message : String(e);
      logOpen = true;
      return null;
    } finally {
      if (token === activeBuildToken) building = false;
    }
  }

  let bgDragging = $state(false);
  let bgDragStart: { px: number; py: number; ox: number; oy: number } | null = null;

  function setBgTransform(zoom: number, ox: number, oy: number) {
    const img = cfg.bgImage;
    if (!img) return;
    const z = Math.max(1, Math.min(3, zoom));
    const clamped = clampBgOffsets(img.naturalWidth, img.naturalHeight, SCREEN_W, SCREEN_H, z, ox, oy);
    cfg.bgZoom = z;
    cfg.bgOffsetX = clamped.ox;
    cfg.bgOffsetY = clamped.oy;
    markDirty();
  }

  function resetBgTransform() {
    cfg.bgZoom = 1;
    cfg.bgOffsetX = 0;
    cfg.bgOffsetY = 0;
    cfg.bgExposure = 100;
    cfg.bgContrast = 0;
    cfg.bgSaturation = 100;
    cfg.bgBlur = 0;
    cfg.bgVignette = 0;
    cfg.bgFadeTop = false;
    cfg.bgFadeBottom = false;
    cfg.bgFadeLeft = false;
    cfg.bgFadeRight = false;
    cfg.bgFadeIntensity = 0;
    cfg.bgFadeLength = 35;
    markDirty();
  }

  function onBgPointerDown(ev: PointerEvent) {
    if (!cfg.bgImage) return;
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    bgDragging = true;
    bgDragStart = { px: ev.clientX, py: ev.clientY, ox: cfg.bgOffsetX ?? 0, oy: cfg.bgOffsetY ?? 0 };
  }

  function onBgPointerMove(ev: PointerEvent) {
    if (!bgDragging || !bgDragStart || !cfg.bgImage || !canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = (ev.clientX - bgDragStart.px) * (SCREEN_W / rect.width);
    const dy = (ev.clientY - bgDragStart.py) * (SCREEN_H / rect.height);
    setBgTransform(cfg.bgZoom ?? 1, bgDragStart.ox + dx, bgDragStart.oy + dy);
  }

  function onBgPointerUp(ev: PointerEvent) {
    if (!bgDragging) return;
    bgDragging = false;
    bgDragStart = null;
    try { (ev.currentTarget as HTMLElement).releasePointerCapture(ev.pointerId); } catch {}
  }

  function onBgWheel(ev: WheelEvent) {
    if (!cfg.bgImage) return;
    ev.preventDefault();
    const factor = ev.deltaY < 0 ? 1.08 : 1 / 1.08;
    setBgTransform((cfg.bgZoom ?? 1) * factor, cfg.bgOffsetX ?? 0, cfg.bgOffsetY ?? 0);
  }

  async function onBgUpload(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const dataUrl = await readFileAsDataUrl(file);
    const img = await decodeImageDataUrl(dataUrl);
    cfg.bgImage = img;
    bgImageDataUrl = dataUrl;
    resetBgTransform();
    input.value = '';
  }

  async function onFontUpload(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    const dataUrl = await readFileAsDataUrl(file);
    const name = 'CustomP86Font';
    const face = new FontFace(name, buf);
    await face.load();
    document.fonts.add(face);
    selectedFont = '';
    const label = file.name.replace(/\.(ttf|otf|woff2?)$/i, '');
    customFontLabel = label;
    customFontAsset = {
      label,
      mime: file.type || 'application/octet-stream',
      dataUrl,
    };
    activePreset = null;
    cfg.fontFamily = `"${name}", sans-serif`;
    markDirty();
    input.value = '';
  }

  function onSaveProject() {
    const project = serializeProject(cfg, {
      selectedFont,
      bgImageDataUrl,
      animFrameDataUrls,
      customFont: customFontAsset,
    });
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `p86-${cfg.mode}-project.json`;
    a.click();
    URL.revokeObjectURL(url);
    notice = 'Saved project JSON.';
  }

  async function onLoadProject(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    buildError = null;
    notice = null;
    try {
      const proj = parseProject(await file.text());

      // Validate and decode ALL assets before touching any state
      const nextBgImg = proj.assets.bgImage ? await decodeImageDataUrl(proj.assets.bgImage) : null;
      const nextAnimImgs: HTMLImageElement[] = [];
      for (const frameUrl of proj.assets.animFrames) {
        nextAnimImgs.push(await decodeImageDataUrl(frameUrl));
      }
      let nextFontFace: FontFace | null = null;
      if (proj.assets.customFont) {
        const buf = await (await fetch(proj.assets.customFont.dataUrl)).arrayBuffer();
        nextFontFace = new FontFace('CustomP86Font', buf);
        await nextFontFace.load();
      }
      if (!nextFontFace && proj.selectedFont) {
        const gf = GOOGLE_FONTS.find((f) => f.name === proj.selectedFont);
        if (gf) {
          await ensureGoogleFont(gf);
          try {
            await document.fonts.load(`${proj.config.fontWeight} 120px "${gf.name}"`, '0123456789:');
          } catch {
            // Fall back silently if offline.
          }
        }
      }

      if (!(await confirmReplaceProject(file.name))) {
        return;
      }

      // Apply mode first so mode layout defaults cannot overwrite saved config
      activePreset = null;
      inspectResult = null;
      inspectError = null;
      cfg.mode = proj.config.mode;
      applyModeLayoutDefaults(proj.config.mode);
      Object.assign(cfg, proj.config, { batteryStyle: 'none' });

      cfg.bgImage = nextBgImg;
      bgImageDataUrl = proj.assets.bgImage;
      cfg.animFrames = nextAnimImgs;
      animFrameDataUrls = [...proj.assets.animFrames];

      if (nextFontFace && proj.assets.customFont) {
        document.fonts.add(nextFontFace);
        selectedFont = '';
        customFontLabel = proj.assets.customFont.label;
        customFontAsset = { ...proj.assets.customFont };
      } else {
        selectedFont = proj.selectedFont;
        customFontLabel = null;
        customFontAsset = null;
      }

      markDirty();
      notice = `Loaded ${file.name}.`;
    } catch (e) {
      buildError = `Load failed: ${e instanceof Error ? e.message : String(e)}`;
      logOpen = true;
    }
  }

  async function onBinInspect(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    inspectError = null;
    inspectResult = null;
    notice = null;
    try {
      const bin = new Uint8Array(await file.arrayBuffer());
      const report = simulateWatch(bin);
      const sha256 = await sha256Hex(bin);
      inspectResult = { name: file.name, report, sha256, bin };
    } catch (e) {
      inspectError = `${file.name}: ${e instanceof Error ? e.message : String(e)}`;
      logOpen = true;
    }
    input.value = '';
  }

  function downloadBin() {
    if (!canDownload || !buildResult) return;
    const verHex = `0x${buildResult.report.ver.toString(16).padStart(4, '0')}`;
    const blob = new Blob([new Uint8Array(buildResult.bin)], { type: 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `p86_${cfg.mode}_${verHex}.bin`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function downloadFlasher() {
    if (!canDownload || !buildResult) return;
    const verHex = `0x${buildResult.report.ver.toString(16).padStart(4, '0')}`;
    const faceName = `p86_${cfg.mode}_${verHex}.bin`;
    const script = generateFlasherScript(buildResult.bin, faceName, buildResult.sha256);
    const blob = new Blob([script], { type: 'text/x-python;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `flash_${faceName.replace(/\.bin$/i, '').replace(/[^a-z0-9._-]+/gi, '_')}.pyw`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // Interactive dot grid on the watch stage
  let dotX = 0;
  let dotY = 0;
  let dotCursorX = 0;
  let dotCursorY = 0;
  let dotCursorInit = false;
  let dotK = 0;
  let dotPower = 0;
  let dotTarget = 0;
  let dotRaf = 0;
  let dotOffsets = new Float32Array(0);
  let dotCols = 0;
  let dotRows = 0;

  function drawDots(now = performance.now()) {
    dotRaf = 0;
    const c = dotsEl;
    if (!c) return;
    const w = c.offsetWidth;
    const h = c.offsetHeight;
    if (!w || !h) return;
    const d = window.devicePixelRatio || 1;
    if (c.width !== w * d || c.height !== h * d) {
      c.width = w * d;
      c.height = h * d;
    }
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    dotK = still ? dotTarget : dotK + (dotTarget - dotK) * 0.12;
    let keepGoing = false;
    if (Math.abs(dotTarget - dotK) < 0.01) {
      dotK = dotTarget;
    } else {
      keepGoing = true;
    }
    if (still) {
      dotPower = 0;
      dotOffsets.fill(0);
    } else {
      dotCursorX += (dotX - dotCursorX) * 0.85;
      dotCursorY += (dotY - dotCursorY) * 0.85;
      dotPower += ((dotTarget ? 1 : 0) - dotPower) * 0.06;
      if (!dotTarget && dotPower < 0.001) dotPower = 0;
      if (dotTarget || dotPower > 0) keepGoing = true;
    }
    const cols = w > 14 ? Math.ceil((w - 14) / 28) : 0;
    const rows = h > 14 ? Math.ceil((h - 14) / 28) : 0;
    if (cols !== dotCols || rows !== dotRows) {
      dotCols = cols;
      dotRows = rows;
      dotOffsets = new Float32Array(cols * rows * 2);
    }
    const g = c.getContext('2d');
    if (!g) return;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    g.globalAlpha = 0.24;
    const R = 250;
    const S = 1.6;
    const time = now * 0.001;
    let moving = false;
    let i = 0;
    for (let y = 14; y < h; y += 28) {
      for (let x = 14; x < w; x += 28) {
        let ox = 0;
        let oy = 0;
        if (!still) {
          const dx = x - dotCursorX;
          const dy = y - dotCursorY;
          const dist = Math.hypot(dx, dy);
          let f = Math.max(0, 1 - dist / 180);
          f = f * f * (3 - 2 * f);
          f = f * dotPower;
          const ux = dist > 0 ? dx / dist : 0;
          const uy = dist > 0 ? dy / dist : 0;
          const wave = Math.sin(dist * 0.065 - time * 4.5);
          const targetX = (ux * wave * 9 - uy * 18) * f;
          const targetY = (uy * wave * 9 + ux * 18) * f;
          ox = dotOffsets[i] + (targetX - dotOffsets[i]) * 0.14;
          oy = dotOffsets[i + 1] + (targetY - dotOffsets[i + 1]) * 0.14;
          if (!dotTarget && dotPower === 0 && Math.abs(ox) < 0.01 && Math.abs(oy) < 0.01) {
            ox = 0;
            oy = 0;
          } else if (Math.abs(ox) >= 0.01 || Math.abs(oy) >= 0.01) {
            moving = true;
          }
          dotOffsets[i] = ox;
          dotOffsets[i + 1] = oy;
        }
        i += 2;
        let t = Math.max(0, 1 - Math.hypot(x - dotX, y - dotY) / R);
        t = t * t * (3 - 2 * t) * dotK;
        g.fillStyle = `rgb(${Math.round(90 + 78 * t)},${Math.round(106 + 78 * t)},${Math.round(130 + 84 * t)})`;
        g.beginPath();
        g.arc(x + ox, y + oy, 1.9 * (1 + S * t), 0, Math.PI * 2);
        g.fill();
      }
    }
    if (keepGoing || moving) kickDots();
  }

  function kickDots() {
    if (!dotRaf) dotRaf = requestAnimationFrame(drawDots);
  }

  function onStagePointerMove(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    dotX = e.clientX - r.left;
    dotY = e.clientY - r.top;
    if (!dotCursorInit) {
      dotCursorX = dotX;
      dotCursorY = dotY;
      dotCursorInit = true;
    }
    dotTarget = 1;
    kickDots();
  }

  function onStagePointerLeave() {
    dotTarget = 0;
    kickDots();
  }

  // Custom overlay scrollbar matching mockup
  function overlayScroll(box: HTMLElement) {
    const sc = box.querySelector(':scope > .sc') as HTMLElement | null;
    const thumb = box.querySelector(':scope > .thumb') as HTMLElement | null;
    if (!sc || !thumb) return;

    const size = () => {
      const v = sc.clientHeight;
      const all = sc.scrollHeight;
      if (all <= v + 1) {
        thumb.style.display = 'none';
        return;
      }
      const len = Math.max(32, (v * v) / all - 8);
      thumb.style.display = 'block';
      thumb.style.height = `${len}px`;
      thumb.style.transform = `translateY(${4 + (sc.scrollTop / (all - v || 1)) * (v - len - 8)}px)`;
    };

    const onScroll = () => size();
    sc.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(size);
    ro.observe(sc);
    Array.from(sc.children).forEach((child) => ro.observe(child));

    let dragging = false;
    let startY = 0;
    let startTop = 0;

    const onDown = (e: PointerEvent) => {
      e.preventDefault();
      dragging = true;
      thumb.setPointerCapture(e.pointerId);
      startY = e.clientY;
      startTop = sc.scrollTop;
    };
    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const denom = sc.clientHeight - thumb.offsetHeight - 8;
      if (denom <= 0) return;
      sc.scrollTop = startTop + ((e.clientY - startY) * (sc.scrollHeight - sc.clientHeight)) / denom;
    };
    const onUp = () => {
      dragging = false;
    };

    thumb.addEventListener('pointerdown', onDown);
    thumb.addEventListener('pointermove', onMove);
    thumb.addEventListener('pointerup', onUp);
    thumb.addEventListener('pointercancel', onUp);
    size();

    return () => {
      sc.removeEventListener('scroll', onScroll);
      ro.disconnect();
      thumb.removeEventListener('pointerdown', onDown);
      thumb.removeEventListener('pointermove', onMove);
      thumb.removeEventListener('pointerup', onUp);
      thumb.removeEventListener('pointercancel', onUp);
    };
  }

  onMount(() => {
    const ro = new ResizeObserver(() => kickDots());
    if (dotsEl) ro.observe(dotsEl);
    kickDots();

    const onDocClick = (e: MouseEvent) => {
      if (fontMenuOpen && ddEl && !ddEl.contains(e.target as Node)) {
        fontMenuOpen = false;
      }
    };
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (fontMenuOpen) fontMenuOpen = false;
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'z') return;
      if (replaceDialog?.open) return;
      const target = e.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        target?.tagName === 'TEXTAREA' ||
        (target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'number' || target.type === 'search'))
      ) {
        return;
      }
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKey);

    // Fade out spinner first, then lift the opaque curtain once Unbounded font & initial build are ready
    const liftCurtain = () => {
      const curtain = document.getElementById('curtain');
      if (!curtain || curtain.dataset.lifted) return;
      curtain.dataset.lifted = '1';
      const spinner = curtain.querySelector('.spinner');
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (spinner && !reduced) {
        spinner.classList.add('is-leaving');
        setTimeout(() => {
          curtain.style.opacity = '0';
          curtain.style.pointerEvents = 'none';
          setTimeout(() => curtain.remove(), 650);
        }, 180);
        return;
      }
      curtain.style.opacity = '0';
      curtain.style.pointerEvents = 'none';
      setTimeout(() => curtain.remove(), 650);
    };
    const fallbackTimer = setTimeout(liftCurtain, 3000);
    (async () => {
      try {
        await document.fonts?.load('700 136px "Unbounded"', '0123456789:');
        await document.fonts?.ready;
        loadedFonts.add('Unbounded:700');
      } catch {
        // Ignore offline/font load errors.
      }
      renderMockFrame(canvasEl, cfg, mockTime);
      await runBuild();
      requestAnimationFrame(() => requestAnimationFrame(liftCurtain));
    })();

    return () => {
      clearTimeout(fallbackTimer);
      if (historyTimer !== null) clearTimeout(historyTimer);
      ro.disconnect();
      if (dotRaf) cancelAnimationFrame(dotRaf);
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('keydown', onDocKey);
    };
  });
</script>

<main
  class="app"
  onpointermove={onStagePointerMove}
  onpointerleave={onStagePointerLeave}
>
  <canvas bind:this={dotsEl} class="dots" aria-hidden="true"></canvas>

  <!-- Left interactive stage -->
  <section class="stage" aria-label="Watch face preview stage">
    <header class="stage-header">
      <h1>Colmi Studio</h1>
      <span class="stage-meta">P86 · 368×448</span>
    </header>

    <div class="watch-wrap">
      <div class="strap" aria-hidden="true"></div>
      <div class="watch" role="img" aria-label={`Watch face preview showing ${mockTime.slice(0, 2)}:${mockTime.slice(2)}`}>
        <canvas
          bind:this={canvasEl}
          width={SCREEN_W}
          height={SCREEN_H}
          style={cfg.bgImage ? `cursor: ${bgDragging ? 'grabbing' : 'grab'}; touch-action: none` : undefined}
          onpointerdown={onBgPointerDown}
          onpointermove={onBgPointerMove}
          onpointerup={onBgPointerUp}
          onpointercancel={onBgPointerUp}
          onwheel={onBgWheel}
        ></canvas>
      </div>
    </div>

    <div class="stage-bar" role="toolbar" aria-label="Stage controls">
      <div class="stage-bar-group" role="group" aria-label="History">
        <button
          type="button"
          class="bar-icon-btn"
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
          aria-keyshortcuts="Control+Z Meta+Z"
          disabled={!canUndo}
          onclick={undo}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
          </svg>
        </button>
        <button
          type="button"
          class="bar-icon-btn"
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
          aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"
          disabled={!canRedo}
          onclick={redo}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 14 5-5-5-5" />
            <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5A5.5 5.5 0 0 0 9.5 20H13" />
          </svg>
        </button>
      </div>

      <span class="stage-bar-sep" aria-hidden="true"></span>

      <div class="stage-bar-group stage-time-track" role="group" aria-label="Preview time">
        {#if activeTimeIdx >= 0}
          <span
            class="pill stage-time-pill"
            style={`transform: translateX(${activeTimeIdx * 100}%)`}
            aria-hidden="true"
          ></span>
        {/if}
        {#each PREVIEW_TIMES as t}
          <button
            type="button"
            class="bar-time-btn"
            aria-pressed={!liveTime && mockTime === t}
            onclick={() => {
              liveTime = false;
              mockTime = t;
              mockWeekday = 3;
            }}
          >
            {t.slice(0, 2)}:{t.slice(2)}
          </button>
        {/each}
        <button
          type="button"
          class="bar-time-btn"
          aria-pressed={liveTime}
          onclick={() => {
            liveTime = true;
            syncLiveClock();
          }}
        >
          Live
        </button>
      </div>
    </div>
  </section>

  <!-- Right side panel -->
  <aside class="sidebar" aria-label="Face settings" style="--dock-h: {dockHeight}px">
    <div class="project-bar">
      <span class="project-title">Project</span>
      <div class="project-actions">
        <label class="btn btn-compact" role="button" tabindex="0">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />
          </svg>
          <span>Load</span>
          <input type="file" accept=".json,application/json" onchange={onLoadProject} class="hidden" />
        </label>
        <button type="button" class="btn btn-compact" onclick={onSaveProject}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
            <path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" />
            <path d="M7 3v4a1 1 0 0 0 1 1h7" />
          </svg>
          <span>Save</span>
        </button>
      </div>
    </div>

    <div class="sidebar-top">
      <!-- Face type -->
      <div class="section-group">
        <h2>Face type</h2>
        <div class="mode-seg" role="group" aria-label="Face type">
          <div class="seg-track">
            <div
              class="pill mode-pill"
              style={`width: ${100 / MODES.length}%; transform: translateX(${activeModeIdx * 100}%)`}
              aria-hidden="true"
            ></div>
            {#each MODES as m}
              <button
                type="button"
                class="mode-seg-btn"
                aria-pressed={cfg.mode === m.id}
                onclick={() => selectMode(m.id)}
              >
                {m.label}
              </button>
            {/each}
          </div>
        </div>
      </div>

      <!-- Tabs -->
      <div class="tabs-bar" role="tablist" aria-label="Inspector sections">
        {#each TABS as t}
          <button
            bind:this={tabEls[t.id]}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            class="tab-btn"
            aria-selected={activeTab === t.id}
            tabindex={activeTab === t.id ? 0 : -1}
            onclick={() => (activeTab = t.id)}
            onkeydown={onTabKeydown}
          >
            {t.label}
          </button>
        {/each}
        <div
          class="pill tab-pill"
          style={`width: ${100 / TABS.length}%; transform: translateX(${activeTabIdx * 100}%)`}
          aria-hidden="true"
        ></div>
      </div>
    </div>

    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <div class="ov panel-scroll" {@attach overlayScroll} ondblclick={onPanelDblClick} onclick={onPanelClick}>
      <div class="sc body">
        <!-- Style tab -->
        <div
          role="tabpanel"
          aria-labelledby="tab-style"
          hidden={activeTab !== 'style' ? true : undefined}
        >
          <div class="panel tab-panel-body">
            <!-- Colors -->
            <div class="section-group">
              <h2>Colors</h2>
              <div class="colors-grid">
                {#if cfg.mode === 'analog'}
                  {#each [
                    ['bgColor', 'Dial BG'],
                    ['dialColor', 'Markers'],
                    ['hourHandColor', 'Hour hand'],
                    ['minHandColor', 'Min hand'],
                    ['secHandColor', 'Sec hand'],
                    ['centerDotColor', 'Center dot'],
                  ] as [key, label]}
                    <div class="color-item" style={key === 'bgColor' && cfg.bgImage ? 'opacity: 0.55' : undefined}>
                      <input
                        type="color"
                        aria-label={`Pick ${label} color`}
                        bind:value={cfg[key as ColorKey]}
                        oninput={markEdited}
                        class="swatch-input"
                      />
                      <span class="color-meta">
                        <span class="color-label">{label}{key === 'bgColor' && cfg.bgImage ? ' (hidden by image)' : ''}</span>
                        <input
                          type="text"
                          class="color-hex-input"
                          aria-label={`${label} hex color`}
                          value={cfg[key as ColorKey]}
                          oninput={(e) => onHexInput(key as ColorKey, e)}
                          onblur={(e) => onHexBlur(key as ColorKey, e)}
                          spellcheck="false"
                          maxlength="7"
                        />
                      </span>
                    </div>
                  {/each}
                {:else}
                  {#each [
                    ['hourColor', 'Hours'],
                    ['minColor', 'Minutes'],
                    ...(cfg.clockLayout === 'inline' ? [['colonColor', 'Colon']] : []),
                    ['bgColor', 'Background'],
                    ...(cfg.mode !== 'digital' ? [['weekdayColor', 'Weekday']] : []),
                    ...(cfg.mode === 'telemetry' ? [['statColor', 'Stats']] : []),
                    ...(cfg.mode === 'animated' ? [['animAccent', 'Accent color']] : []),
                  ] as [key, label]}
                    <div class="color-item" style={key === 'bgColor' && cfg.bgImage ? 'opacity: 0.55' : undefined}>
                      <input
                        type="color"
                        aria-label={key === 'animAccent' ? label : `Pick ${label} color`}
                        bind:value={cfg[key as ColorKey]}
                        oninput={markEdited}
                        class="swatch-input"
                      />
                      <span class="color-meta">
                        <span class="color-label">{label}{key === 'bgColor' && cfg.bgImage ? ' (hidden by image)' : ''}</span>
                        <input
                          type="text"
                          class="color-hex-input"
                          aria-label={`${label} hex color`}
                          value={cfg[key as ColorKey]}
                          oninput={(e) => onHexInput(key as ColorKey, e)}
                          onblur={(e) => onHexBlur(key as ColorKey, e)}
                          spellcheck="false"
                          maxlength="7"
                        />
                      </span>
                    </div>
                  {/each}
                {/if}
              </div>
              {#if cfg.mode === 'analog' && cfg.dialStyle !== 'none' && !cfg.bgImage && dialContrast < 3}
                <p class="image-hint" style="color: var(--accent, #f59e0b); margin-top: 6px" role="status">
                  Low marker contrast ({dialContrast.toFixed(1)}:1) — may be hard to read on the watch.
                </p>
              {/if}
            </div>

            <!-- Font -->
            <div class="section-group">
              <h2>Font</h2>
              <div class="grid-2">
                <div class="dd" bind:this={ddEl}>
                  <button
                    type="button"
                    class="btn trig"
                    aria-haspopup="listbox"
                    aria-expanded={fontMenuOpen}
                    onclick={() => {
                      fontMenuOpen = !fontMenuOpen;
                    }}
                  >
                    <span
                      class="trig-label"
                      style={selectedFont ? `font-family: "${selectedFont}", sans-serif` : ''}
                    >
                      {fontButtonLabel}
                    </span>
                    <span class="chev" aria-hidden="true">▾</span>
                  </button>

                  {#if fontMenuOpen}
                    <div class="ov menu" {@attach overlayScroll} role="listbox" aria-label="Google Fonts">
                      <div class="sc" {@attach setupFontObserver}>
                        {#each FONT_GROUPS as group}
                          <div class="menu-group">{group}</div>
                          {#each GOOGLE_FONTS.filter((f) => f.group === group) as font}
                            <button
                              type="button"
                              class="menu-opt"
                              data-font={font.name}
                              aria-pressed={selectedFont === font.name}
                              onclick={() => selectGoogleFont(font.name)}
                            >
                              <span style="font-family: '{font.name}', sans-serif; font-weight: {font.weight}">
                                {font.name}
                              </span>
                              {#if selectedFont === font.name}
                                <svg
                                  width="15"
                                  height="15"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  stroke-width="2.2"
                                  stroke-linecap="round"
                                  stroke-linejoin="round"
                                  aria-hidden="true"
                                >
                                  <path d="M20 6 9 17l-5-5" />
                                </svg>
                              {/if}
                            </button>
                          {/each}
                        {/each}
                      </div>
                      <i class="thumb" aria-hidden="true"></i>
                    </div>
                  {/if}
                </div>

                <label class="btn">
                  Load .ttf or .otf
                  <input type="file" accept=".ttf,.otf,.woff2" onchange={onFontUpload} class="hidden" />
                </label>
              </div>
            </div>

            <!-- Depth / shadow -->
            <div class="section-group">
              <label class="slider-field">
                <span class="slider-label">Shadow</span>
                <span class="slider-val">{cfg.textShadow ?? 0}%</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  bind:value={cfg.textShadow}
                  oninput={markEdited}
                  style="--slider-progress: {pct(cfg.textShadow ?? 0, 0, 100)}"
                  class="range-slider"
                />
              </label>
            </div>
          </div>
        </div>

        <!-- Layout tab -->
        <div
          role="tabpanel"
          aria-labelledby="tab-layout"
          hidden={activeTab !== 'layout' ? true : undefined}
        >
          <div class="panel tab-panel-body">
            {#if cfg.mode === 'analog'}
              <div class="layout-groups">
                <details class="layout-group" open={openLayoutGroup === 'dial'}>
                  <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('dial', e)}>
                    <span class="layout-group-title">Dial</span>
                    <span class="layout-group-meta">
                      <span>style and position</span>
                      <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                        <path d="M2 3.5L5 7l3-3.5H2z" />
                      </svg>
                    </span>
                  </summary>
                  <div class="layout-group-body">
                    <div class="layout-dial-styles">
                      {#each ['typography', 'ticks', 'minimal', 'none'] as style}
                        <button
                          type="button"
                          class="btn"
                          aria-pressed={cfg.dialStyle === style}
                          onclick={() => {
                            cfg.dialStyle = style as StudioConfig['dialStyle'];
                            markEdited();
                          }}
                        >
                          {style[0].toUpperCase() + style.slice(1)}
                        </button>
                      {/each}
                    </div>
                    <div class="grid-2">
                      <label class="slider-field">
                        <span class="slider-label">Dial X</span>
                        <span class="slider-val">{cfg.dialOffsetX ?? 0}</span>
                        <input type="range" min="-40" max="40" bind:value={cfg.dialOffsetX} oninput={markEdited} style="--slider-progress: {pct(cfg.dialOffsetX ?? 0, -40, 40)}" class="range-slider" />
                      </label>
                      <label class="slider-field">
                        <span class="slider-label">Dial Y</span>
                        <span class="slider-val">{cfg.dialOffsetY ?? 0}</span>
                        <input type="range" min="-40" max="40" bind:value={cfg.dialOffsetY} oninput={markEdited} style="--slider-progress: {pct(cfg.dialOffsetY ?? 0, -40, 40)}" class="range-slider" />
                      </label>
                      {#if cfg.dialStyle === 'typography'}
                        <label class="slider-field">
                          <span class="slider-label">Numeral size</span>
                          <span class="slider-val">{cfg.dialFontSize ?? 112} px</span>
                          <input type="range" min="48" max="150" bind:value={cfg.dialFontSize} oninput={markEdited} style="--slider-progress: {pct(cfg.dialFontSize ?? 112, 48, 150)}" class="range-slider" />
                        </label>
                      {/if}
                      <label class="slider-field">
                        <span class="slider-label">Dial opacity</span>
                        <span class="slider-val">{cfg.dialOpacity ?? 100}%</span>
                        <input type="range" min="10" max="100" bind:value={cfg.dialOpacity} oninput={markEdited} style="--slider-progress: {pct(cfg.dialOpacity ?? 100, 10, 100)}" class="range-slider" />
                      </label>
                    </div>
                  </div>
                </details>

                <details class="layout-group" open={openLayoutGroup === 'hands'}>
                  <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('hands', e)}>
                    <span class="layout-group-title">Hands</span>
                    <span class="layout-group-meta">
                      <span>style and size</span>
                      <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                        <path d="M2 3.5L5 7l3-3.5H2z" />
                      </svg>
                    </span>
                  </summary>
                  <div class="layout-group-body">
                    <label for="analog-hand-select" class="slider-label">Hand style</label>
                    <select
                      id="analog-hand-select"
                      class="btn"
                      style="width: 100%; min-height: 38px; text-align: left"
                      aria-label="Analog hand style"
                      value={selectedOfficialHandSet ? `official:${selectedOfficialHandSet}` : (cfg.handStyle ?? 'baton')}
                      onchange={(e) => onHandSelect((e.currentTarget as HTMLSelectElement).value)}
                    >
                      <optgroup label="Procedural">
                        <option value="baton">Baton</option>
                        <option value="blade">Blade</option>
                        <option value="needle">Needle</option>
                      </optgroup>
                      <optgroup label="Official P86 (MoYoung)">
                        {#each OFFICIAL_HAND_SETS as hs}
                          <option value={`official:${hs.id}`}>{hs.label}</option>
                        {/each}
                      </optgroup>
                    </select>
                    {#if selectedOfficialHandSet}
                      <p style="margin: 0; font-size: 11px; opacity: 0.7">
                        Official MoYoung P86 hands (custom hand lengths disabled)
                      </p>
                    {/if}
                    <div class="grid-2">
                      <label class="slider-field">
                        <span class="slider-label">Hour length</span>
                        <span class="slider-val">{cfg.hourHandLen ?? 108}</span>
                        <input type="range" min="50" max="150" bind:value={cfg.hourHandLen} oninput={markEdited} style="--slider-progress: {pct(cfg.hourHandLen ?? 108, 50, 150)}" class="range-slider" />
                      </label>
                      <label class="slider-field">
                        <span class="slider-label">Hour width</span>
                        <span class="slider-val">{cfg.hourHandWidth ?? 12}</span>
                        <input type="range" min="4" max="24" bind:value={cfg.hourHandWidth} oninput={markEdited} style="--slider-progress: {pct(cfg.hourHandWidth ?? 12, 4, 24)}" class="range-slider" />
                      </label>
                      <label class="slider-field">
                        <span class="slider-label">Min length</span>
                        <span class="slider-val">{cfg.minHandLen ?? 152}</span>
                        <input type="range" min="70" max="180" bind:value={cfg.minHandLen} oninput={markEdited} style="--slider-progress: {pct(cfg.minHandLen ?? 152, 70, 180)}" class="range-slider" />
                      </label>
                      <label class="slider-field">
                        <span class="slider-label">Min width</span>
                        <span class="slider-val">{cfg.minHandWidth ?? 8}</span>
                        <input type="range" min="3" max="18" bind:value={cfg.minHandWidth} oninput={markEdited} style="--slider-progress: {pct(cfg.minHandWidth ?? 8, 3, 18)}" class="range-slider" />
                      </label>
                    </div>
                  </div>
                </details>

                <details class="layout-group" open={openLayoutGroup === 'second'}>
                  <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('second', e)}>
                    <span class="layout-group-title">Second and center</span>
                    <span class="layout-group-meta">
                      <span>hand and dot</span>
                      <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                        <path d="M2 3.5L5 7l3-3.5H2z" />
                      </svg>
                    </span>
                  </summary>
                  <div class="layout-group-body">
                    <label class="toggle-row" style="min-height: 32px">
                      <span>Second hand</span>
                      <input
                        type="checkbox"
                        class="toggle-check"
                        bind:checked={cfg.showSecHand}
                        onchange={markEdited}
                      />
                    </label>
                    <div class="grid-2">
                      {#if cfg.showSecHand}
                        <label class="slider-field">
                          <span class="slider-label">Sec length</span>
                          <span class="slider-val">{cfg.secHandLen ?? 166}</span>
                          <input type="range" min="80" max="184" bind:value={cfg.secHandLen} oninput={markEdited} style="--slider-progress: {pct(cfg.secHandLen ?? 166, 80, 184)}" class="range-slider" />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Sec width</span>
                          <span class="slider-val">{cfg.secHandWidth ?? 4}</span>
                          <input type="range" min="2" max="10" bind:value={cfg.secHandWidth} oninput={markEdited} style="--slider-progress: {pct(cfg.secHandWidth ?? 4, 2, 10)}" class="range-slider" />
                        </label>
                      {/if}
                      <label class="slider-field">
                        <span class="slider-label">Center dot</span>
                        <span class="slider-val">{cfg.centerDotSize ?? 7} px</span>
                        <input type="range" min="3" max="18" bind:value={cfg.centerDotSize} oninput={markEdited} style="--slider-progress: {pct(cfg.centerDotSize ?? 7, 3, 18)}" class="range-slider" />
                      </label>
                    </div>
                  </div>
                </details>
              </div>

              <div class="row">
                <button type="button" class="btn" style="flex: 1" onclick={resetLayout}>Reset layout</button>
              </div>
            {:else}
              <div class="layout-groups">
                <details class="layout-group" open={openLayoutGroup === 'time'}>
                  <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('time', e)}>
                    <span class="layout-group-title">Time</span>
                    <span class="layout-group-meta">
                      <span>position and size</span>
                      <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                        <path d="M2 3.5L5 7l3-3.5H2z" />
                      </svg>
                    </span>
                  </summary>
                  <div class="layout-group-body">
                    <div class="toggle-row">
                      <span>Clock layout</span>
                      <div class="mode-seg" role="group" aria-label="Clock layout" style="width: auto">
                        <button
                          type="button"
                          class="mode-seg-btn"
                          aria-pressed={(cfg.clockLayout ?? 'stacked') === 'stacked'}
                          onclick={() => setClockLayout('stacked')}
                        >
                          Stacked
                        </button>
                        <button
                          type="button"
                          class="mode-seg-btn"
                          aria-pressed={cfg.clockLayout === 'inline'}
                          onclick={() => setClockLayout('inline')}
                        >
                          Inline
                        </button>
                      </div>
                    </div>

                    <div class="grid-2">
                      <label class="slider-field">
                        <span class="slider-label">Time X</span>
                        <span class="slider-val">{cfg.timeX ?? 0}</span>
                        <input
                          type="range"
                          min="-120"
                          max="120"
                          bind:value={cfg.timeX}
                          oninput={markEdited}
                          style="--slider-progress: {pct(cfg.timeX ?? 0, -120, 120)}"
                          class="range-slider"
                        />
                      </label>

                      <label class="slider-field">
                        <span class="slider-label">Font size</span>
                        <span class="slider-val">{cfg.fontSize} px</span>
                        <input
                          type="range"
                          min={cfg.clockLayout === 'inline' ? 40 : 72}
                          max={cfg.clockLayout === 'inline' ? 110 : 160}
                          bind:value={cfg.fontSize}
                          oninput={markEdited}
                          style="--slider-progress: {pct(cfg.fontSize, cfg.clockLayout === 'inline' ? 40 : 72, cfg.clockLayout === 'inline' ? 110 : 160)}"
                          class="range-slider"
                        />
                      </label>

                      <label class="slider-field">
                        <span class="slider-label">Digit gap</span>
                        <span class="slider-val">{cfg.digitGap} px</span>
                        <input
                          type="range"
                          min={cfg.clockLayout === 'inline' ? -16 : -40}
                          max="40"
                          bind:value={cfg.digitGap}
                          oninput={markEdited}
                          style="--slider-progress: {pct(cfg.digitGap, cfg.clockLayout === 'inline' ? -16 : -40, 40)}"
                          class="range-slider"
                        />
                      </label>

                      {#if cfg.clockLayout === 'inline'}
                        <label class="slider-field">
                          <span class="slider-label">Colon gap</span>
                          <span class="slider-val">{cfg.colonGap ?? 16} px</span>
                          <input
                            type="range"
                            min="0"
                            max="64"
                            bind:value={cfg.colonGap}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.colonGap ?? 16, 0, 64)}"
                            class="range-slider"
                          />
                        </label>

                        <label class="slider-field">
                          <span class="slider-label">Colon size</span>
                          <span class="slider-val">{cfg.colonSize ?? 100}%</span>
                          <input
                            type="range"
                            min="40"
                            max="160"
                            bind:value={cfg.colonSize}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.colonSize ?? 100, 40, 160)}"
                            class="range-slider"
                          />
                        </label>

                        <label class="slider-field">
                          <span class="slider-label">Colon X</span>
                          <span class="slider-val">{cfg.colonOffsetX ?? 0}</span>
                          <input
                            type="range"
                            min="-30"
                            max="30"
                            bind:value={cfg.colonOffsetX}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.colonOffsetX ?? 0, -30, 30)}"
                            class="range-slider"
                          />
                        </label>

                        <label class="slider-field">
                          <span class="slider-label">Colon Y</span>
                          <span class="slider-val">{cfg.colonOffsetY ?? 0}</span>
                          <input
                            type="range"
                            min="-30"
                            max="30"
                            bind:value={cfg.colonOffsetY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.colonOffsetY ?? 0, -30, 30)}"
                            class="range-slider"
                          />
                        </label>

                        <label class="slider-field">
                          <span class="slider-label">Time Y</span>
                          <span class="slider-val">{cfg.hourY}</span>
                          <input
                            type="range"
                            min="16"
                            max="380"
                            bind:value={cfg.hourY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.hourY, 16, 380)}"
                            class="range-slider"
                          />
                        </label>
                      {:else}
                        <label class="slider-field">
                          <span class="slider-label">Line gap</span>
                          <span class="slider-val">{cfg.minY - cfg.hourY} px</span>
                          <input
                            type="range"
                            min="80"
                            max="240"
                            value={Math.max(80, Math.min(240, cfg.minY - cfg.hourY))}
                            oninput={(e) => {
                              const gap = Number((e.currentTarget as HTMLInputElement).value);
                              cfg.minY = Math.max(140, Math.min(340, cfg.hourY + gap));
                              markEdited();
                            }}
                            style="--slider-progress: {pct(Math.max(80, Math.min(240, cfg.minY - cfg.hourY)), 80, 240)}"
                            class="range-slider"
                          />
                        </label>

                        <label class="slider-field">
                          <span class="slider-label">Hours Y</span>
                          <span class="slider-val">{cfg.hourY}</span>
                          <input
                            type="range"
                            min="16"
                            max="240"
                            bind:value={cfg.hourY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.hourY, 16, 240)}"
                            class="range-slider"
                          />
                        </label>

                        <label class="slider-field">
                          <span class="slider-label">Minutes Y</span>
                          <span class="slider-val">{cfg.minY}</span>
                          <input
                            type="range"
                            min="140"
                            max="340"
                            bind:value={cfg.minY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.minY, 140, 340)}"
                            class="range-slider"
                          />
                        </label>
                      {/if}
                    </div>
                  </div>
                </details>

                <details class="layout-group" open={openLayoutGroup === 'cells'}>
                  <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('cells', e)}>
                    <span class="layout-group-title">Digit cells</span>
                    <span class="layout-group-meta">
                      <span>width and height</span>
                      <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                        <path d="M2 3.5L5 7l3-3.5H2z" />
                      </svg>
                    </span>
                  </summary>
                  <div class="layout-group-body">
                    <div class="grid-2">
                      <label class="slider-field">
                        <span class="slider-label">Digit cell width</span>
                        <span class="slider-val">{cfg.digitW}</span>
                        <input
                          type="range"
                          min={cfg.clockLayout === 'inline' ? 28 : 64}
                          max={cfg.clockLayout === 'inline' ? 96 : 160}
                          bind:value={cfg.digitW}
                          oninput={markEdited}
                          style="--slider-progress: {pct(cfg.digitW, cfg.clockLayout === 'inline' ? 28 : 64, cfg.clockLayout === 'inline' ? 96 : 160)}"
                          class="range-slider"
                        />
                      </label>

                      <label class="slider-field">
                        <span class="slider-label">Digit cell height</span>
                        <span class="slider-val">{cfg.digitH}</span>
                        <input
                          type="range"
                          min={cfg.clockLayout === 'inline' ? 48 : 80}
                          max="180"
                          bind:value={cfg.digitH}
                          oninput={markEdited}
                          style="--slider-progress: {pct(cfg.digitH, cfg.clockLayout === 'inline' ? 48 : 80, 180)}"
                          class="range-slider"
                        />
                      </label>
                    </div>
                  </div>
                </details>

                {#if cfg.mode !== 'digital'}
                  <details class="layout-group" open={openLayoutGroup === 'weekday'}>
                    <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('weekday', e)}>
                      <span class="layout-group-title">Weekday</span>
                      <span class="layout-group-meta">
                        <span>format and position</span>
                        <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                          <path d="M2 3.5L5 7l3-3.5H2z" />
                        </svg>
                      </span>
                    </summary>
                    <div class="layout-group-body">
                      <div class="toggle-row">
                        <span>Day format</span>
                        <div class="mode-seg" role="group" aria-label="Day format" style="width: auto">
                          <button
                            type="button"
                            class="mode-seg-btn"
                            aria-pressed={cfg.weekdayFull}
                            onclick={() => {
                              if (!cfg.weekdayFull) {
                                cfg.weekdayFull = true;
                                markEdited();
                              }
                            }}
                          >
                            Full
                          </button>
                          <button
                            type="button"
                            class="mode-seg-btn"
                            aria-pressed={!cfg.weekdayFull}
                            onclick={() => {
                              if (cfg.weekdayFull) {
                                cfg.weekdayFull = false;
                                markEdited();
                              }
                            }}
                          >
                            Short
                          </button>
                        </div>
                      </div>

                      <div class="grid-2">
                        <label class="slider-field">
                          <span class="slider-label">Weekday size</span>
                          <span class="slider-val">{cfg.weekdaySize} px</span>
                          <input
                            type="range"
                            min="14"
                            max="44"
                            bind:value={cfg.weekdaySize}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.weekdaySize, 14, 44)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Weekday X</span>
                          <span class="slider-val">{cfg.weekdayX ?? 0}</span>
                          <input
                            type="range"
                            min="-130"
                            max="130"
                            bind:value={cfg.weekdayX}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.weekdayX ?? 0, -130, 130)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Weekday Y</span>
                          <span class="slider-val">{cfg.weekdayY}</span>
                          <input
                            type="range"
                            min="8"
                            max="400"
                            bind:value={cfg.weekdayY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.weekdayY, 8, 400)}"
                            class="range-slider"
                          />
                        </label>
                      </div>
                    </div>
                  </details>
                {/if}

                {#if cfg.mode === 'telemetry'}
                  <details class="layout-group" open={openLayoutGroup === 'stats'}>
                    <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('stats', e)}>
                      <span class="layout-group-title">Stats</span>
                      <span class="layout-group-meta">
                        <span>steps and calories</span>
                        <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                          <path d="M2 3.5L5 7l3-3.5H2z" />
                        </svg>
                      </span>
                    </summary>
                    <div class="layout-group-body">
                      <div class="grid-2">
                        <label class="slider-field">
                          <span class="slider-label">Steps X</span>
                          <span class="slider-val">{cfg.stepsX}</span>
                          <input
                            type="range"
                            min="36"
                            max="332"
                            bind:value={cfg.stepsX}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.stepsX, 36, 332)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Steps Y</span>
                          <span class="slider-val">{cfg.stepsY}</span>
                          <input
                            type="range"
                            min="20"
                            max="410"
                            bind:value={cfg.stepsY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.stepsY, 20, 410)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Calories X</span>
                          <span class="slider-val">{cfg.calX}</span>
                          <input
                            type="range"
                            min="36"
                            max="332"
                            bind:value={cfg.calX}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.calX, 36, 332)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Calories Y</span>
                          <span class="slider-val">{cfg.calY}</span>
                          <input
                            type="range"
                            min="20"
                            max="410"
                            bind:value={cfg.calY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.calY, 20, 410)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Stat size</span>
                          <span class="slider-val">{cfg.statSize} px</span>
                          <input
                            type="range"
                            min="14"
                            max="40"
                            bind:value={cfg.statSize}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.statSize, 14, 40)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Icon size</span>
                          <span class="slider-val">{cfg.statIconSize} px</span>
                          <input
                            type="range"
                            min="10"
                            max="36"
                            bind:value={cfg.statIconSize}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.statIconSize, 10, 36)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Icon gap</span>
                          <span class="slider-val">{cfg.statIconGap} px</span>
                          <input
                            type="range"
                            min="0"
                            max="24"
                            bind:value={cfg.statIconGap}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.statIconGap, 0, 24)}"
                            class="range-slider"
                          />
                        </label>
                      </div>
                    </div>
                  </details>
                {/if}

                {#if cfg.mode === 'animated'}
                  <details class="layout-group" open={openLayoutGroup === 'cycle'}>
                    <summary class="layout-group-summary" onclick={(e) => toggleLayoutGroup('cycle', e)}>
                      <span class="layout-group-title">Cycle</span>
                      <span class="layout-group-meta">
                        <span>images and placement</span>
                        <svg class="layout-group-chev" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
                          <path d="M2 3.5L5 7l3-3.5H2z" />
                        </svg>
                      </span>
                    </summary>
                    <div class="layout-group-body">
                      <div class="row">
                        <label class="btn" style="flex: 1">
                          {cfg.animFrames.length ? `${cfg.animFrames.length} images loaded (tap to cycle)` : 'Upload PNGs (1 per tap)'}
                          <input type="file" accept="image/*" multiple onchange={onAnimFramesUpload} class="hidden" />
                        </label>
                        {#if cfg.animFrames.length}
                          <button type="button" class="btn" onclick={() => { cfg.animFrames = []; animFrameDataUrls = []; markDirty(); }}>Clear</button>
                        {/if}
                      </div>

                      <div class="grid-2">
                        <label class="slider-field">
                          <span class="slider-label">Cycle X</span>
                          <span class="slider-val">{cfg.animX}</span>
                          <input
                            type="range"
                            min="-152"
                            max="152"
                            bind:value={cfg.animX}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.animX, -152, 152)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Cycle Y</span>
                          <span class="slider-val">{cfg.animY}</span>
                          <input
                            type="range"
                            min="8"
                            max="260"
                            bind:value={cfg.animY}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.animY, 8, 260)}"
                            class="range-slider"
                          />
                        </label>
                        <label class="slider-field">
                          <span class="slider-label">Cycle size</span>
                          <span class="slider-val">{cfg.animSize} px</span>
                          <input
                            type="range"
                            min="64"
                            max="214"
                            bind:value={cfg.animSize}
                            oninput={markEdited}
                            style="--slider-progress: {pct(cfg.animSize, 64, 214)}"
                            class="range-slider"
                          />
                        </label>
                      </div>
                    </div>
                  </details>
                {/if}
              </div>

              <div class="row">
                <button type="button" class="btn" style="flex: 1" onclick={centerLayout}>Center</button>
                <button type="button" class="btn" style="flex: 1" onclick={resetLayout}>Reset layout</button>
              </div>
            {/if}
          </div>
        </div>

        <!-- Image tab -->
        <div
          role="tabpanel"
          aria-labelledby="tab-image"
          hidden={activeTab !== 'image' ? true : undefined}
        >
          <div class="panel tab-panel-body">
            <div class="row">
              <label class="btn" style="flex: 1">
                {cfg.bgImage ? 'Replace background image' : 'Add background image'}
                <input type="file" accept="image/*" onchange={onBgUpload} class="hidden" />
              </label>
              {#if cfg.bgImage}
                <button type="button" class="btn" onclick={() => { cfg.bgImage = null; bgImageDataUrl = null; resetBgTransform(); }}>Clear</button>
              {/if}
            </div>

            {#if cfg.bgImage}
              <div class="grid-2">
                <label class="slider-field">
                  <span class="slider-label">Crop zoom</span>
                  <span class="slider-val">{Math.round((cfg.bgZoom ?? 1) * 100)}%</span>
                  <input
                    type="range"
                    min="1"
                    max="3"
                    step="0.01"
                    value={cfg.bgZoom ?? 1}
                    oninput={(e) => setBgTransform(Number((e.currentTarget as HTMLInputElement).value), cfg.bgOffsetX ?? 0, cfg.bgOffsetY ?? 0)}
                    style="--slider-progress: {pct(cfg.bgZoom ?? 1, 1, 3)}"
                    class="range-slider"
                  />
                </label>

                <label class="slider-field">
                  <span class="slider-label">Vignette</span>
                  <span class="slider-val">{cfg.bgVignette ?? 0}%</span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    bind:value={cfg.bgVignette}
                    oninput={markDirty}
                    style="--slider-progress: {pct(cfg.bgVignette ?? 0, 0, 100)}"
                    class="range-slider"
                  />
                </label>

                <label class="slider-field">
                  <span class="slider-label">Exposure</span>
                  <span class="slider-val">{(cfg.bgExposure ?? 100) - 100 > 0 ? `+${(cfg.bgExposure ?? 100) - 100}%` : `${(cfg.bgExposure ?? 100) - 100}%`}</span>
                  <input
                    type="range"
                    min="30"
                    max="170"
                    step="1"
                    bind:value={cfg.bgExposure}
                    oninput={markDirty}
                    style="--slider-progress: {pct(cfg.bgExposure ?? 100, 30, 170)}"
                    class="range-slider"
                  />
                </label>

                <label class="slider-field">
                  <span class="slider-label">Contrast</span>
                  <span class="slider-val">{(cfg.bgContrast ?? 0) > 0 ? `+${cfg.bgContrast}` : `${cfg.bgContrast ?? 0}`}</span>
                  <input
                    type="range"
                    min="-100"
                    max="100"
                    step="1"
                    bind:value={cfg.bgContrast}
                    oninput={markDirty}
                    style="--slider-progress: {pct(cfg.bgContrast ?? 0, -100, 100)}"
                    class="range-slider"
                  />
                </label>

                <label class="slider-field">
                  <span class="slider-label">Saturation</span>
                  <span class="slider-val">{cfg.bgSaturation ?? 100}%</span>
                  <input
                    type="range"
                    min="0"
                    max="200"
                    step="1"
                    bind:value={cfg.bgSaturation}
                    oninput={markDirty}
                    style="--slider-progress: {pct(cfg.bgSaturation ?? 100, 0, 200)}"
                    class="range-slider"
                  />
                </label>

                <label class="slider-field">
                  <span class="slider-label">Blur</span>
                  <span class="slider-val">{cfg.bgBlur ?? 0} px</span>
                  <input
                    type="range"
                    min="0"
                    max="12"
                    step="0.5"
                    bind:value={cfg.bgBlur}
                    oninput={markDirty}
                    style="--slider-progress: {pct(cfg.bgBlur ?? 0, 0, 12)}"
                    class="range-slider"
                  />
                </label>
              </div>

              <div class="section-group">
                <h2>Edge shadow</h2>
                <div class="mode-seg" role="group" aria-label="Edge shadow sides">
                  <div class="seg-track" style="gap: 2px">
                    {#each [
                      ['bgFadeTop', 'Top'],
                      ['bgFadeBottom', 'Bottom'],
                      ['bgFadeLeft', 'Left'],
                      ['bgFadeRight', 'Right'],
                    ] as [key, label]}
                      <button
                        type="button"
                        class="mode-seg-btn"
                        style={cfg[key as 'bgFadeTop' | 'bgFadeBottom' | 'bgFadeLeft' | 'bgFadeRight'] ? 'background: var(--primary); color: var(--primary-text); font-weight: 700;' : undefined}
                        aria-pressed={!!cfg[key as 'bgFadeTop' | 'bgFadeBottom' | 'bgFadeLeft' | 'bgFadeRight']}
                        onclick={() => {
                          const k = key as 'bgFadeTop' | 'bgFadeBottom' | 'bgFadeLeft' | 'bgFadeRight';
                          cfg[k] = !cfg[k];
                          if (cfg[k] && !(cfg.bgFadeIntensity ?? 0)) cfg.bgFadeIntensity = 60;
                          markDirty();
                        }}
                      >
                        {label}
                      </button>
                    {/each}
                  </div>
                </div>
                <div class="grid-2">
                  <label class="slider-field">
                    <span class="slider-label">Intensity</span>
                    <span class="slider-val">{cfg.bgFadeIntensity ?? 0}%</span>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      bind:value={cfg.bgFadeIntensity}
                      oninput={markDirty}
                      style="--slider-progress: {pct(cfg.bgFadeIntensity ?? 0, 0, 100)}"
                      class="range-slider"
                    />
                  </label>
                  <label class="slider-field">
                    <span class="slider-label">Fade length</span>
                    <span class="slider-val">{cfg.bgFadeLength ?? 35}%</span>
                    <input
                      type="range"
                      min="5"
                      max="100"
                      step="1"
                      bind:value={cfg.bgFadeLength}
                      oninput={markDirty}
                      style="--slider-progress: {pct(cfg.bgFadeLength ?? 35, 5, 100)}"
                      class="range-slider"
                    />
                  </label>
                </div>
              </div>

              <div class="row" style="align-items: center; justify-content: space-between">
                <span class="image-hint">Drag preview to pan · scroll to zoom</span>
                <button type="button" class="btn" onclick={resetBgTransform}>Reset image</button>
              </div>
            {:else}
              <p class="image-hint">Upload an image to adjust crop, exposure, contrast, saturation, blur, and vignette.</p>
            {/if}
          </div>
        </div>

        <!-- Presets tab -->
        <div
          role="tabpanel"
          aria-labelledby="tab-presets"
          hidden={activeTab !== 'presets' ? true : undefined}
        >
          <div class="panel tab-panel-body">
            <div class="preset-grid">
              {#each Object.keys(PRESETS) as name}
                <button
                  type="button"
                  class="preset-card"
                  aria-pressed={activePreset === name}
                  onclick={() => applyPreset(name)}
                >
                  <div class="preset-bezel">
                    <canvas
                      width={SCREEN_W}
                      height={SCREEN_H}
                      class="preset-thumb"
                      {@attach renderPresetThumb(name)}
                    ></canvas>
                  </div>
                  <span class="preset-name">{name}</span>
                </button>
              {/each}
            </div>
          </div>
        </div>
      </div>

      <i class="thumb" aria-hidden="true"></i>
    </div>

    <!-- Pinned action dock -->
    <div class="dock" bind:clientHeight={dockHeight}>
      <div
        class={[
          'dock-status',
          activeError && 'is-error',
          !activeError && !isVerified && 'is-idle',
        ]}
        role="status"
        aria-live="polite"
      >
        <span class="dock-status-label">
          {#if building}
            <span>Compiling and verifying…</span>
          {:else if activeError}
            <span>Verification failed</span>
          {:else if buildDirty}
            <span>Changes not compiled</span>
          {:else if isVerified}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M20 6 9 17l-5-5" />
            </svg>
            <span>Verified</span>
          {:else}
            <span>Changes not compiled</span>
          {/if}
        </span>

        <button
          type="button"
          class="dock-log-toggle"
          aria-expanded={logOpen}
          aria-controls="dock-log"
          onclick={() => (logOpen = !logOpen)}
        >
          <span>{logOpen ? 'Hide log' : 'Show log'}</span>
          <span class="dock-log-chev" aria-hidden="true">▾</span>
        </button>
      </div>

      {#if notice}
        <p class="dock-notice" role="status">{notice}</p>
      {/if}

      {#if canDownload}
        <button
          type="button"
          class="btn btn-installer btn-primary"
          onclick={downloadFlasher}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" x2="12" y1="15" y2="3" />
          </svg>
          <span>Download installer (.pyw)</span>
        </button>
      {:else}
        <button
          type="button"
          class="btn btn-installer btn-primary"
          disabled={building}
          onclick={runBuild}
        >
          {building ? 'Compiling…' : 'Compile and verify'}
        </button>
      {/if}

      <div class="dock-footer">
        <span class="dock-req">Needs Python 3.10+</span>
        <div class="dock-links">
          <label class="dock-link" tabindex="0">
            Verify a .bin
            <input type="file" accept=".bin" onchange={onBinInspect} class="hidden" />
          </label>

          <button
            type="button"
            class="dock-link"
            disabled={!canDownload}
            onclick={downloadBin}
          >
            Download .bin
          </button>
        </div>
      </div>

      {#if logOpen}
        <div id="dock-log" class="ble-log">
          {#if activeError}
            <div style="color: var(--danger)">{activeError}</div>
          {:else if activeReport && activeSha}
            <div>
              Version 0x{activeReport.ver.toString(16).padStart(4, '0')},
              {activeReport.size.toLocaleString()} B ({activeReport.chunks} chunks),
              {activeReport.groups} groups, {activeReport.uniqueSprites} sprites,
              CRC-16 0x{activeReport.crc16.toString(16).toUpperCase().padStart(4, '0')},
              SHA-256 {activeSha.slice(0, 12)}…
            </div>
          {:else}
            <div>No verified binary yet.</div>
          {/if}
        </div>
      {/if}
    </div>
  </aside>

  <dialog
    bind:this={replaceDialog}
    class="confirm-dialog"
    aria-labelledby="replace-dialog-title"
    aria-describedby="replace-dialog-desc"
    onclose={onReplaceDialogClose}
  >
    <h1 id="replace-dialog-title" class="confirm-dialog-title">Replace current design?</h1>
    <p id="replace-dialog-desc" class="confirm-dialog-desc">
      Loading <strong class="confirm-dialog-file">{pendingProjectName}</strong> will overwrite your current watch face.
    </p>
    <form method="dialog" class="confirm-dialog-actions">
      <button type="submit" value="cancel" class="btn" autofocus>Cancel</button>
      <button type="submit" value="replace" class="btn btn-primary">Replace</button>
    </form>
  </dialog>
</main>
