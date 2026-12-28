# COLMI Fit (`com.crrepa.band.colmi_fit`) Reverse Engineering Report

**Target device:** Colmi P86 (368×448 display, user-supplied)  
**App version:** `v2.9.19-3` (`versionCode: 21839`, `compileSdkVersion: 36`)  
**APKs pulled (read-only via `adb pull`):**
- `colmi-re/apk/base.apk` (104 MB, `classes.dex`–`classes8.dex`)
- `colmi-re/apk/split_config.armeabi_v7a.apk` (18 MB)
- `colmi-re/apk/split_config.en.apk` (157 KB)
- `colmi-re/apk/split_config.mdpi.apk` (12 MB)

**Decompilation tools (portable, `~/.local/share/re-tools/`):**
- `jadx` 1.5.1 (`--no-res`, reached 61% / ~15,546 of 25,402 classes before `OutOfMemoryError`, but all core watch SDK packages decompiled)
- `apktool` 2.10.0 (`-s`, decoded manifest, resources, assets, and raw `classes*.dex`)

---

## 1. App Stack (Confirmed)

- **Native Java/Kotlin Android app** (8 DEX files: `classes.dex`–`classes8.dex`).
- **No Flutter** and **no React Native** artifacts present in `base.apk`.
- Rebranded **Da Fit** (CRREPA / MoYoung): `colmi-re/apktool/assets/DaFitPrivacy.html` is bundled directly in assets.

---

## 2. Watch SDKs & Native Libraries (Confirmed)

Decompiled SDK packages in `colmi-re/jadx/sources/com/`:
| Package | Vendor / Role |
|---|---|
| `com.crrepa.{band,ble,d1,i0,s}` | **CRREPA / MoYoung** core BLE client, connection queue, OTA, and file transfer (`trans/{bk,hisilicon,tp,ui}`, `ota/{goodix,hisilicon,hs,realtek,sifli}`, `nrf/dfu`, `lzo/MiniLzoHelper`) |
| `com.moyoung.{ads,classes,dafit,instructions,lib}` | **MoYoung / Da Fit** app layer and watch instructions |
| `com.jieli.{bmp_convert,jl_audio_decode}` | **JieLi (JL)** bitmap converter & audio decode |
| `com.sifli.{ezipmy,serialtransport,watchfacelibrary}` | **SiFli** eZIP compression (MoYoung fork), serial transport, watch face library |
| `com.realsil.sdk` / `com.realtek.sdk` | **Realtek / Realsil** BLE & OTA SDK |

Key native `.so` libraries in `split_config.armeabi_v7a.apk` (`lib/armeabi-v7a/`):
- `libjl_bmp_convert.so`, `libjl_opus.so`, `libjl_speex.so` — JieLi
- `libezipmy.so` — SiFli/MoYoung eZIP watch face compression (`sifliEzipUtil` v2.4.1)
- `libminilzo.so` — MiniLZO compression (`com.crrepa.ble.lzo.MiniLzoHelper`)
- `libRtkAesJni.so`, `libRtkMediaCodec.so` — Realtek
- `libcbuf.so`, `libmralgorithm.so`, `libnativelib.so` — vendor helper libs

---

## 3. BLE Protocol & P86 Hardware (Confirmed via nRF Connect + Code)

### Live P86 GATT Scan (`p86-gatt-scan.md`)
- **Device:** `P86` (`<P86_MAC>`, `NOT BONDED`)
- **`0x2A25` Serial Number:** `<SERIAL>`
- **`0x2A26` Firmware Revision:** `JLQFNLQZ1.9` (**JL = JieLi**)
- **`0x2A28` Software Revision:** `MOY-8H92-2.0.2` (**MOY = MoYoung V2**)
- **`0x2A29` Manufacturer:** `MOYOUNG-V2`
- **Primary Services:**
  - `0xFEEA`: `FEE1` (N, R), `FEE2` (WNR), `FEE3` (N — sent `FE-EA-20-05-64`), `FEE4` (R), `FEE5` (WNR), `FEE6` (WNR)
  - `0xAE00`: `AE01` (WNR), `AE02` (N) — JieLi RCSP / OTA
  - `0xFEE7`: `FEC9` (R), `FEA1` (N, R) — legacy
  - `0x190E`: `0004` (WNR), `0003` (N)

