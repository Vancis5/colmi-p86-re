#!/usr/bin/env python3
"""Colmi P86 (MOY-8H92-2.0.2) custom background (0x38 + 0x6E) dry-run & capture comparator.

DRY-RUN ONLY — does NOT import Bluetooth or transmit anything to the watch.
"""
import argparse
import hashlib
import re
from pathlib import Path

FEE2 = "0000fee2-0000-1000-8000-00805f9b34fb"
FEE3 = "0000fee3-0000-1000-8000-00805f9b34fb"
FEE6 = "0000fee6-0000-1000-8000-00805f9b34fb"

MAIN_W, MAIN_H = 368, 448
THUM_W, THUM_H = 200, 243
TOTAL_BYTES = (MAIN_W * MAIN_H + THUM_W * THUM_H) * 2  # 426,928
BLOCK_SIZE = 10_240
ATT_CHUNK = 244
HEAD = bytes.fromhex("feea20")

# Exact rounded-corner zero masks captured from Colmi Fit (identical in red & blue captures)
MAIN_MASK = {
    0: (62, 62), 1: (57, 57), 2: (52, 52), 3: (48, 49), 4: (46, 46), 5: (43, 43),
    6: (42, 42), 7: (39, 39), 8: (37, 37), 9: (36, 36), 10: (34, 34), 11: (32, 32),
    12: (31, 31), 13: (30, 30), 14: (28, 28), 15: (27, 27), 16: (26, 26), 17: (25, 25),
    18: (24, 24), 19: (23, 23), 20: (21, 21), 21: (20, 20), 22: (20, 20), 23: (19, 19),
    24: (18, 18), 25: (17, 17), 26: (16, 16), 27: (15, 15), 28: (14, 15), 29: (14, 14),
    30: (13, 13), 31: (12, 12), 32: (12, 12), 33: (11, 11), 34: (10, 10), 35: (10, 10),
    36: (9, 9), 37: (9, 9), 38: (8, 8), 39: (7, 7), 40: (7, 7), 41: (7, 7),
    42: (6, 6), 43: (6, 6), 44: (5, 5), 45: (5, 5), 46: (4, 4), 47: (4, 4),
    48: (4, 4), 49: (3, 3), 50: (3, 3), 51: (3, 3), 52: (2, 2), 53: (2, 2),
    54: (2, 2), 55: (2, 2), 56: (1, 1), 57: (1, 1), 58: (1, 1), 59: (1, 1),
    60: (1, 1), 387: (1, 1), 388: (1, 1), 389: (1, 1), 390: (1, 1), 391: (1, 1),
    392: (2, 2), 393: (2, 2), 394: (2, 2), 395: (2, 2), 396: (3, 3), 397: (3, 3),
    398: (3, 3), 399: (4, 4), 400: (4, 4), 401: (4, 4), 402: (5, 5), 403: (5, 5),
    404: (6, 6), 405: (6, 6), 406: (6, 7), 407: (7, 7), 408: (7, 7), 409: (8, 8),
    410: (9, 9), 411: (9, 9), 412: (10, 10), 413: (10, 10), 414: (11, 11), 415: (12, 12),
    416: (12, 12), 417: (13, 13), 418: (14, 14), 419: (14, 15), 420: (15, 15), 421: (16, 16),
    422: (17, 17), 423: (18, 18), 424: (19, 19), 425: (20, 20), 426: (21, 21), 427: (22, 22),
    428: (23, 23), 429: (24, 24), 430: (25, 25), 431: (26, 26), 432: (27, 27), 433: (29, 29),
    434: (30, 30), 435: (31, 31), 436: (32, 32), 437: (34, 34), 438: (36, 36), 439: (38, 38),
    440: (40, 40), 441: (42, 42), 442: (44, 44), 443: (46, 46), 444: (49, 49), 445: (52, 52),
    446: (57, 57), 447: (63, 63),
}

