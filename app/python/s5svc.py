"""Read-only client for the Lumix vendor USB service interface (04da:2370).

Protocol reconstructed from the public Lumix firmware research
(flickering-star/lumix-firmware-research, gavenomix/lumix-gx8-usb-service).

Only read opcodes are implemented:
    0x38  settings word read   (area 0x20, index u16)
    0x70  program-relative word read (index u32)   -- dry-run only, can wedge some bodies
    0x5C  absolute 1 KiB block read (start, end)

The write opcode 0x9C is rejected by name and never built.

Transports (pure Python ctypes, no external packages required):
    Windows: WinUSB (requires WinUSB bound to 04DA:2370 via Zadig or LumixTool driver)
    macOS:   IOKit USB (zero-driver user-space access to 04DA:2370)

Usage:
    python tools/s5svc.py identify
    python tools/s5svc.py block 0x80000000 --out dump_80000000.bin
    python tools/s5svc.py probe-zero
    python tools/s5svc.py selftest
"""
import ctypes
import struct
import sys
import time

VID = 0x04DA
PID = 0x2370
EP_OUT = 0x01
EP_IN = 0x82
TIMEOUT_MS = 1500
SETTLE_S = 0.10

REQUEST_KIND = 0x08
BLOCK_KIND = 0x01
IDENTIFY_AREA = 0x20
IDENTIFY_FIRST = 0x3F80
IDENTIFY_LAST = 0x3F8F
BLOCK_DATA_LEN = 1024
BLOCK_FRAME_LEN = 1030
READ_OPCODES = frozenset({0x35, 0x38, 0x5C, 0x75, 0x9B})


class _BaseService:
    """Shared protocol exchange and write-guard logic across USB transports."""

    def exchange(self, frame, allow_write=False):
        if frame[3] == 0x9C:
            if not allow_write:
                raise SystemExit("REFUSED: 0x9C is the write opcode")
        elif frame[3] not in READ_OPCODES:
            raise SystemExit("REFUSED: opcode 0x%02X not allow-listed" % frame[3])
        if frame[-2] != (sum(frame[1:-2]) & 0xFF) or frame[-1] != 0:
            raise SystemExit("REFUSED: bad checksum/terminator")
        size = BLOCK_FRAME_LEN if frame[3] == 0x5C else 16
        self.ctrl(0)
        self.write(frame)
        time.sleep(self.settle)
        self.ctrl(1)
        kind = self.read(1)
        if len(kind) != 1 or kind[0] != frame[0]:
            raise RuntimeError("type byte %s != 0x%02X" % (kind.hex(), frame[0]))
        self.ctrl(1)
        return self.read(size)

    def exchange_write(self, frame):
        return self.exchange(frame, allow_write=True)


