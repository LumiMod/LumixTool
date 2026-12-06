"""Backend for the S5 focus-sound desktop app.

Commands:
  status                         -> JSON device/table state
  dump                           -> JSON of all 28 sound-table entries
  apply <pcm-file> <samples> <region_addr> -> upload PCM and retarget ID1
  apply-id <id> <pcm> <samples> <region_addr> -> alias for apply-slot
  apply-slot <index> <pcm> <samples> <region_addr> -> guarded physical region
  restore                        -> restore the stock ID1 entry
  restore-id <id> <32-byte-hex>  -> restore any entry from a saved hex blob
  scan [start] [length]          -> read-only map of free (0x55/zero) scratch RAM
  set-unlock <0|1>               -> restore or apply the 19 open-gate RAM patches

All writes are RAM-only; a battery pull restores stock behaviour.
"""
import argparse
import base64
import hashlib
import json
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
# Load the Windows-only transport only when needed; pure helpers work on any OS.
S = None


def protocol():
    global S
    if S is None:
        import s5svc
        S = s5svc
    return S

TBL = 0x86E35100
ID1 = TBL + 32
SCRATCH_START = 0x8F000000
SCRATCH_END = 0x8F800000
DRAM_START = 0x80000000
DRAM_END = 0xA0000000
MAX_DUMP_BYTES = 64 * 1024 * 1024
HEADER_MAGIC = b"LMXTSLOT"
HEADER_SIZE = 16
# Firmware configures a 2x ring buffer for IDs 1..3 and stops DMA asynchronously
# on soundplay_task after timer #3 fires; 2 KiB (~23 ms) of trailing zeros keeps
# the DMA overrun window silent instead of playing 0x55/stale scratch bytes.
TAIL_BYTES = 2048
SLOT_COUNT = 28
MAX_SAMPLES = 3 * 44100
ORIG_ID1 = bytes.fromhex(
    "010000008031aa06006aaa0680f5bf068066c00680380000b2ac310601000000"
)

# rileydeacon/s5-unlocker v1.7: 47 static MC801 firmware 2.9 signature anchors
# (address, allowed halfword values). Any mismatch aborts before any write.
SIG_CHECKS = (
    (0x866B493A, (0x2801,)),
    (0x866B493E, (0xB2E0,)),
    (0x866B4952, (0x486B,)),
    (0x866B4956, (0xBD10,)),
    (0x868261B4, (0x460D,)),
    (0x868261B6, (0x4628, 0x2000)),
    (0x868261B8, (0xE8BD,)),
    (0x866ACC9C, (0xD1E7, 0xBF00)),
    (0x8664425C, (0xD17B, 0xBF00)),
    (0x86462C34, (0x5E30, 0xD440)),
    (0x86462C36, (0x06F1, 0x870D)),
    (0x86462C40, (0x5E9A, 0xD4C0)),
    (0x86462C42, (0x06F1, 0x870D)),
    (0x866931B8, (0x8B6C, 0xD200)),
    (0x866931BA, (0x08A6, 0x870D)),
    (0x866931D4, (0x8C84, 0xD360)),
    (0x866931D6, (0x08A6, 0x870D)),
    (0x86F15E84, (0x00C0,)),
    (0x86F15E98, (0xFFFF,)),
    (0x86F15ED2, (0x00C1,)),
    (0x86F15EDE, (0xFFFF,)),
    (0x870895E4, (0x00C0,)),
    (0x87089634, (0xFFFF,)),
    (0x870896BC, (0x00C1,)),
    (0x870896EC, (0xFFFF,)),
    (0x86809784, (0xE92D,)),
    (0x86809992, (0xB570,)),
    (0x86860964, (0x2801,)),
    (0x86860990, (0x2008,)),
    (0x8640FF76, (0xB5F8,)),
    (0x86410026, (0xB508,)),
    (0x877C20BE, (0xF241, 0xF640)),
    (0x877C20C0, (0x7040, 0x4000)),
    (0x877C20C4, (0xF640,)),
    (0x877C20C6, (0x7080, 0x0000)),
    (0x8656E0F0, (0xF241, 0xF640)),
    (0x8656E0F2, (0x7040, 0x4000)),
    (0x8656E0F6, (0xF640,)),
    (0x8656E0F8, (0x7080, 0x0000)),
    (0x866DF88A, (0xF241, 0xF640)),
    (0x866DF88C, (0x7140, 0x4100)),
    (0x866DF890, (0xF640,)),
    (0x866DF892, (0x7180, 0x0100)),
    (0x86A08AF8, (0x1740, 0x0C00)),
    (0x86A08B24, (0x03E9,)),
    (0x86A10CC0, (0x0002,)),
    (0x86A10E40, (0x0002,)),
)
HOOK_BOUNDARY_CHECKS = (
    (0x866930E6, 0xD00A),
    (0x866930F0, 0x2805),
)

# v1.5 expanded volatile RAM tables: 6K/5.9K at top of MOV, 100% stock modes preserved
NEW_NTSC_UI = 0x870DD200
NEW_PAL_UI = 0x870DD360
NEW_NTSC_WL = 0x870DD440
NEW_PAL_WL = 0x870DD4C0
LIVE_UI_BASE = 0x08A6836C

NTSC_UI_STK = (
    0x0092, 0x8092, 0x0094, 0x8094, 0x0095, 0x8095, 0x0096, 0x8096,
    0x0097, 0x8097, 0x009B, 0x809B, 0x009F, 0x809F, 0x00A1, 0x80A1,
    0x00A5, 0x80A5, 0x00A8, 0x80A8, 0x00A7, 0x80A7, 0x00BE, 0x80BE,
    0x00C0, 0x80C0, 0x00CC, 0x80CC, 0x00CE, 0x80CE, 0x00D1, 0x80D1,
    0x00D2, 0x80D2,
)
NTSC_UI_NEW = (0x00ED, 0x80ED, 0x00F4, 0x80F4, 0x00F1, 0x80F1) + NTSC_UI_STK

PAL_UI_STK = (
    0x0093, 0x8093, 0x00FE, 0x80FE, 0x00FF, 0x80FF, 0x009C, 0x809C,
    0x00A0, 0x80A0, 0x00A2, 0x80A2, 0x00A6, 0x80A6, 0x00BF, 0x80BF,
    0x00C1, 0x80C1, 0x00CD, 0x80CD, 0x00CF, 0x80CF,
)
PAL_UI_NEW = (0x00F3, 0x80F3) + PAL_UI_STK

NTSC_WL_NEW = (
    0x00ED, 0x80ED, 0x00F4, 0x80F4, 0x00F1, 0x80F1,
    0x0021, 0x8021, 0x0023, 0x8023, 0x0026, 0x8026, 0x001C, 0x801C,
    0x001F, 0x801F, 0x00F9, 0x80F9, 0x00FB, 0x80FB, 0x00FD, 0x80FD,
    0x008B, 0x808B, 0x0092, 0x8092, 0x0094, 0x8094, 0x0095, 0x8095,
    0x0096, 0x8096, 0x0097, 0x8097, 0x009F, 0x809F, 0x00A5, 0x80A5,
    0x00A7, 0x80A7, 0x009B, 0x809B, 0x00A1, 0x80A1, 0x00A8, 0x80A8,
    0x00BE, 0x80BE, 0x00C0, 0x80C0, 0x00CC, 0x80CC, 0x00CE, 0x80CE,
    0x00D1, 0x80D1, 0x00D2, 0x80D2,
)
PAL_WL_NEW = (
    0x00F3, 0x80F3,
    0x0022, 0x8022, 0x0024, 0x8024, 0x001D, 0x801D, 0x00FA, 0x80FA,
    0x00FC, 0x80FC, 0x008C, 0x808C, 0x0093, 0x8093, 0x00FF, 0x80FF,
    0x00FE, 0x80FE, 0x00A0, 0x80A0, 0x00A6, 0x80A6, 0x009C, 0x809C,
    0x00A2, 0x80A2, 0x00BF, 0x80BF, 0x00C1, 0x80C1, 0x00CD, 0x80CD,
    0x00CF, 0x80CF,
)

# rileydeacon/s5-unlocker v1.5: 11 core control halfwords
# (address, unlocked value, stock value): 4 table pointers + unlimited rec + 2 HDMI live fixes
UNLOCK_PATCHES = (
    (0x86462C34, 0xD440, 0x5E30),  # ptr_ntsc_wl_lo
    (0x86462C36, 0x870D, 0x06F1),  # ptr_ntsc_wl_hi
    (0x86462C40, 0xD4C0, 0x5E9A),  # ptr_pal_wl_lo
    (0x86462C42, 0x870D, 0x06F1),  # ptr_pal_wl_hi
    (0x866931B8, 0xD200, 0x8B6C),  # ptr_ntsc_ui_lo
    (0x866931BA, 0x870D, 0x08A6),  # ptr_ntsc_ui_hi
    (0x866931D4, 0xD360, 0x8C84),  # ptr_pal_ui_lo
    (0x866931D6, 0x870D, 0x08A6),  # ptr_pal_ui_hi
    (0x868261B6, 0x2000, 0x4628),  # unlimited_all
    (0x866ACC9C, 0xBF00, 0xD1E7),  # hdmi_live_6k_1
    (0x8664425C, 0xBF00, 0xD17B),  # hdmi_live_6k_2
)

# rileydeacon/s5-unlocker v1.7: Cinema Mode (12 halfwords: John Druzbik — Zero V-Log NR & Sharpening)
# 11 halfwords zero V-Log sharpening & 2D/RAW NR at slider 0 (+0.5..+10 stays stock);
# 1 halfword (0x86514FBC) bypasses hardware 3D temporal NR globally.
CINEMA_PATCHES = (
    (0x86514FBC, 0xE006, 0xD006),  # yctdnr_hw_bypass
    (0x8652DA84, 0x200B, 0x201D),  # vlog_main_yc_sharp
    (0x867CD284, 0x200B, 0x201E),  # vlog_sec_edge_sharp
    (0x865256B4, 0x2301, 0x4879),  # vlog_nr_55c6_0
    (0x865256B6, 0xE7F9, 0xF24D),  # vlog_nr_55c6_1
    (0x865256B8, 0xBF00, 0x433C),  # vlog_nr_55c6_2
    (0x867C936A, 0x2001, 0x488B),  # vlog_nr_9332_0
    (0x867C936C, 0xE0B5, 0xF64D),  # vlog_nr_9332_1
    (0x867C936E, 0xBF00, 0x734E),  # vlog_nr_9332_2
    (0x86524AA8, 0x2001, 0x4891),  # vlog_nr_4572_0
    (0x86524AAA, 0xE006, 0xF64E),  # vlog_nr_4572_1
    (0x86524AAC, 0xBF00, 0x61F4),  # vlog_nr_4572_2
)

CAP_WORD_ADDR = 0x868261B6

# rileydeacon/s5-unlocker v1.6/v1.7: Opt-in postboot2 Flash persistence (2 KiB loader)
FLASH_SRC_RAM = 0x870F0000
FLASH_RB_RAM = 0x870F2000
PB2_RAM_BASE = 0x876E7000
PB2_SIZE = 0x20000
STOCK_PB2_SHA256 = "76a627dc813626668f242f3da0001e9c7df6cb6983a68093951b42d4b8a81284"
FLASH_LOADER_ADDR = 0x870DD000
FLASH_STATUS_ADDR = 0x870DD100
FLASH_HOOK_ADDR = 0x866930EA
FLASH_HOOK_STOCK = (0xF021, 0xFBF6)
FLASH_HOOK_PATCH = (0xF249, 0xDF89)
FLASH_HOOK_REGION_ADDR = 0x866930E8
FLASH_HOOK_REGION_STOCK = (0x2000, 0xF021, 0xFBF6, 0xB188)
FLASH_HOOK_REGION_TRAMP = (0xF8DF, 0xF000, 0x7029, 0x076E)
FLASH_STUB = (
    0xB57F, 0x4C0F, 0x6820, 0xB9B0, 0x2001, 0x6020, 0xF732, 0xD7B3,
    0x480C, 0x490D, 0x4A0D, 0xF72C, 0xDBB5, 0x6060, 0x480A, 0x490C,
    0x4A0A, 0xF72C, 0xDCB6, 0x60A0, 0xF732, 0xD7A5, 0x4D09, 0x6828,
    0x60E0, 0x68E8, 0x6120, 0xE8BD, 0x407F, 0xF5D7, 0x9C4E, 0xBF00,
    0xD100, 0x870D, 0x0000, 0x070F, 0x0000, 0x4048, 0x0800, 0x0000,
    0x2000, 0x070F, 0x2000, 0x870F,
)
OPTB_B64 = (
    "TE9BRABwPAsAcDwL6DBpBvAwaQYgcG4HKHBuB//////f+ADwKXBuB/C0JkgmSSdKAWBCYDCkIGgA"
    "KAjQA2hhaItCAtCiaJNCKdEMNPPnN6QgaAAoCNADiGFoi0IC0KJok0Ic0Qw08+cZSBpJGkoDaAtg"
    "BDAEMQQ6+dEfpCBoACgD0KJoAmAMNPjnKKQgaAAoA9CiaAKADDT45wAlAOAPTQ9MASAgYGVgDkuY"
    "Rw5LmEfwvAAgDUuYRwAoAdEMSxhHDEsYR+gwaYYAICHw9vuIsQBybocA0g2HEAMAAAAW1brgd26H"
    "d/9ABicAQQbbSGsGFTFpBvEwaQY0LEaGMF7xBkDUDYdALEaGml7xBsDUDYe4MWmGbIumCADSDYfU"
    "MWmGhIymCGDTDYcAAAAAtmGChihGAAAAIAAAnMxqhufRAAAAvwAAXEJkhnvRAAAAvwAAAAAAAP//"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "///////////////////////////////////////////////////////////////////////////t"
    "AAEBAAAAAO2AAQEAAAAA9AABAQAAAAD0gAEBAAAAAPEAAQEAAAAA8YABAQAAAACSAAEBAAAAAJKA"
    "AQEAAAAAlAABAQAAAACUgAEBAAAAAJUAAQEAAAAAlYABAQAAAACWAAEBAAAAAJaAAQEAAAAAlwAB"
    "AQAAAACXgAEBAAAAAJsAAQEAAAAAm4ABAQAAAACfAAEBAAAAAJ+AAQEAAAAAoQABAQAAAAChgAEB"
    "AAAAAKUAAQEAAAAApYABAQAAAACoAAEBAAAAAKiAAQEAAAAApwABAQAAAACngAEBAAAAAL4AAQEA"
    "AAAAvoABAQAAAADAAAEBAAAAAMCAAQEAAAAAzAABAQAAAADMgAEBAAAAAM4AAQEAAAAAzoABAQAA"
    "AADRAAEBAAAAANGAAQEAAAAA0gABAQAAAADSgAEBAAAAAP//AAAAAAAA////////////////////"
    "////////////8wABAQAAAADzgAEBAAAAAJMAAQEAAAAAk4ABAQAAAAD+AAEBAAAAAP6AAQEAAAAA"
    "/wABAQAAAAD/gAEBAAAAAJwAAQEAAAAAnIABAQAAAACgAAEBAAAAAKCAAQEAAAAAogABAQAAAACi"
    "gAEBAAAAAKYAAQEAAAAApoABAQAAAAC/AAEBAAAAAL+AAQEAAAAAwQABAQAAAADBgAEBAAAAAM0A"
    "AQEAAAAAzYABAQAAAADPAAEBAAAAAM+AAQEAAAAA//8AAAAAAAD/////////////////////////"
    "///////tAO2A9AD0gPEA8YAhACGAIwAjgCYAJoAcAByAHwAfgPkA+YD7APuA/QD9gIsAi4CSAJKA"
    "lACUgJUAlYCWAJaAlwCXgJ8An4ClAKWApwCngJsAm4ChAKGAqACogL4AvoDAAMCAzADMgM4AzoDR"
    "ANGA0gDSgP////////////////MA84AiACKAJAAkgB0AHYD6APqA/AD8gIwAjICTAJOA/wD/gP4A"
    "/oCgAKCApgCmgJwAnICiAKKAvwC/gMEAwYDNAM2AzwDPgP//////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////AQAAAAAAAAAAAAAAAAAAAP////////////////////8="
)