THUM_MASK = {
    0: (31, 31), 1: (27, 27), 2: (25, 24), 3: (23, 23), 4: (20, 20), 5: (19, 19),
    6: (17, 17), 7: (16, 16), 8: (14, 14), 9: (13, 13), 10: (12, 12), 11: (11, 11),
    12: (10, 10), 13: (9, 9), 14: (8, 8), 15: (8, 8), 16: (7, 7), 17: (6, 6),
    18: (6, 6), 19: (5, 5), 20: (4, 4), 21: (4, 4), 22: (4, 4), 23: (3, 3),
    24: (2, 2), 25: (2, 2), 26: (2, 2), 27: (1, 1), 28: (1, 1), 29: (1, 1),
    30: (1, 1), 212: (1, 1), 213: (1, 1), 214: (1, 1), 215: (1, 1), 216: (2, 2),
    217: (2, 2), 218: (2, 2), 219: (3, 3), 220: (4, 4), 221: (4, 4), 222: (4, 4),
    223: (5, 5), 224: (6, 6), 225: (6, 6), 226: (7, 7), 227: (8, 8), 228: (8, 8),
    229: (9, 9), 230: (10, 10), 231: (11, 11), 232: (12, 12), 233: (13, 13), 234: (14, 14),
    235: (16, 16), 236: (17, 17), 237: (19, 19), 238: (21, 20), 239: (23, 23), 240: (24, 24),
    241: (27, 27), 242: (31, 31),
}


def crc16_feea(data: bytes) -> int:
    crc = 0xFEEA
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021 if crc & 0x8000 else crc << 1) & 0xFFFF
    return crc


def rgb888_to_rgb565_be(r: int, g: int, b: int) -> bytes:
    val = ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)
    return val.to_bytes(2, "big")


def frame(cmd: int, payload: bytes) -> bytes:
    return HEAD + bytes([len(payload) + 5, cmd]) + payload


def build_layout_packet(
    md5_hex: str,
    time_pos: int = 0,
    top_content: int = 1,
    bottom_content: int = 0,
    text_color_565: int = 0xFFFF,
) -> bytes:
    if len(md5_hex) != 32:
        raise ValueError("md5_hex must be 32 hex chars")
    nibbles = bytes(int(c, 16) for c in md5_hex.lower())
    payload = bytes([time_pos, top_content, bottom_content]) + text_color_565.to_bytes(2, "big") + nibbles
    return frame(0x38, payload)


def build_solid_image(w: int, h: int, px: bytes, mask: dict[int, tuple[int, int]]) -> bytes:
    out = bytearray(w * h * 2)
    z = b"\x00\x00"
    for y in range(h):
        l, r = mask.get(y, (0, 0))
        row_off = y * w * 2
        if l:
            out[row_off : row_off + l * 2] = z * l
        mid = w - l - r
        if mid:
            out[row_off + l * 2 : row_off + (l + mid) * 2] = px * mid
        if r:
            out[row_off + (w - r) * 2 : row_off + w * 2] = z * r
    return bytes(out)


def build_solid_payload(r: int, g: int, b: int) -> bytes:
    px = rgb888_to_rgb565_be(r, g, b)
    payload = build_solid_image(MAIN_W, MAIN_H, px, MAIN_MASK) + build_solid_image(THUM_W, THUM_H, px, THUM_MASK)
    assert len(payload) == TOTAL_BYTES
    return payload


def simulate_transfer(layout_pkt: bytes, payload: bytes):
    """Run the full 0x38 + 0x6E protocol in memory and return (tx_packets, rx_notifications)."""
    tx: list[tuple[str, bytes]] = []
    rx: list[bytes] = []

    tx.append((FEE2, layout_pkt))
    tx.append((FEE2, frame(0x6E, len(payload).to_bytes(4, "big"))))

    # Watch replies with 0xBA package length (0x0028 * 256 = 10,240 B)
    rx.append(frame(0xBA, bytes.fromhex("010028")))

    received = bytearray()
    blocks = [payload[i : i + BLOCK_SIZE] for i in range(0, len(payload), BLOCK_SIZE)]
    for idx, block in enumerate(blocks):
        rx.append(frame(0x6E, idx.to_bytes(2, "big")))
        for off in range(0, len(block), ATT_CHUNK):
            chunk = block[off : off + ATT_CHUNK]
            tx.append((FEE6, chunk))
            received.extend(chunk)

    watch_crc = crc16_feea(received)
    rx.append(frame(0x6E, b"\xff\xff" + watch_crc.to_bytes(2, "big")))
    assert watch_crc == crc16_feea(payload)
    tx.append((FEE2, frame(0x6E, bytes(4))))
    return tx, rx