if sys.platform == "win32":
    import ctypes.wintypes as wt
    import winreg

    GENERIC_READ = 0x80000000
    GENERIC_WRITE = 0x40000000
    FILE_SHARE_READ = 1
    FILE_SHARE_WRITE = 2
    OPEN_EXISTING = 3
    FILE_FLAG_OVERLAPPED = 0x40000000
    INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value

    GUID_USB_DEVICE = "{a5dcbf10-6530-11d2-901f-00c04fb951ed}"

    class WINUSB_SETUP_PACKET(ctypes.Structure):
        _fields_ = [
            ("RequestType", ctypes.c_ubyte),
            ("Request", ctypes.c_ubyte),
            ("Value", ctypes.c_ushort),
            ("Index", ctypes.c_ushort),
            ("Length", ctypes.c_ushort),
        ]

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    winusb = ctypes.WinDLL("winusb", use_last_error=True)

    CreateFileW = kernel32.CreateFileW
    CreateFileW.argtypes = [wt.LPCWSTR, wt.DWORD, wt.DWORD, ctypes.c_void_p,
                            wt.DWORD, wt.DWORD, wt.HANDLE]
    CreateFileW.restype = wt.HANDLE

    CloseHandle = kernel32.CloseHandle
    CloseHandle.argtypes = [wt.HANDLE]
    CloseHandle.restype = wt.BOOL

    WinUsb_Initialize = winusb.WinUsb_Initialize
    WinUsb_Initialize.argtypes = [wt.HANDLE, ctypes.POINTER(ctypes.c_void_p)]
    WinUsb_Initialize.restype = wt.BOOL

    WinUsb_Free = winusb.WinUsb_Free
    WinUsb_Free.argtypes = [ctypes.c_void_p]
    WinUsb_Free.restype = wt.BOOL

    WinUsb_ControlTransfer = winusb.WinUsb_ControlTransfer
    WinUsb_ControlTransfer.argtypes = [ctypes.c_void_p, WINUSB_SETUP_PACKET,
                                       ctypes.c_void_p, wt.ULONG,
                                       ctypes.POINTER(wt.ULONG), ctypes.c_void_p]
    WinUsb_ControlTransfer.restype = wt.BOOL

    WinUsb_WritePipe = winusb.WinUsb_WritePipe
    WinUsb_WritePipe.argtypes = [ctypes.c_void_p, ctypes.c_ubyte, ctypes.c_void_p,
                                 wt.ULONG, ctypes.POINTER(wt.ULONG), ctypes.c_void_p]
    WinUsb_WritePipe.restype = wt.BOOL

    WinUsb_ReadPipe = winusb.WinUsb_ReadPipe
    WinUsb_ReadPipe.argtypes = [ctypes.c_void_p, ctypes.c_ubyte, ctypes.c_void_p,
                                wt.ULONG, ctypes.POINTER(wt.ULONG), ctypes.c_void_p]
    WinUsb_ReadPipe.restype = wt.BOOL

    WinUsb_SetPipePolicy = winusb.WinUsb_SetPipePolicy
    WinUsb_SetPipePolicy.argtypes = [ctypes.c_void_p, ctypes.c_ubyte, wt.ULONG,
                                     wt.ULONG, ctypes.c_void_p]
    WinUsb_SetPipePolicy.restype = wt.BOOL

    PIPE_TRANSFER_TIMEOUT = 0x03

    def err(msg):
        return "%s (GetLastError=%d)" % (msg, ctypes.get_last_error())

    def _instance_paths(key_name):
        """Yield interface paths for every registry instance of one hardware key.

        Windows keeps one instance per USB port the camera was ever plugged into,
        so the first entry may be a stale, disconnected one.
        """
        root = r"SYSTEM\CurrentControlSet\Enum\USB" + "\\" + key_name
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, root) as k:
                instances = []
                n = 0
                while True:
                    try:
                        instances.append(winreg.EnumKey(k, n))
                    except OSError:
                        break
                    n += 1
        except OSError:
            return
        for inst in instances:
            guid = GUID_USB_DEVICE
            try:
                with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                                    root + "\\" + inst + r"\Device Parameters") as k:
                    v, _ = winreg.QueryValueEx(k, "DeviceInterfaceGUIDs")
                    if v:
                        guid = v[0]
            except OSError:
                pass
            yield r"\\?\USB#%s#%s#%s" % (key_name, inst, guid)

    def find_device_paths():
        """All candidate WinUSB interface paths (plain and composite MI_00)."""
        base = "VID_%04X&PID_%04X" % (VID, PID)
        paths = list(_instance_paths(base)) + list(_instance_paths(base + "&MI_00"))
        if not paths:
            raise SystemExit("no %04X:%04X instance in registry - camera never seen in service mode?" % (VID, PID))
        return paths

    def find_device_path():
        return find_device_paths()[0]

    class Service(_BaseService):
        def __init__(self, settle=SETTLE_S):
            self.settle = settle
            self.file = None
            failures = []
            for path in find_device_paths():
                handle = CreateFileW(path, GENERIC_READ | GENERIC_WRITE,
                                     FILE_SHARE_READ | FILE_SHARE_WRITE, None,
                                     OPEN_EXISTING, FILE_FLAG_OVERLAPPED, None)
                if handle and handle != INVALID_HANDLE_VALUE:
                    print("device path:", path)
                    self.file = handle
                    break
                failures.append(err(path))
            if not self.file:
                raise SystemExit("CreateFile failed for every 04DA:2370 instance - camera unplugged, "
                                 "not in service mode, or WinUSB not bound: " + "; ".join(failures))
            self.usb = ctypes.c_void_p()
            if not WinUsb_Initialize(self.file, ctypes.byref(self.usb)):
                raise SystemExit(err("WinUsb_Initialize failed - wrong driver on the interface?"))
            for ep in (EP_OUT, EP_IN):
                t = wt.ULONG(TIMEOUT_MS)
                WinUsb_SetPipePolicy(self.usb, ep, PIPE_TRANSFER_TIMEOUT,
                                     ctypes.sizeof(t), ctypes.byref(t))
            print("interface opened")

        def close(self):
            try:
                WinUsb_Free(self.usb)
            except Exception:
                pass
            try:
                CloseHandle(self.file)
            except Exception:
                pass

        def ctrl(self, index):
            setup = WINUSB_SETUP_PACKET(0x40, 0x00, 0, index, 0)
            transferred = wt.ULONG(0)
            if not WinUsb_ControlTransfer(self.usb, setup, None, 0,
                                          ctypes.byref(transferred), None):
                raise RuntimeError(err("control transfer (wIndex=%d) failed" % index))

        def write(self, data):
            buf = ctypes.create_string_buffer(bytes(data), len(data))
            written = wt.ULONG(0)
            if not WinUsb_WritePipe(self.usb, EP_OUT, buf, len(data),
                                    ctypes.byref(written), None):
                raise RuntimeError(err("bulk OUT failed"))
            if written.value != len(data):
                raise RuntimeError("short bulk OUT %d/%d" % (written.value, len(data)))

        def read(self, size):
            buf = ctypes.create_string_buffer(size)
            got = wt.ULONG(0)
            if not WinUsb_ReadPipe(self.usb, EP_IN, buf, size,
                                   ctypes.byref(got), None):
                raise RuntimeError(err("bulk IN failed"))
            return buf.raw[:got.value]

