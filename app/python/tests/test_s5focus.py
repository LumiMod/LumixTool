"""RAM safety tests, independent of Windows/WinUSB and camera hardware."""
import contextlib
import io
import json
import os
import runpy
import struct
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import s5focus as focus


class FakeService:
    def __init__(self):
        self.memory = {}
        self.reads = []
        self.writes = []
        self.closed = False

    def put(self, address, data):
        self.memory.update((address + i, value) for i, value in enumerate(data))

    def get(self, address, size):
        return bytes(self.memory.get(address + i, 0x55) for i in range(size))

    def exchange(self, address):
        assert address % 1024 == 0
        self.reads.append(address)
        return b'\x01\x00\xff\x05' + self.get(address, 1024) + b'\x00\x00'

    def exchange_write(self, item):
        address, value = item
        self.writes.append(item)
        self.put(address, struct.pack('<H', value))
        ack = bytearray(16)
        ack[0], ack[2] = 0x08, 0xFF
        ack[14] = sum(ack[1:14]) & 0xFF
        return bytes(ack)

    def close(self):
        self.closed = True


def stock_entry(index, addr=0x06A97580, samples=14464):
    raw = bytearray(32)
    struct.pack_into('<II', raw, 0, index, addr)
    struct.pack_into('<I', raw, 0x14, samples)
    struct.pack_into('<I', raw, 0x1C, 1)
    return bytes(raw)


def seed_verified_camera(svc, version=0x0290):
    """Firmware 2.90 body version and a plausible stock sound table."""
    svc.put(focus.VERSION_ADDR, struct.pack('<H', version))
    for i in range(focus.SLOT_COUNT):
        svc.put(focus.TBL + i * 32, stock_entry(i, 0x06A97580 + i * 0x1000))


