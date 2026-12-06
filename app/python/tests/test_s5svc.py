"""Cross-platform and macOS IOKit unit tests for s5svc.py."""
import contextlib
import ctypes
import io
import os
import struct
import sys
import types
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import s5svc


class ProtocolTests(unittest.TestCase):
    def test_selftest_and_builders(self):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            s5svc.selftest()
        self.assertIn("selftest ok", buf.getvalue())

        frame38 = s5svc.build_0x38(0x3F80)
        self.assertEqual(len(frame38), 16)
        self.assertEqual(frame38[14], s5svc.frame_checksum(frame38))
        self.assertEqual(frame38[15], 0)

        frame5c = s5svc.build_0x5c(0x80000000)
        self.assertEqual(len(frame5c), 1030)
        self.assertEqual(frame5c[1028], s5svc.frame_checksum(frame5c))
        self.assertEqual(frame5c[1029], 0)

    def test_exchange_blocks_write_and_unlisted_opcodes(self):
        class DummySvc(s5svc._BaseService):
            settle = 0

            def ctrl(self, index):
                pass

            def write(self, data):
                raise AssertionError("write must not run on refused frame")

            def read(self, size):
                raise AssertionError("read must not run on refused frame")

        svc = DummySvc()
        write_frame = s5svc.build_0x9c(0x8F000000, 0x1234)
        with self.assertRaises(SystemExit) as ctx:
            svc.exchange(write_frame)
        self.assertIn("0x9C", str(ctx.exception))

        bad_op = bytearray(16)
        bad_op[0], bad_op[2], bad_op[3] = 0x08, 0xFF, 0x70
        bad_op[14] = s5svc.frame_checksum(bad_op)
        with self.assertRaises(SystemExit) as ctx:
            svc.exchange(bytes(bad_op))
        self.assertIn("0x70", str(ctx.exception))

    def test_build_0x9c_validates_alignment_and_diagnostic_cli_writes_refused(self):
        with self.assertRaises(ValueError):
            s5svc.build_0x9c(0x8F000001, 0x1234)
        with self.assertRaises(ValueError):
            s5svc.build_0x9c(-2, 0x1234)
        with self.assertRaises(ValueError):
            s5svc.build_0x9c(0x100000000, 0x1234)
        with self.assertRaises(ValueError):
            s5svc.build_0x9c(0x8F000000, 0x10000)

        for argv in (
            ["s5svc.py", "write16", "0x8F000000", "0x1234"],
            ["s5svc.py", "osfill", "0", "0", "1", "1", "0xFFFFFFFF"],
        ):
            with self.assertRaises(SystemExit) as ctx:
                s5svc.main(argv)
            self.assertIn("REFUSED", str(ctx.exception))

        with self.assertRaises(SystemExit):
            s5svc.cmd_write16(None, 0x8F000000, 0x1234)
        with self.assertRaises(SystemExit):
            s5svc.cmd_osfill(None, 0, 0, 1, 1, 0xFFFFFFFF)
        with self.assertRaises(SystemExit):
            s5svc.cmd_dim(None, 0x8F000000, [0x1234])


