# Colmi P86 Watch Face Maker — Android (Kotlin + Compose) Port Report

**Repo:** `colmi-p86-re` (`HEAD`: `e03d4ef`)  
**Target hardware:** Colmi P86 (`368×448` screen, `200×243` preview, JieLi `JLQFNLQZ1.9`, MoYoung V2 `MOY-8H92-2.0.2`, `tpls=141`)  
**Scope:** Face creation and upload only (no health sync or notifications).  
**Claim labels:** `VERIFIED` (ran or traced directly in source/logs), `INFERRED` (deduced from evidence, not directly executed), `UNKNOWN` (not confirmed in repo).  
**Redaction:** No secrets, keys, serial numbers, or device MAC addresses included.

---

## 1. Repo Map

All line counts `VERIFIED` via `wc -l`.

### Web App (`web/`) — Primary Port Source
| File | Lines | Role | Key Imports / Dependencies |
|---|---:|---|---|
| [web/package.json](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/package.json) | 24 | Package manifest (`colmi-p86-studio` v0.1.0, ESM) | Runtime: `svelte@^5.0.0`. Dev: `@sveltejs/vite-plugin-svelte`, `@tailwindcss/vite`, `@types/node`, `@types/web-bluetooth`, `tailwindcss@^4.0.0`, `typescript@^5.7.0`, `vite@^6.0.0`. |
| [web/src/lib/rle.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/rle.ts) | 142 | ARGB8565 PackBits RLE codec + CRC-16 + SHA-256 | Zero imports. Uses `crypto.subtle.digest` (`VERIFIED`, line 23). |
| [web/src/lib/compiler.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/compiler.ts) | 454 | `0x74` decompiler & compiler for 8 widget-stream versions | Imports `./rle.ts` (`decodeRleRaw`, `encodeRleRaw`, `RawSprite`). Zero browser APIs. |
| [web/src/lib/verifier.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/verifier.ts) | 351 | Standalone `simulateWatch()` read-back gatekeeper | Zero imports (self-contained `crc16Local`). Zero browser APIs. |
| [web/src/lib/builder.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/builder.ts) | 722 | Multi-mode Canvas watch face generator & coordinator | Imports `./compiler.ts`, `./rle.ts`, `./verifier.ts`. Heavy DOM/Canvas use. |
| [web/src/lib/ble.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/ble.ts) | 170 | Web Bluetooth `0x74` uploader (`0xFEEA` only) | Imports `./rle.ts` (`crc16Moyoung`), `./verifier.ts` (`simulateWatch`). Uses `navigator.bluetooth`. |
| [web/src/lib/flasher.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/flasher.ts) | 2,038 | Generates self-contained Python tkinter (`.pyw`) flasher | Imports `./verifier.ts`, `./schibstedFonts.ts`. Embeds base64 `.bin` + Schibsted Grotesk TTFs. |
| [web/src/lib/schibstedFonts.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/schibstedFonts.ts) | 6 | Base64-encoded static Schibsted Grotesk TTFs (400/500/700) | None (only used by `flasher.ts` GUI on Windows). |
| [web/src/lib/p86.test.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/p86.test.ts) | 271 | Node test suite (`node --test src/lib/p86.test.ts`) | `node:test`, `node:assert/strict`, `node:fs`, `node:path`, `node:crypto`, `node:child_process`, `node:os`, `./builder.ts`, `./compiler.ts`, `./flasher.ts`, `./verifier.ts`. |
| [web/src/App.svelte](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/App.svelte) | 1,855 | Full Svelte 5 editor UI, presets, Google Fonts loader, dock | Imports `svelte`, `./lib/builder.ts`, `./lib/ble.ts`, `./lib/flasher.ts`, `./lib/verifier.ts`, `./lib/rle.ts`. |
| [web/src/app.css](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/app.css) | 954 | Studio styling (Tailwind v4 + custom CSS) | Tailwind v4. |
| [web/src/main.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/main.ts) | 7 | Mount gate (skips app if `window.__IS_PHONE__`) | `svelte`, `./app.css`, `./App.svelte`. |
| [web/index.html](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/index.html) | 76 | Loads Google Fonts (`JetBrains Mono`, `Schibsted Grotesk`, `Unbounded`) + phone gate | None. |
| [web/vite.config.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/vite.config.ts) | 15 | Vite dev server (port `5175`, WSL polling) | `vite`, `@sveltejs/vite-plugin-svelte`, `@tailwindcss/vite`. |
| [web/tsconfig.json](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/tsconfig.json) | 13 | TypeScript strict config (`ES2022`, `web-bluetooth`) | None. |

### Python CLI & RE Tools (`tools/`)
| File | Lines | Role | Deps |
|---|---:|---|---|
| [tools/p86_compiler.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/p86_compiler.py) | 676 | Stdlib `0x74` decompiler/compiler + `--roundtrip` + `--base/--bg` swapper | Stdlib (optional Pillow or `ffmpeg` for image load/resize). |
| [tools/verify_face.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/verify_face.py) | 518 | Standalone `simulate_watch()` + `--sim-png` 12:34 compositor | Stdlib only. |
| [tools/p86_store.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/p86_store.py) | 179 | `0x74` BLE uploader (dry-run default; `--live` uses `ALLOWED` SHA-256 allowlist) | Stdlib + `verify_face` (+ `bleak` for `--live`). |
| [tools/p86_cli.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/p86_cli.py) | 87 | CLI wrapper (`upload`, `fix-minimal`) running `verify_face.py` subprocess | Stdlib. |
| [tools/p86_face.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/p86_face.py) | 155 | `0x6E` photo face packer + capture replay simulator | Stdlib (`bleak` unused in `main`). |
| [tools/p86_live.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/p86_live.py) | 119 | `0x6E` solid-blue uploader (recolors captured red face) | Stdlib (+ `bleak` for `--live`). |
| [tools/p86_bg_dryrun.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/p86_bg_dryrun.py) | 220 | `0x38` + `0x6E` dry-run script | Not read in full (`UNKNOWN` internals). |
| [tools/build_face_fixed.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/build_face_fixed.py) | 182 | Legacy minimal face builder | Not read in full (`UNKNOWN` internals). |
| [tools/render_preview.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/render_preview.py) | 110 | Preview renderer with telemetry/date overlays | Not read in full (`UNKNOWN` internals). |
| [tools/unpack_store_face.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/unpack_store_face.py) | 53 | Early store-face unpacker | Not read in full (`UNKNOWN` internals). |
| [tools/repack_store_face.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/repack_store_face.py) | 40 | Early store-face repacker | Not read in full (`UNKNOWN` internals). |