class SlotTests(unittest.TestCase):
    def setUp(self):
        self.svc = FakeService()
        seed_verified_camera(self.svc)
        self.transport = types.SimpleNamespace(
            build_0x5c=lambda addr: addr,
            build_0x9c=lambda addr, value: (addr, value),
            Service=lambda **kwargs: self.svc,
        )
        self.patcher = patch.object(focus, 'S', self.transport)
        self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.pcm = os.path.join(self.directory.name, 'test.pcm')
        with open(self.pcm, 'wb') as target:
            target.write(b'\x01\x00\xff\x7f')

    def test_header_is_exactly_16_bytes_and_rejects_invalid_headers(self):
        raw = focus.encode_header(7, 132300)
        self.assertEqual(raw, b'LMXTSLOT' + struct.pack('<II', 7, 132300))
        self.assertEqual(focus.decode_header(raw), (7, 132300))
        for invalid in [raw[:15], b'X' + raw[1:],
                        b'LMXTSLOT' + struct.pack('<II', 28, 2),
                        b'LMXTSLOT' + struct.pack('<II', 1, 0),
                        b'LMXTSLOT' + struct.pack('<II', 1, 132301)]:
            self.assertIsNone(focus.decode_header(invalid))
        for samples in [0, -1, 132301, 1.5, True]:
            with self.assertRaises(ValueError):
                focus.encode_header(7, samples)

    def test_alignment_range_and_span_validate_before_opening_device(self):
        for addr in [0x8EFFFC00, 0x8F800000, 0x8F084100, 0x8F000001, True, 1.5]:
            with self.subTest(addr=addr), patch.object(self.transport, 'Service') as service:
                with self.assertRaises(ValueError):
                    focus.cmd_apply(self.pcm, 2, 1, addr)
                service.assert_not_called()
        with self.assertRaises(ValueError):
            focus.validate_region(0x8F7FFC00, 1)
        with self.assertRaises(ValueError):
            focus.validate_region(0x8F7FF400, 505)
        self.assertEqual(focus.validate_region(0x8F7FF400, 504), 0x8F7FF400)
        self.assertEqual(self.svc.reads, [])
        self.assertEqual(self.svc.writes, [])

    def test_exact_span_all_55_is_accepted_tail_zeroed_and_beyond_ignored(self):
        addr = 0x8F000000
        beyond = addr + 20 + focus.TAIL_BYTES
        self.svc.put(beyond, b'\xAB')
        with contextlib.redirect_stdout(io.StringIO()):
            focus.cmd_apply(self.pcm, 2, 1, addr)
        self.assertEqual(self.svc.get(addr, 16), focus.encode_header(1, 2))
        self.assertEqual(self.svc.get(addr + 16, 4), b'\x01\x00\xff\x7f')
        self.assertEqual(self.svc.get(addr + 20, focus.TAIL_BYTES), b'\x00' * focus.TAIL_BYTES)
        self.assertEqual(self.svc.get(beyond, 1), b'\xAB')

    def test_foreign_header_in_tail_guard_block_refuses_before_any_write(self):
        addr = 0x8F000000
        self.svc.put(addr + 1024, focus.encode_header(6, 2))
        with self.assertRaises(focus.RegionNotFree):
            focus.cmd_apply(self.pcm, 2, 1, addr)
        self.assertEqual(self.svc.writes, [])

    def test_stale_bytes_are_overwritten(self):
        addr = 0x8F000000
        self.svc.put(addr, b'stale data from an earlier boot')
        with contextlib.redirect_stdout(io.StringIO()):
            focus.cmd_apply(self.pcm, 2, 20, addr)
        self.assertEqual(self.svc.get(addr, 16), focus.encode_header(20, 2))
        self.assertEqual(self.svc.get(addr + 16, 4), b'\x01\x00\xff\x7f')

    def test_other_entry_header_refuses_before_any_write(self):
        addr = 0x8F000000
        self.svc.put(addr, focus.encode_header(5, 2))
        with self.assertRaises(focus.RegionNotFree) as raised:
            focus.cmd_apply(self.pcm, 2, 20, addr)
        self.assertEqual(str(raised.exception), 'region not free')
        self.assertEqual(raised.exception.address, '0x8F000000')
        self.assertEqual(self.svc.writes, [])
        self.assertTrue(self.svc.closed)
        # Firmware/table checks read first; the guard read of the span comes last.
        self.assertEqual(self.svc.reads[-1], addr)

    def test_same_owner_may_shrink_rewrite_or_grow(self):
        addr = 0x8F001000
        for old_samples in [1, 2, 10]:
            self.svc.put(addr, focus.encode_header(3, old_samples))
            self.svc.put(addr + 16, b'\xAA' * 40)
            with contextlib.redirect_stdout(io.StringIO()):
                focus.write_pcm(self.svc, self.pcm, 2, 3, addr)
            self.assertEqual(self.svc.get(addr, 16), focus.encode_header(3, 2))

    def test_other_index_header_refused_and_invalid_header_is_stale_data(self):
        addr = 0x8F001000
        self.svc.put(addr, focus.encode_header(2, 2))
        with self.assertRaises(focus.RegionNotFree):
            focus.write_pcm(self.svc, self.pcm, 2, 3, addr)
        self.assertEqual(self.svc.writes, [])
        for raw in [b'LMXTSLOT' + struct.pack('<II', 3, 0), b'LMXTSLOT' + struct.pack('<II', 3, 132301)]:
            self.svc.put(addr, raw)
            with contextlib.redirect_stdout(io.StringIO()):
                focus.write_pcm(self.svc, self.pcm, 2, 3, addr)
            self.assertEqual(self.svc.get(addr, 16), focus.encode_header(3, 2))

    def test_two_uploads_only_retarget_two_fields(self):
        for index, addr in [(1, 0x8F000000), (4, 0x8F000400)]:
            original = struct.pack('<8I', index, 0x06AA3180, 3, 4, 5, 14464, 7, 8)
            self.svc.put(focus.entry_addr(index), original)
            with contextlib.redirect_stdout(io.StringIO()) as output:
                focus.cmd_apply(self.pcm, 2, index, addr)
            lines = output.getvalue().splitlines()
            self.assertEqual(lines[0], 'PROGRESS 2 2')
            self.assertTrue(json.loads(lines[-1])['ok'])
            expected = bytearray(original)
            struct.pack_into('<I', expected, 4, addr + 16 - 0x80000000)
            struct.pack_into('<I', expected, 0x14, 4)  # +0x14 is PCM bytes: 2 samples
            self.assertEqual(self.svc.get(focus.entry_addr(index), 32), expected)

    def test_retarget_interruption_rolls_back_or_reports_unrecovered(self):
        original = stock_entry(1, 0x06AA3180, 14464)
        self.svc.put(focus.entry_addr(1), original)
        size_addr = focus.entry_addr(1) + 0x14
        orig_exchange_write = self.svc.exchange_write
        failed_once = {'done': False}

        def fail_on_size_once(frame):
            addr, _ = frame
            if addr == size_addr and not failed_once['done']:
                failed_once['done'] = True
                raise RuntimeError('USB timeout during length write')
            return orig_exchange_write(frame)

        self.svc.exchange_write = fail_on_size_once
        with contextlib.redirect_stdout(io.StringIO()) as output:
            focus.cmd_apply(self.pcm, 2, 1, 0x8F000000)
        res = json.loads(output.getvalue().splitlines()[-1])
        self.assertFalse(res['ok'])
        self.assertTrue(res['recovered'])
        self.assertFalse(res['unrecovered'])
        self.assertEqual(self.svc.get(focus.entry_addr(1), 32), original)

        # Now fail both the size write and rollback writes to verify unrecovered reporting.
        in_retarget = {'failed': False}

        def fail_permanently_on_size(frame):
            addr, _ = frame
            if addr == size_addr:
                in_retarget['failed'] = True
            if in_retarget['failed']:
                raise RuntimeError('USB disconnected')
            return orig_exchange_write(frame)

        self.svc.exchange_write = fail_permanently_on_size
        with contextlib.redirect_stdout(io.StringIO()) as output:
            focus.cmd_apply(self.pcm, 2, 1, 0x8F000400)
        res2 = json.loads(output.getvalue().splitlines()[-1])
        self.assertFalse(res2['ok'])
        self.assertFalse(res2['recovered'])
        self.assertTrue(res2['unrecovered'])

    def test_read_failure_and_invalid_pcm_never_write(self):
        with self.assertRaises(RuntimeError):
            focus.write_pcm(self.svc, self.pcm, 3, 2, 0x8F000000)
        self.svc.exchange = lambda addr: b'bad frame'
        with self.assertRaises(RuntimeError):
            focus.write_pcm(self.svc, self.pcm, 2, 2, 0x8F000000)
        self.assertEqual(self.svc.writes, [])

    def test_restore_id_round_trips_saved_entry(self):
        raw = stock_entry(27, 0x06BB8500, 22400)
        self.svc.put(focus.entry_addr(27), stock_entry(27, 0x0F000010, 2))
        with contextlib.redirect_stdout(io.StringIO()) as output:
            focus.cmd_restore_id(27, raw.hex())
        self.assertTrue(json.loads(output.getvalue())['ok'])
        self.assertEqual(self.svc.get(focus.entry_addr(27), 32), raw)
        self.assertEqual(len(self.svc.writes), 16)

    def cli(self, arguments):
        with patch.dict(sys.modules, {'s5svc': self.transport}), \
                patch.object(sys, 'argv', ['s5focus.py'] + arguments), \
                contextlib.redirect_stdout(io.StringIO()) as output:
            runpy.run_path(focus.__file__, run_name='__main__')
        return output.getvalue().splitlines()

    def test_cli_region_error_is_one_json_line_and_no_writes(self):
        self.svc.put(0x8F000000, focus.encode_header(5, 2))  # owned by another entry
        lines = self.cli(['apply-slot', '20', self.pcm, '2', '0x8F000000'])
        self.assertEqual(len(lines), 1)
        self.assertEqual(json.loads(lines[0]), {
            'ok': False, 'error': 'region not free', 'address': '0x8F000000',
        })
        self.assertEqual(self.svc.writes, [])

    def test_all_cli_apply_commands_require_explicit_region(self):
        for command in ['apply', 'apply-id', 'apply-slot']:
            arguments = [command] + ([] if command == 'apply' else ['1']) + [self.pcm, '2']
            lines = self.cli(arguments)
            self.assertEqual(len(lines), 1)
            self.assertFalse(json.loads(lines[0])['ok'])
            self.assertEqual(self.svc.writes, [])
        for command, index, addr in [('apply', 1, '0x8F000000'), ('apply-id', 4, '0x8F000400')]:
            arguments = [command] + ([] if command == 'apply' else [str(index)]) + [self.pcm, '2', addr]
            self.assertTrue(json.loads(self.cli(arguments)[-1])['ok'])
            self.assertEqual(self.svc.get(int(addr, 0), 16), focus.encode_header(index, 2))

    def test_scan_is_read_only_and_merges_runs(self):
        self.svc.put(0x8F000400, bytes(1024))
        self.svc.put(0x8F000800, focus.encode_header(1, 2))
        self.svc.put(0x8F000C00, b'X')
        with contextlib.redirect_stdout(io.StringIO()) as output:
            focus.cmd_scan(0x8F000000, 5 * 1024)
        result = json.loads(output.getvalue().splitlines()[-1])
        self.assertEqual([r['kind'] for r in result['runs']],
                         ['free-0x55', 'zero', 'lumixtool', 'data', 'free-0x55'])
        self.assertEqual(self.svc.writes, [])
        self.assertTrue(self.svc.closed)
        self.assertEqual(output.getvalue().splitlines()[0], 'PROGRESS 5 5')


