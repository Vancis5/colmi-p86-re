# colmi-p86-re

reverse-engineering notes, safety verifier, python tooling, and a browser watch face studio for the colmi p86 (`368×448`, moyoung v2 / `MOY-8H92-2.0.2`)

![colmi studio](web/public/og-image.png)

## why this exists

the stock faces on the p86 felt cluttered, and i didn't want to trust random phone apps just to tweak a font or two colors. so i reverse-engineered the `0x74` store-face protocol from colmi fit and hci snoop captures, built a strict read-back verifier so i stop bootlooping slot 7, and wrapped the whole thing in a browser studio that flashes straight over web bluetooth

## what it does

- **colmi studio (`web/`)** — live `368×448` preview with stacked two-tone presets, custom google fonts, `.ttf`/`.otf` uploads, background images, and editable hex swatches
- **strict verifier** — standalone `simulate_watch()` decoder (in both python and typescript) that validates headers, packbits rle, crc-16, and renders a mock `12:34` frame before bluetooth ever initializes
- **web bluetooth flashing** — compile, verify, download `.bin`, or flash straight to slot `0x07` from the browser over `0x74`
- **python cli (`tools/`)** — offline verification, preview rendering, dry-run uploads, and live ble flashing via bleak on windows
- **protocol docs (`docs/`)** — full byte maps, `0x74` att capture sequences, gatt dump, and the slot 7 postmortem

> **slot 7 warning:** flashing a malformed face to slot `0x07` can freeze or bootloop the watch (learned the hard way with `twotone_big.bin`). both the python uploader and the web studio lock flashing behind `simulate_watch()`. recovery: hold the power button to reboot, then install an official face from colmi fit

## stack

- web studio: svelte 5, typescript, tailwind v4, [vite](https://vitejs.dev/), web bluetooth
- fonts: familjen grotesk & jetbrains mono
- hosting: cloudflare pages (`web/wrangler.jsonc`)
- cli & re tooling: python 3 stdlib (+ [bleak](https://github.com/hbldh/bleak) for live windows winrt ble)

### web studio local dev

```sh
cd web
npm install
npm run dev
```

runs on `http://127.0.0.1:5175` with polling watch enabled for wsl2

```sh
npm test    # sha-256 round-trip & verifier checks
npm run build
```

### python cli (windows)

```powershell
pip install bleak

# verify offline (no bluetooth)
python tools/verify_face.py faces/minimal_face_fixed.bin --sim-png preview_1234.png

# dry-run upload
python tools/p86_cli.py upload faces/minimal_face_fixed.bin

# live upload to slot 7 (disconnect from phone first)
python tools/p86_cli.py upload faces/store_face_0.bin --live
```

### directory layout

```text
colmi-p86-re/
├── web/        # colmi studio (svelte 5 + vite + web bluetooth)
├── tools/      # verifier, preview renderer, 0x74/0x6e python scripts
├── faces/      # official & custom verified .bin faces + previews
└── docs/       # REPORT.md, FINDINGS_0x74.md, gatt scan
```

protocol details (`0xFEEA` framing, `0xFEE2`/`0xFEE3`/`0xFEE6`, crc-16/ccitt `init=0xFEEA`, `ver=0x0023` & `ver=0x0002`, and post-transfer activation) live in [docs/REPORT.md](docs/REPORT.md) and [docs/FINDINGS_0x74.md](docs/FINDINGS_0x74.md)

## license

code: MIT. see [LICENSE](LICENSE)

unofficial personal reverse-engineering project for hardware i own. not affiliated with colmi, moyoung, crrepa, or jieli. flashing custom binaries to wearable hardware is at your own risk