elif sys.platform == "darwin":
    _kCFStringEncodingUTF8 = 0x08000100
    _kCFNumberSInt32Type = 3
    _kIOReturnSuccess = 0
    _kIOReturnExclusiveAccess = -536870203  # 0xE00002C5
    _kUSBOut = 0
    _kUSBIn = 1
    _kUSBBulk = 2
    _kIOUSBFindInterfaceDontCare = 0xFFFF

    _UUID_DEVICE_USER_CLIENT = (0x9D, 0xC7, 0xB7, 0x80, 0x9E, 0xC0, 0x11, 0xD4,
                                0xA5, 0x4F, 0x00, 0x0A, 0x27, 0x05, 0x28, 0x61)
    _UUID_INTERFACE_USER_CLIENT = (0x2D, 0x97, 0x86, 0xC6, 0x9E, 0xF3, 0x11, 0xD4,
                                   0xAD, 0x51, 0x00, 0x0A, 0x27, 0x05, 0x28, 0x61)
    _UUID_IOCFPLUGIN = (0xC2, 0x44, 0xE8, 0x58, 0x10, 0x9C, 0x11, 0xD4,
                        0x91, 0xD4, 0x00, 0x50, 0xE4, 0xC6, 0x42, 0x6F)
    _UUID_USB_DEVICE_182 = (0x15, 0x2F, 0xC4, 0x96, 0x48, 0x91, 0x11, 0xD5,
                            0x9D, 0x52, 0x00, 0x0A, 0x27, 0x80, 0x1E, 0x86)
    _UUID_USB_INTERFACE_182 = (0x49, 0x23, 0xAC, 0x4C, 0x48, 0x96, 0x11, 0xD5,
                               0x92, 0x08, 0x00, 0x0A, 0x27, 0x80, 0x1E, 0x86)

    class CFUUIDBytes(ctypes.Structure):
        _fields_ = [("byte%d" % i, ctypes.c_uint8) for i in range(16)]

    class IOUSBDevRequestTO(ctypes.Structure):
        _fields_ = [
            ("bmRequestType", ctypes.c_uint8),
            ("bRequest", ctypes.c_uint8),
            ("wValue", ctypes.c_uint16),
            ("wIndex", ctypes.c_uint16),
            ("wLength", ctypes.c_uint16),
            ("pData", ctypes.c_void_p),
            ("wLenDone", ctypes.c_uint32),
            ("noDataTimeout", ctypes.c_uint32),
            ("completionTimeout", ctypes.c_uint32),
        ]

    class IOUSBFindInterfaceRequest(ctypes.Structure):
        _fields_ = [
            ("bInterfaceClass", ctypes.c_uint16),
            ("bInterfaceSubClass", ctypes.c_uint16),
            ("bInterfaceProtocol", ctypes.c_uint16),
            ("bAlternateSetting", ctypes.c_uint16),
        ]

    _FN_QUERY_INTERFACE = ctypes.CFUNCTYPE(
        ctypes.c_int32, ctypes.c_void_p, CFUUIDBytes, ctypes.POINTER(ctypes.c_void_p)
    )
    _FN_ADD_REF = ctypes.CFUNCTYPE(ctypes.c_uint32, ctypes.c_void_p)
    _FN_RELEASE = ctypes.CFUNCTYPE(ctypes.c_uint32, ctypes.c_void_p)
    _FN_NOARG_IORET = ctypes.CFUNCTYPE(ctypes.c_int32, ctypes.c_void_p)
    _FN_GET_U8 = ctypes.CFUNCTYPE(ctypes.c_int32, ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint8))
    _FN_SET_U8 = ctypes.CFUNCTYPE(ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint8)
    _FN_CREATE_IF_ITER = ctypes.CFUNCTYPE(
        ctypes.c_int32, ctypes.c_void_p, ctypes.POINTER(IOUSBFindInterfaceRequest),
        ctypes.POINTER(ctypes.c_uint32)
    )
    _FN_DEV_REQ_TO = ctypes.CFUNCTYPE(
        ctypes.c_int32, ctypes.c_void_p, ctypes.POINTER(IOUSBDevRequestTO)
    )
    _FN_GET_PIPE_PROPS = ctypes.CFUNCTYPE(
        ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint8,
        ctypes.POINTER(ctypes.c_uint8), ctypes.POINTER(ctypes.c_uint8),
        ctypes.POINTER(ctypes.c_uint8), ctypes.POINTER(ctypes.c_uint16),
        ctypes.POINTER(ctypes.c_uint8)
    )
    _FN_READ_PIPE_TO = ctypes.CFUNCTYPE(
        ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint8, ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_uint32), ctypes.c_uint32, ctypes.c_uint32
    )
    _FN_WRITE_PIPE_TO = ctypes.CFUNCTYPE(
        ctypes.c_int32, ctypes.c_void_p, ctypes.c_uint8, ctypes.c_void_p,
        ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32
    )

    class IOCFPlugInVTable(ctypes.Structure):
        _fields_ = [
            ("_reserved", ctypes.c_void_p),
            ("QueryInterface", _FN_QUERY_INTERFACE),
            ("AddRef", _FN_ADD_REF),
            ("Release", _FN_RELEASE),
            ("version", ctypes.c_uint16),
            ("revision", ctypes.c_uint16),
            ("Probe", ctypes.c_void_p),
            ("Start", ctypes.c_void_p),
            ("Stop", ctypes.c_void_p),
        ]

    class IOUSBDeviceVTable182(ctypes.Structure):
        _fields_ = [
            ("_reserved", ctypes.c_void_p),               # 0
            ("QueryInterface", _FN_QUERY_INTERFACE),      # 1
            ("AddRef", _FN_ADD_REF),                      # 2
            ("Release", _FN_RELEASE),                     # 3
            ("CreateDeviceAsyncEventSource", ctypes.c_void_p),  # 4
            ("GetDeviceAsyncEventSource", ctypes.c_void_p),     # 5
            ("CreateDeviceAsyncPort", ctypes.c_void_p),         # 6
            ("GetDeviceAsyncPort", ctypes.c_void_p),            # 7
            ("USBDeviceOpen", _FN_NOARG_IORET),           # 8
            ("USBDeviceClose", _FN_NOARG_IORET),          # 9
            ("GetDeviceClass", ctypes.c_void_p),          # 10
            ("GetDeviceSubClass", ctypes.c_void_p),       # 11
            ("GetDeviceProtocol", ctypes.c_void_p),       # 12
            ("GetDeviceVendor", ctypes.c_void_p),         # 13
            ("GetDeviceProduct", ctypes.c_void_p),        # 14
            ("GetDeviceReleaseNumber", ctypes.c_void_p),  # 15
            ("GetDeviceAddress", ctypes.c_void_p),        # 16
            ("GetDeviceBusPowerAvailable", ctypes.c_void_p),  # 17
            ("GetDeviceSpeed", ctypes.c_void_p),          # 18
            ("GetNumberOfConfigurations", ctypes.c_void_p),   # 19
            ("GetLocationID", ctypes.c_void_p),           # 20
            ("GetConfigurationDescriptorPtr", ctypes.c_void_p),  # 21
            ("GetConfiguration", _FN_GET_U8),             # 22
            ("SetConfiguration", _FN_SET_U8),             # 23
            ("GetBusFrameNumber", ctypes.c_void_p),       # 24
            ("ResetDevice", ctypes.c_void_p),             # 25
            ("DeviceRequest", ctypes.c_void_p),           # 26
            ("DeviceRequestAsync", ctypes.c_void_p),      # 27
            ("CreateInterfaceIterator", _FN_CREATE_IF_ITER),  # 28
            ("USBDeviceOpenSeize", ctypes.c_void_p),      # 29
            ("DeviceRequestTO", _FN_DEV_REQ_TO),          # 30
            ("DeviceRequestAsyncTO", ctypes.c_void_p),    # 31
            ("USBDeviceSuspend", ctypes.c_void_p),        # 32
            ("USBDeviceAbortPipeZero", ctypes.c_void_p),  # 33
            ("USBGetManufacturerStringIndex", ctypes.c_void_p),  # 34
            ("USBGetProductStringIndex", ctypes.c_void_p),       # 35
            ("USBGetSerialNumberStringIndex", ctypes.c_void_p),  # 36
        ]

    class IOUSBInterfaceVTable182(ctypes.Structure):
        _fields_ = [
            ("_reserved", ctypes.c_void_p),               # 0
            ("QueryInterface", _FN_QUERY_INTERFACE),      # 1
            ("AddRef", _FN_ADD_REF),                      # 2
            ("Release", _FN_RELEASE),                     # 3
            ("CreateInterfaceAsyncEventSource", ctypes.c_void_p),  # 4
            ("GetInterfaceAsyncEventSource", ctypes.c_void_p),     # 5
            ("CreateInterfaceAsyncPort", ctypes.c_void_p),         # 6
            ("GetInterfaceAsyncPort", ctypes.c_void_p),            # 7
            ("USBInterfaceOpen", _FN_NOARG_IORET),        # 8
            ("USBInterfaceClose", _FN_NOARG_IORET),       # 9
            ("GetInterfaceClass", ctypes.c_void_p),       # 10
            ("GetInterfaceSubClass", ctypes.c_void_p),    # 11
            ("GetInterfaceProtocol", ctypes.c_void_p),    # 12
            ("GetDeviceVendor", ctypes.c_void_p),         # 13
            ("GetDeviceProduct", ctypes.c_void_p),        # 14
            ("GetDeviceReleaseNumber", ctypes.c_void_p),  # 15
            ("GetConfigurationValue", ctypes.c_void_p),   # 16
            ("GetInterfaceNumber", _FN_GET_U8),           # 17
            ("GetAlternateSetting", ctypes.c_void_p),     # 18
            ("GetNumEndpoints", _FN_GET_U8),              # 19
            ("GetLocationID", ctypes.c_void_p),           # 20
            ("GetDevice", ctypes.c_void_p),               # 21
            ("SetAlternateInterface", ctypes.c_void_p),   # 22
            ("GetBusFrameNumber", ctypes.c_void_p),       # 23
            ("ControlRequest", ctypes.c_void_p),          # 24
            ("ControlRequestAsync", ctypes.c_void_p),     # 25
            ("GetPipeProperties", _FN_GET_PIPE_PROPS),    # 26
            ("GetPipeStatus", ctypes.c_void_p),           # 27
            ("AbortPipe", ctypes.c_void_p),               # 28
            ("ResetPipe", ctypes.c_void_p),               # 29
            ("ClearPipeStall", ctypes.c_void_p),          # 30
            ("ReadPipe", ctypes.c_void_p),                # 31
            ("WritePipe", ctypes.c_void_p),               # 32
            ("ReadPipeAsync", ctypes.c_void_p),           # 33
            ("WritePipeAsync", ctypes.c_void_p),          # 34
            ("ReadIsochPipeAsync", ctypes.c_void_p),      # 35
            ("WriteIsochPipeAsync", ctypes.c_void_p),     # 36
            ("ControlRequestTO", ctypes.c_void_p),        # 37
            ("ControlRequestAsyncTO", ctypes.c_void_p),   # 38
            ("ReadPipeTO", _FN_READ_PIPE_TO),             # 39
            ("WritePipeTO", _FN_WRITE_PIPE_TO),           # 40
            ("ReadPipeAsyncTO", ctypes.c_void_p),         # 41
            ("WritePipeAsyncTO", ctypes.c_void_p),        # 42
            ("USBInterfaceGetStringIndex", ctypes.c_void_p),  # 43
        ]

    _cf = None
    _iokit = None

    def _load_darwin_frameworks():
        global _cf, _iokit
        if _cf is not None and _iokit is not None:
            return _cf, _iokit

        cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        iokit = ctypes.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")

        cf.CFUUIDGetConstantUUIDWithBytes.argtypes = [ctypes.c_void_p] + [ctypes.c_uint8] * 16
        cf.CFUUIDGetConstantUUIDWithBytes.restype = ctypes.c_void_p
        cf.CFStringCreateWithCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_uint32]
        cf.CFStringCreateWithCString.restype = ctypes.c_void_p
        cf.CFNumberCreate.argtypes = [ctypes.c_void_p, ctypes.c_long, ctypes.c_void_p]
        cf.CFNumberCreate.restype = ctypes.c_void_p
        cf.CFDictionarySetValue.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
        cf.CFDictionarySetValue.restype = None
        cf.CFRelease.argtypes = [ctypes.c_void_p]
        cf.CFRelease.restype = None

        iokit.IOServiceMatching.argtypes = [ctypes.c_char_p]
        iokit.IOServiceMatching.restype = ctypes.c_void_p
        iokit.IOServiceGetMatchingServices.argtypes = [
            ctypes.c_uint32, ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32)
        ]
        iokit.IOServiceGetMatchingServices.restype = ctypes.c_int32
        iokit.IOIteratorNext.argtypes = [ctypes.c_uint32]
        iokit.IOIteratorNext.restype = ctypes.c_uint32
        iokit.IOObjectRelease.argtypes = [ctypes.c_uint32]
        iokit.IOObjectRelease.restype = ctypes.c_int32
        iokit.IOCreatePlugInInterfaceForService.argtypes = [
            ctypes.c_uint32, ctypes.c_void_p, ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_int32)
        ]
        iokit.IOCreatePlugInInterfaceForService.restype = ctypes.c_int32
        iokit.IODestroyPlugInInterface.argtypes = [ctypes.c_void_p]
        iokit.IODestroyPlugInInterface.restype = ctypes.c_int32

        _cf, _iokit = cf, iokit
        return cf, iokit

    def _iokit_err(msg, kr):
        return "%s (IOReturn=0x%08X)" % (msg, kr & 0xFFFFFFFF)

    def _com_vtable(ptr, vtable_cls):
        return ctypes.cast(ptr, ctypes.POINTER(ctypes.POINTER(vtable_cls))).contents.contents

    def _query_usb_interface(iokit, cf, io_service, user_client_uuid, target_uuid, vtable_cls):
        plugin_type = cf.CFUUIDGetConstantUUIDWithBytes(None, *user_client_uuid)
        iface_type = cf.CFUUIDGetConstantUUIDWithBytes(None, *_UUID_IOCFPLUGIN)
        plugin = ctypes.c_void_p()
        score = ctypes.c_int32(0)
        kr = iokit.IOCreatePlugInInterfaceForService(
            io_service, plugin_type, iface_type, ctypes.byref(plugin), ctypes.byref(score)
        )
        if kr != _kIOReturnSuccess or not plugin:
            raise RuntimeError(_iokit_err("IOCreatePlugInInterfaceForService failed", kr))
        try:
            target_ptr = ctypes.c_void_p()
            hr = _com_vtable(plugin, IOCFPlugInVTable).QueryInterface(
                plugin, CFUUIDBytes(*target_uuid), ctypes.byref(target_ptr)
            )
            if hr != 0 or not target_ptr:
                raise RuntimeError(_iokit_err("QueryInterface failed", hr))
            return target_ptr, _com_vtable(target_ptr, vtable_cls)
        finally:
            iokit.IODestroyPlugInInterface(plugin)

    def _select_bulk_pipes(intf_ptr, intf_vt):
        num_eps = ctypes.c_uint8(0)
        kr = intf_vt.GetNumEndpoints(intf_ptr, ctypes.byref(num_eps))
        if kr != _kIOReturnSuccess:
            return None, None
        out_pipe = None
        in_pipe = None
        fallback_out = None
        fallback_in = None
        direction = ctypes.c_uint8(0)
        number = ctypes.c_uint8(0)
        xfer_type = ctypes.c_uint8(0)
        max_pkt = ctypes.c_uint16(0)
        interval = ctypes.c_uint8(0)
        for pipe_ref in range(1, num_eps.value + 1):
            kr = intf_vt.GetPipeProperties(
                intf_ptr, pipe_ref,
                ctypes.byref(direction), ctypes.byref(number), ctypes.byref(xfer_type),
                ctypes.byref(max_pkt), ctypes.byref(interval),
            )
            if kr != _kIOReturnSuccess or xfer_type.value != _kUSBBulk:
                continue
            if direction.value == _kUSBOut:
                if fallback_out is None:
                    fallback_out = pipe_ref
                if number.value == (EP_OUT & 0x7F):
                    out_pipe = pipe_ref
            elif direction.value == _kUSBIn:
                if fallback_in is None:
                    fallback_in = pipe_ref
                if (0x80 | number.value) == EP_IN:
                    in_pipe = pipe_ref
        return out_pipe or fallback_out, in_pipe or fallback_in

    def _find_matching_devices(cf, iokit):
        for class_name in (b"IOUSBDevice", b"IOUSBHostDevice"):
            matching = iokit.IOServiceMatching(class_name)
            if not matching:
                continue
            vid_key = cf.CFStringCreateWithCString(None, b"idVendor", _kCFStringEncodingUTF8)
            pid_key = cf.CFStringCreateWithCString(None, b"idProduct", _kCFStringEncodingUTF8)
            vid_num = cf.CFNumberCreate(None, _kCFNumberSInt32Type, ctypes.byref(ctypes.c_int32(VID)))
            pid_num = cf.CFNumberCreate(None, _kCFNumberSInt32Type, ctypes.byref(ctypes.c_int32(PID)))
            cf.CFDictionarySetValue(matching, vid_key, vid_num)
            cf.CFDictionarySetValue(matching, pid_key, pid_num)
            cf.CFRelease(vid_key)
            cf.CFRelease(pid_key)
            cf.CFRelease(vid_num)
            cf.CFRelease(pid_num)

            iterator = ctypes.c_uint32(0)
            # IOServiceGetMatchingServices consumes one reference to `matching`.
            kr = iokit.IOServiceGetMatchingServices(0, matching, ctypes.byref(iterator))
            if kr != _kIOReturnSuccess or not iterator.value:
                continue
            services = []
            try:
                while True:
                    svc = iokit.IOIteratorNext(iterator.value)
                    if not svc:
                        break
                    services.append(svc)
            finally:
                iokit.IOObjectRelease(iterator.value)
            if services:
                return services
        return []

    class Service(_BaseService):
        def __init__(self, settle=SETTLE_S):
            self.settle = settle
            self.dev = None
            self.dev_vt = None
            self.iface = None
            self.iface_vt = None
            self.ep_out = None
            self.ep_in = None
            self._cf, self._iokit = _load_darwin_frameworks()

            services = _find_matching_devices(self._cf, self._iokit)
            if not services:
                raise SystemExit(
                    "no %04X:%04X USB device found - camera unplugged or not in service mode" % (VID, PID)
                )

            failures = []
            try:
                for dev_svc in services:
                    if self._open_device(dev_svc, failures):
                        break
            except Exception:
                self.close()
                raise
            finally:
                for dev_svc in services:
                    self._iokit.IOObjectRelease(dev_svc)

            if not self.iface:
                self.close()
                raise SystemExit(
                    "failed to open %04X:%04X USB service interface: %s"
                    % (VID, PID, "; ".join(failures) or "no bulk interface found")
                )

        def _open_device(self, dev_svc, failures):
            try:
                dev_ptr, dev_vt = _query_usb_interface(
                    self._iokit, self._cf, dev_svc,
                    _UUID_DEVICE_USER_CLIENT, _UUID_USB_DEVICE_182, IOUSBDeviceVTable182,
                )
            except Exception as exc:
                failures.append(str(exc))
                return False

            # Apple's IOUSBDeviceInterface182::DeviceRequestTO requires the device
            # to be opened via USBDeviceOpen before control transfers are issued.
            kr = dev_vt.USBDeviceOpen(dev_ptr)
            if kr != _kIOReturnSuccess:
                hint = " (exclusive access: close Image Capture / Photos / LUMIX Tether)" if kr == _kIOReturnExclusiveAccess else ""
                failures.append(_iokit_err("USBDeviceOpen failed%s" % hint, kr))
                dev_vt.Release(dev_ptr)
                return False

            def _cleanup_dev():
                try:
                    dev_vt.USBDeviceClose(dev_ptr)
                except Exception:
                    pass
                try:
                    dev_vt.Release(dev_ptr)
                except Exception:
                    pass

            try:
                cfg = ctypes.c_uint8(0)
                if dev_vt.GetConfiguration(dev_ptr, ctypes.byref(cfg)) == _kIOReturnSuccess and cfg.value == 0:
                    dev_vt.SetConfiguration(dev_ptr, 1)

                req = IOUSBFindInterfaceRequest(
                    _kIOUSBFindInterfaceDontCare,
                    _kIOUSBFindInterfaceDontCare,
                    _kIOUSBFindInterfaceDontCare,
                    _kIOUSBFindInterfaceDontCare,
                )
                if_iter = ctypes.c_uint32(0)
                kr = dev_vt.CreateInterfaceIterator(dev_ptr, ctypes.byref(req), ctypes.byref(if_iter))
                if kr != _kIOReturnSuccess or not if_iter.value:
                    failures.append(_iokit_err("CreateInterfaceIterator failed", kr))
                    _cleanup_dev()
                    return False

                candidates = []
                try:
                    while True:
                        if_svc = self._iokit.IOIteratorNext(if_iter.value)
                        if not if_svc:
                            break
                        try:
                            if_ptr, if_vt = _query_usb_interface(
                                self._iokit, self._cf, if_svc,
                                _UUID_INTERFACE_USER_CLIENT, _UUID_USB_INTERFACE_182, IOUSBInterfaceVTable182,
                            )
                            if_num = ctypes.c_uint8(0xFF)
                            if_vt.GetInterfaceNumber(if_ptr, ctypes.byref(if_num))
                            candidates.append((if_num.value, if_ptr, if_vt))
                        except Exception as exc:
                            failures.append(str(exc))
                        finally:
                            self._iokit.IOObjectRelease(if_svc)
                finally:
                    self._iokit.IOObjectRelease(if_iter.value)

                candidates.sort(key=lambda item: item[0])
                opened = None
                for idx, (if_num, if_ptr, if_vt) in enumerate(candidates):
                    kr = if_vt.USBInterfaceOpen(if_ptr)
                    if kr != _kIOReturnSuccess:
                        hint = " (exclusive access: close Image Capture / Photos / LUMIX Tether)" if kr == _kIOReturnExclusiveAccess else ""
                        failures.append(_iokit_err("USBInterfaceOpen(if=%d) failed%s" % (if_num, hint), kr))
                        if_vt.Release(if_ptr)
                        continue
                    pipe_out, pipe_in = _select_bulk_pipes(if_ptr, if_vt)
                    if pipe_out is None or pipe_in is None:
                        failures.append("interface %d has no bulk IN/OUT endpoints" % if_num)
                        if_vt.USBInterfaceClose(if_ptr)
                        if_vt.Release(if_ptr)
                        continue
                    opened = (if_num, if_ptr, if_vt, pipe_out, pipe_in)
                    for _, rem_ptr, rem_vt in candidates[idx + 1:]:
                        rem_vt.Release(rem_ptr)
                    break

                if not opened:
                    _cleanup_dev()
                    return False
            except Exception:
                _cleanup_dev()
                raise

            if_num, if_ptr, if_vt, pipe_out, pipe_in = opened
            self.dev = dev_ptr
            self.dev_vt = dev_vt
            self.iface = if_ptr
            self.iface_vt = if_vt
            self.ep_out = pipe_out
            self.ep_in = pipe_in
            print("device path: iokit://%04X:%04X/if%d" % (VID, PID, if_num))
            print("interface opened")
            return True

        def close(self):
            iface = self.iface
            iface_vt = self.iface_vt
            dev = self.dev
            dev_vt = self.dev_vt
            self.iface = None
            self.iface_vt = None
            self.dev = None
            self.dev_vt = None
            if iface and iface_vt:
                try:
                    iface_vt.USBInterfaceClose(iface)
                except Exception:
                    pass
                try:
                    iface_vt.Release(iface)
                except Exception:
                    pass
            if dev and dev_vt:
                try:
                    dev_vt.USBDeviceClose(dev)
                except Exception:
                    pass
                try:
                    dev_vt.Release(dev)
                except Exception:
                    pass

        def ctrl(self, index):
            req = IOUSBDevRequestTO(
                bmRequestType=0x40,
                bRequest=0x00,
                wValue=0,
                wIndex=index,
                wLength=0,
                pData=None,
                wLenDone=0,
                noDataTimeout=TIMEOUT_MS,
                completionTimeout=TIMEOUT_MS,
            )
            kr = self.dev_vt.DeviceRequestTO(self.dev, ctypes.byref(req))
            if kr != _kIOReturnSuccess:
                raise RuntimeError(_iokit_err("control transfer (wIndex=%d) failed" % index, kr))

        def write(self, data):
            raw = bytes(data)
            buf = ctypes.create_string_buffer(raw, len(raw))
            kr = self.iface_vt.WritePipeTO(
                self.iface, self.ep_out, buf, len(raw), TIMEOUT_MS, TIMEOUT_MS
            )
            if kr != _kIOReturnSuccess:
                raise RuntimeError(_iokit_err("bulk OUT failed", kr))

        def read(self, size):
            buf = ctypes.create_string_buffer(size)
            got = ctypes.c_uint32(size)
            kr = self.iface_vt.ReadPipeTO(
                self.iface, self.ep_in, buf, ctypes.byref(got), TIMEOUT_MS, TIMEOUT_MS
            )
            if kr != _kIOReturnSuccess:
                raise RuntimeError(_iokit_err("bulk IN failed", kr))
            return buf.raw[:got.value]

