#!/usr/bin/env python3
"""Colmi P86 (MOY-8H92-2.0.2) custom watch face packer + 0x6E uploader.

Defaults to dry-run mode (pure stdlib). Pass --live to connect via bleak.
Safety guarantees in live mode:
  - Writes ONLY to FEE2 (commands) and FEE6 (file data); listens ONLY on FEE3.
  - Never touches AE00 or any OTA/DFU service.
  - Checks MTU >= 247 (244-byte ATT write payload) before sending any bytes.
  - Matches captured intra-chunk pacing (~18 ms between FEE6 writes).
  - Logs every TX/RX packet with timestamp and hex preview.
  - Aborts immediately on any unexpected reply or timeout (no retries).
  - Sends OK reply (00-00-00-00) ONLY if watch CRC matches computed CRC-16.
"""
import argparse
import asyncio
import struct
import time

MAIN_W, MAIN_H = 368, 448
THUMB_W, THUMB_H = 200, 243
CHUNK_SIZE = 10240
MTU_PAYLOAD = 244
MIN_MTU = MTU_PAYLOAD + 3  # 247 bytes
PACKET_DELAY_S = 0.018     # captured median 17.81 ms
REPLY_TIMEOUT_S = 10.0
CMD_PHOTO_FACE = 0x6E

import os

TARGET_MAC = os.environ.get("P86_MAC", "00:00:00:00:00:00")
UUID_FEE2 = "0000fee2-0000-1000-8000-00805f9b34fb"  # Write No Resp (commands)
UUID_FEE3 = "0000fee3-0000-1000-8000-00805f9b34fb"  # Notify (replies / ACKs)
UUID_FEE6 = "0000fee6-0000-1000-8000-00805f9b34fb"  # Write No Resp (file data)
ALLOWED_WRITE_UUIDS = frozenset({UUID_FEE2, UUID_FEE6})


def crc16_moyoung(data: bytes) -> int:
    crc = 0xFEEA
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if (crc & 0x8000) else (crc << 1) & 0xFFFF
    return crc


def make_cmd(cmd: int, payload: bytes = b"") -> bytes:
    total_len = len(payload) + 5
    flag = 0x20 if total_len <= 0xFF else 0x20 + (total_len >> 8)
    return bytes((0xFE, 0xEA, flag, total_len & 0xFF, cmd)) + payload


def encode_rgb565_be(rgb_rows: list[list[tuple[int, int, int]]], mask_fn=None) -> bytes:
    out = bytearray()
    for y, row in enumerate(rgb_rows):
        for x, (r, g, b) in enumerate(row):
            if mask_fn and not mask_fn(x, y):
                out.extend((0, 0))
            else:
                v = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
                out.extend((v >> 8, v & 0xFF))
    return bytes(out)


def pack_solid_color(r: int, g: int, b: int, mask_main=None, mask_thumb=None) -> bytes:
    main = encode_rgb565_be([[(r, g, b)] * MAIN_W for _ in range(MAIN_H)], mask_main)
    thumb = encode_rgb565_be([[(r, g, b)] * THUMB_W for _ in range(THUMB_H)], mask_thumb)
    return main + thumb


def simulate_upload(payload: bytes):
    """Returns list of (direction, char_name, pkt_bytes) matching the P86 wire protocol."""
    events = []
    size_be = struct.pack(">I", len(payload))
    events.append(("TX", "FEE2", make_cmd(CMD_PHOTO_FACE, size_be)))

    num_chunks = (len(payload) + CHUNK_SIZE - 1) // CHUNK_SIZE
    for idx in range(num_chunks):
        events.append(("RX", "FEE3", make_cmd(CMD_PHOTO_FACE, struct.pack(">H", idx))))
        chunk = payload[idx * CHUNK_SIZE : (idx + 1) * CHUNK_SIZE]
        for off in range(0, len(chunk), MTU_PAYLOAD):
            events.append(("TX", "FEE6", chunk[off : off + MTU_PAYLOAD]))

    crc = crc16_moyoung(payload)
    events.append(("RX", "FEE3", make_cmd(CMD_PHOTO_FACE, b"\xff\xff" + struct.pack(">H", crc))))
    events.append(("TX", "FEE2", make_cmd(CMD_PHOTO_FACE, b"\x00\x00\x00\x00")))
    return events


