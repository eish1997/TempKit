"""Attribute named executable ranges in a release image using its matching local PDB."""
import argparse
import ctypes as ct
import hashlib
import json
import re
import struct
from pathlib import Path


class Symbol(ct.Structure):
    _fields_ = [
        ("struct_size", ct.c_uint32), ("type_index", ct.c_uint32),
        ("reserved", ct.c_uint64 * 2), ("index", ct.c_uint32), ("size", ct.c_uint32),
        ("base", ct.c_uint64), ("flags", ct.c_uint32), ("value", ct.c_uint64),
        ("address", ct.c_uint64), ("register", ct.c_uint32), ("scope", ct.c_uint32),
        ("tag", ct.c_uint32), ("name_len", ct.c_uint32), ("max_name_len", ct.c_uint32),
        ("name", ct.c_char * 1),
    ]


def union_size(ranges):
    total = end = 0
    for start, stop in sorted(ranges):
        total += max(0, stop - max(start, end))
        end = max(end, stop)
    return total


def runtime_functions(image):
    pe, = struct.unpack_from("<I", image, 0x3c)
    if image[pe:pe + 4] != b"PE\0\0" or struct.unpack_from("<H", image, pe + 4)[0] != 0x8664:
        raise ValueError("An x64 PE image is required")
    count, = struct.unpack_from("<H", image, pe + 6)
    optional_size, = struct.unpack_from("<H", image, pe + 20)
    optional = pe + 24
    rva, size = struct.unpack_from("<II", image, optional + 112 + 3 * 8)
    for i in range(count):
        section = optional + optional_size + 40 * i
        va, length, offset = struct.unpack_from("<III", image, section + 12)
        if va <= rva and rva + size <= va + length:
            start = offset + rva - va
            return {begin: end for begin, end, _ in struct.iter_unpack("<III", image[start:start + size])}
    raise ValueError("Missing x64 runtime function table")


def measure(exe):
    image = exe.read_bytes()
    unwind = runtime_functions(image)
    dll = ct.WinDLL("dbghelp", use_last_error=True)
    callback_type = ct.WINFUNCTYPE(ct.c_int, ct.POINTER(Symbol), ct.c_uint32, ct.c_void_p)
    process = ct.WinDLL("kernel32").GetCurrentProcess()
    dll.SymInitializeW.argtypes = [ct.c_void_p, ct.c_wchar_p, ct.c_int]
    dll.SymLoadModuleExW.argtypes = [ct.c_void_p, ct.c_void_p, ct.c_wchar_p, ct.c_wchar_p,
                                     ct.c_uint64, ct.c_uint32, ct.c_void_p, ct.c_uint32]
    dll.SymLoadModuleExW.restype = ct.c_uint64
    dll.SymEnumSymbols.argtypes = [ct.c_void_p, ct.c_uint64, ct.c_char_p, callback_type, ct.c_void_p]
    # Match exact symbols, disallow external symbol servers, suppress error dialogs.
    dll.SymSetOptions(0x2 | 0x200 | 0x400 | 0x1000 | 0x80000)
    if not dll.SymInitializeW(process, str(exe.parent), False):
        raise ct.WinError(ct.get_last_error())
    groups = {"notes": [], "ink": []}
    samples = {"notes": [], "ink": []}
    module = re.compile(r"(?:^|::|\d)(note_windows|note_document|notes|ink_windows|ink_session|ink_occlusion)(?=::|\d)")
    example_names = []

    @callback_type
    def visit(ptr, size, _):
        sym = ptr.contents
        name = ct.string_at(ct.addressof(sym) + Symbol.name.offset, sym.name_len).decode("utf8", "replace")
        match = module.search(name)
        if "ink_windows" in name and len(example_names) < 3:
            example_names.append(name)
        rva = sym.address - sym.base
        length = size if sym.tag == 5 else unwind.get(rva, rva) - rva
        if match and length > 0:
            key = "ink" if match[1].startswith("ink") else "notes"
            groups[key].append((rva, rva + length))
            if len(samples[key]) < 3:
                samples[key].append(name)
        return True

    try:
        base = dll.SymLoadModuleExW(process, None, str(exe), None, 0, 0, None, 0)
        if not base or not dll.SymEnumSymbols(process, base, b"*", visit, None):
            raise ct.WinError(ct.get_last_error())
    finally:
        dll.SymCleanup(process)
    if not all(groups.values()):
        raise ValueError(f"No attributed ranges for a tool. Observed ink symbols: {example_names}")
    return {
        "exe": str(exe), "sha256": hashlib.sha256(image).hexdigest(),
        "modules": module.pattern, "examples": samples,
        "namedFunctionRangeBytes": {key: union_size(spans) for key, spans in groups.items()},
        "namedFunctionRangeBytesCombined": union_size(groups["notes"] + groups["ink"]),
        "limitation": "Named function ranges only. Shared helpers, inlined callers, metadata and resources are not attributed.",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    print(json.dumps(measure(parser.parse_args().exe.resolve(strict=True)), indent=2))
