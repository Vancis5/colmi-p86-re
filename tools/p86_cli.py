#!/usr/bin/env python3
"""One-command CLI for Colmi P86 (0x74) watch face patching & live upload.

Usage (Windows):
  python p86_cli.py upload <face.bin> [--live]
  python p86_cli.py fix-minimal <in.bin> <out.bin> [--twotone] [--upload]
"""
import argparse
import hashlib
import struct
import subprocess
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
UPLOADER = BASE / "p86_store_v4.py"


def allow_hash(bin_path: Path) -> str:
    h = hashlib.sha256(bin_path.read_bytes()).hexdigest()
    src = UPLOADER.read_text()
    if h not in src:
        marker = "}\nDELAY"
        entry = f'    "{h}",  # {bin_path.name}\n'
        UPLOADER.write_text(src.replace(marker, entry + marker, 1))
    return h


def patch_minimal(src: Path, dst: Path, twotone: bool = False) -> None:
    b = bytearray(src.read_bytes())
    g0_0 = struct.unpack_from("<IHH", b, 0x13)
    if twotone:
        for i in range(10):
            d1 = 0x13 + 0x53 * 1 + 8 * i
            d2 = 0x13 + 0x53 * 2 + 8 * i
            struct.pack_into("<IHH", b, d2, *struct.unpack_from("<IHH", b, d1))
            struct.pack_into("<IHH", b, d1, *g0_0)
        b[0x2C8:0x2CA] = bytes([2, 2])
    else:
        for i in range(10):
            d1 = 0x13 + 0x53 * 1 + 8 * i
            struct.pack_into("<IHH", b, d1, *g0_0)
        b[0x2C8:0x2CA] = bytes([3, 3])
    dst.write_bytes(b)
    print(f"Wrote {dst} ({len(b)} B) sha256={hashlib.sha256(b).hexdigest()}")


def upload(bin_path: Path, live: bool) -> int:
    # Hard gatekeeper: run standalone simulate_watch and require matching SHA-256 token
    proc = subprocess.run(
        [sys.executable, str(BASE / "verify_face.py"), str(bin_path)],
        cwd=str(BASE),
        capture_output=True,
        text=True,
    )
    print(proc.stdout, end="")
    if proc.stderr:
        print(proc.stderr, end="")
    if proc.returncode != 0:
        print("ABORTED: verify_face.py rejected this file. Nothing sent to watch.")
        return proc.returncode
    actual_sha = hashlib.sha256(bin_path.read_bytes()).hexdigest()
    if f"TOKEN sha256={actual_sha}" not in proc.stdout:
        print("ABORTED: verification token mismatch (file changed after simulation).")
        return 1
    cmd = [sys.executable, str(UPLOADER), str(bin_path)]
    if live:
        cmd.append("--live")
    return subprocess.call(cmd, cwd=str(BASE))


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_up = sub.add_parser("upload")
    p_up.add_argument("face", type=Path)
    p_up.add_argument("--live", action="store_true")

    p_fix = sub.add_parser("fix-minimal")
    p_fix.add_argument("src", type=Path)
    p_fix.add_argument("dst", type=Path)
    p_fix.add_argument("--twotone", action="store_true")
    p_fix.add_argument("--upload", action="store_true")

    args = ap.parse_args()
    if args.cmd == "upload":
        sys.exit(upload(args.face.resolve(), args.live))
    else:
        patch_minimal(args.src.resolve(), args.dst.resolve(), args.twotone)
        if args.upload:
            sys.exit(upload(args.dst.resolve(), True))


if __name__ == "__main__":
    main()
