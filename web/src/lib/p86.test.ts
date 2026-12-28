import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { compileFace, decompileFace } from './compiler.ts';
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
