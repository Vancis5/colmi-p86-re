#!/usr/bin/env python3
"""Safety-gated single-mode wrist-test flasher for Colmi P86 (0x74, slot 7).

Reuses tools/verify_face.py and tools/p86_store.py directly without modifying them.
Writes only to FEE2 and FEE6, listens only on FEE3, never touches 0xAE00.
No auto-retry. Never commits if CRC mismatches.

Usage:
  python wrist-tests/flash_one.py <mode> [--live]
"""
from __future__ import annotations

import argparse
import asyncio
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT_DIR = HERE / "out"
LOG_FILE = HERE / "results.jsonl"

sys.path.insert(0, str(ROOT / "tools"))
import verify_face  # noqa: E402
import p86_store    # noqa: E402

EXPECTED_SW_REV = "MOY-8H92-2.0.2"
SW_REV_UUID = "00002a28-0000-1000-8000-00805f9b34fb"
MIN_MTU = p86_store.PACKET + 3  # 247


def log_result(entry: dict) -> None:
    entry = {"timestamp": datetime.now(timezone.utc).isoformat(), **entry}
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")


def check_preconditions(mode: str) -> tuple[bytes, dict, dict]:
    bin_path = OUT_DIR / f"{mode}.bin"
    meta_path = OUT_DIR / f"{mode}.json"
    if not bin_path.exists() or not meta_path.exists():
        raise SystemExit(f"ABORT: missing {bin_path} or {meta_path}. Run build_face.mjs {mode} first.")

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("builder") != "web/src/lib/builder.ts#buildFace":
        raise SystemExit(f"ABORT: {mode}.json was not built by real buildFace().")
    ua = meta.get("userAgent", "")
    if "Chrome/" not in ua and "Edg/" not in ua:
        raise SystemExit(f"ABORT: unexpected browser UA in manifest: {ua!r}")

    data = bin_path.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    if sha != meta.get("sha256"):
        raise SystemExit(f"ABORT: SHA-256 mismatch between {bin_path.name} and {meta_path.name}.")
    if sha in p86_store.BLOCKED:
        raise SystemExit(f"ABORT: {sha} is on p86_store.BLOCKED!")

    # Re-run standalone Python verifier (never trust TS alone)
    info = verify_face.simulate_watch(data)
    if info["sha256"] != sha:
        raise SystemExit("ABORT: SHA-256 mismatch after verify_face.simulate_watch.")

    # Verify browser TS simulateWatch report matches Python verify_face report
    ts_rep = meta.get("report", {})
    for k_ts, k_py in [("ver", "ver"), ("size", "size"), ("groups", "groups"), ("uniqueSprites", "unique_sprites"), ("crc16", "crc16"), ("chunks", "chunks")]:
        if ts_rep.get(k_ts) != info.get(k_py):
            raise SystemExit(f"ABORT: TS vs Python verifier mismatch on {k_ts}: ts={ts_rep.get(k_ts)!r} py={info.get(k_py)!r}")

    return data, meta, info


