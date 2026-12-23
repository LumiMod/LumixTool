"""Pack, inspect, and deploy LumixTool SD Sound Packs (LMXTSND1 / SOUNDS.BIN).

Binary format (all little-endian) consumed by payloads/sd_sound_loader.c:
  Header (32 bytes):
    +0x00  8B   magic          b"LMXTSND1"
    +0x08  u32  version        1
    +0x0C  u32  fw_version     0x00000290 (DC-S5 FW 2.9)
    +0x10  u32  entry_count    1..28
    +0x14  u32  total_bytes    entire file size (<= 7 MiB)
    +0x18  u32  payload_crc32  IEEE CRC32 of bytes [0x20 .. total_bytes)
    +0x1C  u32  flags          0 (reserved)

  Entry table (entry_count * 24 bytes starting at +0x20):
    +0x00  u32  slot_id            0..27 (unique, ascending)
    +0x04  u32  data_offset        offset from file start (4-byte aligned)
    +0x08  u32  pcm_bytes          even, 2 .. 264600 (<= 3s @ 44.1 kHz 16-bit mono)
    +0x0C  u32  tail_bytes         >= 2048 zero bytes (DMA overrun silence guard)
    +0x10  u32  expected_stock_va  stock V2.9 PCM VA for slot_id
    +0x14  u32  reserved           0

  PCM blob region:
    For each entry: raw 44.1 kHz signed 16-bit LE mono PCM + tail_bytes of 0x00.

Usage:
  python tools/sound_pack.py prepare-test <sd_root>
  python tools/sound_pack.py pack -o <SOUNDS.BIN> --slot 1=focus.wav --slot 20=shutter.wav
  python tools/sound_pack.py demo-pack <sd_root>        # generate a 2-tone test SOUNDS.BIN for ID1
  python tools/sound_pack.py inspect <SOUNDS.BIN>
"""
import argparse
import json
import math
import os
import struct
import sys
import wave
import zlib

MAGIC = b"LMXTSND1"
FORMAT_VERSION = 1
FW_VERSION_S5_V29 = 0x00000290
HEADER_SIZE = 32
ENTRY_SIZE = 24
MAX_SLOTS = 28
SAMPLE_RATE = 44100
MAX_SECONDS = 3
MAX_SAMPLES = SAMPLE_RATE * MAX_SECONDS
MAX_PCM_BYTES = MAX_SAMPLES * 2
TAIL_BYTES = 2048
MAX_PACK_BYTES = 7 * 1024 * 1024  # 7 MiB ceiling inside 0x8F000000..0x8F700000
TEST_FILE_MAGIC = b"LUMIX_SD_OK_V29!"

# Stock DC-S5 FW 2.9 virtual PCM addresses (from docs/SOUND_TABLE.md)
STOCK_PCM_VA_V29 = {
    0: 0x06A97580,  1: 0x06AA3180,  2: 0x06AAA280,  3: 0x06AB1380,
    4: 0x06B22980,  5: 0x06B51F00,  6: 0x06B2CA80,  7: 0x06B69280,
    8: 0x06A82500,  9: 0x06A86C80, 10: 0x06A92480, 11: 0x06AD4780,
   12: 0x06AF9C80, 13: 0x06B1EA80, 14: 0x06ACB180, 15: 0x06AF0680,
   16: 0x06B17980, 17: 0x06AC1B80, 18: 0x06AE4A80, 19: 0x06B0BD80,
   20: 0x06AB8480, 21: 0x06AD8680, 22: 0x06AFDB80, 23: 0x06B9A280,
   24: 0x06A82500, 25: 0x06B9AE80, 26: 0x06B9F500, 27: 0x06BB8500,
}


def align4(n):
    return (n + 3) & ~3