### Packet Framing (`i98.java`, Confirmed)
Every MoYoung V2 command packet sent/received on `0xFEEA` uses:
```text
[0xFE, 0xEA, flags, totalLen, cmd, payload...]
```
- Byte `0`: `0xFE` (`-2`)
- Byte `1`: `0xEA` (`c48.G`)
- Byte `2`: `0x10` if MTU==20, `0x20` if MTU>20 & `totalLen <= 255`, else `0x20 + (totalLen >> 8)`
- Byte `3`: `totalLen` = `payload.length + 5`
- Byte `4`: `cmd` (opcode)

**Decode of `FE-EA-20-05-64` (from `0xFEE3`):**
- `FE EA` — MoYoung V2 magic header
- `20` — MTU > 20, `totalLen <= 255`
- `05` — total length 5 bytes (0-byte payload)
- `64` — opcode `0x64` (`100` decimal). Exact handler was **not** in the 61% decompiled `jadx` subset (`com.android.mltcode.paycertificationapi.gc8:953` is ByteDance, unrelated).

### Custom Watch Face Upload Pipeline (`cb8.java`, `CRPUiTransInitiator.java`, `ma8.java`, `wc8.java`, Confirmed)
- **Command opcode:** `CRPUiTransInitiator.getCmd()` = `108` (`0x6C`)
- **Channels (`ma8.java` → `wc8.java`):**
  - Control commands: `wc8.e().c(bArr)` (mode `8`)
  - File data chunks (`cmd == 108` / `0x6C`, `116` / `0x74`, `96` / `0x60`): `wc8.e().d(bArr)`
  - (`cmd == 99` / `0x63` uses `wc8.e().e(bArr)`)
- **Image conversion (`cb8.java`):**
  - Calls `BmpConvert.bitmapConvert(p, raw_<i>.jpg, dest_<i>.bin, new ConvertParam().setFormat(1), listener)`
  - Default `cb8.p()` returns **`3`** = `BmpConvert.TYPE_701N_RGB_NO_PACK` (**JieLi 701N / BR28 raw RGB, no pack**).
- **Binary wrapper header (`cb8.b()`):**
  - Byte `0`: `CRPWatchFaceLayoutInfo.CompressionType.JIELI.value()`
  - Bytes `1..3`: `0xFF, 0xFF, 0xFF`
  - Bytes `4..7`: `ByteUtils.long2fourBytes(dest_0.length())`
  - Bytes `8..`: concatenated `dest_0.bin`, `dest_1.bin`, …
- **Transfer sequence (`ma8.java`):**
  1. `startTrans()`: sends `i98.a(0x6C, fileSize_4bytes_BE)` via `wc8.e().c(...)`.
  2. Watch may report packet length via `CRPJieliDfuPackageLengthCallback`.
  3. Watch requests chunk index `r58Var.b()`; app responds with `sendFile(index)` → `rd8.a(transBytes, pktLen)` on `wc8.e().d(...)`.
  4. Watch signals completion (`r58Var.d()`) with `receiveCRC` (`r58Var.a()`).
  5. App verifies `receiveCRC == calcFileCrc` and sends `i98.a(0x6C, [0,0,0,0])` (OK) or `[0xFF,0xFF,0xFF,0xFF]` (fail).

### Confirmed UUIDs extracted from `classes*.dex`
- **Standard SIG services/chars:**
  - `0000180a-...` (Device Information Service), `00002a23-...` (System ID), `00002a29-...` (Manufacturer Name), `00002a50-...` (PnP ID)
  - `0000180f-...` (Battery Service), `00002a19-...` (Battery Level)
  - `00002902-...` (CCCD)
- **Vendor / MoYoung / CRREPA / OTA UUIDs:**
  - `feea` / `fee9` / `fee0` substrings confirmed present in `classes4.dex` (and `fee9`/`fee0` in `classes8.dex`) — standard CRREPA/MoYoung GATT service family.
  - `6e40ff02-b5a3-f393-e0a9-e50e24dcca9e` / `6e40ff03-b5a3-f393-e0a9-e50e24dcca9e` — Nordic UART variant (`classes4.dex`).
  - `0000ff01`–`0000ff04`, `0000fff1`–`0000fff6` — vendor GATT chars.
  - `0000ffd0`–`0000ffd8` & `00006287`–`00006587-3c17-d293-8e48-14fe2e4da212` & `0000d0ff-3c17-d293-8e48-14fe2e4da212` — Realtek OTA/DFU.
  - `00000000-0000-0000-6473-5f696c666973` (`ds_ilfis` = `sifli_sd` reversed) — SiFli serial transport.
  - `a6ed0402-d344-460a-8075-b9e8ec90d71b` / `a6ed0403-d344-460a-8075-b9e8ec90d71b` — Goodix OTA.
  - `fe010000-1234-5678-abcd-00805f9b34fb` — vendor service.

