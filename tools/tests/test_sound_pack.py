import os
import struct
import sys
import tempfile
import unittest
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "tools"))

import sound_pack as SP
import fs_probe_test as FPT


class SoundPackTests(unittest.TestCase):
    def test_build_and_inspect_roundtrip(self):
        chime = SP.make_demo_chime_pcm()
        short_click = struct.pack("<200h", *([5000, -5000] * 100))
        pack = SP.build_sound_pack({20: short_click, 1: chime})
        info = SP.inspect_sound_pack(pack)
        self.assertTrue(info["ok"])
        self.assertEqual(info["magic"], "LMXTSND1")
        self.assertEqual(info["entryCount"], 2)
        self.assertEqual([e["slotId"] for e in info["entries"]], [1, 20])
        self.assertEqual(info["entries"][0]["expectedStockVa"], hex(0x06AA3180))
        self.assertEqual(info["entries"][1]["expectedStockVa"], hex(0x06AB8480))
        self.assertEqual(info["entries"][0]["tailBytes"], SP.TAIL_BYTES)

    def test_wav_conversion_resamples_stereo_to_44100_mono(self):
        with tempfile.TemporaryDirectory() as tmp:
            wav_path = os.path.join(tmp, "stereo_22k.wav")
            with wave.open(wav_path, "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(22050)
                frames = struct.pack("<200h", *([10000, -10000] * 100))
                wf.writeframes(frames)
            pcm = SP.load_pcm_file(wav_path)
            # 100 stereo frames at 22050 Hz -> ~200 mono samples at 44100 Hz -> 400 bytes
            self.assertEqual(len(pcm), 400)
            # Left=+10000, Right=-10000 averages to 0
            self.assertEqual(pcm, b"\x00" * 400)

    def test_inspect_rejects_corrupted_crc_and_nonzero_tail(self):
        pack = bytearray(SP.build_sound_pack({1: SP.make_demo_chime_pcm()}))
        # Flip one byte in PCM -> CRC must reject
        bad_crc = bytearray(pack)
        bad_crc[-3000] ^= 0xFF
        with self.assertRaises(ValueError):
            SP.inspect_sound_pack(bytes(bad_crc))

        # Corrupt trailing zero guard and recompute CRC -> tail guard check must reject
        bad_tail = bytearray(pack)
        bad_tail[-1] = 0x55
        import zlib
        struct.pack_into("<I", bad_tail, 0x18, zlib.crc32(bad_tail[SP.HEADER_SIZE:]) & 0xFFFFFFFF)
        with self.assertRaises(ValueError):
            SP.inspect_sound_pack(bytes(bad_tail))

    def test_prepare_stage1_test_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            written = SP.prepare_stage1_test_files(tmp)
            self.assertEqual(len(written), 2)
            for p in written:
                with open(p, "rb") as f:
                    self.assertEqual(f.read(), SP.TEST_FILE_MAGIC)

    def test_probe_decoders(self):
        raw1 = struct.pack("<12I", 0xF5010002, 0, 0x08AA1234, 0xFFFFFFFF, 0, 0, 1, 0xFFFFFFFE, 0, 0, 16, 0) + SP.TEST_FILE_MAGIC
        d1 = FPT.decode_stage1(raw1)
        self.assertTrue(d1["passed"])
        self.assertEqual(d1["winning_drive"], 0)
        self.assertEqual(d1["winning_path"], "\\LUMIX_TEST.BIN")

        raw2 = struct.pack("<12I", 0x534E4402, 0, 0, 0, 0, 0, 40960, 40960, 0x12345678, 0x12345678, 2, 20)
        d2 = FPT.decode_stage2(raw2)
        self.assertTrue(d2["passed"])
        self.assertEqual(d2["status"], "ok")
        self.assertEqual(d2["patched_count"], 2)


if __name__ == "__main__":
    unittest.main()