# Luminol postboot2 v4 bootstrapper (2 KiB LOAD container @ 0x076E7000 -> hooks Online Manual
# v4 fix: all Cached Low-VA code/state writes go through 0x06xx/0x07xx (High-VA is Uncached and
# bypasses L2; writing code through it leaves stale L2 lines -> thunk re-entry/freeze).
# 0x068A35A6 once via 4-byte-aligned 12 B copy @ 0x068A35A4..0x068A35B0, installs 984 B Stage-1
# loader @ 0x070FA000 + 2 key hooks 0x064759C6/0x06642F5C + zeroes BOOT_ENV/APP_STATE while
# preserving warm-reboot S5BootGuard, restores 0x068A35A4..0x068A35B0 to stock, and returns to
# stock 0x068A35A7 — zero FS/SD I/O inside thunk, zero boot/standby/key-task risk).
LUMINOL_PB2_B64 = (
    "TE9BRABwPAsAcDwLpDWKBrA1igYgcG4HLHBuB//////V59/4BPAAvy1wbgct6f9QMkgzSTNKNEsB"
    "YEJgg2AzTCCIM0mIQkHRYIgySYhCPdExTSiIMUmIQjjRaIgwSYhCNNEwSDBJMUoDaAtgBDAEMQQ6"
    "+dEAIy5JLkoLYAQxBDr70S1JLUoLYAQxBDr70QhoK06wQgPQC2BLYItgy2AQMShKC2AEMQQ6+9En"
    "SCdJIIBhgCdIJ0kogGmAJ0wnSAEhJ0ogYGFgoWDiYAbgIkwjSAEhJEogYGFgomAjS5hHI0uYRwAg"
    "B+4RD7/zT4+/82+Pvej/UN/4APCnNYoGpDWKBtXncLUORgVGqSAb9sZZRwbN8QAAW/4AAFwvZAZ8"
    "8AAA4f4AAABybgcAoA+H2AMAAADADwcAQAAAAAAgBwAgAABTNUJH8C8AAITwAAAb0wAAt/IAACLa"
    "AADgd24HTFVNMQCgDwfRugAAd/9ABicAQQb/////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "//////////////////////////////////////////////////////////////////////////8Q"
    "tQRGILFDaAErAdEA8Gz4IEa96BBASfUzmyDwHwMfMQFEIfAfAb/zT4+LQgLTv/NPj3BHB+46PyAz"
    "9ucg8B8DHzEBRCHwHwG/80+Pi0IC07/zT49wRwfuPj8gM/bnCLX/99v/ACMH7hE/B+4VPwfu1T+/"
    "80+Pv/Nvjwi9MLVP8P8zAUQITYhCAdHYQzC9EPgBK1NACCJD8wAEAToE6gUEhOpTA/fR7ucgg7jt"
    "f7UGRgxIDUYAJP/3wf8AlAKrAZMBRitGIkYwRs3pAkQ49xjXMLkESClG//ex/wOYBLBwvSBG++cA"
    "xA8HoEuhSBpoLenwT5GwgkIe0J5MGkYAIQL4ARuiQvvRAyKagJtK2YA0IZlg2mGZShpimUpaYplK"
    "mmKZStpiT/QAYhpjv/Nfjxhgjkj/93L/jUgDe8O5Q3uzuZJKASNS6AAfQugANAAs+dG/81uPWbkC"
    "exq5QnsC8P8GQrGCSwAiv/Nbj8P4ACERsL3o8I+GSt/4HJIRaElFDdFSaAEqCtlDcwUjg3M0If/3"
    "RP+/81uPwPgAYejnc0oBJAAnE2kBMxNhe0sBkwGdDfESAwWXB6pV+AQLBanN6QZ3rfgScAGVLPfu"
    "1QAoQPC6gAeaASMFmAap4fZ83wVGAChA8LCABpggIf/3YP8DRgaYICsE0AAh3/az3wIkouBiSwiq"
    "ZkkT+AFLi0IC+AFL+dFjSwiamkLt0QmbAyvq0Qqbs/Hib+bRDJxjHrP1gC/h0t34NKDE9YAjmkXb"
    "2N34LIC48eJv1tME8eJjmEUCk9HSGPABD87QT/AACyJGBpiy9QBvA5IRRii/T/QAYf/3Hv+YsQOa"
    "ACEB8eFsDPX4LJz4AOQB6wsMATGIQgzx4myM+ADg8NESGoNE4NEGmAAh3/Zf31xFTdEhRk/w4mD/"
    "9+b+DpsCRphCVtEAI6pFPdE0TU/w4mAE6woB3/igoP/3x/4raBAhLkhLRR+/xfgAkAAja2CrYGto"
    "ATNrYKtoATOrYOpg//eS/or4D2AAI8r4FEBQRsr4GCCK+A4wwEcCRgAof/Rzr2hgECEdSP/3fv6/"
    "81+PASM0IYr4DDBQRv/3df6/81uPyvgAIRnnAplLVQE1u+cEJHMcASbbsgIrf/QurwZINCGEc//3"
    "YP4AI7/zW4/A+AAxA+cDJOznAL8AwA8HU0RLMzTADwcboA8HPaAPB1+gDwd9oA8HAMQPBwDBDwcA"
    "ICAHUzVCR9CjDwcgxA8HUzVESwi1//ef/r3oCEDF9bicAABBOlxTNV9ESy5CSU4AQjpcUzVfREsu"
    "QklOAAAAtKMPB8GjDwf/////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////////////////////////////////////////////////////"
    "////////////////////////////TFVNMQAAAAAAAAAAAAAAAP////////////////////8="
)
LUMINOL_CORE_ANCHORS = (
    (0x866930E6, (0xD00A,)),
    (0x866930F0, (0x2805,)),
    (0x86809784, (0xE92D,)),
    (0x86809992, (0xB570,)),
    (0x86860964, (0x2801,)),
    (0x86860990, (0x2008,)),
    (0x8640FF76, (0xB5F8,)),
    (0x86410026, (0xB508,)),
    (0x86643680, (0xB57F, 0xF8DF)),
    (0x86643688, (0x287D,)),
    (0x864759C4, (0x68E0,)),
    (0x864759CA, (0xE11B,)),
    (0x86642F5A, (0x66A0,)),
    (0x86642F60, (0xB978,)),
    (0x868A35A4, (0xE7D5,)),
    (0x868A35A6, (0xB570, 0xF8DF)),
    (0x868A35B2, (0x4CAE,)),
)
# Pure RAM Luminol Stage-1 Loader constants (0-byte Flash write, cleared on battery pull)
LUMINOL_STAGE1_ADDR = 0x870FA000
LUMINOL_STAGE1_EMBED_OFF = 0x200
LUMINOL_STAGE1_SIZE = 984
LUMINOL_BOOT_ENV_ADDR = 0x870FC000
LUMINOL_BOOT_ENV_CLEAR_SIZE = 64
LUMINOL_LOADER_LOCK_ADDR = 0x870FC100
LUMINOL_APP_HEAP_REC_ADDR = 0x87200000
LUMINOL_APP_VPAT_REC_ADDR = 0x87201000
LUMINOL_BOOT_GUARD_ADDR = 0x87202000
LUMINOL_PERSIST_LOG_ADDR = 0x87202040
LUMINOL_ENV_MAGIC = 0x334B4453       # "SDK3"
LUMINOL_BOOT_GUARD_MAGIC = 0x47423553  # "S5BG"
LUMINOL_HEAP_PERSIST_MAGIC = 0x50483553  # "S5HP"
LUMINOL_VPAT_PERSIST_MAGIC = 0x54505653  # "SVPT"
LUMINOL_HOOK1_ADDR = 0x864759C6
LUMINOL_HOOK1_STOCK = (0xF1CD, 0xFE5B)
LUMINOL_HOOK1_PATCH = (0xF084, 0xD31B)
LUMINOL_HOOK2_ADDR = 0x86642F5C
LUMINOL_HOOK2_STOCK = (0xF07C, 0xFEE1)
LUMINOL_HOOK2_PATCH = (0xF2B7, 0xDA22)

# Real-Time JPEG Direct-Output 3D LUT (RAM-only, MC801 FW 2.9 verified)
LUT_PAYLOADS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lut_payloads.json")
LUT_PAYLOAD_ADDR = 0x86370000
LUT_HOOK_ADDR = 0x868243C0
LUT_HOOK_ORIG = bytes.fromhex("2de9f043")   # stmdb sp!, {r4-r9, lr}
LUT_HOOK_PATCH = bytes.fromhex("4bf71eb6")  # b.w 0x86370000
LUT_HOOK_NEXT_ADDR = 0x868243C4
LUT_HOOK_NEXT_ANCHOR = bytes.fromhex("04460068")  # mov r4, r0; ldr r0, [r0, #0]
LUT_PLAYBACK_PREV_ADDR = 0x866AE76E
LUT_PLAYBACK_PREV_ANCHOR = bytes.fromhex("0842")  # tst r0, r1
LUT_PLAYBACK_ADDR = 0x866AE770
LUT_PLAYBACK_ORIG = bytes.fromhex("13d0")   # beq.n 0x866ae79a
LUT_PLAYBACK_PATCH = bytes.fromhex("13e0")  # b.n   0x866ae79a
LUT_LOG_ADDR = 0x8F300000
LUT_LOCK_ADDR = 0x06373FFC
LUT_VA_MON_ADDR = 0x88BDC310
LUT_VA_ID_ADDR = 0x88BDC330
LUT_SLOTS_PTR_ADDR = 0x88A9D47C

# Firmware Update RAM Unlock (MC801 FW 2.9 verified, from s5_update_bypass)
UPD_CODE_ADDR = 0x868C704E          # u16: 0xD021 stock, 0xE023 ECDSA-skip, 0xE021 all-skip
UPD_CODE_STOCK = 0xD021
UPD_CODE_ECDSA_ONLY = 0xE023
UPD_CODE_ALL = 0xE021
UPD_CODE_ANCHORS = (
    (0x868C704A, 0x8B40),           # ldrh r0, [r0, #0x1A]
    (0x868C704C, 0x2801),           # cmp r0, #1
)
UPD_SWITCH_ADDR = 0x8631801A        # u16: official skip switch (0=verify, 1=skip ECDSA+SHA256)
UPD_SWITCH_OFF = 0x0000
UPD_SWITCH_ON = 0x0001
UPD_MENU_CODE_ADDR = 0x866924F4     # u16: 0x2102 (movs r1,#2 gray) / 0x2104 (legacy code patch)
UPD_MENU_CODE_STOCK = 0x2102
UPD_MENU_CODE_UNLOCKED = 0x2104
UPD_MENU_ANCHORS = (
    (0x866924F2, 0x4A4D),           # ldr r2, [pc, ...]
    (0x866924F6, 0x2000),           # movs r0, #0
    (0x866924F8, 0xB510),           # push {r4, lr}
)
UPD_MENU_ITEM_ADDR = 0x88A749BC     # u16: expected 0x0000 (item 0 = Firmware Update)
UPD_MENU_STATE_ADDR = 0x88A749BE    # u8 : 2=gray/disabled, 4=white/clickable
UPD_MENU_GRAY = 2
UPD_MENU_ENABLED = 4
UPD_GATE1_BLOCK_ADDR = 0x88AA0DE4   # u8 : USB/service mode update block flag
UPD_GATE2_USB_2C_ADDR = 0x88CC0DCC  # u8 : USB/peripheral mode 4
UPD_GATE3_USB_2B_ADDR = 0x88CC0DCB  # u8 : USB/peripheral mode 3
UPD_GATE4_NET_EE0_ADDR = 0x88CC1C80 # u32: wireless/network (safety gate - never bypassed)
UPD_GATE5_NET_EDC_ADDR = 0x88CC1C7C # u32: wireless/comm (safety gate - never bypassed)
UPD_GATE7_LOCK_ADDR = 0x88CC1DA0    # u8 : global lock flag



