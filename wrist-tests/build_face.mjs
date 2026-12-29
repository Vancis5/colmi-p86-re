#!/usr/bin/env node
/** Builds one P86 watch face mode using real Chromium Canvas + web/src/lib/builder.ts#buildFace().
 *  Zero installs: bundles with web/node_modules/.bin/esbuild and launches installed Chrome headless.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const VALID_MODES = new Set(['digital', 'weekday', 'telemetry', 'analog', 'animated']);
const mode = process.argv[2];
if (!mode || !VALID_MODES.has(mode)) {
  console.error('Usage: node wrist-tests/build_face.mjs <digital|weekday|telemetry|analog|animated>');
  process.exit(2);
}

const HERE = path.resolve(import.meta.dirname);
const ROOT = path.resolve(HERE, '..');
const OUT_DIR = path.join(HERE, 'out');
const BUNDLE = path.join(OUT_DIR, '_harness.js');
fs.mkdirSync(OUT_DIR, { recursive: true });

// Bundle entry.ts with the repo's existing esbuild
const esbuildBin = path.join(ROOT, 'web/node_modules/.bin/esbuild');
execFileSync(esbuildBin, [
  path.join(HERE, 'entry.ts'),
  '--bundle',
  '--format=esm',
  '--target=es2022',
  `--outfile=${BUNDLE}`,
], { stdio: 'inherit' });

const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Unbounded:wght@700&display=swap" />
</head>
<body>
  <script type="module" src="/_harness.js"></script>
</body>
</html>`;

let doneResolve;
let doneReject;
const done = new Promise((res, rej) => {
  doneResolve = res;
  doneReject = rej;
});

const server = http.createServer((req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1');
  if (req.method === 'GET' && u.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }
  if (req.method === 'GET' && u.pathname === '/_harness.js') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
    res.end(fs.readFileSync(BUNDLE));
    return;
  }
  if (req.method === 'POST' && u.pathname === '/__save') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"saved":true}');
        doneResolve(payload);
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
        doneReject(e);
      }
    });
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/?mode=${encodeURIComponent(mode)}`;

const chromeCandidates = [
  '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
  '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
];
const chromePath = chromeCandidates.find((p) => fs.existsSync(p));
if (!chromePath) {
  server.close();
  throw new Error('No Chromium browser found on Windows');
}

// Use a Windows temp dir for --user-data-dir
const winTmp = path.join('/mnt/c/Users/Administrator/AppData/Local/Temp', `p86_wt_${Date.now()}`);
fs.mkdirSync(winTmp, { recursive: true });
const winUserData = `C:\\Users\\Administrator\\AppData\\Local\\Temp\\${path.basename(winTmp)}`;

const browser = spawn(chromePath, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  `--user-data-dir=${winUserData}`,
  url,
], { stdio: ['ignore', 'ignore', 'pipe'] });

let stderrBuf = '';
browser.stderr.on('data', (d) => { stderrBuf += d.toString(); });

const timeout = setTimeout(() => {
  doneReject(new Error(`Timed out waiting for headless Chromium (${chromePath}) to finish buildFace(${mode}). stderr: ${stderrBuf.slice(0, 500)}`));
}, 45_000);

try {
  const payload = await done;
  clearTimeout(timeout);
  if (!payload.ok) {
    throw new Error(`Browser buildFace(${mode}) failed: ${payload.error}`);
  }
  const bin = Buffer.from(payload.binBase64, 'base64');
  const binPath = path.join(OUT_DIR, `${mode}.bin`);
  const pngPath = path.join(OUT_DIR, `${mode}.preview.png`);
  const metaPath = path.join(OUT_DIR, `${mode}.json`);

  fs.writeFileSync(binPath, bin);
  if (payload.previewDataUrl?.startsWith('data:image/png;base64,')) {
    fs.writeFileSync(pngPath, Buffer.from(payload.previewDataUrl.slice('data:image/png;base64,'.length), 'base64'));
  }
  const meta = {
    mode: payload.mode,
    builder: payload.builder,
    builtAt: new Date().toISOString(),
    fontLoaded: payload.fontLoaded,
    fontFamily: payload.fontFamily,
    userAgent: payload.userAgent,
    sha256: payload.sha256,
    report: payload.report,
    binFile: binPath,
    previewFile: pngPath,
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
  console.log(`BUILT ${mode}: ${bin.length} B | ver=0x${payload.report.ver.toString(16).padStart(4, '0')} | sprites=${payload.report.uniqueSprites} | groups=${payload.report.groups} | fontLoaded=${payload.fontLoaded} | sha256=${payload.sha256}`);
  console.log(`OUT: ${binPath}`);
} finally {
  clearTimeout(timeout);
  try { browser.kill('SIGKILL'); } catch {}
  server.close();
  try { fs.rmSync(winTmp, { recursive: true, force: true }); } catch {}
}