---

## 4. Watch Face Pipeline (Confirmed)

### Cloud Watch Face Store Endpoints (`classes*.dex`)
- `https://api-cdn.moyoung.com/faces/v3/list`
- `https://api-cdn.moyoung.com/faces/v3/tag-list`
- `https://api-cdn.moyoung.com/faces/v3/face-detail`
- `https://api-cdn.moyoung.com/faces/new/face-list`
- `https://api-cdn.moyoung.com/faces/new/tag-face-list`
- `https://api-cdn.moyoung.com/faces/new/face-detail`
- `https://api-cdn.moyoung.com/faces/pointer/list`
- `https://api-cdn.moyoung.com/faces/sifli/` / `tag-list` / `https://api-cdn.moyoung.com/sifli/faces/`

### Image Conversion & Packaging
1. **JieLi path** (`colmi-re/jadx/sources/com/jieli/bmp_convert/BmpConvert.java`):
   - Loads `libjl_bmp_convert.so`.
   - Supports conversion types: `TYPE_695N_RBG` (0), `TYPE_701N_RGB` (1), `TYPE_701N_ARGB` (2), `TYPE_701N_RGB_NO_PACK` (3), `TYPE_701N_ARGB_NO_PACK` (4), `TYPE_707N_RGB` (5), `TYPE_707N_ARGB` (6), `TYPE_707N_RGB_NO_PACK` (7), `TYPE_707N_ARGB_NO_PACK` (8), `TYPE_701N_JPEG` (9).
   - Converts PNG/JPEG background bitmaps via native `bitmapConvertAndCompressBlock(...)`.
2. **SiFli path** (`colmi-re/jadx/sources/com/sifli/ezipmy/sifliEzipUtil.java`):
   - Loads `libezipmy.so` (v2.4.1).
   - Converts PNGs (or MP4→GIF frames) to SiFli eZIP via `png2EzipNDK`, `png2EzipWithTypeNDK`, `png2EzipSequenceWithTypeNDK`.
3. **MiniLZO path** (`colmi-re/jadx/sources/com/crrepa/ble/lzo/MiniLzoHelper.java`):
   - Loads `libminilzo.so`.
   - Exposes `native int compress(String inPath, String outPath)`.
4. **Resolution (`368x448`):** Not hardcoded in `com.crrepa.ble` — likely fetched dynamically from the watch's device info / screen config response or the watch face store API.

---

## 5. Live `btsnoop_hci.log` Capture — Solid Red Custom Watch Face (Confirmed)

Extracted from `colmi-re/btsnoop/bugreport.zip` → `FS/data/misc/bluetooth/logs/BT_HCI_2026_1228_044721.cfa.curf` (606 KB).

### Confirmed Characteristics (ATT Handle Mapping)
| Handle | Characteristic | Direction | Packets | Role |
|---|---|---|---|---|
| `0x0045` | `0xFEE2` (Write No Resp) | TX | 196 | **Commands** (`FE EA ...`) |
| `0x0047` | `0xFEE3` (Notify) | RX | 128 | **Command replies & chunk ACKs** (`FE EA ...`) |
| `0x004e` | `0xFEE6` (Write No Resp) | TX | 1,752 | **Raw file data** (244-byte chunks, **426,928 bytes** total) |

### Actual Upload Sequence vs. Predicted
| Step | Predicted (`CRPUiTransInitiator`) | Actual on P86 wire (`btsnoop_hci.log`) |
|---|---|---|
| Start | `fe-ea-20-09-6c-<size_4B_BE>` (`0x6C` = 108) | `fe-ea-20-09-6e-00-06-83-b0` (**`0x6E` = 110**, size `0x000683B0` = **426,928 bytes**) |
| Chunk req | Watch sends index `r58Var.b()` | Watch notifies `0x0047`: `fe-ea-20-07-6e-00-00`, `00-01`, `00-02`, `00-03`, `00-04`, … |
| File data | Raw chunks via `wc8.e().d(...)` | Raw 244-byte writes on **`0x004e`** (starts with `00-00-...`, RGB565 red pattern `f0-40` / `f0-41`) |
| Check | Watch sends CRC; app replies `0x6C [0,0,0,0]` | Same framing on `0x0045`/`0x0047` using `0x6E` |