def read_bytes(svc, addr, n):
    """0x5C reads need 1 KiB alignment; slice the wanted window out."""
    transport = protocol()
    aligned = addr & ~0x3FF
    skip = addr - aligned
    out = b""
    for off in range(0, skip + n, 1024):
        r = svc.exchange(transport.build_0x5c(aligned + off))
        if len(r) != 1030 or r[3] != 5:
            raise RuntimeError("read failed at 0x%X" % (aligned + off))
        out += r[4:1028]
    return out[skip:skip + n]


def validate_index(idx):
    if type(idx) is not int or not 0 <= idx < SLOT_COUNT:
        raise ValueError("index must be 0..27")
    return idx


def entry_addr(idx):
    return TBL + validate_index(idx) * 32


def span_bytes(samples):
    return HEADER_SIZE + samples * 2 + TAIL_BYTES


def validate_region(addr, samples):
    if (type(addr) is not int or addr % 1024 != 0
            or not SCRATCH_START <= addr < SCRATCH_END
            or addr + span_bytes(samples) > SCRATCH_END):
        raise ValueError("region address must be 1 KiB aligned and span within 0x%08X..0x%08X"
                         % (SCRATCH_START, SCRATCH_END))
    return addr


def encode_header(idx, samples):
    validate_index(idx)
    if type(samples) is not int or not 0 < samples <= MAX_SAMPLES:
        raise ValueError("sample count out of range")
    return struct.pack("<8sII", HEADER_MAGIC, idx, samples)


def decode_header(raw):
    if len(raw) < HEADER_SIZE:
        return None
    magic, idx, samples = struct.unpack_from("<8sII", raw)
    return ((idx, samples) if magic == HEADER_MAGIC and 0 <= idx < SLOT_COUNT
            and 0 < samples <= MAX_SAMPLES else None)


def region_is_free(raw, idx):
    """The 0x8F scratch area keeps stale bytes across boots, so only an
    existing slot header for a different index counts as occupied."""
    validate_index(idx)
    for offset in range(0, len(raw), 1024):
        header = decode_header(raw[offset:offset + HEADER_SIZE])
        if header is not None and header[0] != idx:
            return False
    return True


class RegionNotFree(RuntimeError):
    def __init__(self, addr):
        super().__init__("region not free")
        self.address = "0x%08X" % addr


def guard_region(svc, idx, samples, addr):
    validate_region(addr, samples)
    total = span_bytes(samples)
    for offset in range(0, total, 1024):
        block = read_bytes(svc, addr + offset, min(1024, total - offset))
        if offset == 0:
            old_header = decode_header(block)
            if old_header and addr + HEADER_SIZE + old_header[1] * 2 > SCRATCH_END:
                raise RegionNotFree(addr)
        if not region_is_free(block, idx):
            raise RegionNotFree(addr)
    return addr


# Every address used here (sound table, body-version field, scratch RAM) was
# verified on DC-S5 firmware 2.90 only. Other firmware may keep something else
# at these addresses, so writes are refused unless the body version is listed.
VERSION_ADDR = 0x863B0000
VERIFIED_BODY_VERSIONS = {0x0290}
PROGRAM_VIRT = (0x06280000, 0x07280000)   # program image, 16 MiB at 0x86280000
LEGACY_SCRATCH_VIRT = (0x0B5B0000, 0x0BAD0000)  # scratch briefly used in commit e59b596
MAX_TABLE_BYTES = 0x100000  # +0x14 is the PCM length in bytes


class UnsupportedFirmware(RuntimeError):
    pass


def read_body_version(svc):
    return struct.unpack_from("<H", read_bytes(svc, VERSION_ADDR, 2), 0)[0]


def read_half(svc, addr):
    return struct.unpack_from("<H", read_bytes(svc, addr, 2), 0)[0]


def read_halves(svc, addrs):
    """Read scattered halfwords, reusing each 1 KiB block they fall into."""
    blocks = {}
    out = []
    for addr in addrs:
        base = addr & ~0x3FF
        if base not in blocks:
            blocks[base] = read_bytes(svc, base, 1024)
        out.append(struct.unpack_from("<H", blocks[base], addr - base)[0])
    return out


def write_half(svc, addr, value):
    ack = svc.exchange_write(protocol().build_0x9c(addr, value & 0xFFFF))
    if (len(ack) < 6 or ack[0] != 0x08 or ack[1] != 0 or ack[2] != 0xFF
            or ack[3] not in (0x00, 0x01)
            or ack[-2] != (sum(ack[1:-2]) & 0xFF) or ack[-1] != 0):
        raise RuntimeError("0x9C 写入被拒绝或校验和错误 (0x%08X)" % addr)


def write_byte(svc, addr, value):
    """Read-modify-write a single byte via 2-byte aligned 0x9C halfword write."""
    aligned = addr & ~1
    cur = read_half(svc, aligned)
    if addr & 1:
        new_val = (cur & 0x00FF) | ((value & 0xFF) << 8)
    else:
        new_val = (cur & 0xFF00) | (value & 0xFF)
    if new_val == cur:
        return
    write_half(svc, aligned, new_val)
    got = read_half(svc, aligned)
    if got != new_val:
        raise RuntimeError("回读校验不一致 0x%08X：实际 0x%04X，期望 0x%04X"
                           % (aligned, got, new_val))


def build_postboot2_image(include_cinema=False):
    img = bytearray(base64.b64decode(OPTB_B64))
    if len(img) != 2048:
        raise RuntimeError("unexpected postboot2 base image size")
    if not include_cinema:
        return bytes(img)
    if struct.unpack_from("<I", img, 0x150)[0] != 0:
        raise RuntimeError("unexpected postboot2 table terminator")
    off = 0x150
    for addr, unl, stk in CINEMA_PATCHES:
        struct.pack_into("<III", img, off, addr & 0xFFFFFFFF, stk & 0xFFFFFFFF, unl & 0xFFFFFFFF)
        off += 12
    struct.pack_into("<I", img, off, 0)
    return bytes(img)


def build_luminol_pb2_image():
    img = base64.b64decode(LUMINOL_PB2_B64)
    if len(img) != 2048 or struct.unpack_from("<I", img, 0)[0] != 0x44414F4C:
        raise RuntimeError("unexpected Luminol postboot2 image")
    return img


def make_stock_pb2():
    out = bytearray(b"\xFF" * 2048)
    hdr = (0x44414F4C, 0x0B3C7000, 0x0B3C7000, 0x0B3C7000,
           0x0B3C7000, 0x076E701C, 0x076E701C, 0xFFFFFFFF)
    for idx, val in enumerate(hdr):
        struct.pack_into("<I", out, idx * 4, val)
    return bytes(out)


def matches_pb2_image(buf, img):
    if len(buf) != PB2_SIZE or len(img) != 2048:
        return False
    if buf[:0x7E0] != img[:0x7E0] or buf[0x7F0:2048] != img[0x7F0:2048]:
        return False
    return buf[2048:] == b"\xFF" * (PB2_SIZE - 2048)


def classify_pb2_bytes(buf):
    digest = hashlib.sha256(buf).hexdigest()
    if digest == STOCK_PB2_SHA256:
        return "stock", digest
    std_img = build_postboot2_image(False)
    if matches_pb2_image(buf, std_img):
        return "installed_standard", digest
    cin_img = build_postboot2_image(True)
    if matches_pb2_image(buf, cin_img):
        return "installed_cinema", digest
    lum_img = build_luminol_pb2_image()
    if matches_pb2_image(buf, lum_img):
        return "installed_luminol", digest
    if buf[2048:] == b"\xFF" * (PB2_SIZE - 2048):
        if buf[:0x28] == std_img[:0x28]:
            return "upgrade", digest
        if buf[:4] == b"LOAD" and (buf[:0x28] == lum_img[:0x28] or buf[0x7E0:0x7E4] == b"LUM1"):
            return "upgrade_luminol", digest
    return "unknown", digest


def build_luminol_stage1_loader():
    img = build_luminol_pb2_image()
    return img[LUMINOL_STAGE1_EMBED_OFF:LUMINOL_STAGE1_EMBED_OFF + LUMINOL_STAGE1_SIZE]


def inspect_luminol_ram(svc):
    """Read-only: classify pure-RAM Luminol Stage-1 hook and runtime status."""
    vals = read_halves(svc, [
        LUMINOL_HOOK1_ADDR, LUMINOL_HOOK1_ADDR + 2,
        LUMINOL_HOOK2_ADDR, LUMINOL_HOOK2_ADDR + 2,
    ])
    h1 = (vals[0], vals[1])
    h2 = (vals[2], vals[3])
    if h1 == LUMINOL_HOOK1_STOCK and h2 == LUMINOL_HOOK2_STOCK:
        return "stock"
    env_raw = read_bytes(svc, LUMINOL_BOOT_ENV_ADDR, 16)
    magic = struct.unpack_from("<I", env_raw, 0)[0]
    loaded = env_raw[12]
    if magic == LUMINOL_ENV_MAGIC and loaded == 1:
        return "active"
    if h1 == LUMINOL_HOOK1_PATCH and h2 == LUMINOL_HOOK2_PATCH:
        return "staged"
    return "partial"


def verify_luminol_flash_anchors(svc):
    ver = read_body_version(svc)
    if ver not in VERIFIED_BODY_VERSIONS:
        raise UnsupportedFirmware(
            "机身版本不匹配 (0x%04X)，仅支持初代 DC-S5 (MC801) 官方固件 2.9" % ver
        )
    addrs = [addr for addr, _allowed in LUMINOL_CORE_ANCHORS]
    values = read_halves(svc, addrs)
    for (addr, allowed), value in zip(LUMINOL_CORE_ANCHORS, values):
        if value not in allowed:
            raise UnsupportedFirmware(
                "Luminol 引导锚点不匹配 (0x%08X = 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9"
                % (addr, value)
            )


def verify_unlock_signatures(svc):
    addrs = [addr for addr, _allowed in SIG_CHECKS] + [addr for addr, _val in HOOK_BOUNDARY_CHECKS]
    values = read_halves(svc, addrs)
    sig_vals = values[:len(SIG_CHECKS)]
    bound_vals = values[len(SIG_CHECKS):]
    for (addr, allowed), value in zip(SIG_CHECKS, sig_vals):
        if value not in allowed:
            raise UnsupportedFirmware(
                "固件特征不匹配 (0x%08X = 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9"
                % (addr, value))
    for (addr, expected), value in zip(HOOK_BOUNDARY_CHECKS, bound_vals):
        if value != expected:
            raise UnsupportedFirmware(
                "Hook 边界锚点不匹配 (0x%08X = 0x%04X，期望 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9"
                % (addr, value, expected))


def verify_cinema_anchors(svc):
    values = read_halves(svc, [addr for addr, _u, _s in CINEMA_PATCHES])
    for (addr, unl, stk), value in zip(CINEMA_PATCHES, values):
        if value not in (stk, unl):
            raise UnsupportedFirmware(
                "Cinema Mode 锚点不匹配 (0x%08X = 0x%04X)，已拒绝写入" % (addr, value))


def _encode_ui_list(qids, flags):
    out = bytearray((len(qids) + 1) * 8)
    for k, qid in enumerate(qids):
        struct.pack_into("<HHHH", out, k * 8, qid, flags, 0, 0)
    struct.pack_into("<HHHH", out, len(qids) * 8, 0xFFFF, 0, 0, 0)
    return bytes(out)


def _encode_wl_list(qids):
    return struct.pack("<%dH" % (len(qids) + 1), *(tuple(qids) + (0xFFFF,)))


