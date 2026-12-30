import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import {
  buildFace,
  computeClockCoords,
  createBuildCoordinator,
  DAYS_FULL,
  DAYS_SHORT,
  DIGIT_PAD,
  fitDigitLayout,
  getInlineColonGap,
  SCREEN_H,
  SCREEN_W,
  type BuildOutput,
  type DigitMetrics,
  type StudioConfig,
  type TwoToneConfig,
} from './builder.ts';
import { compileFace, decompileFace } from './compiler.ts';
import { generateFlasherScript } from './flasher.ts';
import { simulateWatch, SUPPORTED_VERSIONS } from './verifier.ts';
import { parseProject, PROJECT_VERSION, serializeProject } from './project.ts';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function collectOfficialFaces(): string[] {
  const list: string[] = [
    'faces/store_face_0.bin',
    'faces/store_face_1.bin',
    'faces/twotone_face_4.bin',
    'archive/p86_store_samples/typography_p86_11777.bin',
    'archive/p86_store_samples/analog_id1441.bin',
    'archive/p86_store_samples/new_id11718.bin',
    'archive/p86_store_samples/new_id11741.bin',
    'archive/p86_store_samples/new_id11813.bin',
    'archive/p86_store_samples/new_id11773.bin',
    'archive/p86_store_samples/new_id11772.bin',
    'archive/p86_store_samples/new_id11753.bin',
    'archive/p86_store_samples/new_id11809.bin',
    'archive/p86_store_samples/new_id11762.bin',
    'archive/p86_store_samples/new_id11832.bin',
    'archive/p86_store_samples/new_id11831.bin',
    'archive/p86_store_samples/new_id11742.bin',
    'archive/cdn_samples/tpl7_id1412.bin',
    'archive/cdn_samples/tpl7_id1414.bin',
  ];
  const tplDir = path.join(ROOT, 'archive/tpl141_samples');
  if (fs.existsSync(tplDir)) {
    for (const f of fs.readdirSync(tplDir).sort()) {
      if (f.endsWith('.bin')) list.push(`archive/tpl141_samples/${f}`);
    }
  }
  return list.map((rel) => path.join(ROOT, rel)).filter((p) => fs.existsSync(p));
}

const sha256 = (u: Uint8Array) => createHash('sha256').update(u).digest('hex');

test('TS compiler hits exact SHA-256 round-trip & verifier passes all official P86 faces', () => {
  const files = collectOfficialFaces();
  assert.ok(files.length >= 3, `expected official faces, found ${files.length}`);
  for (const file of files) {
    const orig = new Uint8Array(fs.readFileSync(file));
    const report = simulateWatch(orig);
    assert.ok(report.size === orig.length, path.basename(file));
    const spec = decompileFace(orig);
    const rebuilt = compileFace(spec);
    assert.equal(sha256(rebuilt), sha256(orig), `SHA-256 mismatch on ${path.basename(file)}`);
  }
  console.log(`TS PASS: ${files.length}/${files.length} exact SHA-256 round-trip + simulateWatch`);
});

test('TS verifier passes minimal_face_fixed.bin and rejects broken twotone_big.bin', () => {
  const good = new Uint8Array(fs.readFileSync(path.join(ROOT, 'faces/minimal_face_fixed.bin')));
  const report = simulateWatch(good);
  assert.equal(report.ver, 0x0023);

  const badPath = path.join(ROOT, 'archive/twotone_big.bin');
  if (fs.existsSync(badPath)) {
    const bad = new Uint8Array(fs.readFileSync(badPath));
    assert.throws(() => simulateWatch(bad), /background and g0\[0\] share offset 0xec/);
  }
});

