# Colmi P86 Watch Face Reverse Engineering

Reverse-engineering notes, standalone verification gatekeeper, and Python tooling for the **Colmi P86** smartwatch (`368×448` display, **MoYoung V2** / `MOY-8H92-2.0.2`, **JieLi** `JLQFNLQZ1.9`).

All BLE protocol details, binary formats, checksums, and activation sequences were derived from read-only inspection of COLMI Fit (`com.crrepa.band.colmi_fit` v2.9.19-3, rebranded Da Fit) and Android HCI snoop captures.

> [!CAUTION]
> **Slot 7 Bootloop Warning**  
> Flashing a malformed watch face to slot `0x07` can freeze the watch, show corrupted white lines, and repeatedly bootloop trying to re-render the active face.  
> Earlier testing hit this with `twotone_big.bin` — not because `ver=0x0002` is invalid (official `twotone_face_4.bin` uses `ver=0x0002`), but because the builder blind-sliced `tpl[:0xEC]` with zero read-back verification.  
> **Recovery:** hold the power button to force a reboot, then install an official face from COLMI Fit to overwrite slot `0x07`.  
> **Rule:** `tools/p86_store.py` and `tools/p86_cli.py` are hard-locked to run `tools/verify_face.py`'s standalone `simulate_watch()` decoder before BLE initializes. See [`docs/REPORT.md`](docs/REPORT.md) Section 7 for the full postmortem.

---

## Directory Layout

```text
colmi-p86-re/
├── tools/
│   ├── p86_cli.py            # One-command CLI (verify + upload + patch minimal)
│   ├── verify_face.py        # Strict standalone read-back gatekeeper & mock 12:34 renderer
│   ├── p86_store.py       # 0x74 BLE uploader (hard-locked to verify_face.simulate_watch)
│   ├── render_preview.py     # Pure-stdlib 368x448 preview renderer (includes telemetry overlays)
│   ├── build_face_fixed.py   # Store face builder (Montserrat-SemiBold, clean groups[3] digits)
│   ├── unpack_store_face.py  # 0x74 header & row-table unpacker
│   ├── repack_store_face.py  # Round-trip SHA-256 verifier for 0x74 store faces
│   ├── p86_face.py           # Dry-run 0x6E photo face packer & packet verifier
│   └── p86_live.py           # Solid-color 0x6E uploader (dry-run by default)
├── faces/
│   ├── store_face_0.bin          # Official 0x0023 store face (115,840 B)
│   ├── store_face_1.bin          # Official 0x0023 store face (335,868 B)
│   ├── twotone_face_4.bin        # Official 0x0002 two-tone 2-group face (120,492 B)
│   ├── minimal_face_fixed.bin    # Verified custom minimal face (105,052 B, groups[3])
│   └── previews/                 # Decoded PNG previews for each face
├── docs/
│   ├── REPORT.md             # Full RE report, byte maps, postmortem & safety rules
│   ├── FINDINGS_0x74.md      # Full 0x74 ATT capture sequence & activation analysis
│   └── p86-gatt-scan.md      # Redacted nRF Connect GATT service dump
├── archive/                  # Ignored in git: broken/superseded files, raw captures, fonts
├── .gitignore
├── LICENSE
└── README.md
```

---

## Protocol Cheat Sheet (`0xFEEA`)

All MoYoung V2 commands use `[0xFE, 0xEA, flags, totalLen, cmd, payload...]`:
- `flags`: `0x10` if MTU==20, `0x20` if MTU>20 and `totalLen <= 255`
- `totalLen`: `len(payload) + 5`

| Characteristic | Direction | Role |
|---|---|---|
| `0xFEE2` | TX (Write No Resp) | Commands (`FE EA ...`) |
| `0xFEE3` | RX (Notify) | Replies, chunk requests, CRC |
| `0xFEE6` | TX (Write No Resp) | Raw file data (`244`-byte packets, ~`18 ms` pacing) |

Never touch `0xAE00` or any OTA/DFU service.