def inspect_unlock(svc):
    """Read-only: inspect v1.7 open-gate RAM, Cinema Mode, and postboot2 Flash state."""
    info = {
        "totalAnchors": len(SIG_CHECKS),
        "totalPatches": len(UNLOCK_PATCHES),
        "totalCinemaPatches": len(CINEMA_PATCHES),
    }
    try:
        addrs = (
            [addr for addr, _allowed in SIG_CHECKS]
            + [addr for addr, _val in HOOK_BOUNDARY_CHECKS]
            + [patch[0] for patch in UNLOCK_PATCHES]
            + [patch[0] for patch in CINEMA_PATCHES]
            + [FLASH_HOOK_ADDR, FLASH_HOOK_ADDR + 2]
        )
        values = read_halves(svc, addrs)
        pos = 0
        sig_vals = values[pos:pos + len(SIG_CHECKS)]
        pos += len(SIG_CHECKS)
        bound_vals = values[pos:pos + len(HOOK_BOUNDARY_CHECKS)]
        pos += len(HOOK_BOUNDARY_CHECKS)
        patch_values = values[pos:pos + len(UNLOCK_PATCHES)]
        pos += len(UNLOCK_PATCHES)
        cinema_values = values[pos:pos + len(CINEMA_PATCHES)]
        pos += len(CINEMA_PATCHES)
        hook_vals = tuple(values[pos:pos + 2])

        for (addr, allowed), value in zip(SIG_CHECKS, sig_vals):
            if value not in allowed:
                raise UnsupportedFirmware(
                    "固件特征不匹配 (0x%08X = 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9"
                    % (addr, value))
        for (addr, expected), value in zip(HOOK_BOUNDARY_CHECKS, bound_vals):
            if value != expected:
                raise UnsupportedFirmware(
                    "Hook 边界锚点不匹配 (0x%08X = 0x%04X，期望 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9"
                    % (addr, value, expected))

        unlocked_words = sum(1 for patch, value in zip(UNLOCK_PATCHES, patch_values) if value == patch[1])
        stock_words = sum(1 for patch, value in zip(UNLOCK_PATCHES, patch_values) if value == patch[2])
        cinema_words = sum(1 for patch, value in zip(CINEMA_PATCHES, cinema_values) if value == patch[1])
        cinema_supported = all(value in (patch[1], patch[2]) for patch, value in zip(CINEMA_PATCHES, cinema_values))

        ram_unlocked = unlocked_words == len(UNLOCK_PATCHES)
        ram_partial = (not ram_unlocked) and (stock_words != len(UNLOCK_PATCHES))
        ram_cinema = cinema_words == len(CINEMA_PATCHES)
        flash_staged = hook_vals == FLASH_HOOK_PATCH

        pb2_state = "unknown"
        pb2_sha256 = ""
        pb2_supported = False
        pb2_error = None
        try:
            pb2_buf = read_bytes(svc, PB2_RAM_BASE, PB2_SIZE)
            pb2_state, pb2_sha256 = classify_pb2_bytes(pb2_buf)
            pb2_supported = pb2_state != "unknown"
            if not pb2_supported:
                pb2_error = "检测到非标准 postboot2 内存内容 (%s...)，为安全已禁用 Flash 持久化写入（纯 RAM 模式仍可用）" % pb2_sha256[:16]
        except Exception as pb2_exc:
            pb2_error = "读取 postboot2 失败 (%s)，为安全已禁用 Flash 持久化写入（纯 RAM 模式仍可用）" % pb2_exc

        permanent_installed = pb2_state in ("installed_standard", "installed_cinema")
        permanent_cinema = pb2_state == "installed_cinema"
        permanent_luminol = pb2_state == "installed_luminol"
        ram_luminol_state = "stock"
        try:
            verify_luminol_flash_anchors(svc)
            luminol_supported = True
            ram_luminol_state = inspect_luminol_ram(svc)
        except Exception:
            luminol_supported = False

        unlocked = ram_unlocked or permanent_installed
        cinema_mode = ram_cinema or permanent_cinema
        is_stock = (stock_words == len(UNLOCK_PATCHES)) and (cinema_words == 0) and (pb2_state == "stock")

        info.update({
            "supported": True,
            "firmware": "MC801 2.9",
            "unlocked": unlocked,
            "ramUnlocked": ram_unlocked,
            "partial": ram_partial,
            "fullyUnlocked": ram_unlocked or permanent_installed,
            "stock": is_stock,
            "unlockedWords": unlocked_words,
            "verifiedAnchors": len(SIG_CHECKS),
            "cinemaMode": cinema_mode,
            "ramCinema": ram_cinema,
            "cinemaSupported": cinema_supported,
            "cinemaWords": cinema_words,
            "pb2State": pb2_state,
            "pb2Sha256": pb2_sha256,
            "pb2Supported": pb2_supported,
            "permanentInstalled": permanent_installed,
            "permanentCinema": permanent_cinema,
            "permanentLuminol": permanent_luminol,
            "luminolSupported": luminol_supported,
            "ramLuminol": ram_luminol_state in ("staged", "active"),
            "ramLuminolState": ram_luminol_state,
            "flashStaged": flash_staged,
        })
        if pb2_error:
            info["pb2Error"] = pb2_error
    except Exception as exc:  # wrong body, wrong addresses or a dropped USB frame
        info.update({"supported": False, "unlocked": False, "error": str(exc)})
        # Even if Open Gate video tables were modified (e.g. Luminol v_patch active on SD),
        # still report Luminol postboot2 & RAM support/state when core anchors match V2.90!
        try:
            verify_luminol_flash_anchors(svc)
            pb2_buf = read_bytes(svc, PB2_RAM_BASE, PB2_SIZE)
            pb2_state, pb2_sha256 = classify_pb2_bytes(pb2_buf)
            hook_vals = tuple(read_halves(svc, [FLASH_HOOK_ADDR, FLASH_HOOK_ADDR + 2]))
            ram_luminol_state = inspect_luminol_ram(svc)
            info.update({
                "luminolSupported": True,
                "pb2State": pb2_state,
                "pb2Sha256": pb2_sha256,
                "pb2Supported": pb2_state != "unknown",
                "permanentLuminol": pb2_state == "installed_luminol",
                "ramLuminol": ram_luminol_state in ("staged", "active"),
                "ramLuminolState": ram_luminol_state,
                "flashStaged": hook_vals == FLASH_HOOK_PATCH,
            })
        except Exception:
            info.setdefault("luminolSupported", False)
    return info


def _write_bytes_with_progress(svc, base_addr, data, done_ref, total, step=32):
    for off in range(0, len(data), 2):
        val = struct.unpack_from("<H", data, off)[0]
        write_half(svc, base_addr + off, val)
        done_ref[0] += 1
        if done_ref[0] % step == 0 or done_ref[0] == total:
            print("PROGRESS %d %d" % (done_ref[0], total), flush=True)


def apply_unlock(svc, enable, cinema=False):
    """Apply or restore v1.5/v1.7 volatile RAM open-gate + live HDMI + optional Cinema Mode."""
    verify_unlock_signatures(svc)
    cinema_vals = read_halves(svc, [addr for addr, _u, _s in CINEMA_PATCHES])
    cinema_currently_active = any(val == unl for (_a, unl, _s), val in zip(CINEMA_PATCHES, cinema_vals))
    want_cinema = bool(enable and cinema)
    touch_cinema = want_cinema or cinema_currently_active
    if touch_cinema:
        verify_cinema_anchors(svc)

    logs = ["特征校验通过：MC801 固件 2.9（%d/%d 锚点吻合）"
            % (len(SIG_CHECKS), len(SIG_CHECKS))]

    ntsc_ui_blob = _encode_ui_list(NTSC_UI_NEW, 0x0101)
    pal_ui_blob = _encode_ui_list(PAL_UI_NEW, 0x0101)
    ntsc_wl_blob = _encode_wl_list(NTSC_WL_NEW)
    pal_wl_blob = _encode_wl_list(PAL_WL_NEW)
    live0 = read_half(svc, LIVE_UI_BASE)

    live_blob = None
    live_label = None
    if enable:
        if live0 in (0x0092, 0x00ED):
            live_blob = _encode_ui_list(NTSC_UI_NEW, 0x0104)
            live_label = "NTSC MOV"
        elif live0 in (0x0093, 0x00F3):
            live_blob = _encode_ui_list(PAL_UI_NEW, 0x0104)
            live_label = "PAL MOV"
    else:
        if live0 == 0x00ED:
            live_blob = _encode_ui_list(NTSC_UI_STK, 0x0104)
            live_label = "NTSC MOV"
        elif live0 == 0x00F3:
            live_blob = _encode_ui_list(PAL_UI_STK, 0x0104)
            live_label = "PAL MOV"

    total = len(UNLOCK_PATCHES) + (len(CINEMA_PATCHES) if touch_cinema else 0)
    if enable:
        total += (len(ntsc_ui_blob) + len(pal_ui_blob) + len(ntsc_wl_blob) + len(pal_wl_blob)) // 2
    if live_blob is not None:
        total += len(live_blob) // 2
    done = [0]

    if enable:
        for base, blob, label in (
            (NEW_NTSC_UI, ntsc_ui_blob, "NTSC UI"),
            (NEW_PAL_UI, pal_ui_blob, "PAL UI"),
            (NEW_NTSC_WL, ntsc_wl_blob, "NTSC WL"),
            (NEW_PAL_WL, pal_wl_blob, "PAL WL"),
        ):
            _write_bytes_with_progress(svc, base, blob, done, total)
            if read_bytes(svc, base, len(blob)) != blob:
                raise RuntimeError("扩展表 %s 回读校验不一致 (0x%08X)" % (label, base))
        logs.append("已写入并校验扩展表（6K/5.9K 置顶，保留全部原厂模式）")

    for addr, unlocked_value, stock_value in UNLOCK_PATCHES:
        target = unlocked_value if enable else stock_value
        write_half(svc, addr, target)
        got = read_half(svc, addr)
        if got != target:
            raise RuntimeError("回读校验不一致 0x%08X：实际 0x%04X，期望 0x%04X"
                               % (addr, got, target))
        done[0] += 1
        print("PROGRESS %d %d" % (done[0], total), flush=True)

    if touch_cinema:
        for addr, unlocked_value, stock_value in CINEMA_PATCHES:
            target = unlocked_value if want_cinema else stock_value
            write_half(svc, addr, target)
            got = read_half(svc, addr)
            if got != target:
                raise RuntimeError("Cinema Mode 回读校验不一致 0x%08X：实际 0x%04X，期望 0x%04X"
                                   % (addr, got, target))
            done[0] += 1
            print("PROGRESS %d %d" % (done[0], total), flush=True)

    if live_blob is not None:
        _write_bytes_with_progress(svc, LIVE_UI_BASE, live_blob, done, total)
        logs.append("已实时刷新机内菜单列表（%s）" % live_label)

    verified_words = len(UNLOCK_PATCHES) + (len(CINEMA_PATCHES) if want_cinema else 0)
    if enable:
        logs.append(
            "纯 RAM 解锁完成：6K 片门全开 + 5.9K (23.98p/29.97p/PAL 25p) + 实时 HDMI + 不限时录制"
            + (" + Cinema Mode (真 0% V-Log 锐化/降噪)" if want_cinema else "")
        )
    else:
        logs.append("恢复并校验完成：已还原全部 RAM 补丁为原厂默认状态")
    return {
        "ok": True,
        "unlocked": bool(enable),
        "cinemaMode": want_cinema,
        "verifiedWords": verified_words,
        "logs": logs,
    }


def _inspect_hook_region(svc):
    """Read and classify the 4 halfwords at 0x866930E8 without writing."""
    cur = tuple(read_halves(svc, [FLASH_HOOK_REGION_ADDR + k * 2 for k in range(4)]))
    if cur == FLASH_HOOK_REGION_STOCK:
        return "stock", cur
    if cur == FLASH_HOOK_REGION_TRAMP:
        return "trampoline", cur
    if cur[0] == FLASH_HOOK_REGION_STOCK[0] and cur[1:3] == FLASH_HOOK_PATCH and cur[3] == FLASH_HOOK_REGION_STOCK[3]:
        return "staged", cur
    if cur == (FLASH_HOOK_REGION_STOCK[0], FLASH_HOOK_PATCH[0], FLASH_HOOK_STOCK[1], FLASH_HOOK_REGION_STOCK[3]):
        return "partial_hook", cur
    for k in range(1, 4):
        if cur[:k] == FLASH_HOOK_REGION_STOCK[:k] and cur[k:] == FLASH_HOOK_REGION_TRAMP[k:]:
            return "partial_tramp_restore", cur
    return "unknown", cur


def _write_hook_region(svc, target_4):
    for k, val in enumerate(target_4):
        addr = FLASH_HOOK_REGION_ADDR + k * 2
        write_half(svc, addr, val)
    got = tuple(read_halves(svc, [FLASH_HOOK_REGION_ADDR + k * 2 for k in range(4)]))
    if got != tuple(target_4):
        raise RuntimeError(
            "0x866930E8 指令回读校验失败 (实际 %s，期望 %s)"
            % (" ".join("0x%04X" % v for v in got), " ".join("0x%04X" % v for v in target_4))
        )


def disarm_flash_hook_only(svc):
    """Restore only the 2-halfword temporary hook at FLASH_HOOK_ADDR to stock and verify."""
    write_half(svc, FLASH_HOOK_ADDR, FLASH_HOOK_STOCK[0])
    write_half(svc, FLASH_HOOK_ADDR + 2, FLASH_HOOK_STOCK[1])
    got = tuple(read_halves(svc, [FLASH_HOOK_ADDR, FLASH_HOOK_ADDR + 2]))
    if got != FLASH_HOOK_STOCK:
        raise RuntimeError(
            "卸载临时 Hook 回读校验失败 (0x%04X 0x%04X)" % (got[0], got[1])
        )


def clear_flash_scratch(svc):
    """Wipe FLASH_LOADER_ADDR and FLASH_STATUS_ADDR after a definitive verification or cancel."""
    for k in range(len(FLASH_STUB)):
        write_half(svc, FLASH_LOADER_ADDR + k * 2, 0xFFFF)
    for k in range(10):
        write_half(svc, FLASH_STATUS_ADDR + k * 2, 0xFFFF)


def disarm_flash_hook_and_scratch(svc):
    disarm_flash_hook_only(svc)
    clear_flash_scratch(svc)