test('generated Python flasher (.pyw) passes --dry-run and rejects broken twotone_big.bin', () => {
  const goodPath = path.join(ROOT, 'faces/store_face_0.bin');
  const good = new Uint8Array(fs.readFileSync(goodPath));
  const goodSha = sha256(good);
  const script = generateFlasherScript(good, 'store_face_0.bin', goodSha);

  // Must never hardcode a MAC address
  assert.doesNotMatch(script, /CA:62:D7:A1:B0:FA/i);
  assert.match(script, /EXPECTED_SW_REV = "MOY-8H92-2\.0\.2"/);
  assert.match(script, /00002a28-0000-1000-8000-00805f9b34fb/);
  assert.match(script, /BooleanVar\(value=True\)/);
  assert.match(script, /WM_DELETE_WINDOW/);
  assert.match(script, /python -m pip install bleak/);
  assert.match(script, /tk\.PhotoImage/);
  assert.match(script, /760x540/);
  assert.match(script, /#10141d/);
  assert.match(script, /#151b27/);
  assert.match(script, /#86efac/);
  assert.match(script, /Simulate flash/);
  assert.match(script, /Flash to P86/);
  assert.match(script, /Schibsted Grotesk/);
  assert.match(script, /AddFontResourceExW/);
  assert.match(script, /FR_PRIVATE = 0x10/);
  assert.match(script, /FONT_TTF_B64/);
  assert.match(script, /preview_fit_rounded_png/);
  assert.match(script, /create_line\(3\.0, 8\.6, 6\.5, 12\.1, 13\.0, 4\.4/);
  assert.match(script, /Before you flash/);
  assert.match(script, /Use dry run instead/);
  assert.match(script, /--simulate-missing-bleak/);
  assert.match(script, /\[sys\.executable, "-m", "pip", "install", "bleak"\]/);
  assert.match(script, /dry_run_locked/);
  assert.match(script, /_draw_status_icon\(setup_rows\["watch"\]\["icon"\], "neutral"\)/);
  assert.match(script, /SC_CLOSE = 0xF060/);
  assert.match(script, /<Alt-F4>/);
  assert.match(script, /ShutdownBlockReasonCreate/);
  assert.match(script, /SetThreadExecutionState/);
  assert.match(script, /def scan_p86_devices\(/);
  assert.match(script, /def check_watch_firmware\(/);
  assert.match(script, /return_adv=True/);
  assert.match(script, /Target: \{t\.name or 'P86'\} \(\{t\.address\}\)/);
  assert.doesNotMatch(script, /target = matches\[0\]/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p86-flasher-'));
  const scriptPath = path.join(tmpDir, 'flash_store_face_0.pyw');
  try {
    fs.writeFileSync(scriptPath, script, 'utf8');
    // Compile entire file including tkinter GUI to catch syntax errors.
    execFileSync('python3', ['-m', 'py_compile', scriptPath], { encoding: 'utf8' });
    const out = execFileSync('python3', [scriptPath, '--dry-run'], { encoding: 'utf8' });
    assert.match(out, /GATEKEEPER PASS:/);
    assert.match(out, /Uploading \[#+\] 100%/);
    assert.doesNotMatch(out, /^TX fee6 /m);
    assert.match(out, /WATCH SAYS SLOT 7 IS ACTIVE\./);
    assert.match(out, /DRY RUN OK:/);
    assert.match(out, /Nothing touched Bluetooth\./);
    execFileSync(
      'python3',
      [
        '-c',
        `import importlib.machinery, importlib.util, types
loader = importlib.machinery.SourceFileLoader('f', ${JSON.stringify(scriptPath)})
spec = importlib.util.spec_from_loader('f', loader)
m = importlib.util.module_from_spec(spec); loader.exec_module(m)
d1 = types.SimpleNamespace(address='11:22:33:44:55:66')
d2 = types.SimpleNamespace(address='AA:BB:CC:DD:EE:FF')
d3 = types.SimpleNamespace(address='99:88:77:66:55:44')
rows = m._filter_and_sort_p86([(d1, 'P86', -70), (d2, 'P86', -42), (d3, 'Other', -10)])
assert [r[0].address for r in rows] == ['AA:BB:CC:DD:EE:FF', '11:22:33:44:55:66']
assert m.format_device_row(d2, 'P86', -42) == 'P86  AA:BB:CC:DD:EE:FF   -42 dBm'
assert m.format_device_row(d1, '', None) == 'P86  11:22:33:44:55:66     ? dBm'`,
      ],
      { encoding: 'utf8' },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const badPath = path.join(ROOT, 'archive/twotone_big.bin');
  if (fs.existsSync(badPath)) {
    const bad = new Uint8Array(fs.readFileSync(badPath));
    assert.throws(() => generateFlasherScript(bad, 'twotone_big.bin', sha256(bad)), /background and g0\[0\] share offset 0xec/);
  }
});

test('export rebuilds changed config without pressing Compile, verifies, and drops stale late builds', async () => {
  const defaultBin = new Uint8Array(fs.readFileSync(path.join(ROOT, 'faces/store_face_0.bin')));
  const customBin = new Uint8Array(fs.readFileSync(path.join(ROOT, 'faces/store_face_1.bin')));
  const defaultSha = sha256(defaultBin);
  const customSha = sha256(customBin);
  assert.notEqual(customSha, defaultSha);

  const makeCfg = (hourColor: string): TwoToneConfig => ({
    bgColor: '#000000',
    bgImage: null,
    fontFamily: 'system-ui, -apple-system, sans-serif',
    fontWeight: 600,
    fontSize: 136,
    hourColor,
    minColor: '#f59e0b',
    digitW: 103,
    digitH: 144,
    hourY: 58,
    minY: 246,
    digitGap: 14,
  });

  const fakeBuild = async (c: TwoToneConfig): Promise<BuildOutput> => {
    const bin = c.hourColor === '#f4f4f5' ? defaultBin : customBin;
    return { bin, sha256: sha256(bin), report: simulateWatch(bin) };
  };

  const coord = createBuildCoordinator(fakeBuild, simulateWatch);

  // 1. Initial mount build (default config)
  const initial = await coord.run(makeCfg('#f4f4f5'));
  assert.ok(initial);
  assert.equal(initial.sha256, defaultSha);

  // 2. Change config & export directly without manual Compile
  const changed = await coord.run(makeCfg('#00ff88'));
  assert.ok(changed);
  assert.equal(changed.sha256, customSha);

  const script = generateFlasherScript(changed.bin, 'p86_twotone_0x0002.bin', changed.sha256);
  const b64Match = script.match(/FACE_B64 = """\n([\s\S]*?)\n"""/);
  assert.ok(b64Match, 'FACE_B64 block missing from generated flasher');
  const embedded = new Uint8Array(Buffer.from(b64Match[1].replace(/\s+/g, ''), 'base64'));
  assert.notEqual(sha256(embedded), defaultSha, 'flasher embedded stale default bytes');
  assert.equal(sha256(embedded), customSha, 'flasher embedded bytes do not match new build');

  // 3. Stale build finishing late must be ignored (returns null)
  let resolveOld!: (v: BuildOutput) => void;
  const raceCoord = createBuildCoordinator(
    (c) =>
      c.hourColor === '#f4f4f5'
        ? new Promise<BuildOutput>((r) => {
            resolveOld = r;
          })
        : fakeBuild(c),
    simulateWatch,
  );
  const oldPromise = raceCoord.run(makeCfg('#f4f4f5'));
  const newOut = await raceCoord.run(makeCfg('#00ff88'));
  assert.ok(newOut);
  assert.equal(newOut.sha256, customSha);
  resolveOld({ bin: defaultBin, sha256: defaultSha, report: simulateWatch(defaultBin) });
  assert.equal(await oldPromise, null, 'late older build should be ignored');

  // 4. Failed verification aborts export
  const failCoord = createBuildCoordinator(fakeBuild, () => {
    throw new Error('simulated verifier failure');
  });
  await assert.rejects(() => failCoord.run(makeCfg('#00ff88')), /simulated verifier failure/);
});

test('fitDigitLayout sizes cells from widest digit across 0-9 with padding and keeps all 10 digits on screen', () => {
  // Chunky wide font proportions (e.g. Unbounded 700): 0/8/6/9 wider than digitW=103
  const widthRatio: Record<string, number> = {
    '0': 0.96,
    '1': 0.58,
    '2': 0.88,
    '3': 0.88,
    '4': 0.92,
    '5': 0.88,
    '6': 0.94,
    '7': 0.84,
    '8': 0.95,
    '9': 0.94,
  };
  const measureChunky = (size: number, ch: string): DigitMetrics => {
    const w = size * widthRatio[ch];
    return { left: w * 0.52, right: w * 0.48, ascent: size * 0.76, descent: size * 0.04 };
  };

  const base = { fontSize: 136, digitW: 103, digitH: 144, digitGap: 14, hourY: 92, minY: 226 };
  const layout = fitDigitLayout(base, measureChunky);

  // Keeps full fontSize and expands cellW past 103 to fit widest digit ('0') + padding
  assert.equal(layout.fontSize, 136);
  assert.ok(layout.cellW >= Math.ceil(136 * 0.96) + DIGIT_PAD * 2, `cellW=${layout.cellW} too narrow for '0'`);
  assert.ok(layout.cellH >= 144);

  // Every single digit 0-9 must fit strictly inside cellW x cellH with DIGIT_PAD margin
  for (let d = 0; d < 10; d++) {
    const m = measureChunky(layout.fontSize, String(d));
    const x = layout.cellW / 2 + (m.left - m.right) / 2;
    const y = (layout.cellH + layout.maxAscent - layout.maxDescent) / 2;
    assert.ok(x - m.left >= DIGIT_PAD - 0.5, `digit ${d} clipped on left`);
    assert.ok(x + m.right <= layout.cellW - DIGIT_PAD + 0.5, `digit ${d} clipped on right`);
    assert.ok(y - m.ascent >= DIGIT_PAD - 0.5, `digit ${d} clipped on top`);
    assert.ok(y + m.descent <= layout.cellH - DIGIT_PAD + 0.5, `digit ${d} clipped on bottom`);
  }

  const xy = computeClockCoords(base, layout.cellW);
  for (let i = 0; i < 4; i++) {
    assert.ok(xy[i * 2] >= 0 && xy[i * 2] + layout.cellW <= SCREEN_W, `slot ${i} leaves screen X`);
    assert.ok(xy[i * 2 + 1] >= 0 && xy[i * 2 + 1] + layout.cellH <= SCREEN_H, `slot ${i} leaves screen Y`);
  }

  // Ultra-wide font exceeding half-screen clamps cellW and scales fontSize down so 0-9 still never clip
  const measureUltraWide = (size: number, ch: string): DigitMetrics => {
    const w = size * (ch === '0' ? 1.4 : 1.1);
    return { left: w / 2, right: w / 2, ascent: size * 0.8, descent: size * 0.05 };
  };
  const clamped = fitDigitLayout({ ...base, fontSize: 160 }, measureUltraWide);
  assert.equal(clamped.cellW, Math.floor((SCREEN_W - base.digitGap) / 2));
  assert.ok(clamped.fontSize < 160, 'ultra-wide font should scale down after hitting screen limit');
  for (let d = 0; d < 10; d++) {
    const m = measureUltraWide(clamped.fontSize, String(d));
    assert.ok(m.left + m.right <= clamped.cellW - DIGIT_PAD * 2 + 0.5, `ultra-wide digit ${d} clipped`);
  }

  // Negative stacked digitGap tightens visual spacing without shrinking cells or clipping sprites
  const tightCfg = { ...base, digitGap: -40 };
  const tight = fitDigitLayout(tightCfg, measureChunky);
  assert.equal(tight.fontSize, 136);
  assert.equal(tight.cellW, layout.cellW);
  assert.equal(tight.cellH, layout.cellH);
  const tightXy = computeClockCoords(tightCfg, tight.cellW);
  assert.equal(tightXy[2] - (tightXy[0] + tight.cellW), -40);
  for (let i = 0; i < 4; i++) {
    assert.ok(tightXy[i * 2] >= 0 && tightXy[i * 2] + tight.cellW <= SCREEN_W, `tight slot ${i} leaves screen X`);
    assert.ok(tightXy[i * 2 + 1] >= 0 && tightXy[i * 2 + 1] + tight.cellH <= SCREEN_H, `tight slot ${i} leaves screen Y`);
  }
});

test('inline clock layout places 4 digits on one row with colon gap inside 368x448', () => {
  const measure = (size: number, ch: string): DigitMetrics => {
    const w = size * (ch === '1' ? 0.5 : 0.8);
    return { left: w / 2, right: w / 2, ascent: size * 0.72, descent: size * 0.04 };
  };
  const cfg = {
    clockLayout: 'inline' as const,
    fontSize: 76,
    digitW: 52,
    digitH: 88,
    digitGap: -4,
    colonGap: 20,
    hourY: 326,
    minY: 226,
    timeX: 0,
  };
  const layout = fitDigitLayout(cfg, measure);
  const xy = computeClockCoords(cfg, layout.cellW);
  const colonGap = getInlineColonGap(cfg.colonGap);

  // Respects narrow digitW instead of expanding past it
  assert.equal(layout.cellW, 52);
  // All 4 digits share hourY on one horizontal row
  assert.equal(xy[1], 326);
  assert.equal(xy[3], 326);
  assert.equal(xy[5], 326);
  assert.equal(xy[7], 326);
  // Hour pair gap = digitGap (independent of colon), colon slot gap = getInlineColonGap(colonGap)
  assert.equal(colonGap, 20);
  assert.equal(xy[2] - (xy[0] + layout.cellW), cfg.digitGap);
  assert.equal(xy[4] - (xy[2] + layout.cellW), colonGap);
  assert.equal(xy[6] - (xy[4] + layout.cellW), cfg.digitGap);
  // Fits strictly within screen bounds
  assert.ok(xy[0] >= 0 && xy[6] + layout.cellW <= SCREEN_W);
  assert.ok(xy[1] >= 0 && xy[1] + layout.cellH <= SCREEN_H);
});

test('weekday sprite arrays follow P86 0x04 SUN..SAT index order', () => {
  assert.deepEqual(DAYS_SHORT, ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']);
  assert.deepEqual(DAYS_FULL, ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
  assert.equal(DAYS_SHORT[2], 'TUE');
  assert.equal(DAYS_FULL[2], 'Tuesday');
});

test('0x0012 is rejected by verifier allowlist and telemetry stays 0x0009 even with batteryStyle pill', async () => {
  assert.ok(!SUPPORTED_VERSIONS.has(0x0012));

  const noop = () => {};
  const makeStubCanvas = () => {
    const canvas = {
      width: 1,
      height: 1,
      getContext() {
        return {
          fillStyle: '#000000',
          strokeStyle: '#000000',
          font: '',
          textAlign: 'center',
          textBaseline: 'alphabetic',
          lineWidth: 1,
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          filter: 'none',
          save: noop,
          restore: noop,
          translate: noop,
          scale: noop,
          rotate: noop,
          beginPath: noop,
          closePath: noop,
          moveTo: noop,
          lineTo: noop,
          bezierCurveTo: noop,
          arc: noop,
          ellipse: noop,
          roundRect: noop,
          fill: noop,
          stroke: noop,
          fillRect: noop,
          clearRect: noop,
          fillText: noop,
          drawImage: noop,
          putImageData: noop,
          measureText: (t: string) => ({
            width: Math.max(8, t.length * 10),
            actualBoundingBoxLeft: Math.max(4, t.length * 5),
            actualBoundingBoxRight: Math.max(4, t.length * 5),
            actualBoundingBoxAscent: 16,
            actualBoundingBoxDescent: 2,
          }),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4),
          }),
        };
      },
    };
    return canvas;
  };

  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = { createElement: () => makeStubCanvas() };
  try {
    const cfg: StudioConfig = {
      mode: 'telemetry',
      bgColor: '#000000',
      bgImage: null,
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontWeight: 600,
      fontSize: 112,
      hourColor: '#f4f4f5',
      minColor: '#f59e0b',
      digitW: 88,
      digitH: 120,
      hourY: 78,
      minY: 208,
      digitGap: 14,
      weekdayColor: '#a1a1aa',
      weekdaySize: 24,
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
      batteryStyle: 'pill',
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
    const out = await buildFace(cfg);
    assert.equal(out.report.ver, 0x0009);
    const spec = decompileFace(out.bin);
    assert.equal(spec.ver, 0x0009);
    assert.ok(!spec.widgets.some((w) => w.type === 0x12));
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  }
});

test('project JSON serializeProject/parseProject round-trips assets and rejects bad inputs', () => {
  const sampleCfg: StudioConfig = {
    mode: 'analog',
    bgColor: '#111111',
    bgImage: null,
    fontFamily: '"CustomP86Font", sans-serif',
    fontWeight: 600,
    fontSize: 120,
    hourColor: '#f4f4f5',
    minColor: '#f59e0b',
    digitW: 100,
    digitH: 130,
    hourY: 80,
    minY: 220,
    digitGap: 12,
    weekdayColor: '#a1a1aa',
    weekdaySize: 24,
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
    batteryStyle: 'pill', // must be forced to 'none'
    handStyle: 'blade',
    dialStyle: 'ticks',
    dialColor: '#3f3f46',
    hourHandColor: '#ffffff',
    minHandColor: '#e4e4e7',
    secHandColor: '#f59e0b',
    centerDotColor: '#f59e0b',
    hourHandLen: 104,
    hourHandWidth: 14,
    showSecHand: true,
    animFrames: [],
    animAccent: '#f59e0b',
    animX: 0,
    animY: 24,
    animSize: 120,
  };
  const pngUrl = 'data:image/png;base64,iVBORw0KGgo=';
  const fontUrl = 'data:font/ttf;base64,AAEAAA==';

  const saved = serializeProject(sampleCfg, {
    selectedFont: '',
    bgImageDataUrl: pngUrl,
    animFrameDataUrls: [pngUrl],
    customFont: { label: 'Montserrat-SemiBold', mime: 'font/ttf', dataUrl: fontUrl },
  });
  assert.equal(saved.version, PROJECT_VERSION);
  assert.equal(saved.config.batteryStyle, 'none');

  const json = JSON.stringify(saved);
  const loaded = parseProject(json);
  assert.equal(loaded.version, PROJECT_VERSION);
  assert.equal(loaded.config.mode, 'analog');
  assert.equal(loaded.config.handStyle, 'blade');
  assert.equal(loaded.config.hourHandLen, 104);
  assert.equal(loaded.config.batteryStyle, 'none');
  assert.equal(loaded.assets.bgImage, pngUrl);
  assert.deepEqual(loaded.assets.animFrames, [pngUrl]);
  assert.deepEqual(loaded.assets.customFont, {
    label: 'Montserrat-SemiBold',
    mime: 'font/ttf',
    dataUrl: fontUrl,
  });

  // Reject bad inputs
  assert.throws(() => parseProject('{not json'), /not valid JSON/);
  assert.throws(() => parseProject(JSON.stringify({ ...saved, version: 99 })), /Unsupported project version/);
  assert.throws(
    () => parseProject(JSON.stringify({ ...saved, config: { ...saved.config, mode: 'bogus' } })),
    /Invalid mode/,
  );
  assert.throws(
    () => parseProject(JSON.stringify({ ...saved, assets: { ...saved.assets, animFrames: Array(13).fill(pngUrl) } })),
    /Too many animFrames/,
  );
  assert.throws(
    () => parseProject(JSON.stringify({ ...saved, assets: { ...saved.assets, bgImage: 'https://evil.example/x.png' } })),
    /Invalid assets\.bgImage/,
  );
});
