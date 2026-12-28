#!/usr/bin/env python3
"""Minimal unpacker for MoYoung/CRREPA P86 store watch face .bin files (0x74 format).

Usage: python3 unpack_store_face.py <store_face.bin> [out_dir]
"""
import os
import struct
import sys


def parse_header(b: bytes) -> dict:
    ver, unk2, prev_off, prev_w, prev_h, elem_off, elem_len = struct.unpack_from("<HHIHHHH", b, 0)
    return {
        "version": ver,
        "reserved": unk2,
        "preview_offset": prev_off,
        "preview_w": prev_w,
        "preview_h": prev_h,
        "element_table_offset": elem_off,
        "element_table_len": elem_len,
    }


def main():
    if len(sys.argv) < 2:
        print("Usage: python3 unpack_store_face.py <store_face.bin> [out_dir]")
        sys.exit(1)
    path = sys.argv[1]
    out_dir = sys.argv[2] if len(sys.argv) > 2 else path + ".unpacked"
    os.makedirs(out_dir, exist_ok=True)
    b = open(path, "rb").read()
    hdr = parse_header(b)
    print(f"File: {path} ({len(b)} B)")
    print(f"  version=0x{hdr['version']:04x} reserved=0x{hdr['reserved']:04x}")
    print(f"  preview: offset=0x{hdr['preview_offset']:x} ({hdr['preview_offset']} B), {hdr['preview_w']}x{hdr['preview_h']}, size={len(b) - hdr['preview_offset']} B")
    print(f"  element table: offset=0x{hdr['element_table_offset']:x}, len={hdr['element_table_len']} B")

    # Save raw preview section
    prev_path = os.path.join(out_dir, "preview_raw.bin")
    open(prev_path, "wb").write(b[hdr["preview_offset"] :])
    print(f"  wrote {prev_path}")

    # Inspect preview row-offset table (preview_h * 4 bytes)
    pw, ph = hdr["preview_w"], hdr["preview_h"]
    po = hdr["preview_offset"]
    rows = [struct.unpack_from("<HH", b, po + i * 4) for i in range(ph)]
    print(f"  preview row table: {ph} entries, first_data_off=0x{rows[0][0]:x} (expected 0x{ph*4:x})")
    print(f"    row 0: off=0x{rows[0][0]:x}, bits={rows[0][1]} (bytes={rows[0][1]//8}, next_delta={rows[1][0]-rows[0][0]})")
    print(f"    row 1: off=0x{rows[1][0]:x}, bits={rows[1][1]} (bytes={rows[1][1]//8}, next_delta={rows[2][0]-rows[1][0]})")


if __name__ == "__main__":
    main()