else:
    class Service(_BaseService):
        def __init__(self, settle=SETTLE_S):
            raise SystemExit("USB service mode transport is currently supported on Windows and macOS only")


def frame_checksum(frame):
    return sum(frame[1:-2]) & 0xFF


def build_0x38(index, area=IDENTIFY_AREA):
    f = bytearray(16)
    f[0] = REQUEST_KIND
    f[1] = 0x00
    f[2] = 0xFF
    f[3] = 0x38
    f[4] = index & 0xFF
    f[5] = (index >> 8) & 0xFF
    f[6] = area
    f[14] = frame_checksum(f)
    f[15] = 0
    return bytes(f)


def build_0x35(index, selector):
    """Indexed 2-byte buffer read (GX9-era)."""
    f = bytearray(16)
    f[0] = REQUEST_KIND
    f[1] = 0x00
    f[2] = 0xFF
    f[3] = 0x35
    f[4] = index & 0xFF
    f[5] = (index >> 8) & 0xFF
    f[6] = selector
    f[14] = frame_checksum(f)
    f[15] = 0
    return bytes(f)


def build_0x9b(addr):
    """Absolute 2-byte read (GX9-era)."""
    f = bytearray(16)
    f[0] = REQUEST_KIND
    f[1] = 0x00
    f[2] = 0xFF
    f[3] = 0x9B
    f[4:8] = struct.pack("<I", addr)
    f[14] = frame_checksum(f)
    f[15] = 0
    return bytes(f)


