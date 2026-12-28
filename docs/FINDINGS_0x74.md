# Findings: Why `0x74` Store Watch Face Upload Transfers But Never Appears

**Scope:** Analysis only. No Bluetooth connections, no writes, no `--live` runs, no `0xAE00`/OTA/DFU access, no edits to existing scripts.

---

## 1. Full P86 ATT Sequence Around `store_face_0` (`BT_HCI_2026_1228_055539.cfa.curf`)

Connection handle `0x200` only (no other devices).

### Right before upload (`0x0045` = `FEE2` TX, `0x0047` = `FEE3` RX)
```text
05:56:36.529 TX op=0x52 h=0x0045 len=6  fe-ea-20-06-ba-01
05:56:36.944 RX op=0x1b h=0x0047 len=8  fe-ea-20-08-ba-01-00-28
05:56:36.949 TX op=0x52 h=0x0045 len=9  fe-ea-20-09-74-00-01-c4-80
05:56:37.015 RX op=0x1b h=0x0047 len=8  fe-ea-20-08-ba-01-00-28
05:56:37.016 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-00
```

### During upload (12 chunk requests + CRC + OK reply)
```text
05:56:38.065 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-01
05:56:38.974 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-02
05:56:39.849 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-03
05:56:40.724 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-04
05:56:41.669 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-05
05:56:42.579 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-06
05:56:43.629 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-07
05:56:44.504 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-08
05:56:45.379 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-09
05:56:46.289 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-0a
05:56:47.234 RX op=0x1b h=0x0047 len=7  fe-ea-20-07-74-00-0b
05:56:47.584 RX op=0x1b h=0x0047 len=9  fe-ea-20-09-74-ff-ff-1e-b5
05:56:47.595 TX op=0x52 h=0x0045 len=9  fe-ea-20-09-74-00-00-00-00
```

### Immediately after OK reply (THE MISSING COMMANDS)
```text
05:56:48.606 TX op=0x52 h=0x0045 len=10 fe-ea-20-0a-b4-11-63-82-00-00
05:56:48.792 TX op=0x52 h=0x0045 len=6  fe-ea-20-06-19-07
05:56:48.961 TX op=0x52 h=0x0045 len=5  fe-ea-20-05-fa
05:56:49.129 TX op=0x52 h=0x0045 len=5  fe-ea-20-05-29
05:56:49.755 RX op=0x1b h=0x0047 len=6  fe-ea-20-06-29-07
```

### Raw `FEE6` (`0x004e`) summary for `store_face_0`
- **Packets:** `476`
- **Total bytes:** `115,840` (`0x1C480`)
- **Unique packet sizes:** `[28, 236, 244]`
- **Duration:** `10.391 s` (`05:56:37.016` → `05:56:47.584`)
- **SHA-256 of reassembled bytes:** `7e14f03d0e92e227bc21fc2fb15bdb20d319f90a51f36f0f88b2c8030a7f802b` (exact match to `store_face_0.bin`)

---

## 2. Why the Face Never Appears (Confirmed vs. Guesses)

### Confirmed from wire capture
After sending the `0x74` OK reply (`fe-ea-20-09-74-00-00-00-00`), **COLMI Fit sends 4 additional commands** before the watch displays the new face:
1. `fe-ea-20-06-ba-01` **before** `0x74` start (watch replies `fe-ea-20-08-ba-01-00-28`).
2. `fe-ea-20-0a-b4-11-63-82-00-00` (**1.01 s after** `0x74` OK) — sets/registers metadata for the uploaded watch face (contains `63-82-00-00`).
3. `fe-ea-20-06-19-07` — **switch/activate watch face slot `0x07`** (standard MoYoung V2 `CMD_SET_WATCH_FACE` `0x19`).
4. `fe-ea-20-05-fa` — post-switch trigger/query.
5. `fe-ea-20-05-29` — **query active watch face**; watch confirms **`fe-ea-20-06-29-07`** (slot `0x07` is now active).

Without sending `0xB4 0x11 ...` and `0x19 0x07` after the `0x74` OK reply, the watch receives the file into flash but **never switches to or registers the newly uploaded slot**.

### Guesses / unverified
- Exact meaning of `ba-01` → `ba-01-00-28` (likely watch face slot/buffer query).
- Exact meaning of `63-82-00-00` in `b4-11-63-82-00-00` (likely the store watch face ID `0x00008263` = `33379` LE).
- Exact meaning of `0xFA`.

---

## 3. `jadx` Source Reference (Confirmed)

- `colmi-re/jadx/sources/com/android/mltcode/paycertificationapi/pb8.java:39` — `pb8.getCmd()` returns **`116` (`0x74`)**.
- `colmi-re/jadx/sources/com/android/mltcode/paycertificationapi/pb8.java:97-107` — `pb8.start(File)` computes packet length (`m78.b.a.c()` or default `256`), calls `startTrans()` and `startTimer()` inherited from `ma8`.
- `colmi-re/jadx/sources/com/android/mltcode/paycertificationapi/ma8.java:149-159` — `ma8.sendMessage()` routes `cmd == 116` (`0x74`) to `wc8.e().d(bArr)` (`FEE6`).
- `colmi-re/jadx/sources/com/android/mltcode/paycertificationapi/ma8.java:186-197` — `ma8.startTrans()` sends `i98.a(getCmd(), fileSize_4B_BE)` on `FEE2` and listens for chunk requests (`r58Var.b()`) and CRC completion (`r58Var.d()`).
- `colmi-re/jadx/sources/com/android/mltcode/paycertificationapi/pb8.java:109-114` — `pb8.a(boolean)` invokes `CRPWatchFaceTransListener.onInstallStateChange(z)` after transfer completion.

---

## 4. `p86_store.py` & Failed Live Run Log

- **`p86_store.py`:** **Not present** anywhere in `~/projects/ADB/colmi-re/` (existing scripts are `p86_face.py`, `p86_live.py`, `unpack_store_face.py`, and `repack_store_face.py`). Cannot inspect its source or `--payload` flag.
- **Saved terminal log of failed live run:** **None exists** in `colmi-re/`.

---

*No live test is proposed here until `p86_store.py` is located/provided and the post-transfer sequence (`0xB4 0x11 ...`, `0x19 0x07`, `0xFA`, `0x29`) is reviewed.*
