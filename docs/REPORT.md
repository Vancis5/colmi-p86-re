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
Checked against the bytes of `twotone_big.bin` and `twotone_face_4.bin`.
1. `twotone_face_4.bin` (`0x0002`) has a `368x448` background at `0xEC`. Its descriptor is the last one in the element table (`0xBE`).
2. The builder kept `head = tpl[:0xEC]`, dropping the background, and wrote the first hour digit (`103x144`) at `0xEC`.
3. The background descriptor was left unchanged, so it still declared a `368x448` image at `0xEC`.
4. The verifier at the time never decoded the `0x0002` background, so nothing caught it.

The file proves the bad pointer. How the firmware turned it into white lines and a reboot loop is inferred.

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

---

## 8. P86 Store API, Device Limits & Unified Widget-Stream Format (Confirmed 2026-12-29)

### Watch Self-Reported Capabilities (`moy_logs`, redacted)
```text
CRPJieliSupportWatchFaceInfo{watchFaceMaxSize=1572864, supportTypeList=[141]}
CRPJieliWatchFaceInfo{apiVersion=53, feature=3}
```
- **Template ID (`tpls`):** `141` (exact P86 `368×448` / `200×243` preview lineup).
- **Slot 7 max size:** `1,572,864 B` (`1.5 MB`), now enforced in `tools/verify_face.py` (`MAX_SLOT7_BYTES = 1_572_864`).
- **Empirical proven-safe envelope (54/54 official P86 faces passing):** max size `567,764 B` (`Neon Sprint`), max digit groups `10` (`store_face_1.bin`), max unique sprites `133` (`store_face_1.bin`).
- **OTA check:** `GET https://api.moyoung.com/v2/upgrade/{factory,beta}?app_version=1.0.2&version=MOY-8H92-2.0.2&mac=<MAC>` both return `{"code":300012,"message":"Currently the latest version"}` (no public OTA image exposed).

### Public MoYoung Watch Face Store API (`w35` Retrofit interface)
No authentication required for non-premium `/faces/new/` assets:
- **Exact P86 catalog (8 tags, 200+ faces):**
  `GET https://api-cdn.moyoung.com/faces/new/tag-face-list?tpls=141&fv=MOY-8H92-2.0.2&per_page=30&p=1&lang=en`
- **Direct `.bin` + preview lookup:**
  `GET https://api-cdn.moyoung.com/faces/new/{id}` → `{file, preview}` (`type=new`, raw `0x74` JieLi binary)
- **Detail + sibling list:**
  `GET https://api-cdn.moyoung.com/faces/new/face-detail?id={id}&fv=MOY-8H92-2.0.2&lang=en`
- Note: `/faces/v3/face-detail` serves `type=v3` binaries starting with `0x81 0x0e..0x10` (different container, not raw `0x74`). All 60 newest `tpls=141` faces probed on `/faces/new/` use `ver=0x0023`.

### 21-Bit RLE Row Offset Encoding (Confirmed on `new_id11772.bin` / Forest bird)
When a compressed sprite or background exceeds `65,536 B` (`0x10000`), the low 5 bits of the row-table `packed` `u16` hold the high 5 bits of `rel`:
```python
rel_lo, packed = struct.unpack_from("<HH", b, off + y * 4)
rel  = rel_lo | ((packed & 0x1F) << 16)  # 21-bit relative offset (up to 2 MB)
rlen = packed >> 5                       # 11-bit compressed row length
```

### Unified Widget-Stream Format (`ver` = max widget type in file)
Header `16 B` (`<HHIHHHH`): `ver, reserved=0xFFFF, prev_off, prev_w=200, prev_h=243, elem_off, elem_len`.
- **Digit font groups:** `01 01 <gid>` + `10 × <IHH (off, w, h)>` (`83 B` each), ended by `00 00`. Optional `00 02 00 00` prefix observed before groups on `ver=0x001A`.
- **Pure analog (`0` digit groups):** `elem_off=0x00`, `elem_len=0x10`; stream starts directly at `0x10` (`01 00` bg for `0x000A`, or `01 23 <u32> 01 00 01 00` container header + `01 00` bg for `0x0023`).
- **`ver=0x0023` container:** wraps the stream with `01 23 <u32> 01 00 01 00` before `01 00` bg, and ends with `04 00 80 00 01 00 00 00` (a `1×1` transparent RLE dummy sprite). Confirmed across all 35+ `tpls=141` faces: **`u32 = prev_off - bg_off`** (total sprite-data block byte length; legacy `store_face_0.bin` uses `bg_off - 8`).
- **Counter alignment enum (`flag` byte on `0x06`, `0x07`, `0x08`, `0x09`, `0x15`, `0x1C`):** `0` = left-aligned, `1` = right-aligned, `2` = center-aligned.