def build_0x75(index):
    """RAM-relative 2-byte read: address = base + 2*index (GX9-era)."""
    f = bytearray(16)
    f[0] = REQUEST_KIND
    f[1] = 0x00
    f[2] = 0xFF
    f[3] = 0x75
    f[4:8] = struct.pack("<I", index)
    f[14] = frame_checksum(f)
    f[15] = 0
    return bytes(f)


def build_0x5c(addr, length=BLOCK_DATA_LEN):
    if addr % 1024 or addr < 0 or addr + length > 0xFFFFFFFF:
        raise ValueError("address must be 1024-aligned and inside u32")
    f = bytearray(BLOCK_FRAME_LEN)
    f[0] = BLOCK_KIND
    f[1] = 0x00
    f[2] = 0xFF
    f[3] = 0x5C
    f[4:8] = struct.pack("<I", addr)
    f[8:12] = struct.pack("<I", addr + length)
    f[1028] = frame_checksum(f)
    f[1029] = 0
    return bytes(f)


def cmd_identify(svc):
    data = bytearray()
    for idx in range(IDENTIFY_FIRST, IDENTIFY_LAST + 1):
        reply = svc.exchange(build_0x38(idx))
        ok = (len(reply) == 16 and reply[0] == 0x08 and reply[1:3] == b"\x00\xff"
              and reply[3] == 0x36 and reply[6:14] == b"\x00" * 8
              and reply[14] == (sum(reply[1:-2]) & 0xFF) and reply[15] == 0)
        if not ok:
            print("index 0x%04X reply invalid: %s" % (idx, reply.hex()))
            continue
        data += reply[4:6]
    print("identify bytes (%d):" % len(data), data.hex())
    print("ascii:", "".join(chr(b) if 32 <= b < 127 else "." for b in data))