def stage_flash_unlock(svc, action, cinema=False, profile="opengate"):
    """Step 1 of 2 for opt-in Flash persistence: stage 2 KiB postboot2 image & arm hook."""
    if action not in ("install", "uninstall"):
        raise ValueError("action must be install or uninstall")
    if profile not in ("opengate", "luminol"):
        raise ValueError("profile must be opengate or luminol")
    want_luminol = profile == "luminol"
    want_cinema = bool(action == "install" and not want_luminol and cinema)

    if want_luminol:
        verify_luminol_flash_anchors(svc)
    else:
        verify_unlock_signatures(svc)
    pb2_buf = read_bytes(svc, PB2_RAM_BASE, PB2_SIZE)
    pb2_state, pb2_sha256 = classify_pb2_bytes(pb2_buf)
    if pb2_state == "unknown":
        raise UnsupportedFirmware(
            "检测到非标准 postboot2 内存内容 (%s...)，已拒绝写入 Flash" % pb2_sha256[:16]
        )
    if want_cinema:
        verify_cinema_anchors(svc)

    # Read-only pre-check of 0x866930E8 BEFORE writing any staging buffer or touching hooks.
    hook_state, orig_region = _inspect_hook_region(svc)
    if hook_state == "unknown":
        raise RuntimeError(
            "0x866930E8 指令状态异常 (%s)，已拒绝写入 Flash"
            % " ".join("0x%04X" % v for v in orig_region)
        )
    if hook_state == "staged":
        prev_status = read_bytes(svc, FLASH_STATUS_ADDR, 20)
        prev_ran = struct.unpack_from("<I", prev_status, 0)[0]
        if prev_ran == 1:
            raise RuntimeError("检测到尚未校验的已触发 Flash 提交，请先执行校验后再重新暂存")

    if action == "uninstall":
        img = make_stock_pb2()
    elif want_luminol:
        img = build_luminol_pb2_image()
    else:
        img = build_postboot2_image(want_cinema)
    stub_bytes = struct.pack("<%dH" % len(FLASH_STUB), *FLASH_STUB)

    total = len(img) // 2 + 10 + len(FLASH_STUB) + 2
    done = [0]
    # Stage image, zero status, and stage stub BEFORE modifying 0x866930E8 so any failure leaves
    # an existing permanent trampoline completely untouched.
    _write_bytes_with_progress(svc, FLASH_SRC_RAM, img, done, total, step=32)
    if read_bytes(svc, FLASH_SRC_RAM, len(img)) != img:
        raise RuntimeError("暂存区 0x870F0000 2048 字节回读校验不一致，已中止")

    for k in range(10):
        write_half(svc, FLASH_STATUS_ADDR + k * 2, 0)
        done[0] += 1
    print("PROGRESS %d %d" % (done[0], total), flush=True)

    _write_bytes_with_progress(svc, FLASH_LOADER_ADDR, stub_bytes, done, total, step=16)
    if read_bytes(svc, FLASH_LOADER_ADDR, len(stub_bytes)) != stub_bytes:
        raise RuntimeError("Flash 加载器 0x870DD000 回读校验不一致，已中止")

    # Now mutate 0x866930E8 with rollback to orig_region on any error or readback mismatch.
    tramp_restored = hook_state in ("trampoline", "partial_tramp_restore")
    rollback_target = orig_region if hook_state in ("stock", "trampoline") else FLASH_HOOK_REGION_STOCK
    try:
        if orig_region != FLASH_HOOK_REGION_STOCK:
            _write_hook_region(svc, FLASH_HOOK_REGION_STOCK)
        write_half(svc, FLASH_HOOK_ADDR, FLASH_HOOK_PATCH[0])
        done[0] += 1
        write_half(svc, FLASH_HOOK_ADDR + 2, FLASH_HOOK_PATCH[1])
        done[0] += 1
        got_hook = tuple(read_halves(svc, [FLASH_HOOK_ADDR, FLASH_HOOK_ADDR + 2]))
        if got_hook != FLASH_HOOK_PATCH:
            raise RuntimeError(
                "临时 Hook 回读校验不一致 (0x%04X 0x%04X)" % (got_hook[0], got_hook[1])
            )
    except Exception:
        try:
            _write_hook_region(svc, rollback_target)
        except Exception:
            pass
        raise
    print("PROGRESS %d %d" % (total, total), flush=True)

    logs = [
        "postboot2 状态校验通过：%s (SHA-256: %s...)" % (pb2_state, pb2_sha256[:16]),
    ]
    if tramp_restored:
        logs.append("检测到已有持久跳板，已安全还原临时 Hook 区域")
    logs.append("2048 字节镜像与 Flash 写入存根已就绪，请在相机打开 MENU → 视频 → 录制质量 触发提交")
    return {
        "ok": True,
        "staged": True,
        "action": action,
        "profile": profile,
        "cinemaMode": want_cinema,
        "pb2StateBefore": pb2_state,
        "logs": logs,
    }


def verify_flash_unlock(svc, action, cinema=False, profile="opengate"):
    """Step 2 of 2 for opt-in Flash persistence: verify 2048-byte flash readback & disarm hook."""
    if action not in ("install", "uninstall"):
        raise ValueError("action must be install or uninstall")
    if profile not in ("opengate", "luminol"):
        raise ValueError("profile must be opengate or luminol")
    want_luminol = profile == "luminol"
    want_cinema = bool(action == "install" and not want_luminol and cinema)

    if want_luminol:
        verify_luminol_flash_anchors(svc)
    else:
        verify_unlock_signatures(svc)

    status_raw = read_bytes(svc, FLASH_STATUS_ADDR, 20)
    ran, wrc, rrc, hdr0, dst = struct.unpack_from("<5I", status_raw, 0)
    if ran != 1:
        return {
            "ok": False,
            "notTriggered": True,
            "ran": ran,
            "wrc": wrc,
            "rrc": rrc,
            "error": "尚未检测到相机菜单触发：请保持 USB 连接，在相机上打开 MENU → 视频 → 录制质量，看到列表后再点击「完成校验」。",
        }

    # First disarm only the temporary hook (if still armed) so opening the menu again cannot
    # re-trigger a second Flash write, while preserving FLASH_STATUS_ADDR & FLASH_RB_RAM for retry.
    hook_state, _orig = _inspect_hook_region(svc)
    if hook_state in ("staged", "partial_hook"):
        disarm_flash_hook_only(svc)

    if action == "uninstall":
        expected = make_stock_pb2()
    elif want_luminol:
        expected = build_luminol_pb2_image()
    else:
        expected = build_postboot2_image(want_cinema)
    print("PROGRESS 1 3", flush=True)
    # If read_bytes fails here (transient USB glitch), FLASH_STATUS_ADDR & FLASH_RB_RAM remain
    # intact so the user can retry verify_flash_unlock without losing the commit record.
    rb = read_bytes(svc, FLASH_RB_RAM, 2048)
    print("PROGRESS 2 3", flush=True)
    mism = sum(1 for a, b in zip(rb, expected) if a != b)

    # Definitive verification outcome obtained: now clear loader stub and commit status scratch.
    cleanup_err = None
    try:
        clear_flash_scratch(svc)
    except Exception as exc:
        cleanup_err = exc
    print("PROGRESS 3 3", flush=True)

    if cleanup_err is not None:
        raise RuntimeError("写入后清理暂存区失败：%s" % cleanup_err)
    if wrc != 0 or rrc != 0:
        raise RuntimeError("Flash 写入返回错误 (wrc=0x%08X rrc=0x%08X)，临时 Hook 已还原" % (wrc, rrc))
    if mism != 0:
        raise RuntimeError("Flash 回读校验不一致（%d/2048 字节不匹配），临时 Hook 已还原" % mism)

    tag = "luminol" if want_luminol else ("cinema" if want_cinema else "standard")
    return {
        "ok": True,
        "verified": True,
        "action": action,
        "profile": profile,
        "cinemaMode": want_cinema,
        "verifiedBytes": 2048,
        "ran": ran,
        "wrc": wrc,
        "rrc": rrc,
        "hdr0": "0x%08X" % hdr0,
        "dst": "0x%08X" % dst,
        "logs": [
            "VERIFIED 2048/2048 字节 Flash 回读完全一致 (%s/%s)，临时 Hook 已安全卸载"
            % (action, tag),
        ],
    }


def cancel_flash_unlock(svc):
    """Cancel a staged Flash commit and disarm the hook without touching Flash."""
    try:
        verify_unlock_signatures(svc)
    except UnsupportedFirmware:
        verify_luminol_flash_anchors(svc)
    hook_state, orig_region = _inspect_hook_region(svc)
    if hook_state == "unknown":
        raise UnsupportedFirmware(
            "0x866930E8 指令状态异常 (%s)，已拒绝执行取消清理"
            % " ".join("0x%04X" % v for v in orig_region)
        )

    status_raw = read_bytes(svc, FLASH_STATUS_ADDR, 20)
    ran = struct.unpack_from("<I", status_raw, 0)[0]
    if ran == 1:
        if hook_state in ("staged", "partial_hook"):
            disarm_flash_hook_only(svc)
        return {
            "ok": False,
            "alreadyTriggered": True,
            "error": "相机已通过菜单触发 Flash 写入，无法取消。临时 Hook 已卸载并保留了校验记录，请点击「完成校验」确认结果；如需恢复原厂请在校验后执行「卸载持久解锁」。",
        }

    if hook_state in ("stock", "trampoline"):
        return {
            "ok": True,
            "cancelled": False,
            "alreadyClean": True,
            "logs": ["当前无待取消的 Flash 暂存任务，未修改相机内存"],
        }

    if hook_state == "partial_tramp_restore":
        _write_hook_region(svc, FLASH_HOOK_REGION_STOCK)
        clear_flash_scratch(svc)
    else:
        disarm_flash_hook_and_scratch(svc)
    return {
        "ok": True,
        "cancelled": True,
        "logs": ["已取消 Flash 提交并卸载临时 Hook 与暂存存根（未写入内部存储）"],
    }