def load_pcm_file(path):
    """Read raw 16-bit LE mono 44.1 kHz PCM or uncompressed WAV (auto-mix/resample)."""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pcm" or ext == ".raw":
        with open(path, "rb") as f:
            data = f.read()
        if len(data) < 2 or len(data) % 2 != 0:
            raise ValueError("raw PCM must have an even non-zero byte length: %s" % path)
        if len(data) > MAX_PCM_BYTES:
            data = data[:MAX_PCM_BYTES]
        return data

    with wave.open(path, "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        rate = wf.getframerate()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)

    if sampwidth != 2:
        raise ValueError("WAV must be 16-bit PCM (got %d-bit): %s" % (sampwidth * 8, path))
    if channels < 1:
        raise ValueError("WAV has invalid channel count: %d" % channels)

    total_samples = len(raw) // 2
    samples = struct.unpack("<%dh" % total_samples, raw)
    if channels == 1:
        mono = list(samples)
    else:
        mono = []
        for i in range(0, total_samples, channels):
            acc = sum(samples[i:i + channels])
            mono.append(max(-32768, min(32767, int(round(acc / channels)))))

    if rate != SAMPLE_RATE:
        out_len = max(1, int(round(len(mono) * SAMPLE_RATE / rate)))
        resampled = []
        scale = rate / SAMPLE_RATE
        last = len(mono) - 1
        for i in range(out_len):
            pos = i * scale
            idx = int(pos)
            frac = pos - idx
            s0 = mono[min(idx, last)]
            s1 = mono[min(idx + 1, last)]
            val = int(round(s0 + (s1 - s0) * frac))
            resampled.append(max(-32768, min(32767, val)))
        mono = resampled

    if len(mono) > MAX_SAMPLES:
        mono = mono[:MAX_SAMPLES]
    if not mono:
        raise ValueError("audio file is empty: %s" % path)

    # Fade out last 2 ms to prevent abrupt DC click at end of clip
    fade = min(88, len(mono))
    for i in range(fade):
        factor = (fade - 1 - i) / float(fade)
        mono[len(mono) - fade + i] = int(round(mono[len(mono) - fade + i] * factor))

    return struct.pack("<%dh" % len(mono), *mono)


def make_demo_chime_pcm():
    """Synthesize a crisp 0.35s two-tone chime (880 Hz -> 1320 Hz, 44.1 kHz 16-bit mono)."""
    n = int(SAMPLE_RATE * 0.35)
    half = n // 2
    samples = []
    for i in range(n):
        freq = 880.0 if i < half else 1320.0
        local = i if i < half else (i - half)
        seg_len = half if i < half else (n - half)
        env = min(1.0, local / 220.0, (seg_len - 1 - local) / 440.0)
        val = int(round(math.sin(2.0 * math.pi * freq * i / SAMPLE_RATE) * 14000.0 * max(0.0, env)))
        samples.append(max(-32768, min(32767, val)))
    return struct.pack("<%dh" % len(samples), *samples)


def build_sound_pack(slot_pcm_map, fw_version=FW_VERSION_S5_V29, tail_bytes=TAIL_BYTES, flags=0):
    """Build a verified LMXTSND1 binary pack from {slot_id: pcm_bytes}."""
    if not slot_pcm_map:
        raise ValueError("at least one slot is required")
    if tail_bytes < TAIL_BYTES or tail_bytes % 4 != 0:
        raise ValueError("tail_bytes must be >= %d and 4-byte aligned" % TAIL_BYTES)

    items = sorted(slot_pcm_map.items(), key=lambda kv: kv[0])
    if len(items) > MAX_SLOTS:
        raise ValueError("too many slots: %d" % len(items))

    data_cursor = align4(HEADER_SIZE + len(items) * ENTRY_SIZE)
    entry_records = []
    blobs = bytearray()
    header_pad = b"\x00" * (data_cursor - (HEADER_SIZE + len(items) * ENTRY_SIZE))

    for slot_id, pcm in items:
        if not isinstance(slot_id, int) or slot_id < 0 or slot_id >= MAX_SLOTS:
            raise ValueError("slot_id out of range (0..27): %r" % (slot_id,))
        if not isinstance(pcm, (bytes, bytearray)) or len(pcm) < 2 or len(pcm) % 2 != 0:
            raise ValueError("slot %d PCM must be non-empty even-length bytes" % slot_id)
        if len(pcm) > MAX_PCM_BYTES:
            raise ValueError("slot %d PCM exceeds 3s max (%d bytes)" % (slot_id, MAX_PCM_BYTES))

        data_offset = data_cursor + len(blobs)
        stock_va = STOCK_PCM_VA_V29[slot_id]
        entry_records.append(struct.pack(
            "<6I",
            slot_id,
            data_offset,
            len(pcm),
            tail_bytes,
            stock_va,
            0,
        ))
        blobs.extend(pcm)
        blobs.extend(b"\x00" * tail_bytes)
        pad = align4(len(blobs)) - len(blobs)
        if pad:
            blobs.extend(b"\x00" * pad)

    payload = b"".join(entry_records) + header_pad + bytes(blobs)
    total_bytes = HEADER_SIZE + len(payload)
    if total_bytes > MAX_PACK_BYTES:
        raise ValueError("sound pack exceeds 7 MiB limit (%d bytes)" % total_bytes)

    crc = zlib.crc32(payload) & 0xFFFFFFFF
    header = struct.pack(
        "<8s6I",
        MAGIC,
        FORMAT_VERSION,
        fw_version,
        len(items),
        total_bytes,
        crc,
        flags,
    )
    assert len(header) == HEADER_SIZE
    return header + payload


def inspect_sound_pack(data):
    """Parse and strictly validate an LMXTSND1 binary pack."""
    if len(data) < HEADER_SIZE:
        raise ValueError("file shorter than 32-byte header")
    magic, ver, fw_ver, count, total_bytes, crc_exp, flags = struct.unpack_from("<8s6I", data, 0)
    if magic != MAGIC:
        raise ValueError("invalid magic: %r" % (magic,))
    if ver != FORMAT_VERSION:
        raise ValueError("unsupported format version: %d" % ver)
    if total_bytes != len(data):
        raise ValueError("total_bytes mismatch: header=%d actual=%d" % (total_bytes, len(data)))
    if count < 1 or count > MAX_SLOTS:
        raise ValueError("invalid entry_count: %d" % count)
    if total_bytes > MAX_PACK_BYTES:
        raise ValueError("pack exceeds 7 MiB limit: %d" % total_bytes)

    crc_act = zlib.crc32(data[HEADER_SIZE:]) & 0xFFFFFFFF
    if crc_act != crc_exp:
        raise ValueError("CRC32 mismatch: expected 0x%08X got 0x%08X" % (crc_exp, crc_act))

    min_off = HEADER_SIZE + count * ENTRY_SIZE
    if total_bytes <= min_off:
        raise ValueError("pack truncated before PCM region")

    entries = []
    seen = set()
    for i in range(count):
        slot_id, data_off, pcm_bytes, tail_bytes, stock_va, reserved = struct.unpack_from(
            "<6I", data, HEADER_SIZE + i * ENTRY_SIZE
        )
        if slot_id >= MAX_SLOTS or slot_id in seen:
            raise ValueError("invalid or duplicate slot_id: %d" % slot_id)
        seen.add(slot_id)
        if data_off < min_off or (data_off & 3) != 0:
            raise ValueError("slot %d invalid data_offset: 0x%X" % (slot_id, data_off))
        if pcm_bytes < 2 or pcm_bytes > MAX_PCM_BYTES or (pcm_bytes & 1) != 0:
            raise ValueError("slot %d invalid pcm_bytes: %d" % (slot_id, pcm_bytes))
        if tail_bytes < TAIL_BYTES:
            raise ValueError("slot %d tail_bytes < %d: %d" % (slot_id, TAIL_BYTES, tail_bytes))
        if data_off + pcm_bytes + tail_bytes > total_bytes:
            raise ValueError("slot %d overflows pack bounds" % slot_id)
        tail_slice = data[data_off + pcm_bytes:data_off + pcm_bytes + tail_bytes]
        if any(b != 0 for b in tail_slice):
            raise ValueError("slot %d trailing silence guard is not all-zero" % slot_id)
        entries.append({
            "slotId": slot_id,
            "dataOffset": hex(data_off),
            "pcmVa": hex(0x0F000000 + data_off),
            "pcmBytes": pcm_bytes,
            "durationSec": round(pcm_bytes / (2.0 * SAMPLE_RATE), 3),
            "tailBytes": tail_bytes,
            "expectedStockVa": hex(stock_va),
            "reserved": reserved,
        })

    return {
        "ok": True,
        "magic": MAGIC.decode("ascii"),
        "version": ver,
        "fwVersion": hex(fw_ver),
        "entryCount": count,
        "totalBytes": total_bytes,
        "crc32": "0x%08X" % crc_act,
        "flags": flags,
        "entries": entries,
    }


def prepare_stage1_test_files(sd_root):
    """Write LUMIX_TEST.BIN to both SD root and SD/LUMIXTOOL/ so Stage 1 tests all 4 path forms."""
    written = []
    for rel in ("LUMIX_TEST.BIN", os.path.join("LUMIXTOOL", "LUMIX_TEST.BIN")):
        dst = os.path.join(sd_root, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, "wb") as f:
            f.write(TEST_FILE_MAGIC)
        written.append(dst)
    return written


def main(argv=None):
    parser = argparse.ArgumentParser(description="LumixTool SD Sound Pack (LMXTSND1) utility")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_test = sub.add_parser("prepare-test", help="Write Stage 1 LUMIX_TEST.BIN onto an SD card")
    p_test.add_argument("sd_root", help="Mounted SD card root directory (e.g. G:\\)")

    p_demo = sub.add_parser("demo-pack", help="Write a demo Stage 2 SOUNDS.BIN (slot #1 chime) onto an SD card")
    p_demo.add_argument("sd_root", help="Mounted SD card root directory (e.g. G:\\)")

    p_pack = sub.add_parser("pack", help="Pack WAV/PCM files into an LMXTSND1 SOUNDS.BIN")
    p_pack.add_argument("-o", "--output", required=True, help="Output SOUNDS.BIN path")
    p_pack.add_argument("--slot", action="append", required=True, help="Mapping <slot_id>=<file.wav|.pcm> (repeatable)")

    p_insp = sub.add_parser("inspect", help="Validate and inspect an LMXTSND1 SOUNDS.BIN")
    p_insp.add_argument("file", help="Path to SOUNDS.BIN")

    args = parser.parse_args(argv)

    if args.cmd == "prepare-test":
        paths = prepare_stage1_test_files(args.sd_root)
        print(json.dumps({"ok": True, "magic": TEST_FILE_MAGIC.decode("ascii"), "written": paths}, ensure_ascii=False))
    elif args.cmd == "demo-pack":
        pack = build_sound_pack({1: make_demo_chime_pcm()})
        written = []
        for rel in (os.path.join("LUMIXTOOL", "SOUNDS.BIN"), "LMXTSND.BIN"):
            dst = os.path.join(args.sd_root, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, "wb") as f:
                f.write(pack)
            written.append(dst)
        info = inspect_sound_pack(pack)
        info["written"] = written
        print(json.dumps(info, ensure_ascii=False, indent=2))
    elif args.cmd == "pack":
        mapping = {}
        for spec in args.slot:
            if "=" not in spec:
                raise SystemExit("--slot must be <id>=<path>: %s" % spec)
            k, v = spec.split("=", 1)
            slot_id = int(k)
            mapping[slot_id] = load_pcm_file(v)
        pack = build_sound_pack(mapping)
        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        with open(args.output, "wb") as f:
            f.write(pack)
        info = inspect_sound_pack(pack)
        info["output"] = os.path.abspath(args.output)
        print(json.dumps(info, ensure_ascii=False, indent=2))
    elif args.cmd == "inspect":
        with open(args.file, "rb") as f:
            data = f.read()
        print(json.dumps(inspect_sound_pack(data), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