def cmd_block(svc, addr, out):
    reply = svc.exchange(build_0x5c(addr))
    ok = (len(reply) == BLOCK_FRAME_LEN and reply[0] == BLOCK_KIND
          and reply[1:3] == b"\x00\xff" and reply[3] == 0x05
          and reply[1028] == (sum(reply[1:-2]) & 0xFF) and reply[1029] == 0)
    print("block 0x%08X: %s" % (addr, "PASS" if ok else "FAIL"))
    if len(reply) != BLOCK_FRAME_LEN:
        print("  length", len(reply))
        return
    data = reply[4:4 + BLOCK_DATA_LEN]
    print("  first 64:", data[:64].hex())
    print("  ascii   :", "".join(chr(b) if 32 <= b < 127 else "." for b in data[:64]))
    if out:
        with open(out, "wb") as fh:
            fh.write(data)
        print("  saved:", out)


def cmd_probe_zero(svc):
    f = bytearray(BLOCK_FRAME_LEN)
    f[0] = BLOCK_KIND
    f[1] = 0x00
    f[2] = 0xFF
    f[3] = 0x5C
    f[1028] = frame_checksum(f)
    f[1029] = 0
    reply = svc.exchange(bytes(f))
    print("probe-zero reply:", reply[:8].hex(), "...", len(reply), "bytes")


