<script lang="ts">
  import { onMount } from 'svelte';
  import {
    buildTwoToneFace,
    renderMockFrame,
    SCREEN_H,
    SCREEN_W,
    type BuildOutput,
    type TwoToneConfig,
  } from './lib/builder.ts';
  import { flashFaceBle } from './lib/ble.ts';
  import { simulateWatch, type VerifyReport } from './lib/verifier.ts';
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

  async function selectGoogleFont(name: string) {
    const font = GOOGLE_FONTS.find((f) => f.name === name);
    if (!font) return;
    selectedFont = name;
    fontLoading = true;
    const key = `${font.name}:${font.weight}`;
    if (!loadedFonts.has(key)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      const familyParam = encodeURIComponent(font.name).replace(/%20/g, '+');
      link.href = `https://fonts.googleapis.com/css2?family=${familyParam}:wght@${font.weight}&display=swap`;
      document.head.appendChild(link);
      await new Promise<void>((resolve) => {
        link.addEventListener('load', () => resolve(), { once: true });
        link.addEventListener('error', () => resolve(), { once: true });
      });
      loadedFonts.add(key);
    }
    try {
      await document.fonts.load(`${font.weight} 120px "${font.name}"`, '0123456789');
    } catch {
      // Fall back silently if font fails to load offline.
    }
    cfg.fontFamily = `"${font.name}", sans-serif`;
    cfg.fontWeight = font.weight;
    fontLoading = false;
  }

  let selectedFont = $state('');
  let fontLoading = $state(false);

  const PRESETS: Record<string, Partial<TwoToneConfig>> = {
    'Two-Tone Minimal': {
      bgColor: '#000000',
      hourColor: '#f4f4f5',
      minColor: '#f59e0b',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontWeight: 600,
      fontSize: 136,
      digitW: 103,
      digitH: 144,
      hourY: 58,
      minY: 246,
      digitGap: 14,
    },
    'Pure Mono': {
      bgColor: '#000000',
      hourColor: '#ffffff',
      minColor: '#71717a',
      fontFamily: 'ui-monospace, SFMono-Regular, monospace',
      fontWeight: 700,
      fontSize: 130,
      digitW: 103,
      digitH: 144,
      hourY: 58,
      minY: 246,
      digitGap: 14,
    },
    'Warm Editorial': {
      bgColor: '#18181b',
      hourColor: '#fef3c7',
      minColor: '#fb7185',
      fontFamily: 'Georgia, serif',
      fontWeight: 700,
      fontSize: 138,
      digitW: 104,
      digitH: 144,
      hourY: 58,
      minY: 246,
      digitGap: 12,
    },
  };

  let cfg = $state<TwoToneConfig>({
    bgColor: '#000000',
    bgImage: null,
    fontFamily: 'system-ui, -apple-system, sans-serif',
    fontWeight: 600,
    fontSize: 136,
    hourColor: '#f4f4f5',
    minColor: '#f59e0b',
    digitW: 103,
    digitH: 144,
    hourY: 58,
    minY: 246,
    digitGap: 14,
  });

  let canvasEl: HTMLCanvasElement;
  let watchEl: HTMLDivElement;
  let pageEl: HTMLDivElement;
  let watchX = $state(202);
  let watchY = $state(302);
  let mockTime = $state('1234');
  let building = $state(false);
  let buildResult = $state<BuildOutput | null>(null);
  let buildError = $state<string | null>(null);

  let inspectResult = $state<{ name: string; report: VerifyReport; sha256: string; bin: Uint8Array } | null>(null);
  let inspectError = $state<string | null>(null);

  let flashing = $state(false);
  let flashPct = $state(0);
  let bleLogs = $state<string[]>([]);

  let activeBin = $derived(inspectResult ? inspectResult.bin : buildResult?.bin ?? null);
  let activeReport = $derived(inspectResult ? inspectResult.report : buildResult?.report ?? null);
  let activeSha = $derived(inspectResult ? inspectResult.sha256 : buildResult?.sha256 ?? null);

  function applyPreset(name: string) {
    inspectResult = null;
    inspectError = null;
    selectedFont = '';
    Object.assign(cfg, PRESETS[name]);
  }

  $effect(() => {
    if (!canvasEl) return;
    void [
      cfg.bgColor,
      cfg.bgImage,
      cfg.fontFamily,
      cfg.fontWeight,
      cfg.fontSize,
      cfg.hourColor,
      cfg.minColor,
      cfg.digitW,
      cfg.digitH,
      cfg.hourY,
      cfg.minY,
      cfg.digitGap,
      mockTime,
    ];
    renderMockFrame(canvasEl, cfg, mockTime);
  });

  async function runBuild() {
    inspectResult = null;
    inspectError = null;
    buildError = null;
    building = true;
    try {
      buildResult = await buildTwoToneFace(cfg);
    } catch (e) {
      buildResult = null;
      buildError = e instanceof Error ? e.message : String(e);
    } finally {
      building = false;
    }
  }

  function onBgUpload(ev: Event) {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      cfg.bgImage = img;
      URL.revokeObjectURL(url);
    };
    img.src = url;
  }

  async function onFontUpload(ev: Event) {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const name = 'CustomP86Font';
    const face = new FontFace(name, await file.arrayBuffer());
    await face.load();
    document.fonts.add(face);
    selectedFont = '';
    cfg.fontFamily = `"${name}", sans-serif`;
  }

  async function onBinInspect(ev: Event) {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    inspectError = null;
    inspectResult = null;
    try {
      const bin = new Uint8Array(await file.arrayBuffer());
      const report = simulateWatch(bin);
      const sha256 = await sha256Hex(bin);
      inspectResult = { name: file.name, report, sha256, bin };
    } catch (e) {
      inspectError = `${file.name}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  function downloadBin() {
    if (!activeBin) return;
    const blob = new Blob([new Uint8Array(activeBin)], { type: 'application/octet-stream' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = inspectResult ? inspectResult.name : 'p86_twotone_0x0002.bin';
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function handleFlash() {
    if (!activeBin || !activeReport || flashing) return;
    flashing = true;
    flashPct = 0;
    bleLogs = [];
    try {
      await flashFaceBle(activeBin, {
        onLog: (m) => (bleLogs = [...bleLogs, m]),
        onProgress: (p) => (flashPct = p),
      });
    } catch (e) {
      bleLogs = [...bleLogs, `ERROR: ${e instanceof Error ? e.message : String(e)}`];
    } finally {
      flashing = false;
    }
  }

  function updateWatchCenter() {
    if (!watchEl || !pageEl) return;
    const wr = watchEl.getBoundingClientRect();
    const pr = pageEl.getBoundingClientRect();
    watchX = Math.round(wr.left - pr.left + wr.width / 2);
    watchY = Math.round(wr.top - pr.top + wr.height / 2);
  }

  onMount(() => {
    updateWatchCenter();
    window.addEventListener('resize', updateWatchCenter);
    runBuild();
    return () => window.removeEventListener('resize', updateWatchCenter);
  });
</script>

<div
  bind:this={pageEl}
  class="page-bg"
  style="--watch-x: {watchX}px; --watch-y: {watchY}px;"
>
<!-- Top bar -->
<header class="flex items-center justify-between px-8 py-10">
  <h1 class="text-[20px] font-semibold tracking-tight text-[var(--text)]">Colmi P86 Face Studio</h1>
  <p class="text-[13px] text-[var(--muted)]">368×448 · ver 0x0002 · Web Bluetooth 0x74</p>
</header>

<!-- Main 3-column grid -->
<main class="grid grid-cols-[340px_1fr_320px] items-start gap-5 px-8 pb-8">
  <!-- Left column: watch preview -->
  <section class="flex flex-col items-center gap-4">
    <div bind:this={watchEl} class="watch-bezel">
      <canvas
        bind:this={canvasEl}
        width={SCREEN_W}
        height={SCREEN_H}
        class="h-full w-full"
      ></canvas>
    </div>

    <div class="flex items-center gap-[6px]">
      {#each ['1234', '1009', '0856', '2359'] as t}
        <button
          onclick={() => (mockTime = t)}
          class="btn font-mono text-[13px] {mockTime === t ? 'btn-light' : 'btn-time'}"
        >
          {t.slice(0, 2)}:{t.slice(2)}
        </button>
      {/each}
    </div>
  </section>

  <!-- Middle column: 1. Design -->
  <section class="card">
    <h2 class="text-[18px] font-semibold text-[var(--text)]">1. Design</h2>

    <!-- Presets row -->
    <div class="flex flex-wrap gap-2">
      {#each Object.keys(PRESETS) as name}
        <button onclick={() => applyPreset(name)} class="btn btn-outline">
          {name}
        </button>
      {/each}
    </div>

    <!-- Color pickers row -->
    <div class="flex flex-wrap gap-5">
      <label class="flex items-center gap-3 cursor-pointer">
        <input type="color" bind:value={cfg.hourColor} class="swatch-input" />
        <span class="flex flex-col leading-tight">
          <span class="text-[13px] text-[var(--muted)]">Hours (g0)</span>
          <span class="font-mono text-[13px] text-[var(--text)]">{cfg.hourColor}</span>
        </span>
      </label>

      <label class="flex items-center gap-3 cursor-pointer">
        <input type="color" bind:value={cfg.minColor} class="swatch-input" />
        <span class="flex flex-col leading-tight">
          <span class="text-[13px] text-[var(--muted)]">Minutes (g1)</span>
          <span class="font-mono text-[13px] text-[var(--text)]">{cfg.minColor}</span>
        </span>
      </label>

      <label class="flex items-center gap-3 cursor-pointer">
        <input type="color" bind:value={cfg.bgColor} class="swatch-input" />
        <span class="flex flex-col leading-tight">
          <span class="text-[13px] text-[var(--muted)]">Background</span>
          <span class="font-mono text-[13px] text-[var(--text)]">{cfg.bgColor}</span>
        </span>
      </label>
    </div>

    <!-- Sliders 2-col grid -->
    <div class="grid grid-cols-2 gap-x-6 gap-y-[14px]">
      <label class="flex flex-col gap-1.5">
        <span class="flex items-center justify-between text-[13px]">
          <span class="text-[var(--muted)]">Font size</span>
          <span class="font-mono text-[var(--text)]">{cfg.fontSize}px</span>
        </span>
        <input type="range" min="72" max="160" bind:value={cfg.fontSize} class="range-slider" />
      </label>

      <label class="flex flex-col gap-1.5">
        <span class="flex items-center justify-between text-[13px]">
          <span class="text-[var(--muted)]">Hours Y</span>
          <span class="font-mono text-[var(--text)]">{cfg.hourY}</span>
        </span>
        <input type="range" min="16" max="180" bind:value={cfg.hourY} class="range-slider" />
      </label>

      <label class="flex flex-col gap-1.5">
        <span class="flex items-center justify-between text-[13px]">
          <span class="text-[var(--muted)]">Minutes Y</span>
          <span class="font-mono text-[var(--text)]">{cfg.minY}</span>
        </span>
        <input type="range" min="160" max="300" bind:value={cfg.minY} class="range-slider" />
      </label>

      <label class="flex flex-col gap-1.5">
        <span class="flex items-center justify-between text-[13px]">
          <span class="text-[var(--muted)]">Digit W</span>
          <span class="font-mono text-[var(--text)]">{cfg.digitW}</span>
        </span>
        <input type="range" min="64" max="130" bind:value={cfg.digitW} class="range-slider" />
      </label>

      <label class="flex flex-col gap-1.5">
        <span class="flex items-center justify-between text-[13px]">
          <span class="text-[var(--muted)]">Digit H</span>
          <span class="font-mono text-[var(--text)]">{cfg.digitH}</span>
        </span>
        <input type="range" min="80" max="180" bind:value={cfg.digitH} class="range-slider" />
      </label>

      <label class="flex flex-col gap-1.5">
        <span class="flex items-center justify-between text-[13px]">
          <span class="text-[var(--muted)]">Gap</span>
          <span class="font-mono text-[var(--text)]">{cfg.digitGap}px</span>
        </span>
        <input type="range" min="0" max="40" bind:value={cfg.digitGap} class="range-slider" />
      </label>
    </div>

    <!-- Full-width file buttons -->
    <div class="flex flex-col gap-3">
      <div class="flex gap-2">
        <label class="btn btn-outline w-full">
          Add background image
          <input type="file" accept="image/*" onchange={onBgUpload} class="hidden" />
        </label>
        {#if cfg.bgImage}
          <button onclick={() => (cfg.bgImage = null)} class="btn btn-outline shrink-0">Clear</button>
        {/if}
      </div>

      <label class="btn btn-outline w-full">
        Load .ttf / .otf
        <input type="file" accept=".ttf,.otf,.woff2" onchange={onFontUpload} class="hidden" />
      </label>
    </div>

    <!-- Font picker -->
    <label class="flex flex-col gap-2">
      <span class="flex items-center justify-between text-[13px] text-[var(--muted)]">
        <span>Google Font ({GOOGLE_FONTS.length})</span>
        {#if fontLoading}
          <span class="font-mono text-[11px] text-[var(--accent)]">Loading…</span>
        {/if}
      </span>
      <select
        value={selectedFont}
        onchange={(e) => selectGoogleFont((e.currentTarget as HTMLSelectElement).value)}
        class="field-input cursor-pointer"
      >
        <option value="" disabled>Pick a font…</option>
        {#each FONT_GROUPS as group}
          <optgroup label={group}>
            {#each GOOGLE_FONTS.filter((f) => f.group === group) as font}
              <option value={font.name}>{font.name} ({font.weight})</option>
            {/each}
          </optgroup>
        {/each}
      </select>
    </label>

    <!-- Font family -->
    <label class="flex flex-col gap-2">
      <span class="text-[13px] text-[var(--muted)]">Font family</span>
      <input type="text" bind:value={cfg.fontFamily} class="field-input" />
    </label>
  </section>

  <!-- Right column: 2. Verify & 3. Flash -->
  <section class="flex flex-col gap-4">
    <div class="card">
      <h2 class="text-[18px] font-semibold text-[var(--text)]">2. Verify</h2>

      <button onclick={runBuild} disabled={building} class="btn btn-light w-full">
        {building ? 'Compiling…' : 'Compile & Verify'}
      </button>

      {#if buildError || inspectError}
        <p class="font-mono text-[13px] text-rose-400">REJECTED: {buildError || inspectError}</p>
      {:else if activeReport && activeSha}
        <p class="flex items-center gap-2 font-mono text-[14px] font-bold text-[var(--success)]">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
          <span>PASS, safe to flash</span>
        </p>

        <dl class="grid grid-cols-[auto_1fr] gap-y-2.5 font-mono text-[12px]">
          <dt class="text-[var(--muted)]">Version</dt>
          <dd class="text-right text-[var(--text)]">0x{activeReport.ver.toString(16).padStart(4, '0')}</dd>

          <dt class="text-[var(--muted)]">Size</dt>
          <dd class="text-right text-[var(--text)]">{activeReport.size.toLocaleString()} B ({activeReport.chunks} chunks)</dd>

          <dt class="text-[var(--muted)]">Sprites</dt>
          <dd class="text-right text-[var(--text)]">{activeReport.groups} groups, {activeReport.uniqueSprites} sprites</dd>

          <dt class="text-[var(--muted)]">CRC-16</dt>
          <dd class="text-right text-[var(--text)]">0x{activeReport.crc16.toString(16).toUpperCase().padStart(4, '0')}</dd>

          <dt class="text-[var(--muted)]">SHA-256</dt>
          <dd class="truncate text-right text-[var(--text)]" title={activeSha}>{activeSha.slice(0, 12)}…</dd>
        </dl>
      {:else}
        <p class="font-mono text-[12px] text-[var(--muted)]">Run Compile &amp; Verify to check build.</p>
      {/if}

      <label class="btn btn-outline w-full">
        Verify existing .bin
        <input type="file" accept=".bin" onchange={onBinInspect} class="hidden" />
      </label>
    </div>

    <div class="card">
      <h2 class="text-[18px] font-semibold text-[var(--text)]">3. Flash</h2>

      <button
        onclick={handleFlash}
        disabled={!activeBin || !activeReport || flashing}
        class="btn btn-accent w-full"
      >
        {flashing ? `Flashing ${flashPct}%…` : 'Flash to P86 (BLE)'}
      </button>

      <button
        onclick={downloadBin}
        disabled={!activeBin || !activeReport}
        class="btn btn-outline w-full"
      >
        Download .bin
      </button>

      {#if flashing || bleLogs.length > 0}
        <div class="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px] text-[var(--muted)]">
          {#if flashing}
            <div class="mb-2 h-1.5 w-full overflow-hidden rounded bg-[#2b2b30]">
              <div class="h-full bg-[var(--accent)] transition-all" style="width: {flashPct}%"></div>
            </div>
          {/if}
          {#each bleLogs as line}
            <div>{line}</div>
          {/each}
        </div>
      {/if}
    </div>
  </section>
</main>
</div>