def load_lut_payloads():
    with open(LUT_PAYLOADS_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def inspect_lut(svc):
    """Read-only: verify DC-S5 2.9 LUT hook anchors and detect current RAM state."""
    info = {"supported": False, "enabled": False, "mode": "stock", "playbackFix": False}
    try:
        ver = read_body_version(svc)
        if ver not in VERIFIED_BODY_VERSIONS:
            raise UnsupportedFirmware("仅支持初代 DC-S5 (MC801) 固件 2.9")
        hook_bytes = read_bytes(svc, LUT_HOOK_ADDR, 8)
        play_bytes = read_bytes(svc, LUT_PLAYBACK_PREV_ADDR, 4)
        hook_insn = hook_bytes[:4]
        next_insn = hook_bytes[4:8]
        prev_play = play_bytes[:2]
        play_insn = play_bytes[2:4]
        if next_insn != LUT_HOOK_NEXT_ANCHOR or prev_play != LUT_PLAYBACK_PREV_ANCHOR:
            raise UnsupportedFirmware("固件 LUT 特征锚点不匹配，已拒绝写入")
        if hook_insn not in (LUT_HOOK_ORIG, LUT_HOOK_PATCH):
            raise UnsupportedFirmware("0x868243C0 指令未知 (%s)" % hook_insn.hex())
        if play_insn not in (LUT_PLAYBACK_ORIG, LUT_PLAYBACK_PATCH):
            raise UnsupportedFirmware("0x866AE770 指令未知 (%s)" % play_insn.hex())
        enabled = hook_insn == LUT_HOOK_PATCH
        playback_fix = play_insn == LUT_PLAYBACK_PATCH
        mode = "stock"
        if enabled:
            payloads = load_lut_payloads()
            fast_bin = base64.b64decode(payloads["fast"]["base64"])
            lossless_bin = base64.b64decode(payloads["lossless"]["base64"])
            cur_head = read_bytes(svc, LUT_PAYLOAD_ADDR, min(64, len(fast_bin)))
            if cur_head == fast_bin[:len(cur_head)]:
                mode = "fast"
            elif cur_head == lossless_bin[:len(cur_head)]:
                mode = "lossless"
            else:
                mode = "custom"
        va_mon = struct.unpack_from("<I", read_bytes(svc, LUT_VA_MON_ADDR, 4), 0)[0]
        va_id = struct.unpack_from("<I", read_bytes(svc, LUT_VA_ID_ADDR, 4), 0)[0]
        info.update({
            "supported": True,
            "firmware": "MC801 2.9",
            "enabled": enabled,
            "mode": mode,
            "playbackFix": playback_fix,
            "viewAssistMonitor": int(va_mon),
            "activeLutId": int(va_id) if va_id < 5 else 0,
        })
    except Exception as exc:
        info["error"] = str(exc)
    return info


def apply_lut(svc, enable, mode="fast", playback_fix=True):
    """Install or restore the RAM-only 3D LUT JPEG direct-output hook."""
    if mode not in ("fast", "lossless"):
        raise ValueError("mode must be fast or lossless")
    status = inspect_lut(svc)
    if not status.get("supported"):
        raise UnsupportedFirmware(status.get("error") or "当前固件不支持 LUT 直出")

    if not enable:
        write_halfwords(svc, LUT_HOOK_ADDR, LUT_HOOK_ORIG)
        write_halfwords(svc, LUT_PLAYBACK_ADDR, LUT_PLAYBACK_ORIG)
        if read_bytes(svc, LUT_HOOK_ADDR, 4) != LUT_HOOK_ORIG:
            raise RuntimeError("恢复 0x868243C0 校验失败")
        if read_bytes(svc, LUT_PLAYBACK_ADDR, 2) != LUT_PLAYBACK_ORIG:
            raise RuntimeError("恢复 0x866AE770 校验失败")
        print("PROGRESS 1 1", flush=True)
        return {"ok": True, "enabled": False, "mode": "stock", "playbackFix": False}

    payloads = load_lut_payloads()
    blob = base64.b64decode(payloads[mode]["base64"])
    if len(blob) % 2:
        blob += b"\x00"

    # Safely restore stock prologue before overwriting code cave
    if status.get("enabled"):
        write_halfwords(svc, LUT_HOOK_ADDR, LUT_HOOK_ORIG)

    total_hw = len(blob) // 2 + 4
    done = 0
    # Zero log header (32 bytes)
    write_halfwords(svc, LUT_LOG_ADDR, b"\x00" * 32)
    write_halfwords(svc, LUT_LOCK_ADDR, b"\x00" * 4)
    done += 1
    print("PROGRESS %d %d" % (done, total_hw), flush=True)

    # Write payload halfwords in chunks with progress
    for off in range(0, len(blob), 2):
        write_half(svc, LUT_PAYLOAD_ADDR + off, struct.unpack_from("<H", blob, off)[0])
        done += 1
        if done % 64 == 0 or off + 2 >= len(blob):
            print("PROGRESS %d %d" % (done, total_hw), flush=True)

    if read_bytes(svc, LUT_PAYLOAD_ADDR, len(blob)) != blob:
        raise RuntimeError("LUT 引擎写入回读校验不一致")

    write_halfwords(svc, LUT_HOOK_ADDR, LUT_HOOK_PATCH)
    if read_bytes(svc, LUT_HOOK_ADDR, 4) != LUT_HOOK_PATCH:
        raise RuntimeError("Hook 0x868243C0 回读校验不一致")
    done += 1

    target_play = LUT_PLAYBACK_PATCH if playback_fix else LUT_PLAYBACK_ORIG
    write_halfwords(svc, LUT_PLAYBACK_ADDR, target_play)
    if read_bytes(svc, LUT_PLAYBACK_ADDR, 2) != target_play:
        raise RuntimeError("回放补丁 0x866AE770 回读校验不一致")
    print("PROGRESS %d %d" % (total_hw, total_hw), flush=True)

    return {
        "ok": True,
        "enabled": True,
        "mode": mode,
        "playbackFix": bool(playback_fix),
        "payloadBytes": len(blob),
    }


def write_lut_slot(svc, slot, beef_bytes):
    """Write a 2,920-byte 0x0001BEEF 9x9x9 LUT directly into camera RAM slot 0..4."""
    if not isinstance(slot, int) or not 0 <= slot <= 4:
        raise ValueError("slot must be 0..4")
    if len(beef_bytes) != 2920 or struct.unpack_from("<I", beef_bytes, 0)[0] != 0x0001BEEF:
        raise ValueError("invalid 0xBEEF LUT blob (must be 2920 bytes with 0x0001BEEF header)")
    ver = read_body_version(svc)
    if ver not in VERIFIED_BODY_VERSIONS:
        raise UnsupportedFirmware("仅支持初代 DC-S5 (MC801) 固件 2.9")
    ptr = struct.unpack_from("<I", read_bytes(svc, LUT_SLOTS_PTR_ADDR + slot * 4, 4), 0)[0]
    if not 0x062B6000 <= ptr <= 0x062B9C00:
        raise RuntimeError("LUT 槽位指针异常 (0x%08X)" % ptr)
    target_addr = ptr | 0x80000000
    total_hw = len(beef_bytes) // 2
    for off in range(0, len(beef_bytes), 2):
        write_half(svc, target_addr + off, struct.unpack_from("<H", beef_bytes, off)[0])
        done = off // 2 + 1
        if done % 64 == 0 or done == total_hw:
            print("PROGRESS %d %d" % (done, total_hw), flush=True)
    if read_bytes(svc, target_addr, len(beef_bytes)) != beef_bytes:
        raise RuntimeError("LUT 槽位回读校验不一致")
    return {"ok": True, "slot": slot, "addr": "0x%08X" % target_addr, "bytes": len(beef_bytes)}


def _read_cached(svc, cache, addr, n):
    """Read arbitrary bytes while caching each 1 KiB 0x5C page."""
    aligned = addr & ~0x3FF
    skip = addr - aligned
    out = b""
    for off in range(0, skip + n, 1024):
        base = aligned + off
        if base not in cache:
            cache[base] = read_bytes(svc, base, 1024)
        out += cache[base]
    return out[skip:skip + n]


def inspect_update_bypass(svc, body_version=None):
    """Read-only: inspect V2.9 firmware update signature-skip & menu button RAM state."""
    info = {
        "supported": False,
        "readyToFlash": False,
        "verifyBypassed": False,
        "menuUnlocked": False,
        "canRestore": False,
        "blockingGates": [],
        "safetyBlockingGates": [],
        "blockingGateDetails": [],
    }
    try:
        cache = {}
        ver = body_version if body_version is not None else struct.unpack_from(
            "<H", _read_cached(svc, cache, VERSION_ADDR, 2), 0
        )[0]
        if ver not in VERIFIED_BODY_VERSIONS:
            raise UnsupportedFirmware("仅支持初代 DC-S5 (MC801) 固件 2.9")

        def read_u8(addr):
            return _read_cached(svc, cache, addr, 1)[0]

        def read_u16(addr):
            return struct.unpack_from("<H", _read_cached(svc, cache, addr, 2), 0)[0]

        def read_u32(addr):
            return struct.unpack_from("<I", _read_cached(svc, cache, addr, 4), 0)[0]

        # Verify adjacent fixed Thumb instruction anchors before trusting any address
        for anchor_addr, expected in UPD_CODE_ANCHORS + UPD_MENU_ANCHORS:
            got = read_u16(anchor_addr)
            if got != expected:
                raise UnsupportedFirmware(
                    "固件指令锚点不匹配 (0x%08X = 0x%04X，期望 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9"
                    % (anchor_addr, got, expected)
                )

        code_raw = read_u16(UPD_CODE_ADDR)
        switch_raw = read_u16(UPD_SWITCH_ADDR)
        menu_code_raw = read_u16(UPD_MENU_CODE_ADDR)
        btn_item_id = read_u16(UPD_MENU_ITEM_ADDR)

        if code_raw not in (UPD_CODE_STOCK, UPD_CODE_ECDSA_ONLY, UPD_CODE_ALL):
            raise UnsupportedFirmware(
                "验签地址 0x%08X 当前为 0x%04X，不符合 MC801 固件 2.9 特征"
                % (UPD_CODE_ADDR, code_raw)
            )
        if switch_raw not in (UPD_SWITCH_OFF, UPD_SWITCH_ON):
            raise UnsupportedFirmware(
                "跳签开关 0x%08X 当前为 0x%04X，不是预期的 0x0000/0x0001"
                % (UPD_SWITCH_ADDR, switch_raw)
            )
        if menu_code_raw not in (UPD_MENU_CODE_STOCK, UPD_MENU_CODE_UNLOCKED):
            raise UnsupportedFirmware(
                "菜单按钮指令 0x%08X 当前为 0x%04X，不符合 MC801 固件 2.9 特征"
                % (UPD_MENU_CODE_ADDR, menu_code_raw)
            )
        if btn_item_id != 0:
            raise UnsupportedFirmware(
                "菜单项表 0x%08X 当前为 0x%04X，不是预期的 item 0"
                % (UPD_MENU_ITEM_ADDR, btn_item_id)
            )

        btn_state = read_u8(UPD_MENU_STATE_ADDR)
        g1 = read_u8(UPD_GATE1_BLOCK_ADDR)
        g2 = read_u8(UPD_GATE2_USB_2C_ADDR)
        g3 = read_u8(UPD_GATE3_USB_2B_ADDR)
        g4 = read_u32(UPD_GATE4_NET_EE0_ADDR)
        g5 = read_u32(UPD_GATE5_NET_EDC_ADDR)
        g7 = read_u8(UPD_GATE7_LOCK_ADDR)

        blocking = []
        safety_blocking = []
        details = []

        def add_gate(gid, kind, addr, val_str, text):
            blocking.append(text)
            if kind == "safety":
                safety_blocking.append(text)
            details.append({"id": gid, "kind": kind, "addr": "0x%08X" % addr, "value": val_str})

        if g1 != 0:
            add_gate("gate1", "usb", UPD_GATE1_BLOCK_ADDR, str(g1), "USB/服务模式禁止更新标志 (0x88AA0DE4=%d)" % g1)
        if g2 != 0:
            add_gate("gate2", "usb", UPD_GATE2_USB_2C_ADDR, str(g2), "USB/外设模式 4 (0x88CC0DCC=%d)" % g2)
        if g3 != 0:
            add_gate("gate3", "usb", UPD_GATE3_USB_2B_ADDR, str(g3), "USB/外设模式 3 (0x88CC0DCB=%d)" % g3)
        if g4 != 0:
            add_gate("gate4", "safety", UPD_GATE4_NET_EE0_ADDR, "0x%X" % g4, "无线/网络标志 (0x88CC1C80=0x%X)" % g4)
        if g5 != 0:
            add_gate("gate5", "safety", UPD_GATE5_NET_EDC_ADDR, "0x%X" % g5, "无线/通信标志 (0x88CC1C7C=0x%X)" % g5)
        if g7 != 0:
            add_gate("gate7", "usb", UPD_GATE7_LOCK_ADDR, str(g7), "全局锁定标志 (0x88CC1DA0=%d)" % g7)

        code_state = {
            UPD_CODE_STOCK: "stock",
            UPD_CODE_ECDSA_ONLY: "ecdsa-skip",
            UPD_CODE_ALL: "all-skip",
        }[code_raw]
        switch_on = switch_raw == UPD_SWITCH_ON
        verify_bypassed = switch_on or code_state in ("ecdsa-skip", "all-skip")
        menu_code_unlocked = menu_code_raw == UPD_MENU_CODE_UNLOCKED
        # Never report menuUnlocked / readyToFlash when safety gates (wireless/power) are active.
        menu_unlocked = (
            len(safety_blocking) == 0
            and (menu_code_unlocked or (btn_state == UPD_MENU_ENABLED and len(blocking) == 0))
        )

        info.update({
            "supported": True,
            "firmware": "MC801 2.9",
            "switchOn": switch_on,
            "codeState": code_state,
            "verifyBypassed": verify_bypassed,
            "menuCodeUnlocked": menu_code_unlocked,
            "btnState": int(btn_state),
            "menuUnlocked": menu_unlocked,
            "blockingGates": blocking,
            "safetyBlockingGates": safety_blocking,
            "blockingGateDetails": details,
            "readyToFlash": verify_bypassed and menu_unlocked and len(safety_blocking) == 0,
            "canRestore": switch_on or menu_code_unlocked or (btn_state == UPD_MENU_ENABLED),
            "codeRaw": "0x%04X" % code_raw,
            "switchRaw": "0x%04X" % switch_raw,
            "menuCodeRaw": "0x%04X" % menu_code_raw,
        })
    except Exception as exc:
        info["error"] = str(exc)
    return info


def apply_update_bypass(svc, enable):
    """One-click unlock (or restore) firmware update signature-skip + menu button in RAM.

    Pure data-only writes when unlocking: never patches executable Thumb code at 0x866924F4,
    so Gate 4/5/6 (wireless/power safety checks) stay enforced and L1 I-Cache cannot go stale.
    """
    status = inspect_update_bypass(svc)
    if not status.get("supported"):
        raise UnsupportedFirmware(status.get("error") or "当前固件不支持固件更新解锁")

    if enable:
        safety_gates = status.get("safetyBlockingGates") or []
        if safety_gates:
            raise RuntimeError(
                "检测到无线/网络限制未解除，已拒绝解锁（请先关闭相机 Wi-Fi/蓝牙后重试）：%s"
                % "；".join(safety_gates)
            )
        total = 6
        # 1. Official RAM signature-skip switch (data-only; skips ECDSA + per-component SHA-256)
        if not status.get("switchOn"):
            write_half(svc, UPD_SWITCH_ADDR, UPD_SWITCH_ON)
            if read_half(svc, UPD_SWITCH_ADDR) != UPD_SWITCH_ON:
                raise RuntimeError("回读校验不一致 0x%08X：期望 0x0001" % UPD_SWITCH_ADDR)
        print("PROGRESS 1 %d" % total, flush=True)

        # 2-5. Clear USB/service-mode RAM blocking flags (Gates 4/5/6 remain enforced by stock code)
        for step, addr in enumerate(
            (UPD_GATE1_BLOCK_ADDR, UPD_GATE2_USB_2C_ADDR, UPD_GATE3_USB_2B_ADDR, UPD_GATE7_LOCK_ADDR),
            start=2,
        ):
            write_byte(svc, addr, 0)
            print("PROGRESS %d %d" % (step, total), flush=True)

        # 6. Enable item 0 ("Firmware Update") immediately (data-only, no I-Cache hazard)
        write_byte(svc, UPD_MENU_STATE_ADDR, UPD_MENU_ENABLED)
        print("PROGRESS 6 %d" % total, flush=True)
    else:
        total = 3
        if status.get("switchOn"):
            write_half(svc, UPD_SWITCH_ADDR, UPD_SWITCH_OFF)
            if read_half(svc, UPD_SWITCH_ADDR) != UPD_SWITCH_OFF:
                raise RuntimeError("回读校验不一致 0x%08X：期望 0x0000" % UPD_SWITCH_ADDR)
        print("PROGRESS 1 %d" % total, flush=True)

        # Also restore legacy 0x866924F4 code patch if it was applied externally
        if status.get("menuCodeUnlocked"):
            write_half(svc, UPD_MENU_CODE_ADDR, UPD_MENU_CODE_STOCK)
            if read_half(svc, UPD_MENU_CODE_ADDR) != UPD_MENU_CODE_STOCK:
                raise RuntimeError("回读校验不一致 0x%08X：期望 0x%04X"
                                   % (UPD_MENU_CODE_ADDR, UPD_MENU_CODE_STOCK))
        print("PROGRESS 2 %d" % total, flush=True)

        # Restore menu item 0 state back to gray (2) so menuUnlocked/readyToFlash clear completely
        write_byte(svc, UPD_MENU_STATE_ADDR, UPD_MENU_GRAY)
        print("PROGRESS 3 %d" % total, flush=True)

    after = inspect_update_bypass(svc)
    return {"ok": True, "updateBypass": after}


def entry_problem(raw, idx):
    """Why a 32-byte sound-table entry does not look like entry idx (None if it does)."""
    entry_id, addr = struct.unpack_from("<II", raw, 0)
    length = struct.unpack_from("<I", raw, 0x14)[0]  # PCM bytes
    if entry_id != idx:
        return "entry %d has id %d" % (idx, entry_id)
    if not 0 < length <= MAX_TABLE_BYTES:
        return "entry %d has implausible PCM length %d bytes" % (idx, length)
    ranges = (PROGRAM_VIRT, LEGACY_SCRATCH_VIRT,
              (SCRATCH_START - 0x80000000, SCRATCH_END - 0x80000000))
    if not any(lo <= addr < hi for lo, hi in ranges):
        return "entry %d points at unexpected address 0x%08X" % (idx, addr)
    return None


def table_problem(raw):
    for i in range(SLOT_COUNT):
        problem = entry_problem(raw[i * 32:(i + 1) * 32], i)
        if problem:
            return problem
    return None


def require_writable(svc):
    """Refuse to write unless the firmware and the sound table are the verified ones."""
    ver = read_body_version(svc)
    if ver not in VERIFIED_BODY_VERSIONS:
        raise UnsupportedFirmware(
            "unsupported firmware: body version 0x%04X has not been verified "
            "(verified: %s); writing is disabled" % (
                ver, ", ".join("0x%04X" % v for v in sorted(VERIFIED_BODY_VERSIONS))))
    problem = table_problem(read_bytes(svc, TBL, SLOT_COUNT * 32))
    if problem:
        raise UnsupportedFirmware("sound table check failed: %s; writing is disabled" % problem)
    return ver


def cmd_status():
    try:
        svc = protocol().Service(settle=0.002)
    except SystemExit as exc:
        print(json.dumps({"connected": False, "error": str(exc)}))
        return
    try:
        e = read_bytes(svc, ID1, 32)
        addr = struct.unpack_from("<I", e, 4)[0]
        size = struct.unpack_from("<I", e, 0x14)[0]
        ver = read_body_version(svc)
        problem = table_problem(read_bytes(svc, TBL, SLOT_COUNT * 32))
        print(json.dumps({
            "verified": ver in VERIFIED_BODY_VERSIONS and problem is None,
            "table_problem": problem,
            "connected": True,
            "id1_addr": "0x%08X" % addr,
            "id1_bytes": size,
            "id1_samples": size // 2,
            "custom": SCRATCH_START - 0x80000000 <= addr < SCRATCH_END - 0x80000000,
            "body_version": "0x%04X" % ver,
            "unlock": inspect_unlock(svc),
            "lut": inspect_lut(svc),
            "updateBypass": inspect_update_bypass(svc, body_version=ver),
        }))
    except Exception as exc:
        print(json.dumps({"connected": True, "error": str(exc)}))
    finally:
        svc.close()


def cmd_dump():
    svc = protocol().Service(settle=0.002)
    try:
        out = []
        for i in range(28):
            e = read_bytes(svc, entry_addr(i), 32)
            out.append({
                "index": i,
                "id": struct.unpack_from("<I", e, 0)[0],
                "addr": "0x%08X" % struct.unpack_from("<I", e, 4)[0],
                "addr2": "0x%08X" % struct.unpack_from("<I", e, 8)[0],
                "size": struct.unpack_from("<I", e, 0x14)[0],
                "bytes": struct.unpack_from("<I", e, 0x14)[0],
                "samples": struct.unpack_from("<I", e, 0x14)[0] // 2,
                "hex": e.hex(),
            })
        print(json.dumps({"ok": True, "entries": out}))
    finally:
        svc.close()


def write_halfwords(svc, addr, data):
    transport = protocol()
    for offset in range(0, len(data), 2):
        svc.exchange_write(transport.build_0x9c(addr + offset,
                                              struct.unpack_from("<H", data, offset)[0]))


def write_pcm(svc, path, samples, idx, region_addr):
    # Guard the exact header + PCM + silent DMA tail span before writing even its header.
    header = encode_header(idx, samples)
    validate_region(region_addr, samples)
    with open(path, "rb") as source:
        data = source.read()
    if len(data) != samples * 2:
        raise RuntimeError("PCM size mismatch")
    addr = guard_region(svc, idx, samples, region_addr)
    write_halfwords(svc, addr, header)
    payload = data + b"\x00" * TAIL_BYTES
    total_halfwords = len(payload) // 2
    for i in range(total_halfwords):
        write_halfwords(svc, addr + HEADER_SIZE + i * 2, payload[i * 2:i * 2 + 2])
        if (i + 1) % 2000 == 0 or i + 1 == total_halfwords:
            done = samples if i + 1 == total_halfwords else max(1, (i + 1) * samples // total_halfwords)
            print("PROGRESS %d %d" % (done, samples), flush=True)
    return addr + HEADER_SIZE - 0x80000000


class RetargetError(RuntimeError):
    """Raised when updating a sound table slot is interrupted mid-write."""

    def __init__(self, message, index, recovered, entry_hex=None):
        super().__init__(message)
        self.index = index
        self.recovered = recovered
        self.entry_hex = entry_hex


def retarget(svc, idx, samples, pcm_virt):
    base = entry_addr(idx)
    orig = read_bytes(svc, base, 32)
    try:
        write_halfwords(svc, base + 4, struct.pack("<I", pcm_virt))
        write_halfwords(svc, base + 0x14, struct.pack("<I", samples * 2))
        return read_bytes(svc, base, 32)
    except Exception as exc:
        try:
            write_halfwords(svc, base + 4, orig[4:8])
            write_halfwords(svc, base + 0x14, orig[0x14:0x18])
            restored = read_bytes(svc, base, 32)
            if restored == orig:
                raise RetargetError(
                    "retarget interrupted (%s); rolled back slot %d to previous entry" % (exc, idx),
                    index=idx,
                    recovered=True,
                    entry_hex=restored.hex(),
                ) from exc
            raise RetargetError(
                "retarget interrupted (%s); rollback verification failed for slot %d; "
                "restore stock entry or remove battery before retrying" % (exc, idx),
                index=idx,
                recovered=False,
                entry_hex=restored.hex(),
            ) from exc
        except RetargetError:
            raise
        except Exception as rollback_exc:
            raise RetargetError(
                "retarget interrupted (%s) and rollback failed (%s) for slot %d; "
                "slot may be inconsistent; restore stock entry or remove battery before retrying"
                % (exc, rollback_exc, idx),
                index=idx,
                recovered=False,
            ) from exc


def cmd_apply(path, samples, idx, region_addr):
    encode_header(idx, samples)
    validate_region(region_addr, samples)
    # File/address validation also precedes opening the device.
    if os.path.getsize(path) != samples * 2:
        raise RuntimeError("PCM size mismatch")
    svc = protocol().Service(settle=0.002)
    try:
        require_writable(svc)
        pcm_virt = write_pcm(svc, path, samples, idx, region_addr)
        try:
            e = retarget(svc, idx, samples, pcm_virt)
        except RetargetError as exc:
            print(json.dumps({
                "ok": False,
                "index": idx,
                "recovered": exc.recovered,
                "unrecovered": not exc.recovered,
                "entry": exc.entry_hex,
                "error": str(exc),
            }))
            return
        ok = (struct.unpack_from("<I", e, 4)[0] == pcm_virt
              and struct.unpack_from("<I", e, 0x14)[0] == samples * 2)
        print(json.dumps({"ok": ok, "index": idx, "entry": e.hex(),
                          "error": None if ok else "table verification failed"}))
    finally:
        svc.close()


def cmd_restore():
    svc = protocol().Service(settle=0.002)
    try:
        require_writable(svc)
        for i in range(0, 32, 2):
            svc.exchange_write(protocol().build_0x9c(ID1 + i,
                                            struct.unpack_from("<H", ORIG_ID1, i)[0]))
        e = read_bytes(svc, ID1, 32)
        print(json.dumps({"ok": e == ORIG_ID1, "entry": e.hex()}))
    finally:
        svc.close()


def cmd_restore_id(idx, hexblob):
    validate_index(idx)
    raw = bytes.fromhex(hexblob)
    if len(raw) != 32:
        raise SystemExit("entry hex must be 32 bytes")
    problem = entry_problem(raw, idx)
    if problem or not PROGRAM_VIRT[0] <= struct.unpack_from("<I", raw, 4)[0] < PROGRAM_VIRT[1]:
        raise ValueError("refusing to restore: %s" % (problem or "saved entry does not point into the firmware program image"))
    svc = protocol().Service(settle=0.002)
    try:
        require_writable(svc)
        base = entry_addr(idx)
        for i in range(0, 32, 2):
            svc.exchange_write(protocol().build_0x9c(base + i,
                                            struct.unpack_from("<H", raw, i)[0]))
        e = read_bytes(svc, base, 32)
        print(json.dumps({"ok": e == raw, "index": idx, "entry": e.hex()}))
    finally:
        svc.close()


def classify_block(raw):
    """Label one 1 KiB block: 5 = 0x55 fill, 0 = zeros, H = LumixTool header, x = other data."""
    if raw == b"\x55" * len(raw):
        return "5"
    if raw == b"\x00" * len(raw):
        return "0"
    if decode_header(raw) is not None:
        return "H"
    return "x"


def summarize_blocks(start, labels, block=1024):
    """Merge consecutive block labels into [{start, end, kind, kib}] runs."""
    runs = []
    for i, kind in enumerate(labels):
        addr = start + i * block
        if runs and runs[-1]["kind"] == kind:
            runs[-1]["end"] = addr + block
        else:
            runs.append({"start": addr, "end": addr + block, "kind": kind})
    names = {"5": "free-0x55", "0": "zero", "H": "lumixtool", "x": "data"}
    return [{"start": "0x%08X" % r["start"], "end": "0x%08X" % r["end"],
             "kind": names[r["kind"]], "kib": (r["end"] - r["start"]) // 1024} for r in runs]


def apply_luminol_ram(svc, enable):
    """Apply or restore Pure-RAM Luminol Stage-1 loader (0-byte Flash write, cleared on battery pull)."""
    verify_luminol_flash_anchors(svc)
    state = inspect_luminol_ram(svc)
    if state == "active":
        if not enable:
            raise RuntimeError(
                "S5_DK.BIN 与插件当前已在内存中运行，为避免动态 Hook 残留，请直接拔出电池 5 秒后重新装回即可完全恢复原厂 RAM"
            )
        print("PROGRESS 1 1", flush=True)
        return {
            "ok": True,
            "enabled": True,
            "state": "active",
            "alreadyActive": True,
            "logs": ["Luminol Stage-1 与 S5_DK.BIN 当前已在 RAM 中运行，无需重复写入"],
        }

    vals = read_halves(svc, [
        LUMINOL_HOOK1_ADDR, LUMINOL_HOOK1_ADDR + 2,
        LUMINOL_HOOK2_ADDR, LUMINOL_HOOK2_ADDR + 2,
    ])
    h1 = (vals[0], vals[1])
    h2 = (vals[2], vals[3])
    if h1 not in (LUMINOL_HOOK1_STOCK, LUMINOL_HOOK1_PATCH) or h2 not in (LUMINOL_HOOK2_STOCK, LUMINOL_HOOK2_PATCH):
        raise UnsupportedFirmware(
            "Luminol Hook 区域指令异常 (0x864759C6=%04X %04X, 0x86642F5C=%04X %04X)，已拒绝写入"
            % (h1[0], h1[1], h2[0], h2[1])
        )

    if not enable:
        write_half(svc, LUMINOL_HOOK1_ADDR, LUMINOL_HOOK1_STOCK[0])
        write_half(svc, LUMINOL_HOOK1_ADDR + 2, LUMINOL_HOOK1_STOCK[1])
        write_half(svc, LUMINOL_HOOK2_ADDR, LUMINOL_HOOK2_STOCK[0])
        write_half(svc, LUMINOL_HOOK2_ADDR + 2, LUMINOL_HOOK2_STOCK[1])
        rb = read_halves(svc, [
            LUMINOL_HOOK1_ADDR, LUMINOL_HOOK1_ADDR + 2,
            LUMINOL_HOOK2_ADDR, LUMINOL_HOOK2_ADDR + 2,
        ])
        if tuple(rb[:2]) != LUMINOL_HOOK1_STOCK or tuple(rb[2:]) != LUMINOL_HOOK2_STOCK:
            raise RuntimeError("恢复原厂 Hook 0x864759C6/0x86642F5C 回读校验不一致")
        write_halfwords(svc, LUMINOL_BOOT_ENV_ADDR, b"\x00" * LUMINOL_BOOT_ENV_CLEAR_SIZE)
        write_halfwords(svc, LUMINOL_LOADER_LOCK_ADDR, b"\x00" * 8)
        print("PROGRESS 1 1", flush=True)
        return {
            "ok": True,
            "enabled": False,
            "state": "stock",
            "logs": [
                "已恢复原厂 RAM Hook（0x864759C6 / 0x86642F5C）并清理引导状态（0 字节写入 Flash）",
            ],
        }

    ldr = build_luminol_stage1_loader()
    # Disarm hooks before refreshing Stage-1 code cave if already staged
    if state == "staged":
        write_half(svc, LUMINOL_HOOK1_ADDR, LUMINOL_HOOK1_STOCK[0])
        write_half(svc, LUMINOL_HOOK1_ADDR + 2, LUMINOL_HOOK1_STOCK[1])
        write_half(svc, LUMINOL_HOOK2_ADDR, LUMINOL_HOOK2_STOCK[0])
        write_half(svc, LUMINOL_HOOK2_ADDR + 2, LUMINOL_HOOK2_STOCK[1])

    total = len(ldr) // 2 + (LUMINOL_BOOT_ENV_CLEAR_SIZE // 2) + 4 + 4
    done = [0]
    _write_bytes_with_progress(svc, LUMINOL_STAGE1_ADDR, ldr, done, total, step=32)
    if read_bytes(svc, LUMINOL_STAGE1_ADDR, len(ldr)) != ldr:
        raise RuntimeError("Stage-1 引导器 0x870FA000 984 字节回读校验不一致")

    # Zero S5BootstrapEnv (64 B) and S5_LOADER_LOCK_ADDR (8 B, stock is 0xFF which would deadlock!)
    zero_env = b"\x00" * LUMINOL_BOOT_ENV_CLEAR_SIZE
    _write_bytes_with_progress(svc, LUMINOL_BOOT_ENV_ADDR, zero_env, done, total, step=32)
    if read_bytes(svc, LUMINOL_BOOT_ENV_ADDR, len(zero_env)) != zero_env:
        raise RuntimeError("BOOT_ENV 0x870FC000 清零回读校验不一致")

    zero_lock = b"\x00" * 8
    _write_bytes_with_progress(svc, LUMINOL_LOADER_LOCK_ADDR, zero_lock, done, total, step=4)
    if read_bytes(svc, LUMINOL_LOADER_LOCK_ADDR, len(zero_lock)) != zero_lock:
        raise RuntimeError("LOADER_LOCK 0x870FC100 清零回读校验不一致")

    # Clean persistent state headers on cold stock 0xFF while preserving live S5HP/SVPT/S5BG records
    for addr, magic_ok, size in (
        (LUMINOL_APP_HEAP_REC_ADDR, LUMINOL_HEAP_PERSIST_MAGIC, 24),
        (LUMINOL_APP_VPAT_REC_ADDR, LUMINOL_VPAT_PERSIST_MAGIC, 16),
        (LUMINOL_BOOT_GUARD_ADDR, LUMINOL_BOOT_GUARD_MAGIC, 16),
    ):
        cur_magic = struct.unpack_from("<I", read_bytes(svc, addr, 4), 0)[0]
        if cur_magic != magic_ok:
            write_halfwords(svc, addr, b"\x00" * size)
    if struct.unpack_from("<I", read_bytes(svc, LUMINOL_PERSIST_LOG_ADDR, 4), 0)[0] == 0xFFFFFFFF:
        write_halfwords(svc, LUMINOL_PERSIST_LOG_ADDR, b"\x00" * 16)

    write_half(svc, LUMINOL_HOOK1_ADDR, LUMINOL_HOOK1_PATCH[0])
    done[0] += 1
    write_half(svc, LUMINOL_HOOK1_ADDR + 2, LUMINOL_HOOK1_PATCH[1])
    done[0] += 1
    write_half(svc, LUMINOL_HOOK2_ADDR, LUMINOL_HOOK2_PATCH[0])
    done[0] += 1
    write_half(svc, LUMINOL_HOOK2_ADDR + 2, LUMINOL_HOOK2_PATCH[1])
    done[0] += 1
    rb = read_halves(svc, [
        LUMINOL_HOOK1_ADDR, LUMINOL_HOOK1_ADDR + 2,
        LUMINOL_HOOK2_ADDR, LUMINOL_HOOK2_ADDR + 2,
    ])
    if tuple(rb[:2]) != LUMINOL_HOOK1_PATCH or tuple(rb[2:]) != LUMINOL_HOOK2_PATCH:
        raise RuntimeError("写入 Luminol RAM Hook 0x864759C6/0x86642F5C 回读校验不一致")
    print("PROGRESS %d %d" % (total, total), flush=True)

    return {
        "ok": True,
        "enabled": True,
        "state": "staged",
        "loaderBytes": len(ldr),
        "logs": [
            "特征校验通过：MC801 固件 2.9（%d/%d Luminol 核心锚点吻合）"
            % (len(LUMINOL_CORE_ANCHORS), len(LUMINOL_CORE_ANCHORS)),
            "已将 984 字节 Luminol Stage-1 引导器写入 RAM (0x870FA000) 并挂接按键引导 Hook（0 字节写入 Flash）",
            "拔掉 USB（勿拔电池），拨动电源开关 OFF→ON（或按任意实体键）即可加载 SD 卡 S5_DK.BIN 与 MODS/",
        ],
    }


def cmd_set_luminol_ram(enable):
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(apply_luminol_ram(svc, enable)))
    finally:
        svc.close()


def cmd_set_unlock(enable, cinema=False):
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(apply_unlock(svc, enable, cinema=cinema)))
    finally:
        svc.close()


def cmd_flash_stage(action, cinema=False, profile="opengate"):
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(stage_flash_unlock(svc, action, cinema=cinema, profile=profile)))
    finally:
        svc.close()


def cmd_flash_verify(action, cinema=False, profile="opengate"):
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(verify_flash_unlock(svc, action, cinema=cinema, profile=profile)))
    finally:
        svc.close()