| Marker | Payload | Meaning |
|---|---|---|
| `01 00` | `12 B` | Background at `(0,0)` or static overlay layer (`x, y, off, w, h`) |
| `01 01` | `81 B` | Digit font group (`gid` + `10 × (off, w, h)`) |
| `01 02` | `32 B` | 4-digit clock (`[g_h1, g_h2, g_m1, g_m2]` + `4×(x,y)` + `12` zero bytes) |
| `01 04` | `61 B` | 7-day weekday sprites (`flag, x, y` + `7×(off, w, h)`); **order `SUN..SAT` (`0=SUN, 1=MON, 2=TUE, ..., 6=SAT`)**, hardware-verified 2026-12-29 |
| `01 06` / `01 07` | `24 B` | HR / Steps counter (`gid, align, x, y` + `18` zero bytes) |
| `01 08` | `40 B` | Distance counter + dot sprite (`gid, align, x, y` + `24` zeros + `(off, w, h)` + `2` zeros) |
| `01 09` | `15 B` | Calories counter (`gid, align, x, y` + `9` zero bytes) |
| `01 0A` | `17 B` | Analog clock hand (`hand_id 0/1/2, x, y, off, w, h, piv_x, piv_y`; `0xFFFF,0xFFFF` = default center, `(184,224)` = P86 center) |
| `01 0D` / `01 0F` / `01 18` | `10 B` | 2-digit Month / Day / Seconds (`g1, g2, x1, y1, x2, y2`) |
| `01 0E` | `196 B` | 12-month name sprites (`x, y` + `12×(off, w, h)` + `12` alt/zero slots) |
| `01 11` | `25 B` | AM/PM 2-state sprites (`flag, x1, y1, x2, y2` + `2×(off, w, h)`) |
| `01 12` | `6+N*8 B` | Battery icon states (`unk, count, x, y` + `N×(off, w, h)`) |
| `01 15` | `6 B` | Battery % counter (`gid, align, x, y`) |
| `01 1A` | `6+N*8 B` | Multi-frame widget (`unk, count, x, y` + `N×(off, w, h)`); `VERIFIED` on `tpl7_id1412.bin` on this P86 (`MOY-8H92-2.0.2`): does not auto-animate, tapping cycles the 4 images (not yet generalized to other `0x1A` faces) |
| `01 1B` | `5+N*8 B` | Weather icon states (`count, x, y` + `N×(off, w, h)`) |
| `01 1C` | `30 B` | Temp counter + 3 fixed symbols `-`, `°C`, `°F` (`gid, align, x, y` + `3×(off, w, h)`) |
| `01 1E` | `10 B` | Interactive/region rect (`x, y, w, h, flag`) |
| `01 1F` | `20 B` | 2-state distance unit toggle (`km` / `mi`, `x, y` + `2×(off, w, h)`; verified on `t2_id33379.bin`: `44×43` at `(204, 377)`) |
| `01 23` | `8 B` | Separator/unit sprite (`off, w, h`) |

### Gatekeeper Verification Status (`tools/verify_face.py`)
- **54/54 official P86 faces PASS (0 rejected)** across all 8 mapped P86 versions (`0x0002`, `0x0004`, `0x0007`, `0x0009`, `0x000A`, `0x000D`, `0x001A`, `0x0023`), including all 35 diverse `tpls=141` faces across all 8 store tags, `store_face_0/1`, `minimal_face_fixed`, `twotone_face_4`, `typography_p86_11777`, `new_id11772` (21-bit RLE > 64 KB), and `tpl7_id1412` (`0x001A` animation).
- **REJECTED:** `archive/twotone_big.bin` (`background and g0[0] share offset 0xec`).

### Hardware Wrist-Test Findings (2026-12-29, `MOY-8H92-2.0.2`, MTU `517`)
- **All 5 `builder.ts` modes flashed cleanly to slot 7** (`0x0002` digital, `0x0004` weekday, `0x0009` telemetry, `0x000A` analog, `0x001A` animated) with exact CRC matches and `RX 0x29 0x07` confirmation.
- **`0x04` weekday order:** Verified as **`SUN..SAT`** (`0=SUN, 1=MON, 2=TUE, ..., 6=SAT`) on both `store_face_0.bin` and live P86 hardware. Fixed in `web/src/lib/builder.ts` (`1325f84`) and re-verified on watch (`08:44 Tuesday`).
- **`0x1A` widget behavior (`VERIFIED` for `tpl7_id1412.bin` on this P86, `MOY-8H92-2.0.2`):** Does not auto-animate; tapping cycles through the 4 images (`ver=0x001a`, `prefix=00-02-00-00`, `unk=0`, `count=4`). Do **not** generalize to all `0x1A` faces yet. Renamed to **Tap Cycle** in `web/` (`6c4814c`).
- **`0x12` battery header rule:** **0/89** local unique `.bin` samples use `ver=0x0012`; **24/24** faces containing widget `0x12` use `ver=0x0023`. `0x0012` removed from verifier allowlists and battery forced off in `b0891ec` until `0x0023` container emit is implemented and verified.

#### Slot 7 Verification Runs (2026-12-29, commit `b0891ec`, no `0x0012`, no battery, never `0xAE00`)
| Mode | `ver` | Size | CRC-16 | SHA-256 | Result |
|---|---|---|---|---|---|
| `telemetry` | `0x0009` | `132,216 B` | `0x7A47` | `d5db2d27a7a135749cf01b9fdd5a01014b93a75b90112e39ff2f173c6aab5005` | **PASS** (slot 7 active, visual verified) |
| `analog` (`baton`) | `0x000A` | `40,364 B` | `0xDF35` | `bf6e5390e27d7a3d618b6a0745f7de16eacc8c5eeb09939cb4a89e9c4f0d9a66` | **PASS** (slot 7 active, visual verified) |
| `analog` (`blade`) | `0x000A` | `40,908 B` | `0x7FB8` | `7b30a84bf5c621ba1155a4e0194147a74ccf2ac19a5737532af6261a3db0d0d1` | **PASS** (slot 7 active, visual verified) |
| `analog` (`needle`) | `0x000A` | `41,892 B` | `0x102B` | `1fa1e12e6a7419b2cc48a64286f3467760c996eb973fb1c076b180a26a7df271` | **PASS** (slot 7 active, visual verified) |

### Remaining Unknowns
- Exact semantics of the `00-02-00-00` 4-byte prefix and `unk` byte on `ver=0x001A` tap-to-cycle widgets.