class FirmwareGateTest(unittest.TestCase):
    setUp = SlotTests.setUp
    cli = SlotTests.cli

    def assert_refused(self, args, message):
        before = list(self.svc.writes)
        lines = self.cli(args)
        result = json.loads(lines[-1])
        self.assertFalse(result['ok'])
        self.assertIn(message, result['error'])
        self.assertEqual(self.svc.writes, before)

    def test_unverified_body_version_blocks_every_write(self):
        self.svc.put(focus.VERSION_ADDR, struct.pack('<H', 0x0280))
        self.assert_refused(['apply-slot', '1', self.pcm, '2', '0x8F000000'], 'body version 0x0280')
        self.assert_refused(['restore'], 'body version 0x0280')
        self.assert_refused(['restore-id', '1', stock_entry(1).hex()], 'body version 0x0280')

    def test_unexpected_sound_table_blocks_writes(self):
        self.svc.put(focus.TBL + 5 * 32, stock_entry(9))
        self.assert_refused(['apply-slot', '1', self.pcm, '2', '0x8F000000'], 'entry 5 has id 9')
        self.svc.put(focus.TBL + 5 * 32, stock_entry(5, addr=0x12345678))
        self.assert_refused(['apply-slot', '1', self.pcm, '2', '0x8F000000'], 'unexpected address 0x12345678')

    def test_table_patched_by_older_builds_is_still_accepted(self):
        self.svc.put(focus.TBL + 32, stock_entry(1, addr=0x0B5B0110, samples=4))
        self.assertIsNone(focus.table_problem(self.svc.get(focus.TBL, 28 * 32)))

    def test_restore_id_only_accepts_stock_entries_for_that_index(self):
        with self.assertRaises(ValueError):
            focus.cmd_restore_id(1, stock_entry(2).hex())
        with self.assertRaises(ValueError):
            focus.cmd_restore_id(1, stock_entry(1, addr=0x0F000010).hex())
        self.assertEqual(self.svc.writes, [])

    def test_status_reports_whether_writing_is_allowed(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            focus.cmd_status()
        self.assertTrue(json.loads(out.getvalue().splitlines()[-1])['verified'])
        self.svc.put(focus.VERSION_ADDR, struct.pack('<H', 0x0280))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            focus.cmd_status()
        result = json.loads(out.getvalue().splitlines()[-1])
        self.assertFalse(result['verified'])
        self.assertEqual(result['body_version'], '0x0280')


class UnlockTests(unittest.TestCase):
    setUp = SlotTests.setUp
    cli = SlotTests.cli

    def seed_unlock(self, unlocked=False, cinema=False, pb2='stock', live0=0x0092):
        for addr, allowed in focus.SIG_CHECKS:
            self.svc.put(addr, struct.pack('<H', allowed[0]))
        for addr, expected in focus.HOOK_BOUNDARY_CHECKS:
            self.svc.put(addr, struct.pack('<H', expected))
        for k, val in enumerate(focus.FLASH_HOOK_REGION_STOCK):
            self.svc.put(focus.FLASH_HOOK_REGION_ADDR + k * 2, struct.pack('<H', val))
        for addr, unlock_value, stock_value in focus.UNLOCK_PATCHES:
            self.svc.put(addr, struct.pack('<H', unlock_value if unlocked else stock_value))
        for addr, unlock_value, stock_value in focus.CINEMA_PATCHES:
            self.svc.put(addr, struct.pack('<H', unlock_value if cinema else stock_value))
        self.svc.put(focus.LIVE_UI_BASE, struct.pack('<H', live0))
        if pb2 == 'stock':
            pb2_head = focus.make_stock_pb2()
        elif pb2 == 'installed_standard':
            pb2_head = focus.build_postboot2_image(False)
        elif pb2 == 'installed_cinema':
            pb2_head = focus.build_postboot2_image(True)
        elif pb2 == 'unknown':
            pb2_head = b'\x12' * 2048
        else:
            raise ValueError(pb2)
        self.svc.put(focus.PB2_RAM_BASE, pb2_head + b'\xFF' * (focus.PB2_SIZE - len(pb2_head)))

    def test_inspect_reports_stock_then_fully_unlocked_with_cinema(self):
        self.seed_unlock()
        before = focus.inspect_unlock(self.svc)
        self.assertTrue(before['supported'])
        self.assertFalse(before['unlocked'])
        self.assertFalse(before['ramUnlocked'])
        self.assertFalse(before['cinemaMode'])
        self.assertTrue(before['stock'])
        self.assertEqual(before['pb2State'], 'stock')
        self.assertEqual(before['unlockedWords'], 0)
        self.assertEqual(before['verifiedAnchors'], len(focus.SIG_CHECKS))

        with contextlib.redirect_stdout(io.StringIO()) as output:
            result = focus.apply_unlock(self.svc, True, cinema=True)
        self.assertTrue(result['ok'])
        self.assertTrue(result['unlocked'])
        self.assertTrue(result['cinemaMode'])
        self.assertEqual(result['verifiedWords'], len(focus.UNLOCK_PATCHES) + len(focus.CINEMA_PATCHES))
        self.assertTrue(output.getvalue().splitlines()[-1].startswith('PROGRESS '))

        after = focus.inspect_unlock(self.svc)
        self.assertTrue(after['supported'])
        self.assertTrue(after['unlocked'])
        self.assertTrue(after['ramUnlocked'])
        self.assertTrue(after['cinemaMode'])
        self.assertTrue(after['ramCinema'])
        self.assertTrue(after['fullyUnlocked'])
        self.assertFalse(after['stock'])
        self.assertEqual(after['unlockedWords'], len(focus.UNLOCK_PATCHES))
        self.assertEqual(after['cinemaWords'], len(focus.CINEMA_PATCHES))
        self.assertEqual(self.svc.get(focus.CAP_WORD_ADDR, 2), struct.pack('<H', 0x2000))
        self.assertEqual(self.svc.get(0x866ACC9C, 2), struct.pack('<H', 0xBF00))
        self.assertEqual(self.svc.get(0x8664425C, 2), struct.pack('<H', 0xBF00))
        self.assertEqual(self.svc.get(focus.NEW_NTSC_UI, 2), struct.pack('<H', 0x00ED))
        self.assertEqual(self.svc.get(focus.NEW_PAL_UI, 2), struct.pack('<H', 0x00F3))
        self.assertEqual(self.svc.get(focus.LIVE_UI_BASE, 2), struct.pack('<H', 0x00ED))
        for addr, unlock_value, _stock_value in focus.UNLOCK_PATCHES + focus.CINEMA_PATCHES:
            self.assertEqual(self.svc.get(addr, 2), struct.pack('<H', unlock_value), '0x%08X' % addr)

    def test_restore_writes_stock_values_and_clears_cinema_and_live_ui(self):
        self.seed_unlock(unlocked=True, cinema=True, live0=0x00ED)
        with contextlib.redirect_stdout(io.StringIO()):
            result = focus.apply_unlock(self.svc, False)
        self.assertFalse(result['unlocked'])
        self.assertFalse(result['cinemaMode'])
        for addr, _unlock_value, stock_value in focus.UNLOCK_PATCHES + focus.CINEMA_PATCHES:
            self.assertEqual(self.svc.get(addr, 2), struct.pack('<H', stock_value), '0x%08X' % addr)
        self.assertEqual(self.svc.get(focus.LIVE_UI_BASE, 2), struct.pack('<H', 0x0092))
        info = focus.inspect_unlock(self.svc)
        self.assertFalse(info['unlocked'])
        self.assertFalse(info['cinemaMode'])
        self.assertTrue(info['stock'])

    def test_signature_mismatch_refuses_before_any_write(self):
        self.seed_unlock()
        self.svc.put(0x86F15E84, struct.pack('<H', 0x0000))
        with self.assertRaises(focus.UnsupportedFirmware):
            focus.apply_unlock(self.svc, True)
        self.assertEqual(self.svc.writes, [])
        info = focus.inspect_unlock(self.svc)
        self.assertFalse(info['supported'])
        self.assertIn('0x86F15E84', info['error'])

    def test_flash_stage_verify_cancel_and_unknown_pb2_refusal(self):
        self.seed_unlock()
        with contextlib.redirect_stdout(io.StringIO()):
            staged = focus.stage_flash_unlock(self.svc, 'install', cinema=True)
        self.assertTrue(staged['ok'])
        self.assertTrue(staged['staged'])
        self.assertTrue(staged['cinemaMode'])
        self.assertEqual(
            struct.unpack_from('<HH', self.svc.get(focus.FLASH_HOOK_ADDR, 4), 0),
            focus.FLASH_HOOK_PATCH,
        )

        # Before camera opens Rec Quality menu, ran == 0 -> returns notTriggered without disarming
        not_yet = focus.verify_flash_unlock(self.svc, 'install', cinema=True)
        self.assertFalse(not_yet['ok'])
        self.assertTrue(not_yet['notTriggered'])
        self.assertEqual(
            struct.unpack_from('<HH', self.svc.get(focus.FLASH_HOOK_ADDR, 4), 0),
            focus.FLASH_HOOK_PATCH,
        )

        # Simulate camera running FLASH_STUB: copy SRC_RAM -> PB2_RAM_BASE & RB_RAM, write ran=1, wrc=0, rrc=0
        staged_img = self.svc.get(focus.FLASH_SRC_RAM, 2048)
        self.svc.put(focus.FLASH_RB_RAM, staged_img)
        self.svc.put(focus.PB2_RAM_BASE, staged_img)
        self.svc.put(focus.FLASH_STATUS_ADDR, struct.pack('<5I', 1, 0, 0, 0x44414F4C, 0x076E7000))

        with contextlib.redirect_stdout(io.StringIO()):
            verified = focus.verify_flash_unlock(self.svc, 'install', cinema=True)
        self.assertTrue(verified['ok'])
        self.assertTrue(verified['verified'])
        self.assertEqual(
            struct.unpack_from('<HH', self.svc.get(focus.FLASH_HOOK_ADDR, 4), 0),
            focus.FLASH_HOOK_STOCK,
        )

        after = focus.inspect_unlock(self.svc)
        self.assertEqual(after['pb2State'], 'installed_cinema')
        self.assertTrue(after['permanentInstalled'])
        self.assertTrue(after['permanentCinema'])
        self.assertTrue(after['unlocked'])
        self.assertTrue(after['cinemaMode'])

        # Cancel flow disarms hook cleanly
        with contextlib.redirect_stdout(io.StringIO()):
            focus.stage_flash_unlock(self.svc, 'uninstall', cinema=False)
        cancelled = focus.cancel_flash_unlock(self.svc)
        self.assertTrue(cancelled['ok'])
        self.assertEqual(
            struct.unpack_from('<HH', self.svc.get(focus.FLASH_HOOK_ADDR, 4), 0),
            focus.FLASH_HOOK_STOCK,
        )

        # Unknown postboot2 refuses flash staging before any write, while RAM unlock stays allowed
        self.seed_unlock(pb2='unknown')
        self.svc.writes.clear()
        with self.assertRaises(focus.UnsupportedFirmware):
            focus.stage_flash_unlock(self.svc, 'install', cinema=False)
        self.assertEqual(self.svc.writes, [])
        info = focus.inspect_unlock(self.svc)
        self.assertTrue(info['supported'])
        self.assertFalse(info['pb2Supported'])
        self.assertEqual(info['pb2State'], 'unknown')

    def test_status_reports_unlock_readiness(self):
        self.seed_unlock()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            focus.cmd_status()
        result = json.loads(out.getvalue().splitlines()[-1])
        self.assertTrue(result['unlock']['supported'])
        self.assertFalse(result['unlock']['unlocked'])
        self.assertTrue(result['unlock']['stock'])
        self.assertEqual(result['unlock']['pb2State'], 'stock')

    def test_cli_set_unlock_round_trips_and_rejects_bad_arguments(self):
        self.seed_unlock()
        lines = self.cli(['set-unlock', '1', '1'])
        res = json.loads(lines[-1])
        self.assertTrue(res['ok'])
        self.assertTrue(res['cinemaMode'])
        self.assertEqual(self.svc.get(focus.CAP_WORD_ADDR, 2), struct.pack('<H', 0x2000))
        self.assertEqual(self.svc.get(0x86514FBC, 2), struct.pack('<H', 0xE006))
        lines = self.cli(['set-unlock', '0'])
        self.assertTrue(json.loads(lines[-1])['ok'])
        self.assertEqual(self.svc.get(focus.CAP_WORD_ADDR, 2), struct.pack('<H', 0x4628))
        self.assertEqual(self.svc.get(0x86514FBC, 2), struct.pack('<H', 0xD006))
        for bad in (['set-unlock', '2'], ['set-unlock'], ['set-unlock', '1', '9'], ['flash-stage', 'bad'], ['flash-cancel', 'install']):
            result = json.loads(self.cli(bad)[-1])
            self.assertFalse(result['ok'])

    def test_ram_unlocked_requires_complete_pointers_and_pb2_read_error_keeps_ram_supported(self):
        self.seed_unlock(unlocked=True)
        # Half-restore NTSC whitelist pointer (low halfword stock 0x5E30, high halfword unlocked 0x870D)
        self.svc.put(0x86462C34, struct.pack('<H', 0x5E30))
        info = focus.inspect_unlock(self.svc)
        self.assertTrue(info['supported'])
        self.assertFalse(info['ramUnlocked'])
        self.assertTrue(info['partial'])

        # Failure reading postboot2 must only disable Flash, leaving RAM unlock supported
        self.seed_unlock(unlocked=False)
        orig_read_bytes = focus.read_bytes

        def fail_pb2(svc, addr, length):
            if addr == focus.PB2_RAM_BASE:
                raise RuntimeError('simulated pb2 read error')
            return orig_read_bytes(svc, addr, length)

        focus.read_bytes = fail_pb2
        try:
            pb2_err_info = focus.inspect_unlock(self.svc)
        finally:
            focus.read_bytes = orig_read_bytes
        self.assertTrue(pb2_err_info['supported'])
        self.assertFalse(pb2_err_info['pb2Supported'])
        self.assertIn('simulated pb2 read error', pb2_err_info['pb2Error'])

    def test_flash_safety_recovery_trampoline_halfhook_retry_and_cancel_guard(self):
        # 1. cancel_flash_unlock verifies anchors and writes ZERO bytes when clean
        self.seed_unlock()
        self.svc.writes.clear()
        clean_res = focus.cancel_flash_unlock(self.svc)
        self.assertTrue(clean_res['ok'])
        self.assertFalse(clean_res['cancelled'])
        self.assertTrue(clean_res['alreadyClean'])
        self.assertEqual(self.svc.writes, [])

        # Bad anchor -> cancel refuses without writing
        self.svc.put(0x86F15E84, struct.pack('<H', 0x0000))
        self.svc.writes.clear()
        with self.assertRaises(focus.UnsupportedFirmware):
            focus.cancel_flash_unlock(self.svc)
        self.assertEqual(self.svc.writes, [])

        # 2. Existing permanent trampoline stays intact if image readback fails during stage
        self.seed_unlock(pb2='installed_standard')
        for k, val in enumerate(focus.FLASH_HOOK_REGION_TRAMP):
            self.svc.put(focus.FLASH_HOOK_REGION_ADDR + k * 2, struct.pack('<H', val))
        orig_read_bytes = focus.read_bytes

        def corrupt_src_rb(svc, addr, length):
            data = orig_read_bytes(svc, addr, length)
            if addr == focus.FLASH_SRC_RAM:
                return b'\x00' * length
            return data

        focus.read_bytes = corrupt_src_rb
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(RuntimeError):
                    focus.stage_flash_unlock(self.svc, 'install', cinema=True)
        finally:
            focus.read_bytes = orig_read_bytes
        got_region = struct.unpack_from('<4H', self.svc.get(focus.FLASH_HOOK_REGION_ADDR, 8), 0)
        self.assertEqual(got_region, focus.FLASH_HOOK_REGION_TRAMP)

        # 3. Failure on second hook halfword rolls back original trampoline, and partial_hook is recoverable
        orig_write_half = focus.write_half

        def fail_second_hook(svc, addr, val):
            if addr == focus.FLASH_HOOK_ADDR + 2 and val == focus.FLASH_HOOK_PATCH[1]:
                raise RuntimeError('usb disconnect on second hook halfword')
            return orig_write_half(svc, addr, val)

        focus.write_half = fail_second_hook
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(RuntimeError):
                    focus.stage_flash_unlock(self.svc, 'install', cinema=True)
        finally:
            focus.write_half = orig_write_half
        got_region = struct.unpack_from('<4H', self.svc.get(focus.FLASH_HOOK_REGION_ADDR, 8), 0)
        self.assertEqual(got_region, focus.FLASH_HOOK_REGION_TRAMP)

        # Simulate disconnected half-written hook on reconnect -> cancel cleans it safely
        self.seed_unlock()
        self.svc.put(focus.FLASH_HOOK_ADDR, struct.pack('<HH', focus.FLASH_HOOK_PATCH[0], focus.FLASH_HOOK_STOCK[1]))
        cleaned = focus.cancel_flash_unlock(self.svc)
        self.assertTrue(cleaned['ok'])
        self.assertTrue(cleaned['cancelled'])
        self.assertEqual(
            struct.unpack_from('<HH', self.svc.get(focus.FLASH_HOOK_ADDR, 4), 0),
            focus.FLASH_HOOK_STOCK,
        )

        # 4. Transient readback failure during verify preserves FLASH_STATUS_ADDR for retry,
        #    and cancel after trigger refuses with alreadyTriggered=True while preserving verify path
        self.seed_unlock()
        with contextlib.redirect_stdout(io.StringIO()):
            focus.stage_flash_unlock(self.svc, 'install', cinema=False)
        staged_img = self.svc.get(focus.FLASH_SRC_RAM, 2048)
        self.svc.put(focus.FLASH_RB_RAM, staged_img)
        self.svc.put(focus.PB2_RAM_BASE, staged_img)
        self.svc.put(focus.FLASH_STATUS_ADDR, struct.pack('<5I', 1, 0, 0, 0x44414F4C, 0x076E7000))

        # Cancel after trigger must NOT claim "not written" and must keep FLASH_STATUS_ADDR intact
        post_trigger_cancel = focus.cancel_flash_unlock(self.svc)
        self.assertFalse(post_trigger_cancel['ok'])
        self.assertTrue(post_trigger_cancel['alreadyTriggered'])
        # Hook is disarmed to prevent double write
        self.assertEqual(
            struct.unpack_from('<HH', self.svc.get(focus.FLASH_HOOK_ADDR, 4), 0),
            focus.FLASH_HOOK_STOCK,
        )

        # First verify attempt hits transient USB error reading FLASH_RB_RAM
        fail_once = {'flag': True}

        def flaky_rb(svc, addr, length):
            if addr == focus.FLASH_RB_RAM and fail_once['flag']:
                fail_once['flag'] = False
                raise RuntimeError('transient usb readback error')
            return orig_read_bytes(svc, addr, length)

        focus.read_bytes = flaky_rb
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(RuntimeError):
                    focus.verify_flash_unlock(self.svc, 'install', cinema=False)
        finally:
            focus.read_bytes = orig_read_bytes

        # Retry succeeds because FLASH_STATUS_ADDR & FLASH_RB_RAM were preserved!
        with contextlib.redirect_stdout(io.StringIO()):
            retried = focus.verify_flash_unlock(self.svc, 'install', cinema=False)
        self.assertTrue(retried['ok'])
        self.assertTrue(retried['verified'])


class UpdateBypassTests(unittest.TestCase):
    setUp = SlotTests.setUp
    cli = SlotTests.cli

    def seed_update_bypass(self, code=focus.UPD_CODE_STOCK, switch=focus.UPD_SWITCH_OFF,
                           menu_code=focus.UPD_MENU_CODE_STOCK, btn_item=0, btn_state=focus.UPD_MENU_GRAY,
                           gate1=1, gate3=1, gate4=0, gate5=0, gate6=0):
        for addr, val in focus.UPD_CODE_ANCHORS + focus.UPD_MENU_ANCHORS:
            self.svc.put(addr, struct.pack('<H', val))
        self.svc.put(focus.UPD_CODE_ADDR, struct.pack('<H', code))
        self.svc.put(focus.UPD_SWITCH_ADDR, struct.pack('<H', switch))
        self.svc.put(focus.UPD_MENU_CODE_ADDR, struct.pack('<H', menu_code))
        self.svc.put(focus.UPD_MENU_ITEM_ADDR, struct.pack('<H', btn_item))
        self.svc.put(focus.UPD_MENU_STATE_ADDR, bytes([btn_state, 0]))
        self.svc.put(focus.UPD_GATE1_BLOCK_ADDR, bytes([gate1, 0]))
        self.svc.put(focus.UPD_GATE2_USB_2C_ADDR, bytes([0, 0]))
        # Seed odd address UPD_GATE3_USB_2B_ADDR alongside known even neighbor 0xAB
        self.svc.put(focus.UPD_GATE3_USB_2B_ADDR - 1, bytes([0xAB, gate3]))
        self.svc.put(focus.UPD_GATE4_NET_EE0_ADDR, struct.pack('<I', gate4))
        self.svc.put(focus.UPD_GATE5_NET_EDC_ADDR, struct.pack('<I', gate5))
        self.svc.put(0x88CA96AC, struct.pack('<H', gate6))
        self.svc.put(focus.UPD_GATE7_LOCK_ADDR, bytes([0, 0]))

    def test_inspect_one_click_unlock_is_data_only_and_restores_completely(self):
        self.seed_update_bypass()
        self.svc.reads.clear()
        before = focus.inspect_update_bypass(self.svc, body_version=0x0290)
        self.assertTrue(before['supported'])
        self.assertFalse(before['readyToFlash'])
        self.assertFalse(before['verifyBypassed'])
        self.assertFalse(before['menuUnlocked'])
        self.assertFalse(before['canRestore'])
        self.assertEqual(len(before['blockingGates']), 2)
        self.assertEqual(before['safetyBlockingGates'], [])
        # Page-cached reads: <= 7 unique 1 KiB pages when body_version is passed (Gate 6 ignored)
        self.assertLessEqual(len(self.svc.reads), 7)

        with contextlib.redirect_stdout(io.StringIO()) as output:
            res = focus.apply_update_bypass(self.svc, True)
        self.assertTrue(res['ok'])
        self.assertEqual(output.getvalue().splitlines()[-1], 'PROGRESS 6 6')
        after = res['updateBypass']
        self.assertTrue(after['readyToFlash'])
        self.assertTrue(after['verifyBypassed'])
        self.assertTrue(after['switchOn'])
        self.assertTrue(after['menuUnlocked'])
        self.assertFalse(after['menuCodeUnlocked'])
        self.assertTrue(after['canRestore'])
        self.assertEqual(after['blockingGates'], [])
        self.assertEqual(self.svc.get(focus.UPD_SWITCH_ADDR, 2), struct.pack('<H', 1))
        # Never patches executable Thumb code 0x866924F4 (keeps Gate 4/5/6 active & zero I-Cache risk)
        self.assertEqual(self.svc.get(focus.UPD_MENU_CODE_ADDR, 2), struct.pack('<H', focus.UPD_MENU_CODE_STOCK))
        self.assertEqual(self.svc.get(focus.UPD_MENU_STATE_ADDR, 1), bytes([focus.UPD_MENU_ENABLED]))
        self.assertEqual(self.svc.get(focus.UPD_GATE3_USB_2B_ADDR - 1, 2), bytes([0xAB, 0]))

        with contextlib.redirect_stdout(io.StringIO()) as output:
            res2 = focus.apply_update_bypass(self.svc, False)
        self.assertTrue(res2['ok'])
        self.assertEqual(output.getvalue().splitlines()[-1], 'PROGRESS 3 3')
        restored = res2['updateBypass']
        self.assertFalse(restored['verifyBypassed'])
        self.assertFalse(restored['menuUnlocked'])
        self.assertFalse(restored['canRestore'])
        self.assertFalse(restored['readyToFlash'])
        self.assertEqual(restored['btnState'], focus.UPD_MENU_GRAY)
        self.assertEqual(self.svc.get(focus.UPD_SWITCH_ADDR, 2), struct.pack('<H', 0))
        self.assertEqual(self.svc.get(focus.UPD_MENU_STATE_ADDR, 1), bytes([focus.UPD_MENU_GRAY]))
        self.assertEqual(self.svc.get(focus.UPD_MENU_CODE_ADDR, 2), struct.pack('<H', focus.UPD_MENU_CODE_STOCK))

    def test_restore_clears_menu_unlocked_even_on_ecdsa_off_firmware_and_legacy_code_patch(self):
        self.seed_update_bypass(
            code=focus.UPD_CODE_ECDSA_ONLY,
            switch=focus.UPD_SWITCH_ON,
            menu_code=focus.UPD_MENU_CODE_UNLOCKED,
            btn_state=focus.UPD_MENU_ENABLED,
            gate1=0,
            gate3=0,
        )
        with contextlib.redirect_stdout(io.StringIO()):
            res = focus.apply_update_bypass(self.svc, False)
        restored = res['updateBypass']
        self.assertFalse(restored['menuUnlocked'])
        self.assertFalse(restored['menuCodeUnlocked'])
        self.assertFalse(restored['readyToFlash'])
        self.assertFalse(restored['canRestore'])
        self.assertEqual(self.svc.get(focus.UPD_MENU_CODE_ADDR, 2), struct.pack('<H', focus.UPD_MENU_CODE_STOCK))
        self.assertEqual(self.svc.get(focus.UPD_MENU_STATE_ADDR, 1), bytes([focus.UPD_MENU_GRAY]))

    def test_safety_gates_block_unlock_and_gate6_is_ignored(self):
        for kwargs in (
            {'gate4': 1},
            {'gate5': 2},
        ):
            with self.subTest(**kwargs):
                self.svc.writes.clear()
                self.seed_update_bypass(
                    switch=focus.UPD_SWITCH_ON,
                    menu_code=focus.UPD_MENU_CODE_UNLOCKED,
                    btn_state=focus.UPD_MENU_ENABLED,
                    gate1=0,
                    gate3=0,
                    **kwargs,
                )
                info = focus.inspect_update_bypass(self.svc)
                self.assertTrue(info['supported'])
                self.assertEqual(len(info['safetyBlockingGates']), 1)
                self.assertFalse(info['menuUnlocked'])
                self.assertFalse(info['readyToFlash'])
                with self.assertRaises(RuntimeError):
                    focus.apply_update_bypass(self.svc, True)
                self.assertEqual(self.svc.writes, [])

        # Gate 6 (0x88CA96AC & 0x0300) is ignored so USB-C power/connection state never blocks unlock
        self.svc.writes.clear()
        self.seed_update_bypass(gate6=0x0300)
        info = focus.inspect_update_bypass(self.svc)
        self.assertEqual(info['safetyBlockingGates'], [])
        self.assertFalse(any('88CA96AC' in g for g in info['blockingGates']))
        with contextlib.redirect_stdout(io.StringIO()):
            res = focus.apply_update_bypass(self.svc, True)
        self.assertTrue(res['ok'])
        self.assertTrue(res['updateBypass']['readyToFlash'])
        self.assertEqual(res['updateBypass']['blockingGates'], [])

    def test_anchor_mismatch_refuses_without_writing(self):
        self.seed_update_bypass(code=0x1234)
        with self.assertRaises(focus.UnsupportedFirmware):
            focus.apply_update_bypass(self.svc, True)
        self.assertEqual(self.svc.writes, [])

        self.seed_update_bypass(menu_code=0x9999)
        with self.assertRaises(focus.UnsupportedFirmware):
            focus.apply_update_bypass(self.svc, True)
        self.assertEqual(self.svc.writes, [])

        self.seed_update_bypass(btn_item=1)
        with self.assertRaises(focus.UnsupportedFirmware):
            focus.apply_update_bypass(self.svc, True)
        self.assertEqual(self.svc.writes, [])

        for anchor_addr, _expected in focus.UPD_CODE_ANCHORS + focus.UPD_MENU_ANCHORS:
            with self.subTest(anchor=hex(anchor_addr)):
                self.seed_update_bypass()
                self.svc.put(anchor_addr, struct.pack('<H', 0xDEAD))
                with self.assertRaises(focus.UnsupportedFirmware):
                    focus.apply_update_bypass(self.svc, True)
                self.assertEqual(self.svc.writes, [])

    def test_cli_set_update_bypass_and_status(self):
        self.seed_update_bypass()
        lines = self.cli(['status'])
        status = json.loads(lines[-1])
        self.assertTrue(status['updateBypass']['supported'])
        self.assertFalse(status['updateBypass']['readyToFlash'])

        lines = self.cli(['set-update-bypass', '1'])
        self.assertTrue(json.loads(lines[-1])['ok'])
        self.assertEqual(self.svc.get(focus.UPD_SWITCH_ADDR, 2), struct.pack('<H', 1))

        lines = self.cli(['set-update-bypass', '0'])
        self.assertTrue(json.loads(lines[-1])['ok'])
        self.assertEqual(self.svc.get(focus.UPD_SWITCH_ADDR, 2), struct.pack('<H', 0))
        self.assertEqual(self.svc.get(focus.UPD_MENU_STATE_ADDR, 1), bytes([focus.UPD_MENU_GRAY]))

        for bad in (['set-update-bypass', '2'], ['set-update-bypass']):
            self.assertFalse(json.loads(self.cli(bad)[-1])['ok'])


class DumpMemTests(unittest.TestCase):
    setUp = SlotTests.setUp
    cli = SlotTests.cli

    def test_dump_mem_writes_exact_bytes_sha256_and_never_writes_camera(self):
        self.svc.put(0x862E0000, b'CALIB_ADJ_DATA' + b'\x00' * 1010)
        self.svc.put(0x862E0400, b'\xA5' * 1024)
        out_path = os.path.join(self.directory.name, 'sub', 'eep_adj.bin')
        lines = self.cli(['dump-mem', '0x862E0000', '2048', out_path])
        self.assertEqual(lines[0], 'PROGRESS 2 2')
        res = json.loads(lines[-1])
        self.assertTrue(res['ok'])
        self.assertEqual(res['start'], '0x862E0000')
        self.assertEqual(res['end'], '0x862E0800')
        self.assertEqual(res['length'], 2048)
        self.assertEqual(res['body_version'], '0x0290')
        self.assertEqual(self.svc.writes, [])
        with open(out_path, 'rb') as fh:
            data = fh.read()
        self.assertEqual(len(data), 2048)
        self.assertTrue(data.startswith(b'CALIB_ADJ_DATA'))
        self.assertEqual(data[1024:], b'\xA5' * 1024)

    def test_dump_mem_require_v29_blocks_unverified_body_without_writing_file(self):
        self.svc.put(focus.VERSION_ADDR, struct.pack('<H', 0x0280))
        out_path = os.path.join(self.directory.name, 'cal_blocked', 'out.bin')
        lines = self.cli(['dump-mem', '0x862A0000', '2048', out_path, '1', '1'])
        res = json.loads(lines[-1])
        self.assertFalse(res['ok'])
        self.assertIn('0x0280', res['error'])
        self.assertFalse(os.path.exists(out_path))
        # General dump without require_v29 still succeeds on unverified firmware
        gen_path = os.path.join(self.directory.name, 'gen.bin')
        gen_lines = self.cli(['dump-mem', '0x862A0000', '2048', gen_path, '0', '0'])
        self.assertTrue(json.loads(gen_lines[-1])['ok'])
        self.assertTrue(os.path.exists(gen_path))

    def test_dump_mem_rejects_misaligned_or_out_of_dram_before_opening_device(self):
        out_path = os.path.join(self.directory.name, 'bad.bin')
        for start, length in [
            ('0x7FFFFC00', '1024'),
            ('0x862E0001', '1024'),
            ('0x862E0000', '0'),
            ('0x862E0000', '512'),
            ('0x9FFFFC00', '2048'),
            ('0x80000000', str(65 * 1024 * 1024)),
        ]:
            with patch.object(self.transport, 'Service') as service:
                lines = self.cli(['dump-mem', start, length, out_path])
                self.assertFalse(json.loads(lines[-1])['ok'])
                service.assert_not_called()


class LuminolPostboot2Tests(unittest.TestCase):
    setUp = SlotTests.setUp
    cli = SlotTests.cli

    def seed_luminol_camera(self, pb2_head=None, seed_opengate=True):
        seed_verified_camera(self.svc)
        if seed_opengate:
            for addr, allowed in focus.SIG_CHECKS:
                self.svc.put(addr, struct.pack('<H', allowed[0]))
            for addr, _u, stock in focus.UNLOCK_PATCHES:
                self.svc.put(addr, struct.pack('<H', stock))
            for addr, _u, stock in focus.CINEMA_PATCHES:
                self.svc.put(addr, struct.pack('<H', stock))
        for addr, allowed in focus.LUMINOL_CORE_ANCHORS:
            self.svc.put(addr, struct.pack('<H', allowed[0]))
        self.svc.put(focus.LUMINOL_HOOK1_ADDR, struct.pack('<HH', *focus.LUMINOL_HOOK1_STOCK))
        self.svc.put(focus.LUMINOL_HOOK2_ADDR, struct.pack('<HH', *focus.LUMINOL_HOOK2_STOCK))
        for k, val in enumerate(focus.FLASH_HOOK_REGION_STOCK):
            self.svc.put(focus.FLASH_HOOK_REGION_ADDR + k * 2, struct.pack('<H', val))
        pb2 = bytearray(b'\xFF' * focus.PB2_SIZE)
        head = pb2_head if pb2_head is not None else focus.make_stock_pb2()
        pb2[:len(head)] = head
        self.svc.put(focus.PB2_RAM_BASE, bytes(pb2))

    def simulate_menu_trigger(self):
        img = self.svc.get(focus.FLASH_SRC_RAM, 2048)
        self.svc.put(focus.PB2_RAM_BASE, img)
        self.svc.put(focus.FLASH_RB_RAM, img)
        self.svc.put(focus.FLASH_STATUS_ADDR, struct.pack('<5I', 1, 0, 0, 0x44414F4C, 0x076E7000))

    def test_luminol_image_sha256_and_classification(self):
        import hashlib
        img = focus.build_luminol_pb2_image()
        self.assertEqual(len(img), 2048)
        self.assertEqual(
            hashlib.sha256(img).hexdigest(),
            'ba279889f9710b32f3f26c312d4b593e3969cd7a99bc704654785ae69d7ed404',
        )
        # Verify v4 LOAD header targets 4-byte-aligned Online Manual 0x068A35A4..0x068A35B0
        magic, _b0, _b1, dst_s, dst_e, src_s, src_e, _pad = struct.unpack_from('<8I', img, 0)
        self.assertEqual((magic, dst_s, dst_e, src_s, src_e), (0x44414F4C, 0x068A35A4, 0x068A35B0, 0x076E7020, 0x076E702C))
        # Matches even when runtime telemetry bytes at 0x7E0..0x7EF are updated in RAM
        buf = bytearray(b'\xFF' * focus.PB2_SIZE)
        buf[:2048] = img
        buf[0x7E0:0x7F0] = b'LUM1\x01\x00\x00\x00\x02\x00\x00\x00\x03\x00\x00\x00'
        state, _ = focus.classify_pb2_bytes(bytes(buf))
        self.assertEqual(state, 'installed_luminol')

        # Legacy v1/v2 LOAD image carrying "LUM1" telemetry classifies as upgrade_luminol
        legacy = bytearray(buf)
        struct.pack_into('<I', legacy, 12, 0x06643680)
        legacy[0x200] ^= 0xFF
        state_upg, _ = focus.classify_pb2_bytes(bytes(legacy))
        self.assertEqual(state_upg, 'upgrade_luminol')

    def test_luminol_v4_thunk_uses_cached_low_va_except_stage1_destination(self):
        # Regression for the 2026-12-03 real-hardware freeze: code/state that is
        # fetched/accessed through the Cached Low-VA must be written through the
        # matching low alias (0x06xx/0x07xx). High-VA 0x86xx/0x87xx is Uncached,
        # bypasses L1-D/L2 and leaves stale L2 code lines behind (thunk re-entry).
        # The Stage-1 blob is executed via the High-VA 0x870FA000 hook, so its
        # copy destination must stay uncached.
        img = focus.build_luminol_pb2_image()
        expected = {
            0x0FC: 0x068A35A4,  # restore 12 B trampoline
            0x10C: 0x064759C6,  # soft-key hook site
            0x118: 0x06642F5C,  # physical-key hook site
            0x124: 0x076E7200,  # Stage-1 source
            0x128: 0x870FA000,  # Stage-1 destination (High-VA, executed uncached)
            0x130: 0x070FC000,  # S5BootstrapEnv clear
            0x138: 0x07200000,  # S5HP/SVPT state clear
            0x158: 0x076E77E0,  # install status record
        }
        for off, want in expected.items():
            self.assertEqual(struct.unpack_from('<I', img, off)[0], want, 'literal @0x%03X' % off)

    def test_luminol_pure_ram_lifecycle_and_live_active_guard(self):
        self.seed_luminol_camera()
        # Simulate cold stock 0xFF in BOOT_ENV / LOADER_LOCK / S5BootGuard
        self.svc.put(focus.LUMINOL_BOOT_ENV_ADDR, b'\xFF' * 64)
        self.svc.put(focus.LUMINOL_LOADER_LOCK_ADDR, b'\xFF' * 8)
        self.svc.put(focus.LUMINOL_BOOT_GUARD_ADDR, b'\xFF' * 16)

        before = focus.inspect_unlock(self.svc)
        self.assertEqual(before['ramLuminolState'], 'stock')
        self.assertFalse(before['ramLuminol'])

        # Enable Pure RAM via CLI
        lines = self.cli(['set-luminol-ram', '1'])
        res = json.loads(lines[-1])
        self.assertTrue(res['ok'])
        self.assertTrue(res['enabled'])
        self.assertEqual(res['state'], 'staged')
        self.assertEqual(res['loaderBytes'], 984)
        self.assertEqual(self.svc.get(focus.LUMINOL_STAGE1_ADDR, 984), focus.build_luminol_stage1_loader())
        self.assertEqual(self.svc.get(focus.LUMINOL_LOADER_LOCK_ADDR, 8), b'\x00' * 8)
        self.assertEqual(focus.inspect_unlock(self.svc)['ramLuminolState'], 'staged')

        # Disable Pure RAM before S5_DK.BIN loads -> restores stock hooks
        dlines = self.cli(['set-luminol-ram', '0'])
        dres = json.loads(dlines[-1])
        self.assertTrue(dres['ok'])
        self.assertEqual(dres['state'], 'stock')
        self.assertEqual(focus.inspect_luminol_ram(self.svc), 'stock')

        # Simulate S5_DK.BIN live in RAM (chaining dynamic hooks over 0x864759C6/0x86642F5C + SDK3 loaded=1)
        self.svc.put(focus.LUMINOL_HOOK1_ADDR, bytes.fromhex('92f0b1d7'))
        self.svc.put(focus.LUMINOL_HOOK2_ADDR, bytes.fromhex('c2f239db'))
        self.svc.put(focus.LUMINOL_BOOT_ENV_ADDR, struct.pack('<IIIb', focus.LUMINOL_ENV_MAGIC, 3, 0x34, 1) + b'\x00\x00\x00')
        self.assertEqual(focus.inspect_luminol_ram(self.svc), 'active')
        self.assertTrue(focus.inspect_unlock(self.svc)['ramLuminol'])

        # Re-enabling while active is a safe no-op; disabling refuses cleanly with battery-pull advice
        with contextlib.redirect_stdout(io.StringIO()):
            noop = focus.apply_luminol_ram(self.svc, True)
        self.assertTrue(noop['ok'])
        self.assertTrue(noop['alreadyActive'])
        with self.assertRaises(RuntimeError) as ctx:
            focus.apply_luminol_ram(self.svc, False)
        self.assertIn('拔出电池', str(ctx.exception))

    def test_luminol_stage_verify_uninstall_and_cli(self):
        self.seed_luminol_camera()
        before = focus.inspect_unlock(self.svc)
        self.assertTrue(before['supported'])
        self.assertTrue(before['luminolSupported'])
        self.assertFalse(before['permanentLuminol'])
        self.assertEqual(before['pb2State'], 'stock')

        # Install via CLI
        lines = self.cli(['flash-stage', 'install', '0', 'luminol'])
        staged = json.loads(lines[-1])
        self.assertTrue(staged['ok'])
        self.assertTrue(staged['staged'])
        self.assertEqual(staged['profile'], 'luminol')
        self.assertEqual(self.svc.get(focus.FLASH_SRC_RAM, 2048), focus.build_luminol_pb2_image())

        # Trigger camera menu & verify via CLI
        self.simulate_menu_trigger()
        vlines = self.cli(['flash-verify', 'install', '0', 'luminol'])
        verified = json.loads(vlines[-1])
        self.assertTrue(verified['ok'])
        self.assertTrue(verified['verified'])
        self.assertEqual(verified['profile'], 'luminol')

        # Inspect reports installed_luminol without polluting permanentInstalled (Open Gate)
        after = focus.inspect_unlock(self.svc)
        self.assertEqual(after['pb2State'], 'installed_luminol')
        self.assertTrue(after['permanentLuminol'])
        self.assertFalse(after['permanentInstalled'])

        # Uninstall back to stock
        with contextlib.redirect_stdout(io.StringIO()):
            u_stage = focus.stage_flash_unlock(self.svc, 'uninstall', False, 'luminol')
        self.assertTrue(u_stage['ok'])
        self.simulate_menu_trigger()
        with contextlib.redirect_stdout(io.StringIO()):
            u_ver = focus.verify_flash_unlock(self.svc, 'uninstall', False, 'luminol')
        self.assertTrue(u_ver['ok'])
        restored = focus.inspect_unlock(self.svc)
        self.assertEqual(restored['pb2State'], 'stock')
        self.assertFalse(restored['permanentLuminol'])

    def test_luminol_fallback_when_opengate_tables_modified(self):
        self.seed_luminol_camera(pb2_head=focus.build_luminol_pb2_image(), seed_opengate=False)
        info = focus.inspect_unlock(self.svc)
        self.assertFalse(info['supported'])
        self.assertTrue(info['luminolSupported'])
        self.assertEqual(info['pb2State'], 'installed_luminol')
        self.assertTrue(info['permanentLuminol'])
        # Can still cancel or uninstall cleanly using Luminol core anchors
        with contextlib.redirect_stdout(io.StringIO()):
            cancel = focus.cancel_flash_unlock(self.svc)
        self.assertTrue(cancel['ok'])
        self.assertTrue(cancel['alreadyClean'])


class StatusErrorTest(unittest.TestCase):
    def test_status_reports_why_the_device_could_not_be_opened(self):
        def refuse(**_kwargs):
            raise SystemExit("CreateFile failed for every 04DA:2370 instance")
        out = io.StringIO()
        with patch.object(focus, "protocol", return_value=types.SimpleNamespace(Service=refuse)), \
                contextlib.redirect_stdout(out):
            focus.cmd_status()
        result = json.loads(out.getvalue().strip().splitlines()[-1])
        self.assertFalse(result["connected"])
        self.assertIn("CreateFile failed", result["error"])


if __name__ == '__main__':
    unittest.main()
