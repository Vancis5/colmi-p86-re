#!/usr/bin/env python3
"""Pinned official P86 (0x74, slot 7) flasher.

Rejects every file whose SHA-256 is not in PINNED_FACES.
Reuses tools/verify_face.py and tools/p86_store.py without editing them.
Writes only to FEE2 and FEE6, listens only on FEE3, never touches 0xAE00.
No auto-retry. Never commits if CRC mismatches.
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
LOG_FILE = HERE / "results.jsonl"

sys.path.insert(0, str(ROOT / "tools"))
import verify_face  # noqa: E402
import p86_store    # noqa: E402

PINNED_FACES = {
    "a12bcc72c250d81eb75c77b96e8faa08632f9d858d4190b27f979839ec3941cb": "official_tpl7_id1412",
    "e0853cbfac544ebb799f8bddb157b4dc8d54883d9b6db5e842eda977175052b6": "official_t1_id34155",
}
EXPECTED_SW_REV = "MOY-8H92-2.0.2"
SW_REV_UUID = "00002a28-0000-1000-8000-00805f9b34fb"
MIN_MTU = p86_store.PACKET + 3  # 247


def log_result(entry: dict) -> None:
    entry = {"timestamp": datetime.now(timezone.utc).isoformat(), **entry}
    with LOG_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry) + "\n")


def check_file(path: Path) -> tuple[bytes, dict]:
    if not path.exists():
        raise SystemExit(f"ABORT: file not found: {path}")
    data = path.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    if sha not in PINNED_FACES:
        raise SystemExit(f"ABORT: SHA-256 mismatch ({sha} not in pinned allowlist).")
    if sha in p86_store.BLOCKED:
        raise SystemExit(f"ABORT: {sha} is on p86_store.BLOCKED!")
    info = verify_face.simulate_watch(data)
    if info["sha256"] != sha:
        raise SystemExit("ABORT: SHA-256 mismatch after verify_face.simulate_watch.")
    return data, info


async def verify_dry_run_sequence(data: bytes) -> dict:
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

    fee2_tx = [pkt for u, pkt in tx_events if u == p86_store.FEE2]
    expected_fee2 = [
        p86_store.QUERY,
        p86_store.frame(len(data).to_bytes(4, "big")),
        p86_store.frame(bytes(4)),
        *p86_store.AFTER,
    ]
    if fee2_tx != expected_fee2:
        raise RuntimeError("DRY RUN FEE2 sequence does not match docs/FINDINGS_0x74.md")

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
    ap.add_argument("face", type=Path)
    ap.add_argument("--live", action="store_true")
    args = ap.parse_args()

    data, info = check_file(args.face)
    print(
        f"CHECK PASS ({args.face.name}): pinned SHA-256 matched | {info['size']} B | ver=0x{info['ver']:04x} | "
        f"{info['groups']} groups, {info['unique_sprites']} sprites | CRC-16=0x{info['crc16']:04X}"
    )

    dry = asyncio.run(verify_dry_run_sequence(data))
    print(
        f"DRY RUN PASS (matches FINDINGS_0x74.md): "
        f"{dry['fee2_packets']} FEE2 + {dry['fee6_packets']} FEE6 = {dry['total_tx_packets']} pkts, "
        f"{dry['chunks']} chunks, CRC={dry['crc16']}"
    )

    if not args.live:
        print("DRY RUN OK. Nothing sent to watch.")
        return

    mode = PINNED_FACES[info["sha256"]]
    try:
        live_info = asyncio.run(live_upload_verified(data))
        log_result({
            "mode": mode,
            "file": str(args.face),
            "action": "live-flash",
            "size": info["size"],
            "ver": f"0x{info['ver']:04x}",
            "sha256": info["sha256"],
            "crc16": f"0x{info['crc16']:04X}",
            "dry_run": dry,
            "live": live_info,
            "outcome": "FLASHED_SLOT7_ACTIVE_AWAITING_USER_CHECK",
        })
        print(f"DONE: {args.face.name} flashed and watch confirmed slot 7 active.")
    except Exception as exc:
        log_result({
            "mode": mode,
            "file": str(args.face),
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