### Extracted 426,928-Byte Payload (`colmi-re/btsnoop/red_face_payload.bin`)
- **Header check vs. `ca8.b()`:** **NO 8-byte `ca8.b()` header** (`[5, 0xFF, 0xFF, 0xFF, len0_4B]`) is present on the `0x6E` wire stream. Byte `0` is directly pixel `(0,0)` of the rounded-corner main image (`0x0000` corner mask).
- **Exact byte breakdown (`329,728 + 97,200 = 426,928` bytes, 0 bytes unaccounted for):**
  | Offset | Size | Dimensions | Format | Decoded PNG |
  |---|---|---|---|---|
  | `0x00000` (`0`) | `329,728` B | **`368 × 448`** | Raw **big-endian RGB565** (rounded corners masked to `0x0000`: row 0 `62..305`, row 224 `0..367`, row 447 `63..304`) | `colmi-re/btsnoop/img0_368x448_be.png` |
  | `0x50800` (`329,728`) | `97,200` B | **`200 × 243`** | Raw **big-endian RGB565** preview thumbnail (rounded corners masked to `0x0000`: row 0 `31..168`, row 121 `0..199`, row 242 `31..168`) | `colmi-re/btsnoop/img1_200x243_be.png` |

### `ca8.java` Check (Confirmed)
- `ca8 extends cb8` **does** override `p()` and `b()`:
  - `ca8.p()` returns `7` (`TYPE_707N_RGB_NO_PACK`) for `CompressionType.JIELI_707`, else `3` (`TYPE_701N_RGB_NO_PACK`).
  - `ca8.b()` writes header byte `0` = `5`, bytes `1..3` = `[0x02, 0x00, 0x00]` for `JIELI_707` or `[0xFF, 0xFF, 0xFF]` otherwise, bytes `4..7` = `dest_0.length()`.

## 6. Official Store Watch Faces (`0x74` Format, Confirmed from `btsnoop_store2.log`)

Extracted from `colmi-re/btsnoop/bugreport_store2.zip` → `FS/data/misc/bluetooth/logs/BT_HCI_2026_1228_055539.cfa.curf` (621 KB).

- **Upload opcode:** **`0x74`** (`116`) on `0xFEE2` (`0x0045`), data on `0xFEE6` (`0x004e`) — contrast with custom photo faces which use **`0x6E`**.
- **Captured files:**
  - `colmi-re/btsnoop/store_face_0.bin` — `115,840` B (`0x1C480`)
  - `colmi-re/btsnoop/store_face_1.bin` — `335,868` B (`0x51FFC`)
- **16-byte header (`<HHIHHHH`):**
  | Offset | Field | `store_face_0.bin` | `store_face_1.bin` |
  |---|---|---|---|
  | `0x00` | `version` (u16 LE) | `0x0023` | `0x0023` |
  | `0x02` | `reserved` (u16 LE) | `0xFFFF` | `0xFFFF` |
  | `0x04` | `preview_offset` (u32 LE) | `0x1777C` (`96,124`) | `0x47F94` (`294,804`) |
  | `0x08` | `preview_w` (u16 LE) | `200` | `200` |
  | `0x0A` | `preview_h` (u16 LE) | `243` | `243` |
  | `0x0C` | `elem_table_offset` (u16 LE) | `0x0010` (`16`) | `0x0010` (`16`) |
  | `0x0E` | `elem_table_len` (u16 LE) | `350` B | `848` B |
- **Element table (starts at `0x10`):** contains 8-byte asset descriptors `(u32 offset_LE, u16 width_LE, u16 height_LE)` (e.g. `13×20` digit sprites in face 0, `14×28` digit sprites in face 1).
- **Row-indexed compression:** Each image (including the `200×243` preview at `preview_offset`) starts with `height × 4` bytes of row descriptors `(u16 rel_offset, u16 len_shifted)`.
  - First `rel_offset` is exactly `height × 4` (`243 × 4 = 972 = 0x03CC`).
  - `len_shifted == row_byte_len << 5` (e.g. face 0 row 0: `next_delta = 50`, `50 << 5 = 1600`; face 1 row 0: `next_delta = 115`, `115 << 5 = 3680`).
- **Unpacker:** `colmi-re/unpack_store_face.py` (parses header, row table, and dumps `preview_raw.bin`).

