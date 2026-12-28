#!/usr/bin/env python3
"""Byte-for-byte round-trip unpacker/repacker verifier for P86 0x74 store watch faces.

Usage: python3 repack_store_face.py <store_face.bin>
"""
import hashlib
import struct
import sys


def roundtrip_verify(path: str) -> bool:
    orig = open(path, "rb").read()
    ver, unk2, prev_off, prev_w, prev_h, elem_off, elem_len = struct.unpack_from("<HHIHHHH", orig, 0)

    header = struct.pack("<HHIHHHH", ver, unk2, prev_off, prev_w, prev_h, elem_off, elem_len)
    elem_table = orig[elem_off : elem_off + elem_len]
    body = orig[elem_off + elem_len : prev_off]
    preview = orig[prev_off:]

    rebuilt = header + elem_table + body + preview
    h_orig = hashlib.sha256(orig).hexdigest()
    h_rebuilt = hashlib.sha256(rebuilt).hexdigest()
    ok = orig == rebuilt
    print(f"{path}: {len(orig)} B -> rebuilt {len(rebuilt)} B | sha256={'MATCH' if ok else 'MISMATCH'}")
    print(f"  orig:    {h_orig}")
    print(f"  rebuilt: {h_rebuilt}")
    return ok


def main():
    paths = sys.argv[1:] or [
        "./colmi-re/btsnoop/store_face_0.bin",
        "./colmi-re/btsnoop/store_face_1.bin",
    ]
    all_ok = all(roundtrip_verify(p) for p in paths)
    sys.exit(0 if all_ok else 1)


if __name__ == "__main__":
    main()
