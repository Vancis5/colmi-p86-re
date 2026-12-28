#!/usr/bin/env python3
"""Send one solid blue face to a Colmi P86 using the captured 0x6E flow.

Default is a dry run (no Bluetooth). Only --live touches the watch.
Writes go to FEE2 and FEE6 only, FEE3 is listen-only, nothing is retried.
"""
import argparse
import asyncio
from pathlib import Path

import os

MAC = os.environ.get("P86_MAC", "00:00:00:00:00:00")
FEE2, FEE3, FEE6 = (f"0000{x}-0000-1000-8000-00805f9b34fb" for x in ("fee2", "fee3", "fee6"))
TOTAL, CHUNK, PACKET = 426_928, 10_240, 244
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
    return HEAD + bytes([len(payload) + 5, 0x6E]) + payload


def blue_payload(red_path):
    """Recolor the captured face, keeping its black rounded corners."""
    red = Path(red_path).read_bytes()
    if len(red) != TOTAL or crc16(red) != 0x3C8F:
        raise SystemExit("red_face_payload.bin does not match the capture. Stopping.")
    return b"".join(b"\x00\x00" if red[i:i + 2] == b"\x00\x00" else b"\x00\x1f"
                    for i in range(0, TOTAL, 2))


async def upload(write, inbox, data, delay=DELAY):
    """write(uuid, bytes) sends one packet, inbox holds FEE3 notifications."""
    async def reply():
        while True:
            msg = await asyncio.wait_for(inbox.get(), TIMEOUT)
            print("RX", msg.hex("-"))
            if len(msg) >= 5 and msg[:3] == HEAD and msg[4] == 0x6E:
                if msg[3] != len(msg) or len(msg) not in (7, 9):
                    raise RuntimeError("malformed 0x6E reply")
                return msg[5:]
            print("   (not part of the upload, ignored)")

    async def send(uuid, packet):
        if uuid not in (FEE2, FEE6):
            raise RuntimeError("blocked write")
        print("TX", uuid[4:8], packet[:16].hex("-"), f"({len(packet)} B)")
        await write(uuid, packet)

    chunks = [data[i:i + CHUNK] for i in range(0, len(data), CHUNK)]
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


async def dry_run(data):
    inbox, got, sent = asyncio.Queue(), bytearray(), []

    async def fake_write(uuid, packet):
        sent.append(packet)
        if uuid == FEE2 and packet[5:] != bytes(4):
            inbox.put_nowait(frame(bytes(2)))
        elif uuid == FEE6:
            got.extend(packet)
            if len(got) == len(data):
                inbox.put_nowait(frame(b"\xff\xff" + crc16(got).to_bytes(2, "big")))
            elif len(got) % CHUNK == 0:
                inbox.put_nowait(frame((len(got) // CHUNK).to_bytes(2, "big")))

    await upload(fake_write, inbox, data, delay=0)
    assert bytes(got) == data and len(sent) == 1754
    print("DRY RUN OK: 1752 data packets + start + OK. Nothing touched Bluetooth.")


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
    parser.add_argument("--payload", default="btsnoop/red_face_payload.bin")
    args = parser.parse_args()
    payload = blue_payload(args.payload)
    asyncio.run((live if args.live else dry_run)(payload))