## 7. Incident Postmortem — `twotone_big.bin` Bootloop (CRITICAL)

> [!CAUTION]
> **DO NOT flash `twotone_big.bin` or any unverified `ver=0x0002` template.**
> Flashing `twotone_big.bin` to slot 7 caused the Colmi P86 to freeze, render corrupted white lines, and repeatedly bootloop trying to re-render the active face.

### What Happened
- `twotone_big.bin` (`164,684` B, SHA-256 `a7c7565094d44fe8effa37dc6a1f83354acdbe0ae24069b84ea8612c9bc92918`) was uploaded to slot `0x07` via `0x74`.
- The transfer and CRC check passed, so the watch switched to slot 7 immediately and crashed inside the watch face renderer on every boot.

### Exact Root Cause
1. **Unmapped template version:** `twotone_face_4.bin` uses `ver=0x0002` (a valid official format whose footer ends in `70-01-c0-01-01-02`), which has a different layout block than `store_face_0.bin`'s `ver=0x0023`. The bug was treating it with `0x0023` assumptions instead of parsing its layout block dynamically.
2. **Corrupted asset header slice:** The builder blindly sliced `head = tpl[:0xEC]`, cutting directly into the start of the first sprite's row-offset table (leaving garbage bytes at `0xE8..0xEB` and misaligning every descriptor offset that followed).
3. **No structural assertion:** Unlike `build_face.py` (which enforces `assert 0 <= off - pos < 4` across every single asset in `store_face_0.bin`), the quick `twotone_big.bin` builder did zero byte-range validation before flashing.

### Recovery (Confirmed Working)
- Holding the watch's power button forced a reboot.
- Immediately installing an official watch face from **COLMI Fit** overwrote slot `0x07` and restored normal operation.

### Mandatory Safety Rules Before Any Future Live Upload
1. **Never** flash a generated `.bin` unless a verifier script reads the **entire** generated file back from scratch (header → element table → every asset row-offset table + RLE stream → preview) with **zero errors** first.
2. **Never** blind-slice a template at a guessed offset — map every byte range from `0x00` to EOF before modifying it.
3. **Enforce strict assertions** on every builder: `0 <= off - pos < 4` for every asset gap, and `len(row) == w` + `used == rlen` on every row of every sprite and the preview.
4. **Never** flash automatically — always require an explicit dry-run verification pass and user confirmation.

## 8. Confirmed vs. Unverified Summary

| Item | Status |
|---|---|
| Package `com.crrepa.band.colmi_fit` v2.9.19-3 is native Java/Kotlin, rebranded Da Fit | **Confirmed** |
| Watch SDKs: CRREPA/MoYoung, JieLi, SiFli, Realtek/Realsil | **Confirmed** |
| Watch face API endpoints on `api-cdn.moyoung.com` | **Confirmed** |
| Bitmap/face converters: `BmpConvert`, `sifliEzipUtil`, `MiniLzoHelper` | **Confirmed** |
| P86 SoC & firmware: JieLi (`JLQFNLQZ1.9`), MoYoung V2 (`MOY-8H92-2.0.2`, `MOYOUNG-V2`) | **Confirmed** |
| P86 BLE transport: `0xFEE2` (cmd TX), `0xFEE3` (notify RX), `0xFEE6` (raw data TX, 244 B packets) | **Confirmed** |
| Custom photo watch face upload (`0x6E`): `368×448` + `200×243` raw BE RGB565 (`426,928` B) | **Confirmed** |
| Official store watch face upload (`0x74`): ARGB8565 PackBits RLE, `0x0023` & `0x0002` templates, slot `0x07` | **Confirmed** |
| Checksum: CRC-16/CCITT (`poly=0x1021`, `init=0xFEEA`) | **Confirmed** |
| Post-transfer activation: `0xB4 0x11 ...`, `0x19 0x07`, `0xFA`, `0x29` -> `0x29 0x07` | **Confirmed** |
| Exact `0x0002` layout block fields (`0xC8..0xEC` in `twotone_face_4.bin`) | **Unverified** |
| Exact meaning of `0xFA` and `0xBA 0x01` reply (`00 28`) | **Unverified** |

---

## 9. Next Step

Build a clean browser/CLI watch face generator backed by `verify_face.py`'s standalone read-back checks (dynamic header/footer parsing + full RLE decode-back + SHA-256 verification) before sending any bytes over BLE/Web Bluetooth.