| Feature | Opcode | Format | Notes |
|---|---|---|---|
| **Custom photo face** | `0x6E` | Raw BE RGB565 (`368×448` + `200×243`, `426,928` B) | No `ca8.b()` 8-byte header on the wire |
| **Store watch face** | `0x74` | `ver=0x0023` or `ver=0x0002`, ARGB8565 PackBits RLE | Targets downloadable slot `0x07` |

**Transfer & activation (`0x74`):**
1. Pre-query: `TX FEE2 fe-ea-20-06-ba-01` -> `RX FEE3 fe-ea-20-08-ba-01-00-28`
2. Start: `TX FEE2 fe-ea-20-09-74-<size_4B_BE>`
3. Watch requests `10,240`-byte chunks via `RX FEE3 fe-ea-20-07-74-<idx_2B_BE>`; send raw `244`-byte packets on `FEE6`
4. Checksum: `RX FEE3 fe-ea-20-09-74-ff-ff-<crc16_2B_BE>` using **CRC-16/CCITT (`poly=0x1021`, `init=0xFEEA`)**
5. OK reply (only if CRC matches): `TX FEE2 fe-ea-20-09-74-00-00-00-00`
6. Post-transfer activation (sent ~1 s after OK reply):
   - `TX FEE2 fe-ea-20-0a-b4-11-63-82-00-00` - `0xB4 0x11`: register uploaded face metadata (`63-82-00-00` likely store face ID `0x00008263`, unverified). Skipping it means the watch never registers the slot.
   - `TX FEE2 fe-ea-20-06-19-07` - `0x19`: switch active face to slot `0x07`
   - `TX FEE2 fe-ea-20-05-fa` - `0xFA`: post-switch trigger/query; exact meaning unverified, mirrored from the official app
   - `TX FEE2 fe-ea-20-05-29` -> `RX FEE3 fe-ea-20-06-29-07` - `0x29`: query current face; reply `07` confirms slot `0x07` is active

**Supported `0x74` format versions:**
- `0x0023`: 16-byte header, `N×83+18` element table ending in `01 23`, background + telemetry + time digits (`store_face_0.bin`, `store_face_1.bin`, `minimal_face_fixed.bin`)
- `0x0002`: 16-byte header, `N×83+18` element table ending in `70 01 c0 01 01 02` (`368×448` + tag), 2 big digit groups (`twotone_face_4.bin`)

---

## Native Windows Setup & Usage

Native Windows Python is used directly because **WinRT BLE (`bleak`)** talks straight to the host Bluetooth adapter without WSL2 USB passthrough or BlueZ setup.

```powershell
# Install bleak for live BLE uploads (verification & previews are pure stdlib)
pip install bleak

# 1. Verify any face offline (never touches Bluetooth)
python tools/verify_face.py faces/store_face_0.bin faces/minimal_face_fixed.bin faces/twotone_face_4.bin

# 2. Verify + render a mock 12:34 preview PNG
python tools/verify_face.py faces/minimal_face_fixed.bin --sim-png preview_1234.png

# 3. Full 368x448 preview including telemetry/date overlays (0x0023 store_face_0 layout)
python tools/render_preview.py faces/minimal_face_fixed.bin out.preview.png

# 4. Dry-run upload simulation (no Bluetooth)
python tools/p86_cli.py upload faces/minimal_face_fixed.bin

# 5. Live upload to slot 7 (file must pass verify_face.py AND be in ALLOWED in p86_store.py)
python tools/p86_cli.py upload faces/store_face_0.bin --live
```

Before running `--live`, disconnect the watch from your phone (close COLMI Fit / nRF Connect) and wake the watch screen so Windows WinRT can discover it.

---

## Disclaimer

This is an unofficial, personal reverse-engineering and interoperability project for hardware owned by the author. It is **not** affiliated with, endorsed by, or supported by Colmi, MoYoung, CRREPA, or JieLi. Provided "as is" with no warranty — flashing custom binaries to wearable hardware carries risk.