def parse_capture(log_paths: list[str], start_line: int, end_line: int):
    lines = []
    for p in log_paths:
        lines.extend(Path(p).read_text(errors="replace").splitlines())

    hex_w = re.compile(r"onCharacteristicWrite: ([0-9a-f]{2}(?: [0-9a-f]{2})*)$")
    hex_c = re.compile(r"onCharacteristicChanged: ([0-9a-f]{2}(?: [0-9a-f]{2})*)$")
    tx: list[tuple[str, bytes]] = []
    rx: list[bytes] = []
    last_chg_uuid = None

    for i in range(start_line, min(end_line + 1, len(lines))):
        l = lines[i].strip()
        if "BleLog" not in l:
            continue
        if "onCharacteristicChanged: 0000" in l:
            last_chg_uuid = l.split("onCharacteristicChanged: ")[1][:8]
            continue
        mc = hex_c.search(l)
        if mc and last_chg_uuid == "0000fee3":
            rx.append(bytes.fromhex(mc.group(1)))
            continue
        mw = hex_w.search(l)
        if mw:
            b = bytes.fromhex(mw.group(1))
            if b.startswith(b"\xfe\xea") and len(b) <= 64:
                tx.append((FEE2, b))
            else:
                tx.append((FEE6, b))
    return tx, rx


def compare_capture(label: str, gen_tx, gen_rx, cap_tx, cap_rx):
    tx_match = sum(1 for a, b in zip(gen_tx, cap_tx) if a == b)
    rx_match = sum(1 for a, b in zip(gen_rx, cap_rx) if a == b)
    gen_data = b"".join(p for u, p in gen_tx if u == FEE6)
    cap_data = b"".join(p for u, p in cap_tx if u == FEE6)
    byte_diffs = sum(1 for a, b in zip(gen_data, cap_data) if a != b) + abs(len(gen_data) - len(cap_data))

    print(f"=== DRY-RUN COMPARISON: {label} ===")
    print(f"  TX packets : generated={len(gen_tx)} vs captured={len(cap_tx)} | exact matches={tx_match}/{len(cap_tx)}")
    print(f"  RX notifies: generated={len(gen_rx)} vs captured={len(cap_rx)} | exact matches={rx_match}/{len(cap_rx)}")
    print(f"  FEE6 bytes : generated={len(gen_data)} vs captured={len(cap_data)} | byte diffs={byte_diffs}")
    print(f"  CRC-16     : generated=0x{crc16_feea(gen_data):04x} vs captured=0x{crc16_feea(cap_data):04x}")
    print(f"  SHA-256    : generated={hashlib.sha256(gen_data).hexdigest()}")
    print(f"             : captured ={hashlib.sha256(cap_data).hexdigest()}")
    if tx_match == len(cap_tx) and rx_match == len(cap_rx) and byte_diffs == 0:
        print("  RESULT     : 100% EXACT BYTE-FOR-BYTE MATCH (0 diffs across all 1,755 TX + 44 RX packets)")
    else:
        raise SystemExit(f"MISMATCH in {label}: tx={tx_match}/{len(cap_tx)}, rx={rx_match}/{len(cap_rx)}, diffs={byte_diffs}")


def main():
    ap = argparse.ArgumentParser(description="Dry-run verifier for Colmi P86 0x38+0x6E custom background upload.")
    ap.add_argument("--logs", nargs="+", default=[
        "moy_logs/2026-12-29/log_06-21-32.txt",
        "moy_logs/2026-12-29/log_06-23-23.txt",
    ])
    args = ap.parse_args()

    # 1. Generate solid blue (#0000FF) from scratch and compare against live Blue capture
    blue_layout = build_layout_packet("109c7fb9ab0f3b297bb85ec2b17cae6c")
    blue_payload = build_solid_payload(0, 0, 255)
    gen_tx, gen_rx = simulate_transfer(blue_layout, blue_payload)
    cap_tx, cap_rx = parse_capture(args.logs, 20390, 28370)
    compare_capture("SOLID BLUE (generated from RGB #0000FF + corner mask)", gen_tx, gen_rx, cap_tx, cap_rx)

    # 2. Validate Red capture round-trip through the same packetizer & CRC state machine
    red_cap_tx, red_cap_rx = parse_capture(args.logs, 8880, 16885)
    red_payload = b"".join(p for u, p in red_cap_tx if u == FEE6)
    red_layout = build_layout_packet("dabe5829ef1449c8379b52d996e080de")
    red_gen_tx, red_gen_rx = simulate_transfer(red_layout, red_payload)
    compare_capture("SOLID RED (captured pixels through our framer/chunker/CRC)", red_gen_tx, red_gen_rx, red_cap_tx, red_cap_rx)


if __name__ == "__main__":
    main()
