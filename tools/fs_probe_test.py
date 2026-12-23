"""Home-machine helper to run and decode Stage 1 (fs_probe) & Stage 2 (sd_sound_loader)
pure-RAM experiments on DC-S5 (MC801 FW 2.9) over Service USB.

ZERO Flash writes. Restoring the hook or pulling the battery restores 100% stock.

Usage:
  python tools/fs_probe_test.py clear-stage1           # zero 0x8F300020..0x8F300060
  python tools/fs_probe_test.py check-stage1           # read & decode Stage 1 result
  python tools/fs_probe_test.py clear-stage2           # zero 0x8F7F0000..0x8F7F0030
  python tools/fs_probe_test.py check-stage2           # read & decode Stage 2 result
"""
import json
import struct
import sys

sys.path.insert(0, "tools")
import load_program as LP

STAGE1_LOG_ADDR = 0x8F300020
STAGE2_LOG_ADDR = 0x8F7F0000

STAGE1_PATHS = [
    "LUMIX_TEST.BIN",
    "\\LUMIX_TEST.BIN",
    "LUMIXTOOL\\LUMIX_TEST.BIN",
    "\\LUMIXTOOL\\LUMIX_TEST.BIN",
]
STAGE2_PATHS = [
    "LUMIXTOOL\\SOUNDS.BIN",
    "\\LUMIXTOOL\\SOUNDS.BIN",
    "LMXTSND.BIN",
    "\\LMXTSND.BIN",
]
STAGE2_STATUS = {
    0: "ok",
    1: "bad_fw_version",
    2: "pack_not_found_stock_fallback",
    3: "header_read_error",
    4: "bad_header",
    5: "body_read_error",
    6: "crc32_mismatch",
    7: "entry_validation_failed",
}


def decode_stage1(raw):
    words = struct.unpack("<16I", raw)
    data_bytes = raw[48:64]
    return {
        "magic": hex(words[0]),
        "done": words[0] == 0xF5010002,
        "drive0_rc": words[1] if words[1] < 0x80000000 else words[1] - 0x100000000,
        "drive0_handle": hex(words[2]),
        "drive1_rc": words[3] if words[3] < 0x80000000 else words[3] - 0x100000000,
        "drive1_handle": hex(words[4]),
        "winning_drive": None if words[5] == 0xFFFFFFFF else words[5],
        "winning_path_idx": None if words[6] == 0xFFFFFFFF else words[6],
        "winning_path": STAGE1_PATHS[words[6]] if words[6] < len(STAGE1_PATHS) else None,
        "open_rc_path0": hex(words[7]),
        "open_rc_path1": hex(words[8]),
        "read_rc": None if words[9] == 0xFFFFFFFF else (words[9] if words[9] < 0x80000000 else words[9] - 0x100000000),
        "bytes_read": words[10],
        "close_rc": None if words[11] == 0xFFFFFFFF else (words[11] if words[11] < 0x80000000 else words[11] - 0x100000000),
        "data_hex": data_bytes.hex(),
        "data_ascii": data_bytes.decode("ascii", errors="replace"),
        "passed": words[0] == 0xF5010002 and data_bytes == b"LUMIX_SD_OK_V29!",
    }


def decode_stage2(raw):
    words = struct.unpack("<12I", raw)
    return {
        "magic": hex(words[0]),
        "done": words[0] == 0x534E4402,
        "status_code": words[1],
        "status": STAGE2_STATUS.get(words[1], "unknown_%d" % words[1]),
        "drive_idx": words[2],
        "path_idx": words[3],
        "path": STAGE2_PATHS[words[3]] if words[3] < len(STAGE2_PATHS) else None,
        "open_rc": hex(words[4]),
        "read_rc": hex(words[5]),
        "total_bytes": words[6],
        "bytes_read": words[7],
        "crc_expected": hex(words[8]),
        "crc_actual": hex(words[9]),
        "patched_count": words[10],
        "last_slot_id": words[11],
        "passed": words[0] == 0x534E4402 and words[1] == 0 and words[10] > 0,
    }


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd not in ("clear-stage1", "check-stage1", "clear-stage2", "check-stage2"):
        print(__doc__)
        raise SystemExit(1)

    svc = LP.open_svc()
    try:
        if cmd == "clear-stage1":
            LP.write_bytes(svc, STAGE1_LOG_ADDR, b"\x00" * 64)
            print(json.dumps({"ok": True, "cleared": hex(STAGE1_LOG_ADDR), "bytes": 64}))
        elif cmd == "check-stage1":
            raw = LP.read_bytes(svc, STAGE1_LOG_ADDR, 64)
            print(json.dumps(decode_stage1(raw), indent=2))
        elif cmd == "clear-stage2":
            LP.write_bytes(svc, STAGE2_LOG_ADDR, b"\x00" * 48)
            print(json.dumps({"ok": True, "cleared": hex(STAGE2_LOG_ADDR), "bytes": 48}))
        elif cmd == "check-stage2":
            raw = LP.read_bytes(svc, STAGE2_LOG_ADDR, 48)
            print(json.dumps(decode_stage2(raw), indent=2))
    finally:
        svc.close()


if __name__ == "__main__":
    main()