### Protocol Docs (`docs/`)
| File | Lines | Contents |
|---|---:|---|
| [docs/REPORT.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/REPORT.md) | 314 | APK RE, SDKs, `0x6E` capture, `0x74` format, `twotone_big.bin` postmortem, store API, widget table. |
| [docs/FINDINGS_0x74.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/FINDINGS_0x74.md) | 91 | Exact ATT capture for `store_face_0.bin` upload + activation sequence (`0xBA`, `0xB4`, `0x19 0x07`, `0xFA`, `0x29`). |
| [docs/FINDINGS_0x6E_BG.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/FINDINGS_0x6E_BG.md) | 118 | Exact `0x39` / `0x38` / `0x6E` photo-face sequence from `moy_logs`. |
| [docs/SESSION_HISTORY.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/SESSION_HISTORY.md) | 97 | Chronological RE & incident log. |
| [docs/p86-gatt-scan.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/p86-gatt-scan.md) | 75 | Redacted nRF Connect GATT dump. |

### Other Directories
- `faces/` & `faces/previews/`: verified `.bin` faces & PNG previews.
- `archive/`: gitignored legacy/broken files, `p86_store_samples/`, `cdn_samples/`, `tpl141_samples/`, `asset_audit/` (`VERIFIED`).
- `apk/`, `apktool/`, `jadx/`, `moy_logs/`: pulled Colmi Fit APK (`com.crrepa.band.colmi_fit` v2.9.19-3), decompilations, and BLE logs (`VERIFIED`).

---

## 2. Codec (`rle.ts`, `compiler.ts`, `verifier.ts`)

### Public Functions & Types (`VERIFIED`)

**[web/src/lib/rle.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/rle.ts)**
```ts
export interface RawSprite {
  w: number;
  h: number;
  /** Flat array of w * h * 3 bytes: [alpha, rgb565_hi, rgb565_lo] per pixel. */
  pixels: Uint8Array;
  gap?: Uint8Array;
}
export function crc16Moyoung(data: Uint8Array): number
export async function sha256Hex(data: Uint8Array): Promise<string>
export function imageDataToRaw(img: { width: number; height: number; data: Uint8ClampedArray }): RawSprite
export function decodeRleRaw(b: Uint8Array, off: number, w: number, h: number): { pixels: Uint8Array; end: number }
export function encodeRleRaw(w: number, h: number, pixels: Uint8Array): Uint8Array
```

**[web/src/lib/compiler.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/compiler.ts)**
```ts
export const V23_TRAILER = new Uint8Array([0x04, 0x00, 0x80, 0x00, 0x01, 0x00, 0x00, 0x00]);

export type WidgetSpec =
  | { type: 0x00; x: number; y: number; sprite: number }
  | { type: 0x02; groups: [number, number, number, number]; xy: number[] }
  | { type: 0x04; flag: number; x: number; y: number; sprites: number[] }
  | { type: 0x06 | 0x07 | 0x09 | 0x15; gid: number; align: number; x: number; y: number }
  | { type: 0x08; gid: number; align: number; x: number; y: number; dot: number }
  | { type: 0x0a; handId: number; x: number; y: number; sprite: number; pivot: [number, number] }
  | { type: 0x0d | 0x0f | 0x18; groups: [number, number]; xy: [number, number, number, number] }
  | { type: 0x0e; x: number; y: number; sprites: (number | null)[] }
  | { type: 0x11; flag: number; xy: [number, number, number, number]; sprites: [number, number] }
  | { type: 0x12 | 0x1a; unk: number; x: number; y: number; sprites: number[] }
  | { type: 0x1b; x: number; y: number; sprites: number[] }
  | { type: 0x1c; gid: number; align: number; x: number; y: number; sprites: [number, number, number] }
  | { type: 0x1e; x: number; y: number; w: number; h: number; flag: number }
  | { type: 0x1f; x: number; y: number; sprites: [number, number] }
  | { type: 0x23; sprite: number };

export interface FaceSpec {
  ver: number;
  reserved?: number;
  elemOff?: number;
  elemLen?: number;
  prefix?: Uint8Array;
  groups: Array<{ gid: number; digits: number[] }>;
  bg: { x: number; y: number; sprite: number };
  widgets: WidgetSpec[];
  layoutPad?: Uint8Array;
  hasV23LayoutTrailer?: boolean;
  v23LegacyU32?: boolean;
  sprites: RawSprite[];
  preview: RawSprite & { eofPad?: Uint8Array };
}

export function decompileFace(b: Uint8Array): FaceSpec
export function compileFace(spec: FaceSpec): Uint8Array
```

**[web/src/lib/verifier.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/verifier.ts)**
```ts
export const SUPPORTED_VERSIONS = new Set([0x0002, 0x0004, 0x0007, 0x0009, 0x000a, 0x000d, 0x001a, 0x0023]);
export const MAX_SLOT7_BYTES = 1_572_864;

export interface VerifyReport {
  ver: number;
  size: number;
  groups: number;
  uniqueSprites: number;
  chunks: number;
  crc16: number;
}
export function simulateWatch(b: Uint8Array): VerifyReport
```

### Binary Format (`0x74` Store / Custom Slot 7) — `VERIFIED`

All metadata fields are **little-endian**. Color payloads inside pixels are **big-endian RGB565** prefixed by 8-bit alpha (`ARGB8565`).