@unittest.skipUnless(sys.platform == "darwin", "macOS IOKit tests")
class DarwinIokitTests(unittest.TestCase):
    def test_iokit_ctypes_abi_layout(self):
        self.assertEqual(ctypes.sizeof(s5svc.CFUUIDBytes), 16)
        self.assertEqual(ctypes.sizeof(s5svc.IOUSBDevRequestTO), 32)
        self.assertEqual(ctypes.sizeof(s5svc.IOUSBFindInterfaceRequest), 8)
        self.assertEqual(ctypes.sizeof(s5svc.IOCFPlugInVTable), 64)
        self.assertEqual(ctypes.sizeof(s5svc.IOUSBDeviceVTable182), 296)
        self.assertEqual(ctypes.sizeof(s5svc.IOUSBInterfaceVTable182), 352)
        self.assertEqual(s5svc.IOUSBDeviceVTable182.DeviceRequestTO.offset, 240)
        self.assertEqual(s5svc.IOUSBInterfaceVTable182.WritePipeTO.offset, 320)

    def test_missing_device_raises_clean_system_exit(self):
        fake_cf = object()
        released = []
        fake_iokit = types.SimpleNamespace(IOObjectRelease=lambda obj: released.append(obj))
        with patch.object(s5svc, "_load_darwin_frameworks", return_value=(fake_cf, fake_iokit)), \
             patch.object(s5svc, "_find_matching_devices", return_value=[]):
            with self.assertRaises(SystemExit) as ctx:
                s5svc.Service(settle=0)
        self.assertIn("04DA:2370", str(ctx.exception))
        self.assertEqual(released, [])

    def test_exclusive_access_reports_actionable_hint_and_releases_services(self):
        released_services = []
        released_coms = []

        class FakeDevVt:
            def USBDeviceOpen(self, ptr):
                return 0

            def USBDeviceClose(self, ptr):
                released_coms.append(("dev_close", ptr))
                return 0

            def GetConfiguration(self, ptr, out):
                out._obj.value = 1
                return 0

            def CreateInterfaceIterator(self, ptr, req, out):
                out._obj.value = 99
                return 0

            def Release(self, ptr):
                released_coms.append(("dev", ptr))
                return 0

        class FakeIfVt:
            def GetInterfaceNumber(self, ptr, out):
                out._obj.value = 0
                return 0

            def USBInterfaceOpen(self, ptr):
                return s5svc._kIOReturnExclusiveAccess

            def Release(self, ptr):
                released_coms.append(("if", ptr))
                return 0

        iter_items = [101]

        def io_iter_next(it):
            return iter_items.pop(0) if iter_items else 0

        fake_iokit = types.SimpleNamespace(
            IOObjectRelease=lambda obj: released_services.append(obj),
            IOIteratorNext=io_iter_next,
        )

        def fake_query(iokit, cf, svc, user_client, target, vtable_cls):
            if svc in (10, 11):
                return 1000 + svc, FakeDevVt()
            return 2001, FakeIfVt()

        with patch.object(s5svc, "_load_darwin_frameworks", return_value=(object(), fake_iokit)), \
             patch.object(s5svc, "_find_matching_devices", return_value=[10, 11]), \
             patch.object(s5svc, "_query_usb_interface", side_effect=fake_query):
            with self.assertRaises(SystemExit) as ctx:
                s5svc.Service(settle=0)
        msg = str(ctx.exception)
        self.assertIn("Image Capture", msg)
        self.assertIn("LUMIX Tether", msg)
        self.assertIn(10, released_services)
        self.assertIn(11, released_services)
        self.assertIn(99, released_services)
        self.assertIn(101, released_services)
        self.assertIn(("dev_close", 1010), released_coms)
        self.assertIn(("dev_close", 1011), released_coms)

    def test_open_exchange_and_idempotent_close(self):
        calls = []

        class FakeDevVt:
            def __init__(self):
                self.is_open = False

            def GetConfiguration(self, ptr, out):
                out._obj.value = 0
                return 0

            def USBDeviceOpen(self, ptr):
                self.is_open = True
                calls.append(("dev_open", ptr))
                return 0

            def SetConfiguration(self, ptr, cfg):
                assert self.is_open, "SetConfiguration requires open device"
                calls.append(("set_cfg", cfg))
                return 0

            def USBDeviceClose(self, ptr):
                self.is_open = False
                calls.append(("dev_close", ptr))
                return 0

            def CreateInterfaceIterator(self, ptr, req, out):
                out._obj.value = 77
                return 0

            def DeviceRequestTO(self, ptr, req_ref):
                if not self.is_open:
                    return 0xE00002CD  # kIOReturnNotOpen
                req = req_ref._obj
                calls.append(("ctrl", req.bmRequestType, req.bRequest, req.wIndex))
                return 0

            def Release(self, ptr):
                calls.append(("dev_release", ptr))
                return 0

        class FakeIfVt:
            def __init__(self, num, has_bulk=True):
                self.num = num
                self.has_bulk = has_bulk

            def GetInterfaceNumber(self, ptr, out):
                out._obj.value = self.num
                return 0

            def USBInterfaceOpen(self, ptr):
                calls.append(("if_open", self.num, ptr))
                return 0

            def GetNumEndpoints(self, ptr, out):
                out._obj.value = 2 if self.has_bulk else 0
                return 0

            def GetPipeProperties(self, ptr, pipe_ref, d, n, t, m, iv):
                t._obj.value = s5svc._kUSBBulk
                if pipe_ref == 1:
                    d._obj.value = s5svc._kUSBOut
                    n._obj.value = 1
                else:
                    d._obj.value = s5svc._kUSBIn
                    n._obj.value = 2
                return 0

            def WritePipeTO(self, ptr, pipe, buf, length, no_to, comp_to):
                calls.append(("write", pipe, bytes(buf.raw[:length])))
                return 0

            def ReadPipeTO(self, ptr, pipe, buf, got_ref, no_to, comp_to):
                if got_ref._obj.value == 1:
                    payload = b"\x08"
                else:
                    reply = bytearray(16)
                    reply[0:4] = b"\x08\x00\xff\x36"
                    reply[4:6] = b"\x30\x32"
                    reply[14] = sum(reply[1:-2]) & 0xFF
                    payload = bytes(reply)
                ctypes.memmove(buf, payload, len(payload))
                got_ref._obj.value = len(payload)
                return 0

            def USBInterfaceClose(self, ptr):
                calls.append(("if_close", ptr))
                return 0

            def Release(self, ptr):
                calls.append(("if_release", ptr))
                return 0

        iter_items = [501, 502]
        released = []
        fake_iokit = types.SimpleNamespace(
            IOObjectRelease=lambda obj: released.append(obj),
            IOIteratorNext=lambda it: iter_items.pop(0) if iter_items else 0,
        )

        def fake_query(iokit, cf, svc, user_client, target, vtable_cls):
            if svc == 100:
                return 9000, FakeDevVt()
            if svc == 501:
                return 9001, FakeIfVt(1, has_bulk=False)
            return 9002, FakeIfVt(0, has_bulk=True)

        req_frame = s5svc.build_0x38(0x3F80)
        with patch.object(s5svc, "_load_darwin_frameworks", return_value=(object(), fake_iokit)), \
             patch.object(s5svc, "_find_matching_devices", return_value=[100, 101]), \
             patch.object(s5svc, "_query_usb_interface", side_effect=fake_query), \
             contextlib.redirect_stdout(io.StringIO()):
            svc = s5svc.Service(settle=0)
            self.assertEqual((svc.ep_out, svc.ep_in), (1, 2))
            reply = svc.exchange(req_frame)
            self.assertEqual(reply[4:6], b"\x30\x32")
            svc.close()
            svc.close()

        self.assertIn(("dev_open", 9000), calls)
        self.assertIn(("set_cfg", 1), calls)
        ctrl0_idx = calls.index(("ctrl", 0x40, 0x00, 0))
        write_idx = calls.index(("write", 1, req_frame))
        ctrl1_idx = calls.index(("ctrl", 0x40, 0x00, 1))
        self.assertLess(ctrl0_idx, write_idx)
        self.assertLess(write_idx, ctrl1_idx)
        self.assertEqual(calls.count(("if_close", 9002)), 1)
        self.assertEqual(calls.count(("dev_close", 9000)), 1)
        self.assertEqual(calls.count(("dev_release", 9000)), 1)
        self.assertIn(100, released)
        self.assertIn(101, released)


if __name__ == "__main__":
    unittest.main()