def cmd_buf(svc, selector, start, count):
    for index in range(start, start + count):
        reply = svc.exchange(build_0x35(index, selector))
        if len(reply) >= 6 and reply[3] == 0x36:
            print("sel 0x%02X idx 0x%04X -> %s" % (selector, index, reply[4:6].hex()))
        else:
            print("sel 0x%02X idx 0x%04X -> %s (no 0x36)" % (selector, index, reply.hex()))


def cmd_word(svc, addr):
    reply = svc.exchange(build_0x9b(addr))
    print("0x9b 0x%08X -> %s" % (addr, reply.hex()))


def cmd_rel(svc, index):
    reply = svc.exchange(build_0x75(index))
    print("0x75 idx 0x%X -> %s" % (index, reply.hex()))


def cmd_dump(svc, start, end, out):
    import os
    if os.path.exists(out) and os.path.getsize(out) > 0:
        raise SystemExit("refusing to overwrite non-empty %s" % out)
    total = end - start
    addr = start
    with open(out, "wb") as fh:
        n = 0
        while addr < end:
            reply = svc.exchange(build_0x5c(addr))
            ok = (len(reply) == BLOCK_FRAME_LEN and reply[0] == BLOCK_KIND
                  and reply[1:3] == b"\x00\xff" and reply[3] == 0x05
                  and reply[1028] == (sum(reply[1:-2]) & 0xFF) and reply[1029] == 0)
            if not ok:
                print("FAIL at 0x%08X: %s" % (addr, reply[:8].hex()))
                break
            fh.write(reply[4:4 + BLOCK_DATA_LEN])
            fh.flush()
            addr += BLOCK_DATA_LEN
            n += 1
            if n % 64 == 0:
                print("  %d / %d KiB" % ((addr - start) // 1024, total // 1024))
    print("stopped at 0x%08X" % addr)


def build_0x9c(addr, value):
    """Absolute 2-byte RAM write (GX9-measured opcode 0x9C)."""
    if addr % 2 or addr < 0 or addr > 0xFFFFFFFF:
        raise ValueError("0x9C address must be 2-byte aligned and inside u32")
    if value < 0 or value > 0xFFFF:
        raise ValueError("0x9C value must be inside u16")
    f = bytearray(16)
    f[0] = REQUEST_KIND
    f[1] = 0x00
    f[2] = 0xFF
    f[3] = 0x9C
    f[4:8] = struct.pack("<I", addr)
    f[8] = value & 0xFF
    f[9] = (value >> 8) & 0xFF
    f[14] = frame_checksum(f)
    f[15] = 0
    return bytes(f)


def cmd_write16(svc, addr, value):
    raise SystemExit(
        "REFUSED: unguarded CLI write command 'write16' is disabled in app/python/s5svc.py; "
        "use s5focus.py with firmware verification"
    )


def cmd_dim(svc, addr, values):
    raise SystemExit(
        "REFUSED: unguarded CLI write command 'dim' is disabled in app/python/s5svc.py; "
        "use s5focus.py with firmware verification"
    )


def read_mem(svc, addr, length):
    out = bytearray()
    a = addr
    end = addr + length
    while a < end:
        r = svc.exchange(build_0x5c(a))
        if not (len(r) == BLOCK_FRAME_LEN and r[3] == 0x05):
            raise RuntimeError("block read failed at 0x%08X: %s" % (a, r[:8].hex()))
        out += r[4:4 + BLOCK_DATA_LEN]
        a += BLOCK_DATA_LEN
    return bytes(out[:length])


def png_rgba(path, w, h, rgba):
    import zlib
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        raw += rgba[y * w * 4:(y + 1) * w * 4]

    def chunk(t, d):
        return (struct.pack(">I", len(d)) + t + d +
                struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF))

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) +
           chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b""))
    with open(path, "wb") as f:
        f.write(png)


