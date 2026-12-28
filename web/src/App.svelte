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
    Object.assign(cfg, PRESETS[name]);
  }

  $effect(() => {
    if (!canvasEl) return;
    // Touch all reactive config fields so canvas updates live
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

  onMount(() => {
    runBuild();
  });
</script>

<main class="mx-auto max-w-5xl px-5 py-8">
  <header class="mb-8 flex flex-wrap items-baseline justify-between gap-4 border-b border-zinc-800 pb-4">
    <div>
      <h1 class="text-xl font-semibold tracking-tight text-zinc-100">Colmi P86 Face Studio</h1>
      <p class="text-xs text-zinc-400">368×448 · ver=0x0002 compiler · standalone read-back gatekeeper · Web Bluetooth 0x74</p>
    </div>
    <div class="flex gap-2">
      {#each Object.keys(PRESETS) as name}
        <button
          onclick={() => applyPreset(name)}
          class="rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-white"
        >
          {name}
        </button>
      {/each}
    </div>
  </header>

  <div class="grid gap-8 md:grid-cols-[340px_1fr]">
    <!-- Left: Watch bezel preview + gatekeeper readout -->
    <section class="flex flex-col items-center gap-4">
      <div class="rounded-[52px] border-[6px] border-zinc-800 bg-black p-2 shadow-2xl">
        <canvas
          bind:this={canvasEl}
          width={SCREEN_W}
          height={SCREEN_H}
          class="h-[366px] w-[300px] rounded-[44px] bg-black"
        ></canvas>
      </div>

      <div class="flex items-center gap-2 text-xs text-zinc-400">
        <span>Preview time:</span>
        {#each ['1234', '1009', '0856', '2359'] as t}
          <button
            onclick={() => (mockTime = t)}
            class="rounded border px-2 py-0.5 font-mono {mockTime === t
              ? 'border-amber-500/60 bg-amber-500/10 text-amber-300'
              : 'border-zinc-800 bg-zinc-900 text-zinc-400'}"
          >
            {t.slice(0, 2)}:{t.slice(2)}
          </button>
        {/each}
      </div>

      <!-- Gatekeeper status card -->
      <div class="w-full rounded-lg border border-zinc-800 bg-zinc-900/60 p-3.5 text-xs">
        <div class="mb-2 flex items-center justify-between">
          <span class="font-medium text-zinc-300">
            Gatekeeper {inspectResult ? `(${inspectResult.name})` : '(built)'}
          </span>
          {#if activeReport && !buildError && !inspectError}
            <span class="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-400">PASS</span>
          {:else if buildError || inspectError}
            <span class="rounded bg-rose-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-400">REJECTED</span>
          {:else}
            <span class="font-mono text-[11px] text-zinc-500">IDLE</span>
          {/if}
        </div>

        {#if buildError || inspectError}
          <p class="font-mono text-rose-400">{buildError || inspectError}</p>
        {:else if activeReport && activeSha}
          <dl class="grid grid-cols-2 gap-y-1 font-mono text-[11px] text-zinc-400">
            <dt>Version</dt><dd class="text-right text-zinc-200">0x{activeReport.ver.toString(16).padStart(4, '0')}</dd>
            <dt>Size</dt><dd class="text-right text-zinc-200">{activeReport.size.toLocaleString()} B ({activeReport.chunks} chunks)</dd>
            <dt>Sprites</dt><dd class="text-right text-zinc-200">{activeReport.groups} groups, {activeReport.uniqueSprites} sprites</dd>
            <dt>CRC-16</dt><dd class="text-right text-zinc-200">0x{activeReport.crc16.toString(16).toUpperCase().padStart(4, '0')}</dd>
            <dt>SHA-256</dt><dd class="truncate text-right text-zinc-300" title={activeSha}>{activeSha.slice(0, 14)}…</dd>
          </dl>
        {/if}
      </div>
    </section>

    <!-- Right: Controls + Actions -->
    <section class="flex flex-col gap-5">
      <div class="grid gap-4 rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 sm:grid-cols-2">
        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Hours color (g0)
          <div class="flex items-center gap-2">
            <input type="color" bind:value={cfg.hourColor} class="h-8 w-10 cursor-pointer rounded border border-zinc-700 bg-transparent" />
            <input type="text" bind:value={cfg.hourColor} class="w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200" />
          </div>
        </label>

        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Minutes color (g1)
          <div class="flex items-center gap-2">
            <input type="color" bind:value={cfg.minColor} class="h-8 w-10 cursor-pointer rounded border border-zinc-700 bg-transparent" />
            <input type="text" bind:value={cfg.minColor} class="w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200" />
          </div>
        </label>

        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Background color
          <div class="flex items-center gap-2">
            <input type="color" bind:value={cfg.bgColor} class="h-8 w-10 cursor-pointer rounded border border-zinc-700 bg-transparent" />
            <input type="text" bind:value={cfg.bgColor} class="w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-xs text-zinc-200" />
          </div>
        </label>

        <div class="flex flex-col gap-1 text-xs text-zinc-400">
          Background image (optional)
          <div class="flex items-center gap-2">
            <input type="file" accept="image/*" onchange={onBgUpload} class="w-full text-xs text-zinc-400 file:mr-2 file:rounded file:border-0 file:bg-zinc-800 file:px-2.5 file:py-1 file:text-xs file:text-zinc-200" />
            {#if cfg.bgImage}
              <button onclick={() => (cfg.bgImage = null)} class="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300">Clear</button>
            {/if}
          </div>
        </div>

        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Font family
          <input type="text" bind:value={cfg.fontFamily} class="rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-200" />
        </label>

        <div class="flex flex-col gap-1 text-xs text-zinc-400">
          Load custom .ttf / .otf
          <input type="file" accept=".ttf,.otf,.woff2" onchange={onFontUpload} class="w-full text-xs text-zinc-400 file:mr-2 file:rounded file:border-0 file:bg-zinc-800 file:px-2.5 file:py-1 file:text-xs file:text-zinc-200" />
        </div>
      </div>

      <div class="grid grid-cols-2 gap-3 rounded-lg border border-zinc-800 bg-zinc-900/40 p-4 sm:grid-cols-3">
        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Font size ({cfg.fontSize}px)
          <input type="range" min="72" max="160" bind:value={cfg.fontSize} class="accent-amber-500" />
        </label>
        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Hours Y ({cfg.hourY})
          <input type="range" min="16" max="180" bind:value={cfg.hourY} class="accent-amber-500" />
        </label>
        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Minutes Y ({cfg.minY})
          <input type="range" min="160" max="300" bind:value={cfg.minY} class="accent-amber-500" />
        </label>
        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Digit W ({cfg.digitW})
          <input type="range" min="64" max="130" bind:value={cfg.digitW} class="accent-amber-500" />
        </label>
        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Digit H ({cfg.digitH})
          <input type="range" min="80" max="180" bind:value={cfg.digitH} class="accent-amber-500" />
        </label>
        <label class="flex flex-col gap-1 text-xs text-zinc-400">
          Gap ({cfg.digitGap}px)
          <input type="range" min="0" max="40" bind:value={cfg.digitGap} class="accent-amber-500" />
        </label>
      </div>

      <!-- Actions -->
      <div class="flex flex-wrap items-center gap-3">
        <button
          onclick={runBuild}
          disabled={building}
          class="rounded-md bg-zinc-100 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50"
        >
          {building ? 'Compiling…' : 'Compile & Verify'}
        </button>

        <button
          onclick={downloadBin}
          disabled={!activeBin || !activeReport}
          class="rounded-md border border-zinc-700 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 hover:border-zinc-500 disabled:opacity-40"
        >
          Download .bin
        </button>

        <button
          onclick={handleFlash}
          disabled={!activeBin || !activeReport || flashing}
          class="rounded-md bg-amber-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-40"
        >
          {flashing ? `Flashing ${flashPct}%…` : 'Flash to P86 (BLE)'}
        </button>

        <label class="ml-auto cursor-pointer rounded-md border border-zinc-800 px-3 py-2 text-xs text-zinc-400 hover:border-zinc-600 hover:text-zinc-200">
          Verify existing .bin
          <input type="file" accept=".bin" onchange={onBinInspect} class="hidden" />
        </label>
      </div>

      {#if flashing || bleLogs.length > 0}
        <div class="rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
          {#if flashing}
            <div class="mb-2 h-1.5 w-full overflow-hidden rounded bg-zinc-800">
              <div class="h-full bg-amber-500 transition-all" style="width: {flashPct}%"></div>
            </div>
          {/if}
          {#each bleLogs as line}
            <div>{line}</div>
          {/each}
        </div>
      {/if}
    </section>
  </div>
</main>
