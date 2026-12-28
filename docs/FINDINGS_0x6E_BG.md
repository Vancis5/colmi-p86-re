# Colmi P86 (`MOY-8H92-2.0.2`) Custom Background Upload (`0x38` + `0x6E`)

Captured via Colmi Fit (`com.crrepa.band.colmi_fit` v2.9.19-3) internal `moy_logs` (`BleLog` / `DaFit Log`) on 2026-12-29:
- **Solid Red:** `moy_logs/2026-12-29/log_06-21-32.txt` + `log_06-23-23.txt` (lines `8880..16885`, CRC `0x3C8F` / `15503`)
- **Solid Blue:** `moy_logs/2026-12-29/log_06-23-23.txt` (lines `20390..28370`, CRC `0xE8B7` / `59575`)
- **Capability query (`0x39`):** `moy_logs/2026-12-29/log_00-53-19.txt` (lines `1345..1385`)

---

## 1. GATT Service & Characteristics (Confirmed by logs + GATT scan)

All traffic uses service **`0xFEEA`** (`0000feea-0000-1000-8000-00805f9b34fb`):

| Characteristic | UUID | WriteType / Props | Role |
|---|---|---|---|
| `0xFEE2` | `0000fee2-0000-1000-8000-00805f9b34fb` | `WriteType: 1` (Write No Response) | Control commands (`FE EA 20 <len> <cmd> ...`) |
| `0xFEE3` | `0000fee3-0000-1000-8000-00805f9b34fb` | Notify | Watch replies, block requests (`0x6E`), final CRC |
| `0xFEE6` | `0000fee6-0000-1000-8000-00805f9b34fb` | `WriteType: 1` (Write No Response) | Raw unframed image data chunks |

---

## 2. Exact Transfer Sequence (Confirmed by logs)

### Optional Pre-Check (`0x39`, seen on connect in `log_00-53-19.txt`)
- **TX `0xFEE2`:** `fe ea 20 05 39`
- **RX `0xFEE3` (51 B):**
  ```text
  fe ea 20 33 39
    00 01 04 ff ff                # timePosition=0, timeTopContent=1, timeBottomContent=4, textColor=0xFFFF
    00*32                         # backgroundPictureMd5 (32 nibble-bytes)
    01 70                         # width      = 368 (u16 BE)
    00 c8                         # thumWidth  = 200 (u16 BE)
    01 c0                         # height     = 448 (u16 BE)
    00 f3                         # thumHeight = 243 (u16 BE)
    ff                            # compressionType = 0xFF (CompressionType.ORIGINAL = raw uncompressed)
  ```

### Step-by-Step Upload (`0x38` + `0x6E`)

1. **Send Photo-Face Layout (`0x38`, 42 B) — TX `0xFEE2`:**
   - Red:  `fe ea 20 2a 38 00 01 00 ff ff 0d 0a 0b 0e 05 08 02 09 0e 0f 01 04 04 09 0c 08 03 07 09 0b 05 02 0d 09 09 06 0e 00 08 00 0d 0e`
   - Blue: `fe ea 20 2a 38 00 01 00 ff ff 01 00 09 0c 07 0f 0b 09 0a 0b 00 0f 03 0b 02 09 07 0b 0b 08 05 0e 0c 02 0b 01 07 0c 0a 0e 06 0c`
   - Framing: `fe ea 20` + `0x2a` (42 B total) + `0x38` (cmd 56) +
     - `[5]` `timePosition` (`0x00` = top)
     - `[6]` `timeTopContent` (`0x01` = date)
     - `[7]` `timeBottomContent` (`0x00` = none)
     - `[8..9]` `textColor` RGB565 BE (`0xFFFF` = white)
     - `[10..41]` 32 bytes = ASCII hex MD5 unpacked to 1 byte per hex nibble (`0x00..0x0F`).

2. **Start Image Transfer (`0x6E`, 9 B) — TX `0xFEE2`:**
   - `fe ea 20 09 6e 00 06 83 b0` (`0x000683B0` = **426,928 bytes**, u32 BE).

3. **Watch Reports Block Size (`0xBA`, 8 B) — RX `0xFEE3`:**
   - `fe ea 20 08 ba 01 00 28` → app logs `onPackageLength: 10240` (`0x0028` = `40`; `40 × 256 = 10,240 B`).

4. **42 Block Requests & Raw Data Streaming (`0x6E` / `0xFEE6`):**
   - For `block = 0..41` (`0x0000..0x0029`, contiguous):
     - **RX `0xFEE3`:** `fe ea 20 07 6e <block_u16_BE>`
     - **TX `0xFEE6`:** Slice `payload[block*10240 : (block+1)*10240]`, split into **244-byte** ATT writes (`WriteType: 1`, ~18–20 ms pacing):
       - Blocks `0..40` (41 blocks × 10,240 B): `41 × 244 B + 1 × 236 B` = `42` writes/block (`1,722` writes).
       - Block `41` (7,088 B remainder): `29 × 244 B + 1 × 12 B` = `30` writes.
       - **Total `0xFEE6` writes:** **`1,752`** (`1710 × 244 B + 41 × 236 B + 1 × 12 B = 426,928 B`).

5. **Checksum Verification (`0x6E`, 9 B) — RX `0xFEE3`:**
   - Red:  `fe ea 20 09 6e ff ff 3c 8f` (`15503`)
   - Blue: `fe ea 20 09 6e ff ff e8 b7` (`59575`)
   - Algorithm (**Confirmed**): **CRC-16/CCITT with non-standard `init = 0xFEEA`**, `poly = 0x1021`, no reflection, `xorout = 0x0000`, computed over all `426,928` bytes of the `0xFEE6` stream.