OSD_PLANE_A = 0x8DC00000
OSD_STRIDE = 4096


def cmd_ospng(svc, out, base, height):
    data = read_mem(svc, base, height * OSD_STRIDE)
    rgba = bytearray(len(data))
    for i in range(0, len(data), 4):
        a, b, g, r = data[i], data[i + 1], data[i + 2], data[i + 3]
        if a == 0 and b == 0 and g == 0 and r == 0:
            rgba[i:i + 4] = bytes((18, 18, 22, 255))
        else:
            rgba[i:i + 4] = bytes((r, g, b, a))
    png_rgba(out, 1024, height, rgba)
    print("saved", out, "(%dx%d from 0x%08X)" % (1024, height, base))


def cmd_osfill(svc, x, y, w, h, abgr):
    raise SystemExit(
        "REFUSED: unguarded CLI write command 'osfill' is disabled in app/python/s5svc.py; "
        "use s5focus.py with firmware verification"
    )


def selftest():
    f = build_0x38(0x3F80)
    assert f[:7] == bytes([0x08, 0x00, 0xFF, 0x38, 0x80, 0x3F, 0x20]), f.hex()
    assert f[14] == frame_checksum(f) and f[15] == 0
    b = build_0x5c(0x80000000)
    assert len(b) == 1030 and b[3] == 0x5C
    assert struct.unpack("<I", b[4:8])[0] == 0x80000000
    assert struct.unpack("<I", b[8:12])[0] == 0x80000400
    assert b[1028] == frame_checksum(b) and b[1029] == 0
    print("selftest ok")
    print("0x38 frame:", f.hex())
    print("0x5C head :", b[:16].hex())


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return
    cmd = argv[1]
    if cmd == "selftest":
        selftest()
        return
    if cmd in ("write16", "osfill"):
        raise SystemExit(
            "REFUSED: unguarded CLI write command '%s' is disabled in app/python/s5svc.py; "
            "use s5focus.py with firmware verification" % cmd
        )
    settle = SETTLE_S
    if "--settle" in argv:
        i = argv.index("--settle")
        settle = float(argv[i + 1])
        argv = argv[:i] + argv[i + 2:]
    svc = Service(settle)
    try:
        if cmd == "identify":
            cmd_identify(svc)
        elif cmd == "block":
            addr = int(argv[2], 0)
            out = argv[4] if len(argv) > 4 and argv[3] == "--out" else None
            cmd_block(svc, addr, out)
        elif cmd == "probe-zero":
            cmd_probe_zero(svc)
        elif cmd == "buf":
            cmd_buf(svc, int(argv[2], 0), int(argv[3], 0),
                    int(argv[4], 0) if len(argv) > 4 else 1)
        elif cmd == "word":
            cmd_word(svc, int(argv[2], 0))
        elif cmd == "rel":
            cmd_rel(svc, int(argv[2], 0))
        elif cmd == "ospng":
            cmd_ospng(svc, argv[2], int(argv[3],0) if len(argv)>3 else OSD_PLANE_A, int(argv[4],0) if len(argv)>4 else 480)
        elif cmd == "osfill":
            cmd_osfill(svc, int(argv[2],0), int(argv[3],0), int(argv[4],0), int(argv[5],0), int(argv[6],0))
        elif cmd == "write16":
            cmd_write16(svc, int(argv[2], 0), int(argv[3], 0))
        elif cmd == "dump":
            cmd_dump(svc, int(argv[2], 0), int(argv[3], 0), argv[4])
        else:
            print(__doc__)
    finally:
        svc.close()


if __name__ == "__main__":
    main(sys.argv)




