import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { compileFace, decompileFace } from './compiler.ts';
import { generateFlasherScript } from './flasher.ts';
import { simulateWatch } from './verifier.ts';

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
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const badPath = path.join(ROOT, 'archive/twotone_big.bin');
  if (fs.existsSync(badPath)) {
    const bad = new Uint8Array(fs.readFileSync(badPath));
    assert.throws(() => generateFlasherScript(bad, 'twotone_big.bin', sha256(bad)), /background and g0\[0\] share offset 0xec/);
  }
});