def cmd_flash_cancel():
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(cancel_flash_unlock(svc)))
    finally:
        svc.close()


def cmd_set_lut(enable, mode="fast", playback_fix=True):
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(apply_lut(svc, enable, mode=mode, playback_fix=playback_fix)))
    finally:
        svc.close()


def cmd_upload_lut(slot, beef_path):
    with open(beef_path, "rb") as f:
        data = f.read()
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(write_lut_slot(svc, slot, data)))
    finally:
        svc.close()


def cmd_set_update_bypass(enable):
    svc = protocol().Service(settle=0.002)
    try:
        print(json.dumps(apply_update_bypass(svc, enable)))
    finally:
        svc.close()


def cmd_scan(start=SCRATCH_START, length=SCRATCH_END - SCRATCH_START):
    """Read-only: map which 1 KiB blocks after the scratch base are free."""
    if (start % 1024 or length <= 0 or length % 1024
            or start < SCRATCH_START or start + length > SCRATCH_END):
        raise ValueError("scan range must be 1 KiB aligned within scratch RAM")
    svc = protocol().Service(settle=0.002)
    try:
        labels = []
        total = length // 1024
        for i in range(total):
            labels.append(classify_block(read_bytes(svc, start + i * 1024, 1024)))
            if (i + 1) % 256 == 0 or i + 1 == total:
                print("PROGRESS %d %d" % (i + 1, total), flush=True)
        print(json.dumps({"ok": True, "start": "0x%08X" % start, "length": length,
                          "runs": summarize_blocks(start, labels)}))
    finally:
        svc.close()