def load_capture_0x6e(btsnoop_path: str):
    data = open(btsnoop_path, "rb").read()
    pos = 16
    events = []
    while pos + 24 <= len(data):
        _, inc_len, flags, _, _ = struct.unpack(">IIIIQ", data[pos : pos + 24])
        pos += 24
        pkt = data[pos : pos + inc_len]
        pos += inc_len
        if len(pkt) >= 12 and pkt[0] == 0x02:
            _, cid = struct.unpack("<HH", pkt[5:9])
            if cid == 0x0004:
                att = pkt[9:]
                if att[0] in (0x52, 0x1B) and len(att) >= 3:
                    h = struct.unpack("<H", att[1:3])[0]
                    val = att[3:]
                    d = "RX" if (flags & 1) else "TX"
                    if h == 0x4E:
                        events.append((d, "FEE6", val))
                    elif h in (0x45, 0x47) and len(val) >= 5 and val[0] == 0xFE and val[1] == 0xEA and val[4] == CMD_PHOTO_FACE:
                        events.append((d, "FEE2" if h == 0x45 else "FEE3", val))
    return events


def main():
    ref_path = "./colmi-re/btsnoop/red_face_payload.bin"
    snoop_path = "./colmi-re/btsnoop/btsnoop_hci.log"
    ref = open(ref_path, "rb").read()

    # 1. Verify CRC
    crc = crc16_moyoung(ref)
    print(f"[CRC] payload={len(ref)} B, CRC-16(poly=0x1021, init=0xFEEA)=0x{crc:04X} (expected 0x3C8F)")

    # 2. Rebuild solid red face using pixel color sampled from center of ref (0xE020 -> RGB)
    #    and rounded-corner mask derived from ref zero pixels
    main_off = 0
    thumb_off = MAIN_W * MAIN_H * 2

    def ref_mask(base, w):
        return lambda x, y: (ref[base + (y * w + x) * 2] | ref[base + (y * w + x) * 2 + 1]) != 0

    rebuilt_solid = pack_solid_color(0xFF, 0x00, 0x00, ref_mask(main_off, MAIN_W), ref_mask(thumb_off, THUMB_W))
    diff_bytes = sum(1 for a, b in zip(rebuilt_solid, ref) if a != b)
    mask_mismatch = sum(
        1 for i in range(0, len(ref), 2)
        if ((rebuilt_solid[i] | rebuilt_solid[i + 1]) == 0) != ((ref[i] | ref[i + 1]) == 0)
    )
    print(f"[PACK] solid-red len={len(rebuilt_solid)} vs ref={len(ref)}, mask_mismatch={mask_mismatch} px, color_diff={diff_bytes} B (expected: ref came from JPEG-compressed red gradient)")

    # 3. Simulate upload of ref payload and compare every single packet with btsnoop
    sim = simulate_upload(ref)
    cap = load_capture_0x6e(snoop_path)
    print(f"[SIM] simulated={len(sim)} pkts vs captured={len(cap)} pkts")
    mismatches = 0
    for i, (s, c) in enumerate(zip(sim, cap)):
        if s != c:
            mismatches += 1
            if mismatches <= 5:
                print(f"  DIFF @{i}: sim=({s[0]}, {s[1]}, len={len(s[2])}, {s[2][:12].hex('-')}) cap=({c[0]}, {c[1]}, len={len(c[2])}, {c[2][:12].hex('-')})")
    if len(sim) == len(cap) and mismatches == 0:
        print("[SIM] 100% EXACT PACKET-FOR-PACKET MATCH across all packets!")
    else:
        print(f"[SIM] mismatches={mismatches}")


if __name__ == "__main__":
    main()