1. **16-byte Header (`<HHIHHHH`):**
   - `0x00` `u16 ver`: must equal max widget type byte seen in file (`SUPPORTED_VERSIONS`: `0x0002, 0x0004, 0x0007, 0x0009, 0x000A, 0x000D, 0x001A, 0x0023`).
   - `0x02` `u16 reserved`: default `0xFFFF`.
   - `0x04` `u32 prev_off`: byte offset of `200×243` preview sprite.
   - `0x08` `u16 prev_w`: `200`.
   - `0x0A` `u16 prev_h`: `243`.
   - `0x0C` `u16 elem_off`: `0x00` (pure analog, 0 digit groups) or `0x10`.
   - `0x0E` `u16 elem_len`: `0x10` when `elem_off == 0x00`; otherwise `prefix.length + groups.length * 83 + 18` ([compiler.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/compiler.ts#L426)).

2. **Element Table (Digit Groups):**
   - Optional 4-byte prefix `[0x00, 0x02, 0x00, 0x00]` on `ver=0x001A` (`VERIFIED`, [verifier.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/verifier.ts#L109-L110); semantics `UNKNOWN`, [REPORT.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/REPORT.md#L314)).
   - Each group (83 B): `0x01 0x01 <u8 gid>` + `10 × <u32 off, u16 w, u16 h>`.
   - Terminated by `0x00 0x00` when `elem_off == 0x10`.
   - If `ver == 0x0023`, followed by container header `0x01 0x23 <u32 len> 0x01 0x00 0x01 0x00` where `len = prev_off - bg_off` (legacy `store_face_0.bin`: `bg_off - 8`).

3. **Background Descriptor (14 B):**
   - `0x01 0x00 <u16 x=0> <u16 y=0> <u32 bg_off> <u16 w=368> <u16 h=448>`.
   - `bg_off` must be 4-byte aligned and not collide with any digit sprite offset.

4. **Widget Stream** (each prefixed `0x01 <u8 type>`):
   | Type | Payload Bytes | Layout (LE) |
   |---|---:|---|
   | `0x00` | 12 | `x:u16, y:u16, ref(off:u32, w:u16, h:u16)` (overlay) |
   | `0x02` | 32 | `groups:u8[4], xy:u16[8], 12 zero bytes` (4-digit clock) |
   | `0x04` | 61 | `flag:u8, x:u16, y:u16, ref[7]` (weekday sprites) |
   | `0x06`/`0x07` | 24 | `gid:u8, align:u8, x:u16, y:u16, 18 zero bytes` (HR / Steps) |
   | `0x08` | 40 | `gid:u8, align:u8, x:u16, y:u16, 24 zero bytes, ref(dot), 0:u16` (Distance) |
   | `0x09` | 15 | `gid:u8, align:u8, x:u16, y:u16, 9 zero bytes` (Calories) |
   | `0x0A` | 17 | `handId:u8(0..2), x:u16, y:u16, ref, pivotX:u16, pivotY:u16` (`0xFFFF,0xFFFF` = default center) |
   | `0x0D`/`0x0F`/`0x18` | 10 | `g1:u8, g2:u8, x1:u16, y1:u16, x2:u16, y2:u16` (Month / Day / Seconds) |
   | `0x0E` | 196 | `x:u16, y:u16, ref[24]` (12 months + 12 alt/zero slots) |
   | `0x11` | 25 | `flag:u8, x1,y1,x2,y2:u16, ref[2]` (AM/PM) |
   | `0x12`/`0x1A` | `6+N*8` | `unk:u8, count:u8, x:u16, y:u16, ref[N]` (Battery icons / Frame animation) |
   | `0x15` | 6 | `gid:u8, align:u8, x:u16, y:u16` (Battery %) |
   | `0x1B` | `5+N*8` | `count:u8, x:u16, y:u16, ref[N]` (Weather icons) |
   | `0x1C` | 30 | `gid:u8, align:u8, x:u16, y:u16, ref[3]` (Temp + `-`, `°C`, `°F`) |
   | `0x1E` | 10 | `x:u16, y:u16, w:u16, h:u16, flag:u16` (Region rect) |
   | `0x1F` | 20 | `x:u16, y:u16, ref[2]` (2-state distance unit toggle: `km` / `mi`) |
   | `0x23` | 8 | `ref` (Separator/unit sprite) |
   - Alignment enum on counters: `0=left, 1=right, 2=center` (`VERIFIED`, [REPORT.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/REPORT.md#L285)).
   - Layout padding before `bg_off`: `(4 - (len % 4)) % 4` + `V23_TRAILER` on `0x0023`; otherwise `4 - (len % 4)` zero bytes ([compiler.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/compiler.ts#L403-L408)).

5. **Sprite Data Block & Preview:**
   - Every sprite starts at its descriptor offset, 4-byte aligned with `0x00` or `0xFF` padding (default `0x00` between sprites, `0xFF` at EOF in [compiler.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/compiler.ts#L417,L438-L440)).
   - Preview (`200×243`) starts at `prev_off` and ends within `0..3` padding bytes of EOF.

6. **Color Format (`VERIFIED`, [rle.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/rle.ts#L28-L41)):**
   - 3 bytes/pixel: `[alpha (u8), rgb565_hi (u8), rgb565_lo (u8)]`.
   - Quantization (no dithering): `v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)`.

7. **PackBits RLE Rules (`VERIFIED`, [rle.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/rle.ts#L44-L142)):**
   - Row offset table: `h × 4` bytes, each `<u16 rel_lo, u16 packed>`:
     ```ts
     rel  = relLo | ((packed & 0x1f) << 16); // 21-bit relative offset from sprite start (up to 2 MB)
     rlen = packed >> 5;                      // 11-bit compressed row length (max 2047 B!)
     ```
   - Row 0 starts at `rel = h * 4`. Rows must be contiguous (`rel[y] == rel[y-1] + rlen[y-1]`).
   - Run control byte `c`:
     - `cnt = c & 0x7f` (must be `1..127`).
     - `c & 0x80` set → repeat run: next 3 bytes (`a, hi, lo`) repeated `cnt` times.
     - `c & 0x80` clear → literal run: next `cnt * 3` bytes copied verbatim.
   - Encoder rule: `min_rep = 3` (starts a repeat when 3+ identical adjacent pixels appear; breaks a literal run if `i - start < 125` and `pixels[i] == pixels[i+1] == pixels[i+2]`).
   - **No-alpha / photo `0x6E` format** (for reference, Slot 1 only): raw unframed big-endian RGB565, `368×448` (`329,728 B`) + `200×243` (`97,200 B`) = `426,928 B`, rounded corners masked to `0x0000` (`VERIFIED`, [FINDINGS_0x6E_BG.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/FINDINGS_0x6E_BG.md#L79-L90)).

8. **Size & Envelope Limits (`VERIFIED`):**
   - P86 self-reported hard limit: `MAX_SLOT7_BYTES = 1_572_864` (1.5 MB) ([REPORT.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/REPORT.md#L251-L256)).
   - Verifier sprite dim limit: `0 < w <= 448 && 0 < h <= 448` ([verifier.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/verifier.ts#L29)).
   - Empirical max official face tested: `567,764 B` in docs; `archive/tpl141_samples/t6_id23870.bin` is `738 KB` (largest in `tpl141_samples`, `VERIFIED` via `ls -lh`; `id23871.bin` is `739 KB`).
   - Row length limit: `rlen` is 11-bit (`max 2047 B` compressed per row — `448 × 3 = 1344 B` uncompressed worst case fits with literal headers `1344 + ceil(448/127) = 1348 B < 2047`).

---

## 3. Browser-Only APIs & Android Port Differences

`VERIFIED` from [builder.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/builder.ts), [rle.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/rle.ts), [ble.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/ble.ts), [App.svelte](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/App.svelte).

| API / Mechanism | Where Used | Android (Kotlin + Compose) Equivalent |
|---|---|---|
| `document.createElement('canvas')` + `CanvasRenderingContext2D` | `builder.ts:89-93` (`makeCanvas`), all rendering | `android.graphics.Bitmap` + `android.graphics.Canvas` + `Paint` |
| `ctx.getImageData` / `putImageData` | `builder.ts:169-175` (contrast LUT), `rle.ts:28` (`imageDataToRaw`) | `Bitmap.getPixels()` / `setPixels()` or `ByteBuffer` (`ARGB_8888`) |
| `ctx.filter = 'brightness(...) saturate(...) blur(...px)'` | `builder.ts:157-162` | `ColorMatrixColorFilter` + `RenderEffect.createBlurEffect` (API 31+) or box/Gaussian blur fallback |
| `ctx.createRadialGradient` + `globalCompositeOperation = 'multiply'` | `builder.ts:186-200` (vignette) | `RadialGradient` shader + `PorterDuff.Mode.MULTIPLY` |
| `ctx.measureText` (`actualBoundingBox*`) | `builder.ts:249-256, 336-346` (digit centering & layout fit) | `Paint.getTextBounds()` (integer ink bounds) |
| `FontFace` / `document.fonts.load` / Google Fonts CSS `<link>` | `App.svelte:90-115, 725-737` | `Typeface.createFromFile` (for `.ttf`/`.otf`), bundled TTFs in `res/font`, or Downloadable Fonts / Google Fonts API |
| `File`, `URL.createObjectURL`, `<input type="file">`, `Blob` download | `App.svelte:541-557, 709-793` | Storage Access Framework (`ActivityResultContracts.OpenDocument` / `GetContent` / `CreateDocument`) |
| `crypto.subtle.digest('SHA-256', ...)` | `rle.ts:23` | `java.security.MessageDigest.getInstance("SHA-256")` |
| `navigator.bluetooth` (Web Bluetooth) | `ble.ts:49-169` | Android `BluetoothLeScanner` + `BluetoothGatt` (`TRANSPORT_LE`, `requestMtu(247)`) |
| `window.matchMedia('(prefers-reduced-motion: reduce)')`, `IntersectionObserver`, `ResizeObserver`, `requestAnimationFrame` | `App.svelte` | Compose animations / `ValueAnimator.areAnimatorsEnabled()` / `LazyColumn` |

### Where Pixels Are Created, Resized, or Dithered (`VERIFIED`)
- **Text → pixels:** `builder.ts` (`renderDigitCanvas`, `renderSimpleDigitSprite`, `renderWeekdaySprites`, `drawAnalogDial`).
- **Images → pixels & resize:** `builder.ts:144-202` (`drawBackground`, cover-crop via `clampBgOffsets` + `ctx.drawImage`), `builder.ts:569` (preview downscale `368×448` → `200×243` via `ctx.drawImage`), `builder.ts:624-627` (animation frame resize via `ctx.drawImage`).
- **Dithering:** **None** anywhere in TS or Python (`rle.ts:36` truncates `r>>3`, `g>>2`, `b>>3`).

### What Could Differ on Android (`INFERRED`)
- **Anti-aliasing & subpixel text positioning:** Skia (`android.graphics.Canvas`) vs browser Canvas (Chromium/Blink) will produce slightly different edge alpha pixels and `actualBoundingBox*` metrics (`Paint.getTextBounds` is integer-rounded).
- **Blur & color filter precision:** CSS `brightness()`/`saturate()` operate in sRGB; Android `ColorMatrix` and blur radius math may differ slightly at extremes.
- **Image downscaling filter:** `ctx.drawImage` default bilinear/bicubic vs Android `Paint.FILTER_BITMAP_FLAG` / `Bitmap.createScaledBitmap`.
- **Bitmap premultiplication:** Android `Bitmap` premultiplies RGB by alpha by default; un-premultiply or draw onto transparent sprites carefully before RGB565 conversion to avoid dark halos on anti-aliased digit edges.

---

## 4. Tests & TS vs Python Parity

### Existing Test Suite (`VERIFIED`)
Ran read-only (Node `v24.21.0`):
```sh
cd web && node --test src/lib/p86.test.ts
```
Output (exit `0`, `7.4s`):
```text
TS PASS: 71/71 exact SHA-256 round-trip + simulateWatch
✔ TS compiler hits exact SHA-256 round-trip & verifier passes all official P86 faces (4259.85898ms)
✔ TS verifier passes minimal_face_fixed.bin and rejects broken twotone_big.bin (27.9356ms)
✔ generated Python flasher (.pyw) passes --dry-run and rejects broken twotone_big.bin (2149.532375ms)
✔ export rebuilds changed config without pressing Compile, verifies, and drops stale late builds (160.811897ms)
✔ fitDigitLayout sizes cells from widest digit across 0-9 with padding and keeps all 10 digits on screen (1.0733ms)
ℹ tests 5 / pass 5 / fail 0
```
*(Note: the repo has grown from 53/53 to **71/71** faces in `collectOfficialFaces()`.)*

Also ran Python round-trip:
```sh
python3 tools/p86_compiler.py --roundtrip faces/store_face_0.bin faces/store_face_1.bin faces/twotone_face_4.bin faces/minimal_face_fixed.bin faces/minimal_face_bg_test.bin archive/p86_store_samples/typography_p86_11777.bin archive/p86_store_samples/analog_id1441.bin archive/p86_store_samples/new_id*.bin archive/cdn_samples/tpl7_id1412.bin archive/cdn_samples/tpl7_id1414.bin archive/tpl141_samples/*.bin
```
Output (exit `1`):
```text
[MISMATCH] minimal_face_fixed.bin: orig=105052 B, rebuilt=105337 B, first_diff=0x4
ROUND-TRIP RESULT: 73/74 EXACT SHA-256 MATCH (1 failed)
```
- **What `71/71` actually proves:** `decompileFace()` + `compileFace()` + `simulateWatch()` are lossless on all 71 official faces when preserving original `gap`, `layoutPad`, `hasV23LayoutTrailer`, `v23LegacyU32`, and `eofPad` metadata. It does **not** prove `buildFace()` output works on real watch hardware, nor does it test synthetic faces without cached pads.
- **Why `minimal_face_fixed.bin` mismatches in both TS and Python (`VERIFIED`):** Both rebuild it to `105,337 B` (TS SHA-256 `c64732cd5f027b481e2242092287f7a72126a1fb258859fbf7f04c2f71bd8bf2`, passes `simulate_watch()`). The original `105,052 B` file was patched from an older RLE encoder (`INFERRED` different tie-break rule). `minimal_face_bg_test.bin` (`229,056 B`) round-trips identically in both.

### Do TS and Python Produce Identical Bytes for NEW Faces? (`VERIFIED` — YES)
Compiled a synthetic `0x0002` face from scratch (no `gap`/`layoutPad`/`eofPad`) in both TS (`compileFace`) and Python (`compile_face`):
- TS: `15,120 B`, SHA-256 `d427e7b13f8c23ce9f4f984087ee4a10374045bd766c6f19ea1fe767e17b4198`, CRC-16 `0xcdf2`
- PY: `15,120 B`, SHA-256 `d427e7b13f8c23ce9f4f984087ee4a10374045bd766c6f19ea1fe767e17b4198`, CRC-16 `0xcdf2`

**Exact byte-for-byte match.** Your Kotlin codec should match this exact behavior.

---

## 5. Verifier (`simulateWatch` / `simulate_watch`)

### What It Rejects (`VERIFIED`, [verifier.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/verifier.ts#L71-L351))
1. Size `< 32 B` or `> 1_572_864 B`.
2. Unsupported `ver` (not in `SUPPORTED_VERSIONS`).
3. `elem_off` not in `(0x00, 0x10)`, or `elem_off == 0x00 && elem_len != 0x10`.
4. `prev_w != 200 || prev_h != 243`.
5. Bad header offsets (`!(elemOff + elemLen < prevOff && prevOff < b.length)`).
6. Unexpected element-table prefix (only `[0x00,0x02,0x00,0x00]` allowed on `0x001A`).
7. Zero digit groups when `elem_off == 0x10`.
8. Invalid `v0x0023` container header or mismatched container `u32`.
9. Background descriptor not `(0,0) 368×448`, unaligned `bgOff % 4 != 0`, or colliding with any digit sprite (`twotone_big.bin` rejected here: `background and g0[0] share offset 0xec`).
10. Excessive zero padding (`> 8 B`) before `bgOff` or before `V23_TRAILER`.
11. Unmapped widget types, truncated widget descriptors, non-zero trailing reserved bytes, invalid `gid >= nGroups`, invalid `align > 2`, invalid `handId > 2`, invalid `pivot`, any widget/sprite leaving `368×448`.
12. `max(seenTypes) != ver`.
13. RLE defects: dims not in `1..448`, zero packed row length, row 0 `rel != h*4`, non-contiguous rows, out-of-bounds rows, zero-length RLE run, truncated literal/repeat, decoded pixel count `!= w`, byte count `!= rlen`.
14. Asset overlap, junk padding (bytes not `0x00`/`0xFF`), unclaimed gap `>= 4 B` (except non-fatal gap check skipped for `ver == 0x0023` inter-sprite gaps), preview EOF gap `>= 4 B` or dirty EOF bytes.

*Subtle gap in TS verifier (`VERIFIED`, line 171):* `ver !== 0x0023 && gap >= 4` allows `>= 4 B` gaps *between sprites* on `0x0023` (presumably for legacy official faces), and `simulateWatch` does **not** enforce the `BLOCKED` SHA-256 list directly — `p86_store.py` and `flasher.ts` do.

### Is Every Upload Forced Through `simulate_watch`? (`VERIFIED`)
- **Web (`ble.ts:53`):** **YES** — `flashFaceBle()` calls `simulateWatch(data)` before `navigator.bluetooth.requestDevice()`.
- **Generated `.pyw` (`flasher.ts:690`):** **YES** — `load_embedded_face()` verifies SHA-256, `BLOCKED`, and `simulate_watch()`.
- **Python CLI (`p86_cli.py:39-51`):** **YES** — runs `verify_face.py` subprocess and requires matching `TOKEN sha256=...`.
- **Python `p86_store.py:72-84`:** **YES** — checks `BLOCKED`, runs `simulate_watch()`, checks `ALLOWED` SHA-256 allowlist for `--live`.
- **Legacy `p86_live.py` (`0x6E`):** **NO** — only checks `len == 426_928 && crc16 == 0x3C8F` on the input red payload.

---

## 6. BLE Upload (`0x74` Slot 7 & `0x6E` Slot 1)

`VERIFIED` from [ble.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/ble.ts), [p86_store.py](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/tools/p86_store.py), [flasher.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/flasher.ts#L789-L950), [FINDINGS_0x74.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/FINDINGS_0x74.md), [FINDINGS_0x6E_BG.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/FINDINGS_0x6E_BG.md).

### Service & Characteristics (`0xFEEA` ONLY — never touch `0xAE00`!)
| Name | UUID | Props / Write Type | Role |
|---|---|---|---|
| Service | `0000feea-0000-1000-8000-00805f9b34fb` | Primary | MoYoung V2 |
| `FEE2` | `0000fee2-0000-1000-8000-00805f9b34fb` | `WRITE_TYPE_NO_RESPONSE` | Control commands |
| `FEE3` | `0000fee3-0000-1000-8000-00805f9b34fb` | `NOTIFY` (CCCD `0x2902`) | Replies, chunk ACKs, CRC |
| `FEE6` | `0000fee6-0000-1000-8000-00805f9b34fb` | `WRITE_TYPE_NO_RESPONSE` | Raw unframed file chunks |
| `0x2A28` | `00002a28-0000-1000-8000-00805f9b34fb` | `READ` | Software revision (`MOY-8H92-2.0.2`) |

### Command Framing & Parameters
- Frame: `[0xFE, 0xEA, 0x20, totalLen, cmd, ...payload]` where `totalLen = payload.length + 5`.
- Chunk size: **`10,240 B`** (`0x0028 × 256`, reported by watch in `0xBA 0x01` reply).
- ATT write packet size: **`244 B`** (requires negotiated MTU `>= 247`).
- Inter-packet pacing: **`18 ms`** (`DELAY_MS = 18`).
- Reply timeout: **`10,000 ms`** (`TIMEOUT_MS = 10_000`).
- Checksum: **CRC-16/CCITT**, `poly = 0x1021`, **`init = 0xFEEA`**, non-reflected, `xorout = 0x0000`, over the entire file payload.
- **Retries:** **None** (abort immediately on timeout, bad chunk index, or CRC mismatch).
- **Resume:** **Not supported**.
- **Cancel:** **Not implemented** in `ble.ts` (no `AbortSignal`). Generated `.pyw` blocks window close mid-upload (`flasher.ts:106`).

### Exact `0x74` Upload Sequence (Slot 7)
1. Enable notifications on `FEE3`.
2. **TX `FEE2`:** `fe ea 20 06 ba 01` → wait exact **RX `FEE3`:** `fe ea 20 08 ba 01 00 28`.
3. **TX `FEE2`:** `fe ea 20 09 74 <fileSize_u32_BE>`.
4. For `idx = 0 .. ceil(len / 10240) - 1`:
   - Wait **RX `FEE3`:** `fe ea 20 07 74 <idx_u16_BE>`.
   - Stream chunk over **TX `FEE6`** in `244 B` WNR packets, `18 ms` delay each.
5. Wait **RX `FEE3`:** `fe ea 20 09 74 ff ff <crc16_BE>`.
6. Verify CRC matches local `crc16Moyoung(data)`.
7. **TX `FEE2`:** `fe ea 20 09 74 00 00 00 00` (commit; never send if CRC fails).
8. Activation sequence (wait `1000 ms` before first, `200 ms` between rest):
   - **TX `FEE2`:** `fe ea 20 0a b4 11 63 82 00 00` (hardcoded store metadata — `UNKNOWN` if watch cares about face ID `0x00008263`)
   - **TX `FEE2`:** `fe ea 20 06 19 07` (activate slot 7)
   - **TX `FEE2`:** `fe ea 20 05 fa` (post-switch trigger; exact meaning `UNKNOWN`)
   - **TX `FEE2`:** `fe ea 20 05 29` → wait exact **RX `FEE3`:** `fe ea 20 06 29 07`.

### Hardware-Tested Status (`VERIFIED` from `docs/SESSION_HISTORY.md`, `docs/FINDINGS_*.md`, `p86_store.py`)
- **Firmware tested:** `MOY-8H92-2.0.2` / `JLQFNLQZ1.9`.
- **Tested live on real P86 (updated 2026-12-29, `MOY-8H92-2.0.2`, MTU `517`):**
  - `0x6E` solid red (official Colmi Fit capture) & solid blue (`p86_live.py`) — Slot 1.
  - `0x74` `store_face_0.bin` (`0x0023`), `minimal_face_fixed.bin` (`0x0023`), `minimal_face_bg_test.bin` (`0x0023`), official `tpl7_id1412.bin` (`0x001A`).
  - **All 5 `builder.ts` modes verified on hardware via `wrist-tests/`** (`0x0002`, `0x0004`, `0x0009`, `0x000A`, `0x001A`); `0x04` weekday order fixed to `SUN..SAT` in commit `1325f84` and re-verified (`08:44 Tuesday`); on `tpl7_id1412.bin` (`0x001A`, this P86 / `MOY-8H92-2.0.2`), `VERIFIED` that it does not auto-animate and tapping cycles the 4 images (not generalized to other `0x1A` faces yet).
- **NOT verified live on watch (`UNKNOWN`):**
  - `web/src/lib/ble.ts` Web Bluetooth live upload (no saved log confirming a live flash from `ble.ts`).

---

## 7. Safety, Failures & Recovery

`VERIFIED` from [docs/REPORT.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/REPORT.md#L211-L240) and [docs/SESSION_HISTORY.md](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/docs/SESSION_HISTORY.md#L48-L62).

- **Bootloop Incident (`archive/twotone_big.bin`):**
  - SHA-256: `a7c7565094d44fe8effa37dc6a1f83354acdbe0ae24069b84ea8612c9bc92918` (`164,684 B`, `ver=0x0002`).
  - Cause: builder blind-sliced `twotone_face_4.bin` at `0xEC`, overwriting the `368×448` background with a `103×144` digit sprite while leaving the background descriptor pointing to `0xEC`. CRC passed, watch switched to slot 7, rendered white lines, and bootlooped.
  - **Recovery (confirmed working):** Hold the watch power button to force reboot, then install an official watch face from **COLMI Fit** to overwrite slot 7.
- **Other failure modes:**
  - **Group collision (`store_face_0.bin`):** reusing `groups[0]`, `[1]`, or `[2]` caused giant overlapping numbers on date/battery/telemetry widgets.
  - **Never touch `0xAE00`** (JieLi OTA/DFU service) — risk of bricking firmware.
  - **Firmware check:** `flasher.ts:921` refuses to flash unless `0x2A28 == "MOY-8H92-2.0.2"`. **Android port should enforce this check** (`ble.ts` currently does NOT check `0x2A28`!).
  - **MTU check:** `ble.ts` does **not** check MTU (Chromium negotiates it internally); Android **must** call `requestMtu(247)` and abort if negotiated MTU `< 247`.
  - **Hard rule:** Keep `simulateWatch()` mandatory before any BLE write, keep `BLOCKED` SHA-256 list, never auto-retry, never send `0x74 [0,0,0,0]` if CRC mismatches.

---

## 8. Editor (`App.svelte` & `builder.ts`)

### Face Types (`VERIFIED`, [builder.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/builder.ts#L557-L660))
| Mode | `ver` | Widgets Emitted | Status |
|---|---|---|---|
| `digital` | `0x0002` | `0x02` (4-digit clock, groups 0 & 1) | **VERIFIED on watch** (`08/28`, approved) |
| `weekday` | `0x0004` | `0x04` (7 weekday sprites, `SUN..SAT`) + `0x02` | **VERIFIED on watch** (`08:44 Tuesday` after `1325f84`) |
| `telemetry` | `0x0009` | `0x04` + `0x02` + `0x07` (steps) + `0x09` (cal) + group 2. Icons baked into BG (`builder.ts:201`). Battery (`0x12`) forced off (`b0891ec`). | **VERIFIED on watch** (slot 7 `b0891ec`, `132,216 B`, CRC `0x7A47`, `d5db2d27...`) |
| `analog` | `0x000A` | `elem_off=0x00`; `0x0A` hands (`baton` / `blade` / `needle`) + `0x00` center pin. Dial baked into BG (`builder.ts:199`). | **VERIFIED on watch** (all 3 hand styles passed slot 7 `b0891ec`) |
| `animated` | `0x001A` | Prefix `00 02 00 00`; `0x04` + `0x1A` (up to 12 uploaded frames, else 4-frame orbit) + `0x02` | **Frame 0 verified on watch**; renamed **Tap Cycle** (`6c4814c`). On official `tpl7_id1412.bin` on this P86, `VERIFIED` tap-to-cycle (not auto-animate). Other `0x1A` faces unverified. |

#### Slot 7 Wrist-Test Runs (2026-12-29, commit `b0891ec`, `MOY-8H92-2.0.2`, no `0x0012`, no battery, never `0xAE00`)
| Mode | `ver` | Size | CRC-16 | SHA-256 | Result |
|---|---|---|---|---|---|
| `telemetry` | `0x0009` | `132,216 B` | `0x7A47` | `d5db2d27a7a135749cf01b9fdd5a01014b93a75b90112e39ff2f173c6aab5005` | **PASS** (slot 7 active, visual verified) |
| `analog` (`baton`) | `0x000A` | `40,364 B` | `0xDF35` | `bf6e5390e27d7a3d618b6a0745f7de16eacc8c5eeb09939cb4a89e9c4f0d9a66` | **PASS** (slot 7 active, visual verified) |
| `analog` (`blade`) | `0x000A` | `40,908 B` | `0x7FB8` | `7b30a84bf5c621ba1155a4e0194147a74ccf2ac19a5737532af6261a3db0d0d1` | **PASS** (slot 7 active, visual verified) |
| `analog` (`needle`) | `0x000A` | `41,892 B` | `0x102B` | `1fa1e12e6a7419b2cc48a64286f3467760c996eb973fb1c076b180a26a7df271` | **PASS** (slot 7 active, visual verified) |

### Project Data Model (`StudioConfig`, [builder.ts](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/lib/builder.ts#L13-L63)) & Defaults (`App.svelte:265-309`)
- **Persistence:** **None** (in-memory Svelte `$state` only; refreshing loses everything).
- **Fields & defaults:**
  - Common: `mode='digital'`, `bgColor='#080808'`, `bgImage=null`, `bgZoom=1` (1–3), `bgOffsetX=0`, `bgOffsetY=0`, `bgExposure=100` (30–170), `bgContrast=0` (-100–100), `bgSaturation=100` (0–200), `bgBlur=0` (0–12), `bgVignette=0` (0–100).
  - Typography: `fontFamily='"Unbounded", sans-serif'`, `fontWeight=700`, `fontSize=136` (72–160), `hourColor='#f4f4f5'`, `minColor='#f59e0b'`, `digitW=136` (64–160), `digitH=144` (80–180), `timeX=0` (-120–120), `hourY=92` (16–240), `minY=226` (140–340), `digitGap=14` (0–40).
  - Weekday: `weekdayColor='#a1a1aa'`, `weekdaySize=24`, `weekdayY=24` (8–400), `weekdayFull=true`.
  - Telemetry: `statColor='#4ade80'`, `statSize=24`, `statIconSize=20`, `statIconGap=6`, `stepsX=110`, `stepsY=376` (20–410), `calX=258`, `calY=376` (20–410).
  - Analog: `dialStyle='typography'` (`typography`/`ticks`/`minimal`/`none`), `dialColor='#27272a'`, `hourHandColor='#f4f4f5'`, `minHandColor='#f4f4f5'`, `secHandColor='#f59e0b'`, `centerDotColor='#f59e0b'`, `showSecHand=true`.
  - Animated: `animFrames=[]`, `animAccent='#f59e0b'`, `animX=0` (-152–152), `animY=24` (8–260), `animSize=120` (64–214).

### Controls — Finished / Missing (`VERIFIED` from [App.svelte](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/web/src/App.svelte))
- **Finished:** 5 mode selector, 3 tabs (`Style`/`Layout`/`Image`), 6 presets (`Two-Tone Minimal`, `Pure Mono`, `Warm Editorial`, `Typography Analog`, `Sport Telemetry`, `Pulse Orbit`), hex + color pickers, 50 Google Fonts (lazy-loaded) + `.ttf/.otf/.woff2` upload, preview time buttons (`12:34`, `10:09`, `08:56`, `23:59`, `Live`), pan/zoom drag + wheel on BG, BG exposure/contrast/saturation/blur/vignette, `Center` / `Reset layout`, `Compile and verify`, `Flash to P86`, `Verify existing .bin`, `Download .bin`, `Get flasher (Python 3.10+)`.
- **Missing / Not Exposed in UI:**
  - No project save/load (no `localStorage`, no JSON export).
  - No `weekdaySize`, `statSize`, `statIconSize`, `statIconGap`, `stepsX`, or `calX` sliders (hardcoded in `StudioConfig` / presets).
  - No analog hand length/thickness/pivot controls.
  - No cancel button during BLE flash; no firmware version check in `ble.ts`.
  - No undo/redo.
  - `mobile` gate in `index.html` blocks phones entirely.

---

## 9. Reference Fixtures for Kotlin Port Testing

| File | Size | Version | Purpose |
|---|---:|---|---|
| [faces/store_face_0.bin](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/faces/store_face_0.bin) | 114 KB | `0x0023` | Official captured face; SHA-256 `7e14f03d0e92e227bc21fc2fb15bdb20d319f90a51f36f0f88b2c8030a7f802b`, legacy `v23LegacyU32` |
| [faces/store_face_1.bin](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/faces/store_face_1.bin) | 328 KB | `0x0023` | Official captured face (10 groups, 133 sprites) |
| [faces/twotone_face_4.bin](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/faces/twotone_face_4.bin) | 118 KB | `0x0002` | Official 2-group digital face |
| [faces/minimal_face_fixed.bin](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/faces/minimal_face_fixed.bin) | 103 KB | `0x0023` | Custom face proven on wrist (note: re-encodes to `105,337 B` in both TS & PY) |
| [faces/minimal_face_bg_test.bin](file:///mnt/c/Users/Administrator/Workspaces/colmi-p86-re/faces/minimal_face_bg_test.bin) | 224 KB | `0x0023` | Custom BG-swapped face in `ALLOWED` (`92bfd65353db8ed4...`) |
| `archive/p86_store_samples/typography_p86_11777.bin` | 58 KB | `0x000A` | Official pure-analog (`elem_off=0x00`) |
| `archive/p86_store_samples/new_id11772.bin` | 218 KB | `0x0023` | Tests 21-bit RLE row offsets (`> 64 KB` sprite) |
| `archive/cdn_samples/tpl7_id1412.bin` | 225 KB | `0x001A` | Animated face with `00 02 00 00` prefix |
| `archive/twotone_big.bin` | 164,684 B | `0x0002` | **Negative test** (must REJECT: `background and g0[0] share offset 0xec`) |
| `archive/tpl141_samples/*.bin` | 69–738 KB | mixed | 40+ diverse official `tpls=141` faces (largest: `t6_id23870.bin`, `738 KB`) |
| Synthetic `0x0002` (Section 4) | `15,120 B` | `0x0002` | Exact new-face parity fixture (`d427e7b13f8c23ce...`, CRC `0xcdf2`) |

**Missing fixtures:**
- No committed Kotlin/JSON golden fixtures for `buildFace()` outputs of `digital`, `weekday`, `telemetry`, `analog`, or `animated`.
- No synthetic negative-test corpus (truncated RLE, bad row offset, dirty EOF pad, off-screen widget, `ver != max(seenTypes)`) — `p86.test.ts` only tests `twotone_big.bin`.
- No saved BLE ATT capture of a live upload of a **custom `0x0002`/`0x0004`/`0x0009`/`0x000A`/`0x001A`** face from `builder.ts`.

---

## 10. Open Questions & Risks

1. **`0x001A` prefix (`00 02 00 00`) & `unk` byte semantics (`UNKNOWN`):** `VERIFIED` for official `tpl7_id1412.bin` on this P86 (`MOY-8H92-2.0.2`) that it does not auto-animate and tapping cycles the 4 images. Do not generalize to other `0x1A` faces until tested.
2. **`0x04` weekday order (`VERIFIED`):** Watch expects **`SUN..SAT`** (`0=SUN..6=SAT`), fixed in `1325f84`. Kotlin port MUST match `SUN..SAT`.
3. **`AFTER` activation payload (`0xB4 0x11 63 82 00 00`, `0xFA`) (`UNKNOWN`):** Hardcoded from `store_face_0.bin` capture; untested whether other firmware revisions or watch face IDs require different bytes.
4. **Firmware lock & Android BLE quirks:** `flasher.ts` checks `0x2A28 == "MOY-8H92-2.0.2"`; `ble.ts` does not. On Android, `BluetoothGatt` needs explicit `TRANSPORT_LE`, `requestMtu(247)`, CCCD write confirmation for `FEE3`, and sequential write-without-response pacing (Android BLE stacks can silently drop WNR packets if flooded faster than `18 ms` or without `onCharacteristicWrite` gating).
5. **Android `Bitmap` premultiplied alpha:** Must handle premultiplied RGB carefully when converting `ARGB_8888` → `ARGB8565`, or anti-aliased digits/hands will get dark fringing.
6. **11-bit RLE row limit:** Compressed rows must stay `<= 2047 B` (`rlen = packed >> 5`). Enforce in the Kotlin encoder and verifier.
7. **`ver == 0x0023` inter-sprite gap leniency:** `verifier.ts:171` skips `gap >= 4` check on `0x0023` — tighten if porting solely for newly compiled faces.