def validate_dump_range(start, length):
    if (type(start) is not int or type(length) is not int
            or start % 1024 != 0 or length <= 0 or length % 1024 != 0
            or start < DRAM_START or start + length > DRAM_END
            or length > MAX_DUMP_BYTES):
        raise ValueError(
            "dump range must be 1 KiB aligned within 0x%08X..0x%08X and at most %d MiB"
            % (DRAM_START, DRAM_END, MAX_DUMP_BYTES // (1024 * 1024))
        )
    return start, length


def read_identify_optional(svc):
    """Best-effort read of the 32-byte 0x38 service identify area (0x20: 0x3F80..0x3F8F)."""
    transport = protocol()
    build_0x38 = getattr(transport, "build_0x38", None)
    if build_0x38 is None:
        return None
    try:
        raw = bytearray()
        for idx in range(0x3F80, 0x3F90):
            reply = svc.exchange(build_0x38(idx))
            if (len(reply) == 16 and reply[0] == 0x08 and reply[1:3] == b"\x00\xff"
                    and reply[3] == 0x36
                    and reply[14] == (sum(reply[1:-2]) & 0xFF) and reply[15] == 0):
                raw += reply[4:6]
            else:
                return None
        return {
            "hex": raw.hex(),
            "ascii": "".join(chr(b) if 32 <= b < 127 else "." for b in raw),
        }
    except Exception:
        return None


def cmd_dump_mem(start, length, out_path, include_identify=False, require_v29=False):
    """Read-only: dump a 1 KiB aligned physical DRAM range directly to a binary file."""
    validate_dump_range(start, length)
    if not out_path:
        raise ValueError("output path is required")
    svc = protocol().Service(settle=0.002)
    tmp_path = out_path + ".tmp"
    try:
        ver = read_body_version(svc)
        if require_v29:
            if ver not in VERIFIED_BODY_VERSIONS:
                raise UnsupportedFirmware(
                    "一键校准备份仅支持已验证的初代 DC-S5 (MC801) 固件 2.9 (0x0290)，当前为 0x%04X；请改用通用 RAM Dump"
                    % ver
                )
            problem = table_problem(read_bytes(svc, TBL, SLOT_COUNT * 32))
            if problem:
                raise UnsupportedFirmware(
                    "一键校准备份机型校验未通过（%s）；请改用通用 RAM Dump" % problem
                )
        parent = os.path.dirname(os.path.abspath(out_path))
        if parent:
            os.makedirs(parent, exist_ok=True)
        identify = read_identify_optional(svc) if include_identify else None
        total = length // 1024
        digest = hashlib.sha256()
        with open(tmp_path, "wb") as fh:
            for i in range(total):
                block = read_bytes(svc, start + i * 1024, 1024)
                fh.write(block)
                digest.update(block)
                if (i + 1) % 16 == 0 or i + 1 == total:
                    print("PROGRESS %d %d" % (i + 1, total), flush=True)
        os.replace(tmp_path, out_path)
        result = {
            "ok": True,
            "path": os.path.abspath(out_path),
            "start": "0x%08X" % start,
            "end": "0x%08X" % (start + length),
            "length": length,
            "sha256": digest.hexdigest(),
            "body_version": "0x%04X" % ver,
        }
        if identify is not None:
            result["identify"] = identify
        print(json.dumps(result))
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except OSError:
            pass
        raise
    finally:
        svc.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["status", "dump", "dump-mem", "apply", "apply-id", "apply-slot",
                                    "restore", "restore-id", "scan", "set-unlock", "set-luminol-ram",
                                    "flash-stage", "flash-verify", "flash-cancel",
                                    "set-lut", "upload-lut", "set-update-bypass"])
    ap.add_argument("args", nargs="*")
    a = ap.parse_args()
    if a.cmd == "status":
        cmd_status()
    elif a.cmd == "dump":
        cmd_dump()
    elif a.cmd == "dump-mem":
        if len(a.args) not in (3, 4, 5):
            raise ValueError("dump-mem requires <start> <length> <out-file> [include_identify:0|1] [require_v29:0|1]")
        include_id = len(a.args) >= 4 and a.args[3] == "1"
        require_v29 = len(a.args) >= 5 and a.args[4] == "1"
        cmd_dump_mem(
            int(a.args[0], 0),
            int(a.args[1], 0),
            a.args[2],
            include_identify=include_id,
            require_v29=require_v29,
        )
    elif a.cmd == "scan":
        cmd_scan(*(int(x, 0) for x in a.args[:2]))
    elif a.cmd == "apply":
        if len(a.args) != 3:
            raise ValueError("apply requires <pcm> <samples> <region_addr>")
        cmd_apply(a.args[0], int(a.args[1]), 1, int(a.args[2], 0))
    elif a.cmd in ("apply-id", "apply-slot"):
        if len(a.args) != 4:
            raise ValueError("apply-slot/apply-id requires <index> <pcm> <samples> <region_addr>")
        cmd_apply(a.args[1], int(a.args[2]), int(a.args[0]), int(a.args[3], 0))
    elif a.cmd == "restore":
        cmd_restore()
    elif a.cmd == "set-unlock":
        if len(a.args) not in (1, 2) or a.args[0] not in ("0", "1"):
            raise ValueError("set-unlock requires <0|1> [cinema:0|1]")
        cinema = len(a.args) == 2 and a.args[1] == "1"
        if len(a.args) == 2 and a.args[1] not in ("0", "1"):
            raise ValueError("set-unlock cinema flag must be 0 or 1")
        cmd_set_unlock(a.args[0] == "1", cinema=cinema)
    elif a.cmd == "set-luminol-ram":
        if len(a.args) != 1 or a.args[0] not in ("0", "1"):
            raise ValueError("set-luminol-ram requires 0 or 1")
        cmd_set_luminol_ram(a.args[0] == "1")
    elif a.cmd == "flash-stage":
        if len(a.args) not in (1, 2, 3) or a.args[0] not in ("install", "uninstall"):
            raise ValueError("flash-stage requires <install|uninstall> [cinema:0|1] [opengate|luminol]")
        if len(a.args) >= 2 and a.args[1] not in ("0", "1"):
            raise ValueError("flash-stage cinema flag must be 0 or 1")
        profile = a.args[2] if len(a.args) == 3 else "opengate"
        if profile not in ("opengate", "luminol"):
            raise ValueError("flash-stage profile must be opengate or luminol")
        cmd_flash_stage(a.args[0], cinema=(len(a.args) >= 2 and a.args[1] == "1"), profile=profile)
    elif a.cmd == "flash-verify":
        if len(a.args) not in (1, 2, 3) or a.args[0] not in ("install", "uninstall"):
            raise ValueError("flash-verify requires <install|uninstall> [cinema:0|1] [opengate|luminol]")
        if len(a.args) >= 2 and a.args[1] not in ("0", "1"):
            raise ValueError("flash-verify cinema flag must be 0 or 1")
        profile = a.args[2] if len(a.args) == 3 else "opengate"
        if profile not in ("opengate", "luminol"):
            raise ValueError("flash-verify profile must be opengate or luminol")
        cmd_flash_verify(a.args[0], cinema=(len(a.args) >= 2 and a.args[1] == "1"), profile=profile)
    elif a.cmd == "flash-cancel":
        if a.args:
            raise ValueError("flash-cancel takes no arguments")
        cmd_flash_cancel()
    elif a.cmd == "set-lut":
        if len(a.args) < 1 or a.args[0] not in ("0", "1"):
            raise ValueError("set-lut requires <0|1> [fast|lossless] [0|1]")
        enable = a.args[0] == "1"
        mode = a.args[1] if len(a.args) >= 2 else "fast"
        playback_fix = (a.args[2] == "1") if len(a.args) >= 3 else True
        cmd_set_lut(enable, mode=mode, playback_fix=playback_fix)
    elif a.cmd == "upload-lut":
        if len(a.args) != 2:
            raise ValueError("upload-lut requires <slot 0..4> <beef-file>")
        cmd_upload_lut(int(a.args[0]), a.args[1])
    elif a.cmd == "set-update-bypass":
        if len(a.args) != 1 or a.args[0] not in ("0", "1"):
            raise ValueError("set-update-bypass requires 0 or 1")
        cmd_set_update_bypass(a.args[0] == "1")
    else:
        cmd_restore_id(int(a.args[0]), a.args[1])


if __name__ == "__main__":
    try:
        main()
    except (Exception, SystemExit) as exc:
        # argparse's normal --help exit remains successful.
        if isinstance(exc, SystemExit) and exc.code in (None, 0):
            raise
        result = {"ok": False, "error": str(exc)}
        if isinstance(exc, RegionNotFree):
            result["address"] = exc.address
        print(json.dumps(result), flush=True)