async def verify_dry_run_sequence(data: bytes) -> dict:
    """Runs p86_store.upload() against an in-memory mock watch and asserts docs/FINDINGS_0x74.md sequence."""
    inbox: asyncio.Queue[bytes] = asyncio.Queue()
    got = bytearray()
    tx_events: list[tuple[str, bytes]] = []
    chunks = (len(data) + p86_store.CHUNK - 1) // p86_store.CHUNK
    expected_crc = p86_store.crc16(data)

    async def fake_write(uuid: str, packet: bytes) -> None:
        if uuid not in (p86_store.FEE2, p86_store.FEE6):
            raise RuntimeError(f"BLOCKED write to disallowed UUID {uuid}")
        tx_events.append((uuid, bytes(packet)))
        if packet == p86_store.QUERY:
            inbox.put_nowait(p86_store.QUERY_REPLY)
        elif packet == p86_store.AFTER[-1]:
            inbox.put_nowait(p86_store.ACTIVE_REPLY)
        elif uuid == p86_store.FEE2 and packet[4] == p86_store.CMD and packet[5:] != bytes(4):
            inbox.put_nowait(p86_store.frame(bytes(2)))
        elif uuid == p86_store.FEE6:
            got.extend(packet)
            if len(got) == len(data):
                inbox.put_nowait(p86_store.frame(b"\xff\xff" + p86_store.crc16(got).to_bytes(2, "big")))
            elif len(got) % p86_store.CHUNK == 0:
                inbox.put_nowait(p86_store.frame((len(got) // p86_store.CHUNK).to_bytes(2, "big")))

    await p86_store.upload(fake_write, inbox, data, delay=0, settle=0)
    if bytes(got) != data:
        raise RuntimeError("Dry run reassembled bytes do not match payload")

    # Assert exact FINDINGS_0x74.md control frame order
    fee2_tx = [pkt for u, pkt in tx_events if u == p86_store.FEE2]
    expected_fee2 = [
        p86_store.QUERY,
        p86_store.frame(len(data).to_bytes(4, "big")),
        p86_store.frame(bytes(4)),
        *p86_store.AFTER,
    ]
    if fee2_tx != expected_fee2:
        raise RuntimeError(f"DRY RUN FEE2 sequence mismatch:\n  got:      {[p.hex('-') for p in fee2_tx]}\n  expected: {[p.hex('-') for p in expected_fee2]}")

    fee6_tx = [pkt for u, pkt in tx_events if u == p86_store.FEE6]
    if any(len(p) > p86_store.PACKET for p in fee6_tx):
        raise RuntimeError("DRY RUN FEE6 packet exceeds 244 B")

    return {
        "total_tx_packets": len(tx_events),
        "fee2_packets": len(fee2_tx),
        "fee6_packets": len(fee6_tx),
        "chunks": chunks,
        "crc16": f"0x{expected_crc:04X}",
    }


async def live_upload_verified(data: bytes) -> dict:
    from bleak import BleakClient, BleakScanner

    print("Scanning for P86 (disconnect COLMI Fit first)...")
    devices = await BleakScanner.discover(timeout=12.0)
    exact = [d for d in devices if (d.name or "").strip().upper() == "P86"]
    matches = exact or [d for d in devices if "P86" in (d.name or "").upper()]
    if not matches:
        raise RuntimeError("No P86 device found in BLE scan. Keep watch awake & close COLMI Fit.")
    target = matches[0]
    print(f"Found {target.name!r} (address redacted)")

    inbox: asyncio.Queue[bytes] = asyncio.Queue()
    async with BleakClient(target, timeout=20.0) as client:
        raw_rev = await client.read_gatt_char(SW_REV_UUID)
        sw_rev = raw_rev.decode("utf-8", errors="replace").strip("\x00 \r\n\t")
        print(f"Firmware 0x2A28: {sw_rev!r}")
        if sw_rev != EXPECTED_SW_REV:
            raise RuntimeError(f"ABORTED: firmware {sw_rev!r} != {EXPECTED_SW_REV!r}. Nothing sent.")

        if hasattr(client._backend, "_acquire_mtu"):
            await client._backend._acquire_mtu()
        mtu = client.mtu_size
        print(f"Negotiated MTU: {mtu}")
        if mtu < MIN_MTU:
            raise RuntimeError(f"ABORTED: MTU {mtu} < {MIN_MTU}. Nothing sent.")

        await client.start_notify(p86_store.FEE3, lambda _, d: inbox.put_nowait(bytes(d)))

        async def write(uuid: str, packet: bytes) -> None:
            if uuid not in (p86_store.FEE2, p86_store.FEE6):
                raise RuntimeError(f"BLOCKED write to disallowed UUID {uuid}")
            await client.write_gatt_char(uuid, packet, response=False)

        await p86_store.upload(write, inbox, data)
        await asyncio.sleep(2)
        return {"sw_rev": sw_rev, "mtu": mtu, "active_confirmed": True}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["digital", "weekday", "telemetry", "analog", "animated"])
    ap.add_argument("--live", action="store_true")
    args = ap.parse_args()

    data, meta, info = check_preconditions(args.mode)
    print(
        f"CHECK 1+2 PASS ({args.mode}): {info['size']} B | ver=0x{info['ver']:04x} | "
        f"{info['groups']} groups, {info['unique_sprites']} sprites | "
        f"CRC-16=0x{info['crc16']:04X} | sha256={info['sha256']}"
    )

    dry = asyncio.run(verify_dry_run_sequence(data))
    print(
        f"CHECK 4 PASS (dry-run matches FINDINGS_0x74.md): "
        f"{dry['fee2_packets']} FEE2 + {dry['fee6_packets']} FEE6 = {dry['total_tx_packets']} pkts, "
        f"{dry['chunks']} chunks, CRC={dry['crc16']}"
    )

    if not args.live:
        log_result({
            "mode": args.mode,
            "action": "dry-run",
            "size": info["size"],
            "ver": f"0x{info['ver']:04x}",
            "sha256": info["sha256"],
            "crc16": f"0x{info['crc16']:04X}",
            "fontLoaded": meta.get("fontLoaded"),
            "dry_run": dry,
            "outcome": "DRY_RUN_PASS",
        })
        print("DRY RUN OK. Nothing sent to watch.")
        return

    try:
        live_info = asyncio.run(live_upload_verified(data))
        log_result({
            "mode": args.mode,
            "action": "live-flash",
            "size": info["size"],
            "ver": f"0x{info['ver']:04x}",
            "sha256": info["sha256"],
            "crc16": f"0x{info['crc16']:04X}",
            "fontLoaded": meta.get("fontLoaded"),
            "dry_run": dry,
            "live": live_info,
            "outcome": "FLASHED_SLOT7_ACTIVE_AWAITING_USER_CHECK",
        })
        print(f"DONE: {args.mode} flashed and watch confirmed slot 7 active.")
    except Exception as exc:
        log_result({
            "mode": args.mode,
            "action": "live-flash",
            "size": info["size"],
            "ver": f"0x{info['ver']:04x}",
            "sha256": info["sha256"],
            "crc16": f"0x{info['crc16']:04X}",
            "outcome": "FAILED",
            "error": str(exc),
        })
        raise SystemExit(f"LIVE FLASH ABORTED/FAILED: {exc}")


if __name__ == "__main__":
    main()
