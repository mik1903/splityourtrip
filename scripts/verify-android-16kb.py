#!/usr/bin/env python3
"""Reject an Android release with any unaligned 64-bit native library."""
import argparse
import struct
import sys
import zipfile

PAGE = 16384
PT_LOAD = 1
PT_GNU_RELRO = 0x6474E552
PF_W = 2

def check_binary(data, name):
    if data[:4] != b"\x7fELF" or data[4] != 2:
        return [f"{name}: not a 64-bit ELF"]
    endian = "<" if data[5] == 1 else ">"
    phoff = struct.unpack_from(endian + "Q", data, 32)[0]
    entsize, count = struct.unpack_from(endian + "HH", data, 54)
    headers = [struct.unpack_from(endian + "IIQQQQQQ", data, phoff + i * entsize)
               for i in range(count)]
    loads = [p for p in headers if p[0] == PT_LOAD]
    errs = []
    if not loads:
        errs.append(f"{name}: missing PT_LOAD segments")
    for _, flags, offset, vaddr, _, filesz, memsz, align in loads:
        if align < PAGE or (offset - vaddr) % PAGE:
            errs.append(f"{name}: PT_LOAD p_align=0x{align:x}, offset=0x{offset:x}, vaddr=0x{vaddr:x}")
    for _, _, _, reladdr, _, _, relsize, _ in (p for p in headers if p[0] == PT_GNU_RELRO):
        end = reladdr + relsize
        if end % PAGE == 0:
            continue
        for _, flags, _, start, _, _, size, _ in loads:
            if flags & PF_W and start <= reladdr < start + size and start + size > end:
                errs.append(f"{name}: GNU_RELRO shares trailing 16 KB page with writable data")
    return errs

def check_archive(path):
    errs, checked, abis = [], 0, set()
    with zipfile.ZipFile(path) as archive:
        for name in archive.namelist():
            parts = name.split("/")
            if not name.endswith(".so") or "lib" not in parts:
                continue
            abi = next((x for x in parts if x in ("arm64-v8a", "x86_64")), None)
            if abi is None:
                continue
            abis.add(abi)
            checked += 1
            errs.extend(check_binary(archive.read(name), name))
    if checked == 0 or abis != {"arm64-v8a", "x86_64"}:
        errs.append(f"{path}: expected arm64-v8a and x86_64 libraries, found {sorted(abis)}")
    print(f"{path}: checked {checked} native libraries ({', '.join(sorted(abis))})")
    for e in errs:
        print("FAIL:", e, file=sys.stderr)
    return not errs

if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("archives", nargs="+")
    args = p.parse_args()
    results = [check_archive(path) for path in args.archives]
    sys.exit(0 if all(results) else 1)