6. **Commit (`0x6E`, 9 B) — TX `0xFEE2`:**
   - `fe ea 20 09 6e 00 00 00 00` (app logs `onTransCompleted`; sends `ff ff ff ff` on CRC mismatch per `ma8.java`).

---

## 3. Red vs. Blue Diff & Image Format (Confirmed by logs)

Byte-for-byte diff of the two `426,928`-byte `0xFEE6` captures:
- **Protocol headers/footers inside `0xFEE6`:** **None (`0` bytes).** Byte `0` is pixel `(0, 0)` of the main image.
- **Compression:** **None** (`CompressionType.ORIGINAL = 0xFF`).
- **Pixel format:** Raw **big-endian RGB565** (2 bytes/pixel). Solid blue = `0x001F` (`00 1f`) across every non-corner pixel; solid red = `0xF041`/`0xE020`/`0xE840` (JPEG-compressed source red image).
- **Exact layout (`329,728 + 97,200 = 426,928 B`, 0 bytes unaccounted for):**

| Region | Offset | Size | Dimensions | Masked Corner Pixels (`0x0000`) | Differing Pixels (Red vs Blue) |
|---|---|---|---|---|---|
| Main background | `0x00000` (`0`) | `329,728 B` | `368 × 448` | `4,366` (top 61 + bottom 61 rows, identical in both) | `160,498` (100% of non-corner pixels) |
| Preview thumbnail | `0x50800` (`329,728`) | `97,200 B` | `200 × 243` | `1,246` (top 31 + bottom 31 rows, identical in both) | `47,354` (100% of non-corner pixels) |

- **Zero nonzero identical pixels** between Red and Blue — every single identical byte (`11,224` B = `5,612` pixels) is `0x0000` inside the rounded-corner masks (`WatchFaceSizeProvider`: `radius=73` main, `thumbRadius=39` thumbnail).

---

## 4. Confirmed vs. Guess / Inferred

| Item | Status | Evidence |
|---|---|---|
| Service `0xFEEA`, chars `0xFEE2` (WNR), `0xFEE3` (Notify), `0xFEE6` (WNR) | **Confirmed** | `BleLog` UUIDs + `WriteType: 1` |
| Exact command order: `0x38` → `0x6E <size>` → `0xBA` → 42×(`0x6E <blk>` + `0xFEE6`) → `0x6E FFFF <crc>` → `0x6E 00000000` | **Confirmed** | Both Red & Blue captures |
| Exact sizes (`426,928 B`), block size (`10,240 B`), ATT write size (`244 B`, tail `236`/`12 B`) | **Confirmed** | Both captures (1,752 chunks each) |
| CRC-16 (`poly=0x1021`, `init=0xFEEA`) | **Confirmed** | Matches `0x3C8F` (Red) & `0xE8B7` (Blue) |
| Image dimensions (`368×448` + `200×243`), raw BE RGB565, no header, no compression | **Confirmed** | `0x39` reply + Red/Blue diff |
| Rounded-corner mask (`0x0000`) is identical across uploads | **Confirmed** | `0` mask mismatches between Red & Blue |
| Exact source of `backgroundPictureMd5` sent in `0x38` | **Inferred** | MD5 of the cropped/staged bitmap file in app internal storage (not the raw `426,928 B` buffer); watch likely stores it as a cache tag only |
| Exact `0x38` field enum values beyond `timePosition=0, timeTopContent=1, timeBottomContent=0/4` | **Inferred** | Standard CRREPA `CRPWatchFaceLayoutInfo` enums (0=none, 1=date, 2=sleep, 3=HR, 4=steps) |
| Whether skipping `0x38` still works when only changing the background | **Inferred / Untested** | Both app captures send `0x38` immediately before `0x6E`; safest to always send `0x38` |
| Exact Skia corner rasterization rule for the 1–2 px corner asymmetry | **Inferred** | Android `Canvas.drawRoundRect` / `Bitmap` scaling; dry-run uses the exact captured corner mask table |

---

## 5. Can `0x6E` Be Combined With Your Own Face Layout?

**No — `0x6E` ONLY updates Colmi's built-in photo face (Slot 1).**

Confirmed from `moy_logs/2026-12-29/log_00-53-19.txt` (`WatchFaceAdapter setNewData`) and `log_06-21-32.txt` / `log_06-23-23.txt`:
- The watch exposes 7 slots:
  - **Slot 1 (`index=1`, `watchFaceId=0`, `WATCH_FACE_DEFAULT`, `customize=true`)**: Colmi's built-in photo face. Controlled exclusively by `0x38` (fixed time position top/bottom, top/bottom preset stat, RGB565 text color) + `0x6E` (raw `368×448` + `200×243` background).
  - **Slots 2–6 (`index=2..6`, `customize=false`)**: Fixed built-in faces.
  - **Slot 7 (`index=7`, `WATCH_FACE_STORE`, `customize=false`)**: Store / custom-compiled faces uploaded via **`0x74`** (ARGB8565 PackBits RLE widget stream).
- After both `0x6E` transfers completed, the watch remained on **`fe ea 20 06 29 01`** (Slot 1).
- **To combine a custom background with your own custom face layout**, bake the background image into the `01 00` background layer of a `0x74` binary (verified with `tools/verify_face.py`) and upload to Slot 7 via `0x74`.
