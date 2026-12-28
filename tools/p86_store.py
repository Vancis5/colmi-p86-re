#!/usr/bin/env python3
"""Send a store-format (0x74) face to a Colmi P86.

Default is a dry run (no Bluetooth). Only --live touches the watch.
--live accepts only the exact files whose SHA-256 is listed in ALLOWED.
Writes go to FEE2 and FEE6 only, FEE3 is listen-only, nothing is retried.
"""
import argparse
import asyncio
import hashlib
from pathlib import Path

import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_face import simulate_watch

import os

MAC = os.environ.get("P86_MAC", "00:00:00:00:00:00")
FEE2, FEE3, FEE6 = (f"0000{x}-0000-1000-8000-00805f9b34fb" for x in ("fee2", "fee3", "fee6"))
CMD, CHUNK, PACKET = 0x74, 10_240, 244
BLOCKED = frozenset({
    "a7c7565094d44fe8effa37dc6a1f83354acdbe0ae24069b84ea8612c9bc92918",  # twotone_big.bin (bootlooped watch)
})
# Add a hash by hand, only after checking the preview of that exact build.
ALLOWED = frozenset({
    "7e14f03d0e92e227bc21fc2fb15bdb20d319f90a51f36f0f88b2c8030a7f802b",  # store_face_0.bin (official)
    "92bfd65353db8ed402a64be967e553e6d9521bf03adcd8c33b32af1983009ddd",  # minimal_face_bg_test.bin (user-approved test)
})
DELAY, TIMEOUT = 0.018, 10.0
HEAD = bytes.fromhex("feea20")


def crc16(data):
    crc = 0xFEEA
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021 if crc & 0x8000 else crc << 1) & 0xFFFF
    return crc


def frame(payload):
    return HEAD + bytes([len(payload) + 5, CMD]) + payload


def command(cmd, *payload):
    return HEAD + bytes([len(payload) + 5, cmd, *payload])


# Replayed byte for byte from the Colmi Fit store_face_0 capture.
QUERY = command(0xBA, 0x01)
QUERY_REPLY = bytes.fromhex("feea2008ba010028")
AFTER = (
    command(0xB4, 0x11, 0x63, 0x82, 0x00, 0x00),  # face metadata
    command(0x19, 0x07),                          # switch to slot 7
    command(0xFA),
    command(0x29),                                # which face is active?
)
ACTIVE_REPLY = bytes.fromhex("feea20062907")


async def wait_for_exact(inbox, expected):
    while True:
        msg = await asyncio.wait_for(inbox.get(), TIMEOUT)
        print("RX", msg.hex("-"))
        if msg == expected:
            return


def load_face(path):
    data = Path(path).read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    if sha in BLOCKED:
        raise SystemExit(f"REJECTED: {path} is on the known-bad BLOCKED list ({sha[:12]}...).")
    try:
        info = simulate_watch(data)
    except Exception as exc:
        raise SystemExit(f"REJECTED by verify_face.simulate_watch: {exc}")
    if info["sha256"] != sha:
        raise SystemExit("REJECTED: SHA-256 mismatch after simulate_watch.")
    print(f"GATEKEEPER PASS: ver=0x{info['ver']:04x} | {info['size']} B | sha256={sha[:16]}... | CRC-16=0x{info['crc16']:04X}")
    return data


async def upload(write, inbox, data, delay=DELAY, settle=1.0):
    """write(uuid, bytes) sends one packet, inbox holds FEE3 notifications."""
    async def reply():
        while True:
            msg = await asyncio.wait_for(inbox.get(), TIMEOUT)
            print("RX", msg.hex("-"))
            if len(msg) >= 5 and msg[:3] == HEAD and msg[4] == CMD:
                if msg[3] != len(msg) or len(msg) not in (7, 9):
                    raise RuntimeError("malformed 0x74 reply")
                return msg[5:]
            print("   (not part of the upload, ignored)")

    async def send(uuid, packet):
        if uuid not in (FEE2, FEE6):
            raise RuntimeError("blocked write")
        print("TX", uuid[4:8], packet[:16].hex("-"), f"({len(packet)} B)")
        await write(uuid, packet)

    chunks = [data[i:i + CHUNK] for i in range(0, len(data), CHUNK)]
    await send(FEE2, QUERY)
    await wait_for_exact(inbox, QUERY_REPLY)
    await send(FEE2, frame(len(data).to_bytes(4, "big")))
    for index, chunk in enumerate(chunks):
        if await reply() != index.to_bytes(2, "big"):
            raise RuntimeError(f"expected request for chunk {index}")
        for i in range(0, len(chunk), PACKET):
            await send(FEE6, chunk[i:i + PACKET])
            await asyncio.sleep(delay)
    end = await reply()
    ours = crc16(data).to_bytes(2, "big")
    if end != b"\xff\xff" + ours:
        raise RuntimeError(f"checksum mismatch, watch={end.hex()} ours=ffff{ours.hex()}")
    await send(FEE2, frame(bytes(4)))
    for packet in AFTER:
        await asyncio.sleep(settle)
        await send(FEE2, packet)
        settle = min(settle, 0.2)
    await wait_for_exact(inbox, ACTIVE_REPLY)
    print("WATCH SAYS SLOT 7 IS ACTIVE.")


async def dry_run(data):
    inbox, got, sent = asyncio.Queue(), bytearray(), []

    async def fake_write(uuid, packet):
        sent.append(packet)
        if packet == QUERY:
            inbox.put_nowait(QUERY_REPLY)
        elif packet == AFTER[-1]:
            inbox.put_nowait(ACTIVE_REPLY)
        elif uuid == FEE2 and packet[4] == CMD and packet[5:] != bytes(4):
            inbox.put_nowait(frame(bytes(2)))
        elif uuid == FEE6:
            got.extend(packet)
            if len(got) == len(data):
                inbox.put_nowait(frame(b"\xff\xff" + crc16(got).to_bytes(2, "big")))
            elif len(got) % CHUNK == 0:
                inbox.put_nowait(frame((len(got) // CHUNK).to_bytes(2, "big")))

    await upload(fake_write, inbox, data, delay=0, settle=0)
    assert bytes(got) == data
    print(f"DRY RUN OK: {len(sent)} packets, {len(data)} B. Nothing touched Bluetooth.")


async def live(data):
    from bleak import BleakClient

    inbox = asyncio.Queue()
    async with BleakClient(MAC, timeout=20) as client:
        if hasattr(client._backend, "_acquire_mtu"):  # Linux reports 23 until asked
            await client._backend._acquire_mtu()
        if client.mtu_size < PACKET + 3:
            raise RuntimeError(f"MTU {client.mtu_size} too small, nothing sent")
        await client.start_notify(FEE3, lambda _, d: inbox.put_nowait(bytes(d)))

        async def write(uuid, packet):
            await client.write_gatt_char(uuid, packet, response=False)

        await upload(write, inbox, data)
        await asyncio.sleep(2)
    print("DONE. Check your wrist.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true")
    parser.add_argument("face")
    args = parser.parse_args()
    payload = load_face(args.face)
    digest = hashlib.sha256(payload).hexdigest()
    if args.live and digest not in ALLOWED:
        raise SystemExit(f"REJECTED for --live: hash not in ALLOWED.\n  {digest}")
    asyncio.run((live if args.live else dry_run)(payload))
