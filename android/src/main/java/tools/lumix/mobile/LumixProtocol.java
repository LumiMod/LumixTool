package tools.lumix.mobile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/**
 * Pure protocol, safety-guard, sound-table, scratch-scanner, and S5-unlocker logic
 * for Panasonic Lumix DC-S5 Service Mode (04DA:2370).
 */
public final class LumixProtocol {
    public static final int VID = 0x04DA;
    public static final int SERVICE_PID = 0x2370;

    public static final int REQUEST_KIND = 0x08;
    public static final int BLOCK_KIND = 0x01;
    public static final int BLOCK_DATA_LEN = 1024;
    public static final int BLOCK_FRAME_LEN = 1030;

    public static final long VERSION_ADDR = 0x863B0000L;
    public static final int VERIFIED_BODY_VERSION = 0x0290;

    public static final long SOUND_TABLE_ADDR = 0x86E35100L;
    public static final int SLOT_COUNT = 28;
    public static final int ENTRY_SIZE = 32;

    public static final long SCRATCH_START = 0x8F000000L;
    public static final long SCRATCH_END = 0x8F800000L;
    public static final long PROGRAM_VIRT_START = 0x06280000L;
    public static final long PROGRAM_VIRT_END = 0x07280000L;
    public static final long LEGACY_SCRATCH_VIRT_START = 0x0B5B0000L;
    public static final long LEGACY_SCRATCH_VIRT_END = 0x0BAD0000L;

    public static final byte[] HEADER_MAGIC = "LMXTSLOT".getBytes(StandardCharsets.US_ASCII);
    public static final int HEADER_SIZE = 16;
    public static final int TAIL_GUARD_BYTES = 2048;
    public static final int MAX_SAMPLES = 3 * 44100;
    public static final long MAX_TABLE_BYTES = 0x100000L;

    // rileydeacon/s5-unlocker v1.7: 47 static MC801 FW 2.9 anchors {addr, allowed1, allowed2}
    public static final long[][] SIG_CHECKS = {
            {0x866B493AL, 0x2801L, -1L},
            {0x866B493EL, 0xB2E0L, -1L},
            {0x866B4952L, 0x486BL, -1L},
            {0x866B4956L, 0xBD10L, -1L},
            {0x868261B4L, 0x460DL, -1L},
            {0x868261B6L, 0x4628L, 0x2000L},
            {0x868261B8L, 0xE8BDL, -1L},
            {0x866ACC9CL, 0xD1E7L, 0xBF00L},
            {0x8664425CL, 0xD17BL, 0xBF00L},
            {0x86462C34L, 0x5E30L, 0xD440L},
            {0x86462C36L, 0x06F1L, 0x870DL},
            {0x86462C40L, 0x5E9AL, 0xD4C0L},
            {0x86462C42L, 0x06F1L, 0x870DL},
            {0x866931B8L, 0x8B6CL, 0xD200L},
            {0x866931BAL, 0x08A6L, 0x870DL},
            {0x866931D4L, 0x8C84L, 0xD360L},
            {0x866931D6L, 0x08A6L, 0x870DL},
            {0x86F15E84L, 0x00C0L, -1L},
            {0x86F15E98L, 0xFFFFL, -1L},
            {0x86F15ED2L, 0x00C1L, -1L},
            {0x86F15EDEL, 0xFFFFL, -1L},
            {0x870895E4L, 0x00C0L, -1L},
            {0x87089634L, 0xFFFFL, -1L},
            {0x870896BCL, 0x00C1L, -1L},
            {0x870896ECL, 0xFFFFL, -1L},
            {0x86809784L, 0xE92DL, -1L},
            {0x86809992L, 0xB570L, -1L},
            {0x86860964L, 0x2801L, -1L},
            {0x86860990L, 0x2008L, -1L},
            {0x8640FF76L, 0xB5F8L, -1L},
            {0x86410026L, 0xB508L, -1L},
            {0x877C20BEL, 0xF241L, 0xF640L},
            {0x877C20C0L, 0x7040L, 0x4000L},
            {0x877C20C4L, 0xF640L, -1L},
            {0x877C20C6L, 0x7080L, 0x0000L},
            {0x8656E0F0L, 0xF241L, 0xF640L},
            {0x8656E0F2L, 0x7040L, 0x4000L},
            {0x8656E0F6L, 0xF640L, -1L},
            {0x8656E0F8L, 0x7080L, 0x0000L},
            {0x866DF88AL, 0xF241L, 0xF640L},
            {0x866DF88CL, 0x7140L, 0x4100L},
            {0x866DF890L, 0xF640L, -1L},
            {0x866DF892L, 0x7180L, 0x0100L},
            {0x86A08AF8L, 0x1740L, 0x0C00L},
            {0x86A08B24L, 0x03E9L, -1L},
            {0x86A10CC0L, 0x0002L, -1L},
            {0x86A10E40L, 0x0002L, -1L},
    };
    public static final long[][] HOOK_BOUNDARY_CHECKS = {
            {0x866930E6L, 0xD00AL},
            {0x866930F0L, 0x2805L},
    };

    // v1.5 expanded volatile RAM tables: 6K/5.9K at top of MOV, 100% stock modes preserved
    public static final long NEW_NTSC_UI = 0x870DD200L;
    public static final long NEW_PAL_UI = 0x870DD360L;
    public static final long NEW_NTSC_WL = 0x870DD440L;
    public static final long NEW_PAL_WL = 0x870DD4C0L;
    public static final long LIVE_UI_BASE = 0x08A6836CL;

    public static final int[] NTSC_UI_STK = {
            0x0092, 0x8092, 0x0094, 0x8094, 0x0095, 0x8095, 0x0096, 0x8096,
            0x0097, 0x8097, 0x009B, 0x809B, 0x009F, 0x809F, 0x00A1, 0x80A1,
            0x00A5, 0x80A5, 0x00A8, 0x80A8, 0x00A7, 0x80A7, 0x00BE, 0x80BE,
            0x00C0, 0x80C0, 0x00CC, 0x80CC, 0x00CE, 0x80CE, 0x00D1, 0x80D1,
            0x00D2, 0x80D2,
    };
    public static final int[] NTSC_UI_NEW = {
            0x00ED, 0x80ED, 0x00F4, 0x80F4, 0x00F1, 0x80F1,
            0x0092, 0x8092, 0x0094, 0x8094, 0x0095, 0x8095, 0x0096, 0x8096,
            0x0097, 0x8097, 0x009B, 0x809B, 0x009F, 0x809F, 0x00A1, 0x80A1,
            0x00A5, 0x80A5, 0x00A8, 0x80A8, 0x00A7, 0x80A7, 0x00BE, 0x80BE,
            0x00C0, 0x80C0, 0x00CC, 0x80CC, 0x00CE, 0x80CE, 0x00D1, 0x80D1,
            0x00D2, 0x80D2,
    };
    public static final int[] PAL_UI_STK = {
            0x0093, 0x8093, 0x00FE, 0x80FE, 0x00FF, 0x80FF, 0x009C, 0x809C,
            0x00A0, 0x80A0, 0x00A2, 0x80A2, 0x00A6, 0x80A6, 0x00BF, 0x80BF,
            0x00C1, 0x80C1, 0x00CD, 0x80CD, 0x00CF, 0x80CF,
    };
    public static final int[] PAL_UI_NEW = {
            0x00F3, 0x80F3,
            0x0093, 0x8093, 0x00FE, 0x80FE, 0x00FF, 0x80FF, 0x009C, 0x809C,
            0x00A0, 0x80A0, 0x00A2, 0x80A2, 0x00A6, 0x80A6, 0x00BF, 0x80BF,
            0x00C1, 0x80C1, 0x00CD, 0x80CD, 0x00CF, 0x80CF,
    };
    public static final int[] NTSC_WL_NEW = {
            0x00ED, 0x80ED, 0x00F4, 0x80F4, 0x00F1, 0x80F1,
            0x0021, 0x8021, 0x0023, 0x8023, 0x0026, 0x8026, 0x001C, 0x801C,
            0x001F, 0x801F, 0x00F9, 0x80F9, 0x00FB, 0x80FB, 0x00FD, 0x80FD,
            0x008B, 0x808B, 0x0092, 0x8092, 0x0094, 0x8094, 0x0095, 0x8095,
            0x0096, 0x8096, 0x0097, 0x8097, 0x009F, 0x809F, 0x00A5, 0x80A5,
            0x00A7, 0x80A7, 0x009B, 0x809B, 0x00A1, 0x80A1, 0x00A8, 0x80A8,
            0x00BE, 0x80BE, 0x00C0, 0x80C0, 0x00CC, 0x80CC, 0x00CE, 0x80CE,
            0x00D1, 0x80D1, 0x00D2, 0x80D2,
    };
    public static final int[] PAL_WL_NEW = {
            0x00F3, 0x80F3,
            0x0022, 0x8022, 0x0024, 0x8024, 0x001D, 0x801D, 0x00FA, 0x80FA,
            0x00FC, 0x80FC, 0x008C, 0x808C, 0x0093, 0x8093, 0x00FF, 0x80FF,
            0x00FE, 0x80FE, 0x00A0, 0x80A0, 0x00A6, 0x80A6, 0x009C, 0x809C,
            0x00A2, 0x80A2, 0x00BF, 0x80BF, 0x00C1, 0x80C1, 0x00CD, 0x80CD,
            0x00CF, 0x80CF,
    };

    // rileydeacon/s5-unlocker v1.5: 11 core control halfwords {addr, unlockVal, stockVal}
    public static final long[][] UNLOCK_PATCHES = {
            {0x86462C34L, 0xD440L, 0x5E30L},
            {0x86462C36L, 0x870DL, 0x06F1L},
            {0x86462C40L, 0xD4C0L, 0x5E9AL},
            {0x86462C42L, 0x870DL, 0x06F1L},
            {0x866931B8L, 0xD200L, 0x8B6CL},
            {0x866931BAL, 0x870DL, 0x08A6L},
            {0x866931D4L, 0xD360L, 0x8C84L},
            {0x866931D6L, 0x870DL, 0x08A6L},
            {0x868261B6L, 0x2000L, 0x4628L},
            {0x866ACC9CL, 0xBF00L, 0xD1E7L},
            {0x8664425CL, 0xBF00L, 0xD17BL},
    };

    // rileydeacon/s5-unlocker v1.7: Cinema Mode (12 halfwords: Zero V-Log NR & Sharpening)
    public static final long[][] CINEMA_PATCHES = {
            {0x86514FBCL, 0xE006L, 0xD006L},
            {0x8652DA84L, 0x200BL, 0x201DL},
            {0x867CD284L, 0x200BL, 0x201EL},
            {0x865256B4L, 0x2301L, 0x4879L},
            {0x865256B6L, 0xE7F9L, 0xF24DL},
            {0x865256B8L, 0xBF00L, 0x433CL},
            {0x867C936AL, 0x2001L, 0x488BL},
            {0x867C936CL, 0xE0B5L, 0xF64DL},
            {0x867C936EL, 0xBF00L, 0x734EL},
            {0x86524AA8L, 0x2001L, 0x4891L},
            {0x86524AAAL, 0xE006L, 0xF64EL},
            {0x86524AACL, 0xBF00L, 0x61F4L},
    };

    // rileydeacon/s5-unlocker v1.6/v1.7: Opt-in postboot2 Flash persistence
    public static final long FLASH_SRC_RAM = 0x870F0000L;
    public static final long FLASH_RB_RAM = 0x870F2000L;
    public static final long PB2_RAM_BASE = 0x876E7000L;
    public static final int PB2_SIZE = 0x20000;
    public static final String STOCK_PB2_SHA256 = "76a627dc813626668f242f3da0001e9c7df6cb6983a68093951b42d4b8a81284";
    public static final long FLASH_LOADER_ADDR = 0x870DD000L;
    public static final long FLASH_STATUS_ADDR = 0x870DD100L;
    public static final long FLASH_HOOK_ADDR = 0x866930EAL;
    public static final int[] FLASH_HOOK_STOCK = {0xF021, 0xFBF6};
    public static final int[] FLASH_HOOK_PATCH = {0xF249, 0xDF89};
    public static final long FLASH_HOOK_REGION_ADDR = 0x866930E8L;
    public static final int[] FLASH_HOOK_REGION_STOCK = {0x2000, 0xF021, 0xFBF6, 0xB188};
    public static final int[] FLASH_HOOK_REGION_TRAMP = {0xF8DF, 0xF000, 0x7029, 0x076E};
    public static final int[] FLASH_STUB = {
            0xB57F, 0x4C0F, 0x6820, 0xB9B0, 0x2001, 0x6020, 0xF732, 0xD7B3,
            0x480C, 0x490D, 0x4A0D, 0xF72C, 0xDBB5, 0x6060, 0x480A, 0x490C,
            0x4A0A, 0xF72C, 0xDCB6, 0x60A0, 0xF732, 0xD7A5, 0x4D09, 0x6828,
            0x60E0, 0x68E8, 0x6120, 0xE8BD, 0x407F, 0xF5D7, 0x9C4E, 0xBF00,
            0xD100, 0x870D, 0x0000, 0x070F, 0x0000, 0x4048, 0x0800, 0x0000,
            0x2000, 0x070F, 0x2000, 0x870F,
    };
    private static final String OPTB_B64 =
            "TE9BRABwPAsAcDwL6DBpBvAwaQYgcG4HKHBuB//////f+ADwKXBuB/C0JkgmSSdKAWBCYDCkIGgA" +
            "KAjQA2hhaItCAtCiaJNCKdEMNPPnN6QgaAAoCNADiGFoi0IC0KJok0Ic0Qw08+cZSBpJGkoDaAtg" +
            "BDAEMQQ6+dEfpCBoACgD0KJoAmAMNPjnKKQgaAAoA9CiaAKADDT45wAlAOAPTQ9MASAgYGVgDkuY" +
            "Rw5LmEfwvAAgDUuYRwAoAdEMSxhHDEsYR+gwaYYAICHw9vuIsQBybocA0g2HEAMAAAAW1brgd26H" +
            "d/9ABicAQQbbSGsGFTFpBvEwaQY0LEaGMF7xBkDUDYdALEaGml7xBsDUDYe4MWmGbIumCADSDYfU" +
            "MWmGhIymCGDTDYcAAAAAtmGChihGAAAAIAAAnMxqhufRAAAAvwAAXEJkhnvRAAAAvwAAAAAAAP//" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "///////////////////////////////////////////////////////////////////////////t" +
            "AAEBAAAAAO2AAQEAAAAA9AABAQAAAAD0gAEBAAAAAPEAAQEAAAAA8YABAQAAAACSAAEBAAAAAJKA" +
            "AQEAAAAAlAABAQAAAACUgAEBAAAAAJUAAQEAAAAAlYABAQAAAACWAAEBAAAAAJaAAQEAAAAAlwAB" +
            "AQAAAACXgAEBAAAAAJsAAQEAAAAAm4ABAQAAAACfAAEBAAAAAJ+AAQEAAAAAoQABAQAAAAChgAEB" +
            "AAAAAKUAAQEAAAAApYABAQAAAACoAAEBAAAAAKiAAQEAAAAApwABAQAAAACngAEBAAAAAL4AAQEA" +
            "AAAAvoABAQAAAADAAAEBAAAAAMCAAQEAAAAAzAABAQAAAADMgAEBAAAAAM4AAQEAAAAAzoABAQAA" +
            "AADRAAEBAAAAANGAAQEAAAAA0gABAQAAAADSgAEBAAAAAP//AAAAAAAA////////////////////" +
            "////////////8wABAQAAAADzgAEBAAAAAJMAAQEAAAAAk4ABAQAAAAD+AAEBAAAAAP6AAQEAAAAA" +
            "/wABAQAAAAD/gAEBAAAAAJwAAQEAAAAAnIABAQAAAACgAAEBAAAAAKCAAQEAAAAAogABAQAAAACi" +
            "gAEBAAAAAKYAAQEAAAAApoABAQAAAAC/AAEBAAAAAL+AAQEAAAAAwQABAQAAAADBgAEBAAAAAM0A" +
            "AQEAAAAAzYABAQAAAADPAAEBAAAAAM+AAQEAAAAA//8AAAAAAAD/////////////////////////" +
            "///////tAO2A9AD0gPEA8YAhACGAIwAjgCYAJoAcAByAHwAfgPkA+YD7APuA/QD9gIsAi4CSAJKA" +
            "lACUgJUAlYCWAJaAlwCXgJ8An4ClAKWApwCngJsAm4ChAKGAqACogL4AvoDAAMCAzADMgM4AzoDR" +
            "ANGA0gDSgP////////////////MA84AiACKAJAAkgB0AHYD6APqA/AD8gIwAjICTAJOA/wD/gP4A" +
            "/oCgAKCApgCmgJwAnICiAKKAvwC/gMEAwYDNAM2AzwDPgP//////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////////////////////////////////////////////////////" +
            "////////////////////////////AQAAAAAAAAAAAAAAAAAAAP////////////////////8=";

    // Real-Time JPEG Direct-Output 3D LUT (RAM-only, MC801 FW 2.9 verified)
    public static final long LUT_PAYLOAD_ADDR = 0x86370000L;
    public static final long LUT_HOOK_ADDR = 0x868243C0L;
    public static final byte[] LUT_HOOK_ORIG = new byte[]{(byte) 0x2D, (byte) 0xE9, (byte) 0xF0, (byte) 0x43};
    public static final byte[] LUT_HOOK_PATCH = new byte[]{(byte) 0x4B, (byte) 0xF7, (byte) 0x1E, (byte) 0xB6};
    public static final byte[] LUT_HOOK_NEXT_ANCHOR = new byte[]{(byte) 0x04, (byte) 0x46, (byte) 0x00, (byte) 0x68};
    public static final long LUT_PLAYBACK_PREV_ADDR = 0x866AE76EL;
    public static final byte[] LUT_PLAYBACK_PREV_ANCHOR = new byte[]{(byte) 0x08, (byte) 0x42};
    public static final long LUT_PLAYBACK_ADDR = 0x866AE770L;
    public static final byte[] LUT_PLAYBACK_ORIG = new byte[]{(byte) 0x13, (byte) 0xD0};
    public static final byte[] LUT_PLAYBACK_PATCH = new byte[]{(byte) 0x13, (byte) 0xE0};
    public static final long LUT_LOG_ADDR = 0x8F300000L;
    public static final long LUT_VA_MON_ADDR = 0x88BDC310L;
    public static final long LUT_VA_ID_ADDR = 0x88BDC330L;
    public static final long LUT_SLOTS_PTR_ADDR = 0x88A9D47CL;

    // Physical DRAM & Calibration EEPROM Backup (MC801 FW 2.9 verified)
    public static final long DRAM_START = 0x80000000L;
    public static final long DRAM_END = 0xA0000000L;
    public static final long MAX_DUMP_BYTES = 64L * 1024L * 1024L;
    public static final long CALIBRATION_START = 0x862A0000L;
    public static final int CALIBRATION_LENGTH = 0x80000;
    public static final int IDENTIFY_AREA = 0x20;
    public static final int IDENTIFY_FIRST = 0x3F80;
    public static final int IDENTIFY_LAST = 0x3F8F;

    public static final class CalibrationPartition {
        public final String id;
        public final String file;
        public final int offset;
        public final long start;
        public final int length;
        public final String label;

        CalibrationPartition(String id, String file, int offset, long start, int length, String label) {
            this.id = id;
            this.file = file;
            this.offset = offset;
            this.start = start;
            this.length = length;
            this.label = label;
        }
    }

    public static final CalibrationPartition[] CALIBRATION_PARTITIONS = {
            new CalibrationPartition("eep_ow_a", "eep_ow_a_0x862A0000.bin", 0x00000, 0x862A0000L, 0x20000, "用户覆写区 A (eep_ow_a)"),
            new CalibrationPartition("eep_ow_b", "eep_ow_b_0x862C0000.bin", 0x20000, 0x862C0000L, 0x20000, "用户覆写区 B (eep_ow_b)"),
            new CalibrationPartition("eep_adj",  "eep_adj_0x862E0000.bin",  0x40000, 0x862E0000L, 0x20000, "工厂校准区 (eep_adj)"),
            new CalibrationPartition("eep_fix",  "eep_fix_0x86300000.bin",  0x60000, 0x86300000L, 0x20000, "工厂固定区 (eep_fix)"),
    };

    // Firmware Update RAM Unlock (MC801 FW 2.9 verified, from s5_update_bypass)
    public static final long UPD_CODE_ADDR = 0x868C704EL;
    public static final int UPD_CODE_STOCK = 0xD021;
    public static final int UPD_CODE_ECDSA_ONLY = 0xE023;
    public static final int UPD_CODE_ALL = 0xE021;
    public static final long[][] UPD_CODE_ANCHORS = {
            {0x868C704AL, 0x8B40L},
            {0x868C704CL, 0x2801L},
    };
    public static final long UPD_SWITCH_ADDR = 0x8631801AL;
    public static final int UPD_SWITCH_OFF = 0x0000;
    public static final int UPD_SWITCH_ON = 0x0001;
    public static final long UPD_MENU_CODE_ADDR = 0x866924F4L;
    public static final int UPD_MENU_CODE_STOCK = 0x2102;
    public static final int UPD_MENU_CODE_UNLOCKED = 0x2104;
    public static final long[][] UPD_MENU_ANCHORS = {
            {0x866924F2L, 0x4A4DL},
            {0x866924F6L, 0x2000L},
            {0x866924F8L, 0xB510L},
    };
    public static final long UPD_MENU_ITEM_ADDR = 0x88A749BCL;
    public static final long UPD_MENU_STATE_ADDR = 0x88A749BEL;
    public static final int UPD_MENU_GRAY = 2;
    public static final int UPD_MENU_ENABLED = 4;
    public static final long UPD_GATE1_BLOCK_ADDR = 0x88AA0DE4L;
    public static final long UPD_GATE2_USB_2C_ADDR = 0x88CC0DCCL;
    public static final long UPD_GATE3_USB_2B_ADDR = 0x88CC0DCBL;
    public static final long UPD_GATE4_NET_EE0_ADDR = 0x88CC1C80L;
    public static final long UPD_GATE5_NET_EDC_ADDR = 0x88CC1C7CL;
    public static final long UPD_GATE7_LOCK_ADDR = 0x88CC1DA0L;

    public interface Transport {
        int readHalf(long addr) throws Exception;
        void writeHalf(long addr, int value) throws Exception;
        byte[] readBlock(long alignedAddr) throws Exception;
        default Integer readIdentifyWord(int index) throws Exception { return null; }
    }

    public interface ProgressListener {
        void onProgress(int done, int total);
    }

    public static final class RegionNotFreeException extends Exception {
        public final String address;
        public RegionNotFreeException(long addr) {
            super("region not free");
            this.address = hexAddr(addr);
        }
    }

    public static final class UnsupportedFirmwareException extends Exception {
        public UnsupportedFirmwareException(String message) {
            super(message);
        }
    }

    private LumixProtocol() {}

    public static String hexAddr(long addr) {
        return String.format(Locale.US, "0x%08X", addr & 0xFFFFFFFFL);
    }

    public static String hexWord(int word) {
        return String.format(Locale.US, "0x%04X", word & 0xFFFF);
    }

    public static String toHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >>> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }

    public static byte[] fromHex(String hex) {
        if (hex == null || (hex.length() & 1) != 0) {
            throw new IllegalArgumentException("Invalid hex string");
        }
        byte[] out = new byte[hex.length() / 2];
        for (int i = 0; i < out.length; i++) {
            int hi = Character.digit(hex.charAt(i * 2), 16);
            int lo = Character.digit(hex.charAt(i * 2 + 1), 16);
            if (hi < 0 || lo < 0) throw new IllegalArgumentException("Invalid hex character");
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }

    public static long u32LE(byte[] buf, int offset) {
        return (buf[offset] & 0xFFL)
                | ((buf[offset + 1] & 0xFFL) << 8)
                | ((buf[offset + 2] & 0xFFL) << 16)
                | ((buf[offset + 3] & 0xFFL) << 24);
    }

    public static void putU32LE(byte[] buf, int offset, long val) {
        buf[offset] = (byte) (val & 0xFFL);
        buf[offset + 1] = (byte) ((val >>> 8) & 0xFFL);
        buf[offset + 2] = (byte) ((val >>> 16) & 0xFFL);
        buf[offset + 3] = (byte) ((val >>> 24) & 0xFFL);
    }

    public static int frameSum(byte[] buf, int len) {
        int s = 0;
        for (int i = 1; i + 2 < len; i++) {
            s = (s + (buf[i] & 0xFF)) & 0xFF;
        }
        return s;
    }

    public static byte[] buildReadHalfFrame(long addr) {
        byte[] tx = new byte[16];
        tx[0] = REQUEST_KIND;
        tx[1] = 0x00;
        tx[2] = (byte) 0xFF;
        tx[3] = (byte) 0x9B;
        putU32LE(tx, 4, addr);
        tx[14] = (byte) frameSum(tx, 16);
        tx[15] = 0x00;
        return tx;
    }

    public static int parseReadHalfReply(byte[] rx, int len) throws Exception {
        if (len != 16 || (rx[0] & 0xFF) != REQUEST_KIND || rx[1] != 0 || (rx[2] & 0xFF) != 0xFF
                || (rx[3] & 0xFF) != 0x36 || (rx[14] & 0xFF) != frameSum(rx, 16) || rx[15] != 0) {
            throw new Exception("0x9B 读取校验失败");
        }
        return (rx[4] & 0xFF) | ((rx[5] & 0xFF) << 8);
    }

    public static byte[] buildWriteHalfFrame(long addr, int val) {
        byte[] tx = new byte[16];
        tx[0] = REQUEST_KIND;
        tx[1] = 0x00;
        tx[2] = (byte) 0xFF;
        tx[3] = (byte) 0x9C;
        putU32LE(tx, 4, addr);
        tx[8] = (byte) (val & 0xFF);
        tx[9] = (byte) ((val >>> 8) & 0xFF);
        tx[14] = (byte) frameSum(tx, 16);
        tx[15] = 0x00;
        return tx;
    }

    public static void validateWriteHalfReply(byte[] rx, int len) throws Exception {
        if (len < 6) throw new Exception("0x9C 写入应答过短: " + len);
        int op = rx[3] & 0xFF;
        if ((rx[0] & 0xFF) != REQUEST_KIND || rx[1] != 0 || (rx[2] & 0xFF) != 0xFF
                || (rx[len - 2] & 0xFF) != frameSum(rx, len) || rx[len - 1] != 0
                || (op != 0x00 && op != 0x01)) {
            throw new Exception("0x9C 写入被拒绝或校验和错误");
        }
    }

    public static byte[] buildReadIdentifyFrame(int index, int area) {
        byte[] tx = new byte[16];
        tx[0] = REQUEST_KIND;
        tx[1] = 0x00;
        tx[2] = (byte) 0xFF;
        tx[3] = 0x38;
        tx[4] = (byte) (index & 0xFF);
        tx[5] = (byte) ((index >>> 8) & 0xFF);
        tx[6] = (byte) (area & 0xFF);
        tx[14] = (byte) frameSum(tx, 16);
        tx[15] = 0x00;
        return tx;
    }

    public static int parseReadIdentifyReply(byte[] rx, int len) throws Exception {
        if (len != 16 || (rx[0] & 0xFF) != REQUEST_KIND || rx[1] != 0 || (rx[2] & 0xFF) != 0xFF
                || (rx[3] & 0xFF) != 0x36 || (rx[14] & 0xFF) != frameSum(rx, 16) || rx[15] != 0) {
            throw new Exception("0x38 识别区读取校验失败");
        }
        return (rx[4] & 0xFF) | ((rx[5] & 0xFF) << 8);
    }

    public static byte[] buildReadBlockFrame(long alignedAddr) {
        if ((alignedAddr & 0x3FFL) != 0 || alignedAddr < 0 || alignedAddr + BLOCK_DATA_LEN > 0x100000000L) {
            throw new IllegalArgumentException("0x5C 块读取地址必须按 1024 对齐: " + hexAddr(alignedAddr));
        }
        byte[] tx = new byte[BLOCK_FRAME_LEN];
        tx[0] = BLOCK_KIND;
        tx[1] = 0x00;
        tx[2] = (byte) 0xFF;
        tx[3] = 0x5C;
        putU32LE(tx, 4, alignedAddr);
        putU32LE(tx, 8, alignedAddr + BLOCK_DATA_LEN);
        tx[1028] = (byte) frameSum(tx, BLOCK_FRAME_LEN);
        tx[1029] = 0x00;
        return tx;
    }

    public static byte[] parseReadBlockReply(byte[] rx, int len) throws Exception {
        if (len != BLOCK_FRAME_LEN || (rx[0] & 0xFF) != BLOCK_KIND || rx[1] != 0
                || (rx[2] & 0xFF) != 0xFF || (rx[3] & 0xFF) != 0x05
                || (rx[1028] & 0xFF) != frameSum(rx, BLOCK_FRAME_LEN) || rx[1029] != 0) {
            throw new Exception("0x5C 块读取校验失败");
        }
        return Arrays.copyOfRange(rx, 4, 4 + BLOCK_DATA_LEN);
    }

    public static byte[] readBytes(Transport t, long addr, int length) throws Exception {
        if (length <= 0) return new byte[0];
        long aligned = addr & ~0x3FFL;
        int skip = (int) (addr - aligned);
        int totalNeeded = skip + length;
        int blocks = (totalNeeded + BLOCK_DATA_LEN - 1) / BLOCK_DATA_LEN;
        byte[] all = new byte[blocks * BLOCK_DATA_LEN];
        for (int b = 0; b < blocks; b++) {
            byte[] chunk = t.readBlock(aligned + (long) b * BLOCK_DATA_LEN);
            if (chunk == null || chunk.length != BLOCK_DATA_LEN) {
                throw new Exception("读取内存块失败: " + hexAddr(aligned + (long) b * BLOCK_DATA_LEN));
            }
            System.arraycopy(chunk, 0, all, b * BLOCK_DATA_LEN, BLOCK_DATA_LEN);
        }
        return Arrays.copyOfRange(all, skip, skip + length);
    }

    public static void writeHalfwords(Transport t, long addr, byte[] data) throws Exception {
        if ((data.length & 1) != 0) {
            throw new IllegalArgumentException("半字写入长度必须为偶数");
        }
        for (int offset = 0; offset < data.length; offset += 2) {
            int half = (data[offset] & 0xFF) | ((data[offset + 1] & 0xFF) << 8);
            t.writeHalf(addr + offset, half);
        }
    }

    public static boolean isStockAddress(long virtAddr) {
        return virtAddr >= PROGRAM_VIRT_START && virtAddr < PROGRAM_VIRT_END;
    }

    public static boolean isScratchVirtual(long virtAddr) {
        long curStart = SCRATCH_START - 0x80000000L;
        long curEnd = SCRATCH_END - 0x80000000L;
        return (virtAddr >= curStart && virtAddr < curEnd)
                || (virtAddr >= LEGACY_SCRATCH_VIRT_START && virtAddr < LEGACY_SCRATCH_VIRT_END);
    }

    public static int validateIndex(int idx) {
        if (idx < 0 || idx >= SLOT_COUNT) {
            throw new IllegalArgumentException("音效编号必须在 0..27 之间");
        }
        return idx;
    }

    public static long validateRegion(long addr, int samples) {
        if (samples <= 0 || samples > MAX_SAMPLES) {
            throw new IllegalArgumentException("采样数量超出范围 (1.." + MAX_SAMPLES + ")");
        }
        if ((addr % BLOCK_DATA_LEN) != 0 || addr < SCRATCH_START
                || addr + HEADER_SIZE + (long) samples * 2L + TAIL_GUARD_BYTES > SCRATCH_END) {
            throw new IllegalArgumentException(String.format(Locale.US,
                    "写入地址必须按 1 KiB 对齐并位于 %s..%s 内", hexAddr(SCRATCH_START), hexAddr(SCRATCH_END)));
        }
        return addr;
    }

    public static byte[] encodeHeader(int idx, int samples) {
        validateIndex(idx);
        if (samples <= 0 || samples > MAX_SAMPLES) {
            throw new IllegalArgumentException("采样数量超出范围");
        }
        ByteBuffer buf = ByteBuffer.allocate(HEADER_SIZE).order(ByteOrder.LITTLE_ENDIAN);
        buf.put(HEADER_MAGIC);
        buf.putInt(idx);
        buf.putInt(samples);
        return buf.array();
    }

    public static int[] decodeHeader(byte[] raw) {
        if (raw == null || raw.length < HEADER_SIZE) return null;
        for (int i = 0; i < HEADER_MAGIC.length; i++) {
            if (raw[i] != HEADER_MAGIC[i]) return null;
        }
        long idx = u32LE(raw, 8);
        long samples = u32LE(raw, 12);
        if (idx < SLOT_COUNT && samples > 0 && samples <= MAX_SAMPLES) {
            return new int[]{(int) idx, (int) samples};
        }
        return null;
    }

    public static boolean regionIsFree(byte[] raw, int idx) {
        validateIndex(idx);
        if (raw == null) return true;
        for (int offset = 0; offset + HEADER_SIZE <= raw.length; offset += BLOCK_DATA_LEN) {
            byte[] slice = Arrays.copyOfRange(raw, offset, offset + HEADER_SIZE);
            int[] header = decodeHeader(slice);
            if (header != null && header[0] != idx) return false;
        }
        return true;
    }

    public static String entryProblem(byte[] entry32, int expectedIdx) {
        if (entry32 == null || entry32.length != ENTRY_SIZE) {
            return "entry " + expectedIdx + " byte length invalid";
        }
        long id = u32LE(entry32, 0);
        long addr = u32LE(entry32, 4);
        long bytes = u32LE(entry32, 0x14);
        if (id != expectedIdx) {
            return "entry " + expectedIdx + " has id " + id;
        }
        if (bytes <= 0 || bytes > MAX_TABLE_BYTES) {
            return "entry " + expectedIdx + " has implausible PCM length " + bytes + " bytes";
        }
        if (!isStockAddress(addr) && !isScratchVirtual(addr)) {
            return "entry " + expectedIdx + " points at unexpected address " + hexAddr(addr);
        }
        return null;
    }

    public static String tableProblem(byte[] rawTable) {
        if (rawTable == null || rawTable.length < SLOT_COUNT * ENTRY_SIZE) {
            return "sound table truncated";
        }
        for (int i = 0; i < SLOT_COUNT; i++) {
            byte[] slice = Arrays.copyOfRange(rawTable, i * ENTRY_SIZE, (i + 1) * ENTRY_SIZE);
            String problem = entryProblem(slice, i);
            if (problem != null) return problem;
        }
        return null;
    }

    public static int readBodyVersion(Transport t) throws Exception {
        return t.readHalf(VERSION_ADDR) & 0xFFFF;
    }

    public static int requireWritable(Transport t) throws Exception {
        int ver = readBodyVersion(t);
        if (ver != VERIFIED_BODY_VERSION) {
            throw new UnsupportedFirmwareException(String.format(Locale.US,
                    "unsupported firmware: body version 0x%04X has not been verified (verified: 0x0290); writing is disabled",
                    ver));
        }
        byte[] table = readBytes(t, SOUND_TABLE_ADDR, SLOT_COUNT * ENTRY_SIZE);
        String problem = tableProblem(table);
        if (problem != null) {
            throw new UnsupportedFirmwareException("sound table check failed: " + problem + "; writing is disabled");
        }
        return ver;
    }

    public static JSONArray parseSoundEntries(byte[] rawTable) throws Exception {
        JSONArray entries = new JSONArray();
        for (int i = 0; i < SLOT_COUNT; i++) {
            byte[] e = Arrays.copyOfRange(rawTable, i * ENTRY_SIZE, (i + 1) * ENTRY_SIZE);
            long id = u32LE(e, 0);
            long addr = u32LE(e, 4);
            long addr2 = u32LE(e, 8);
            long bytes = u32LE(e, 0x14);
            JSONObject obj = new JSONObject();
            obj.put("index", i);
            obj.put("id", id);
            obj.put("addr", hexAddr(addr));
            obj.put("addr2", hexAddr(addr2));
            obj.put("size", bytes);
            obj.put("bytes", bytes);
            obj.put("samples", bytes / 2L);
            obj.put("hex", toHex(e));
            entries.put(obj);
        }
        return entries;
    }

    public static JSONObject inspectServiceDevice(Transport t) throws Exception {
        int ver = readBodyVersion(t);
        byte[] rawTable = readBytes(t, SOUND_TABLE_ADDR, SLOT_COUNT * ENTRY_SIZE);
        String problem = tableProblem(rawTable);
        JSONArray entries = parseSoundEntries(rawTable);
        boolean custom = false;
        for (int i = 0; i < SLOT_COUNT; i++) {
            byte[] e = Arrays.copyOfRange(rawTable, i * ENTRY_SIZE, (i + 1) * ENTRY_SIZE);
            if (isScratchVirtual(u32LE(e, 4))) {
                custom = true;
                break;
            }
        }
        byte[] id1 = Arrays.copyOfRange(rawTable, ENTRY_SIZE, 2 * ENTRY_SIZE);
        long id1Addr = u32LE(id1, 4);
        long id1Bytes = u32LE(id1, 0x14);

        JSONObject out = new JSONObject();
        out.put("connected", true);
        out.put("mode", "service");
        out.put("model", "DC-S5");
        out.put("body_version", hexWord(ver));
        out.put("verified", ver == VERIFIED_BODY_VERSION && problem == null);
        out.put("table_problem", problem == null ? JSONObject.NULL : problem);
        out.put("id1_addr", hexAddr(id1Addr));
        out.put("id1_bytes", id1Bytes);
        out.put("id1_samples", id1Bytes / 2L);
        out.put("custom", custom);
        out.put("entries", entries);
        out.put("unlock", inspectUnlock(t));
        out.put("lut", inspectLut(t, null, null));
        out.put("updateBypass", inspectUpdateBypass(t, ver));
        return out;
    }

    public static JSONObject inspectLut(Transport t, byte[] fastBin, byte[] losslessBin) throws Exception {
        JSONObject info = new JSONObject();
        info.put("supported", false);
        info.put("enabled", false);
        info.put("mode", "stock");
        info.put("playbackFix", false);
        try {
            int ver = readBodyVersion(t);
            if (ver != VERIFIED_BODY_VERSION) {
                throw new UnsupportedFirmwareException("仅支持初代 DC-S5 (MC801) 固件 2.9");
            }
            byte[] hookBytes = readBytes(t, LUT_HOOK_ADDR, 8);
            byte[] playBytes = readBytes(t, LUT_PLAYBACK_PREV_ADDR, 4);
            byte[] hookInsn = Arrays.copyOfRange(hookBytes, 0, 4);
            byte[] nextInsn = Arrays.copyOfRange(hookBytes, 4, 8);
            byte[] prevPlay = Arrays.copyOfRange(playBytes, 0, 2);
            byte[] playInsn = Arrays.copyOfRange(playBytes, 2, 4);

            if (!Arrays.equals(nextInsn, LUT_HOOK_NEXT_ANCHOR) || !Arrays.equals(prevPlay, LUT_PLAYBACK_PREV_ANCHOR)) {
                throw new UnsupportedFirmwareException("固件 LUT 特征锚点不匹配，已拒绝写入");
            }
            if (!Arrays.equals(hookInsn, LUT_HOOK_ORIG) && !Arrays.equals(hookInsn, LUT_HOOK_PATCH)) {
                throw new UnsupportedFirmwareException("0x868243C0 指令未知: " + toHex(hookInsn));
            }
            if (!Arrays.equals(playInsn, LUT_PLAYBACK_ORIG) && !Arrays.equals(playInsn, LUT_PLAYBACK_PATCH)) {
                throw new UnsupportedFirmwareException("0x866AE770 指令未知: " + toHex(playInsn));
            }
            boolean enabled = Arrays.equals(hookInsn, LUT_HOOK_PATCH);
            boolean playbackFix = Arrays.equals(playInsn, LUT_PLAYBACK_PATCH);
            String mode = "stock";
            if (enabled) {
                mode = "fast";
                if (fastBin != null && losslessBin != null) {
                    int checkLen = Math.min(64, Math.min(fastBin.length, losslessBin.length));
                    byte[] curHead = readBytes(t, LUT_PAYLOAD_ADDR, checkLen);
                    if (Arrays.equals(curHead, Arrays.copyOf(fastBin, checkLen))) {
                        mode = "fast";
                    } else if (Arrays.equals(curHead, Arrays.copyOf(losslessBin, checkLen))) {
                        mode = "lossless";
                    } else {
                        mode = "custom";
                    }
                }
            }
            long vaMon = u32LE(readBytes(t, LUT_VA_MON_ADDR, 4), 0);
            long vaId = u32LE(readBytes(t, LUT_VA_ID_ADDR, 4), 0);
            info.put("supported", true);
            info.put("firmware", "MC801 2.9");
            info.put("enabled", enabled);
            info.put("mode", mode);
            info.put("playbackFix", playbackFix);
            info.put("viewAssistMonitor", (int) vaMon);
            info.put("activeLutId", vaId < 5L ? (int) vaId : 0);
        } catch (Exception err) {
            info.put("error", err.getMessage());
        }
        return info;
    }

    public static JSONObject applyLut(Transport t, boolean enable, String mode, boolean playbackFix,
                                      byte[] payloadBytes, ProgressListener listener) throws Exception {
        if (!"fast".equals(mode) && !"lossless".equals(mode)) {
            throw new IllegalArgumentException("mode must be fast or lossless");
        }
        JSONObject status = inspectLut(t, null, null);
        if (!status.optBoolean("supported", false)) {
            throw new UnsupportedFirmwareException(status.optString("error", "当前固件不支持 LUT 直出"));
        }

        if (!enable) {
            writeHalfwords(t, LUT_HOOK_ADDR, LUT_HOOK_ORIG);
            writeHalfwords(t, LUT_PLAYBACK_ADDR, LUT_PLAYBACK_ORIG);
            if (!Arrays.equals(readBytes(t, LUT_HOOK_ADDR, 4), LUT_HOOK_ORIG)) {
                throw new Exception("恢复 0x868243C0 校验失败");
            }
            if (!Arrays.equals(readBytes(t, LUT_PLAYBACK_ADDR, 2), LUT_PLAYBACK_ORIG)) {
                throw new Exception("恢复 0x866AE770 校验失败");
            }
            if (listener != null) listener.onProgress(1, 1);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("enabled", false);
            out.put("mode", "stock");
            out.put("playbackFix", false);
            return out;
        }

        if (payloadBytes == null || payloadBytes.length < 64 || (payloadBytes.length & 1) != 0) {
            throw new IllegalArgumentException("LUT 引擎载荷无效");
        }

        if (status.optBoolean("enabled", false)) {
            writeHalfwords(t, LUT_HOOK_ADDR, LUT_HOOK_ORIG);
        }

        int totalHw = payloadBytes.length / 2 + 4;
        int done = 0;
        writeHalfwords(t, LUT_LOG_ADDR, new byte[32]);
        done++;
        if (listener != null) listener.onProgress(done, totalHw);

        for (int off = 0; off < payloadBytes.length; off += 2) {
            int val = (payloadBytes[off] & 0xFF) | ((payloadBytes[off + 1] & 0xFF) << 8);
            t.writeHalf(LUT_PAYLOAD_ADDR + off, val);
            done++;
            if (listener != null && (done % 64 == 0 || off + 2 >= payloadBytes.length)) {
                listener.onProgress(done, totalHw);
            }
        }

        if (!Arrays.equals(readBytes(t, LUT_PAYLOAD_ADDR, payloadBytes.length), payloadBytes)) {
            throw new Exception("LUT 引擎写入回读校验不一致");
        }

        writeHalfwords(t, LUT_HOOK_ADDR, LUT_HOOK_PATCH);
        if (!Arrays.equals(readBytes(t, LUT_HOOK_ADDR, 4), LUT_HOOK_PATCH)) {
            throw new Exception("Hook 0x868243C0 回读校验不一致");
        }
        done++;

        byte[] targetPlay = playbackFix ? LUT_PLAYBACK_PATCH : LUT_PLAYBACK_ORIG;
        writeHalfwords(t, LUT_PLAYBACK_ADDR, targetPlay);
        if (!Arrays.equals(readBytes(t, LUT_PLAYBACK_ADDR, 2), targetPlay)) {
            throw new Exception("回放补丁 0x866AE770 回读校验不一致");
        }
        if (listener != null) listener.onProgress(totalHw, totalHw);

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("enabled", true);
        out.put("mode", mode);
        out.put("playbackFix", playbackFix);
        out.put("payloadBytes", payloadBytes.length);
        return out;
    }

    public static JSONObject writeLutSlot(Transport t, int slot, byte[] beefBytes, ProgressListener listener) throws Exception {
        if (slot < 0 || slot > 4) {
            throw new IllegalArgumentException("slot must be 0..4");
        }
        if (beefBytes == null || beefBytes.length != 2920 || u32LE(beefBytes, 0) != 0x0001BEEFL) {
            throw new IllegalArgumentException("无效的 0xBEEF LUT 数据");
        }
        int ver = readBodyVersion(t);
        if (ver != VERIFIED_BODY_VERSION) {
            throw new UnsupportedFirmwareException("仅支持初代 DC-S5 (MC801) 固件 2.9");
        }
        long ptr = u32LE(readBytes(t, LUT_SLOTS_PTR_ADDR + (long) slot * 4L, 4), 0);
        if (ptr < 0x062B6000L || ptr > 0x062B9C00L) {
            throw new Exception("LUT 槽位指针异常: " + hexAddr(ptr));
        }
        long targetAddr = ptr | 0x80000000L;
        int totalHw = beefBytes.length / 2;
        for (int off = 0; off < beefBytes.length; off += 2) {
            int val = (beefBytes[off] & 0xFF) | ((beefBytes[off + 1] & 0xFF) << 8);
            t.writeHalf(targetAddr + off, val);
            int done = off / 2 + 1;
            if (listener != null && (done % 64 == 0 || done == totalHw)) {
                listener.onProgress(done, totalHw);
            }
        }
        if (!Arrays.equals(readBytes(t, targetAddr, beefBytes.length), beefBytes)) {
            throw new Exception("LUT 槽位回读校验不一致");
        }
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("slot", slot);
        out.put("addr", hexAddr(targetAddr));
        out.put("bytes", beefBytes.length);
        return out;
    }

    public static String classifyBlock(byte[] block) {
        boolean all55 = true;
        boolean all00 = true;
        for (byte b : block) {
            int v = b & 0xFF;
            if (v != 0x55) all55 = false;
            if (v != 0x00) all00 = false;
            if (!all55 && !all00) break;
        }
        if (all55) return "free-0x55";
        if (all00) return "zero";
        if (decodeHeader(block) != null) return "lumixtool";
        return "data";
    }

    public static JSONObject scanScratch(Transport t, ProgressListener listener) throws Exception {
        long length = SCRATCH_END - SCRATCH_START;
        int totalBlocks = (int) (length / BLOCK_DATA_LEN);
        List<String> labels = new ArrayList<>(totalBlocks);
        for (int i = 0; i < totalBlocks; i++) {
            byte[] block = t.readBlock(SCRATCH_START + (long) i * BLOCK_DATA_LEN);
            labels.add(classifyBlock(block));
            if (listener != null && ((i + 1) % 64 == 0 || i + 1 == totalBlocks)) {
                listener.onProgress(i + 1, totalBlocks);
            }
        }
        JSONArray runs = new JSONArray();
        long runStart = SCRATCH_START;
        String currentKind = labels.get(0);
        for (int i = 1; i < totalBlocks; i++) {
            String kind = labels.get(i);
            if (!kind.equals(currentKind)) {
                long runEnd = SCRATCH_START + (long) i * BLOCK_DATA_LEN;
                runs.put(makeRun(runStart, runEnd, currentKind));
                runStart = runEnd;
                currentKind = kind;
            }
        }
        runs.put(makeRun(runStart, SCRATCH_END, currentKind));

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("start", hexAddr(SCRATCH_START));
        out.put("length", length);
        out.put("runs", runs);
        return out;
    }

    private static JSONObject makeRun(long start, long end, String kind) throws Exception {
        JSONObject run = new JSONObject();
        run.put("start", hexAddr(start));
        run.put("end", hexAddr(end));
        run.put("kind", kind);
        run.put("kib", (end - start) / BLOCK_DATA_LEN);
        return run;
    }

    public static JSONObject applySlot(Transport t, int index, byte[] pcm, int samples, long regionAddr,
                                       ProgressListener listener) throws Exception {
        byte[] header = encodeHeader(index, samples);
        validateRegion(regionAddr, samples);
        if (pcm == null || pcm.length != samples * 2) {
            throw new IllegalArgumentException("PCM size mismatch");
        }
        requireWritable(t);

        byte[] guardBytes = readBytes(t, regionAddr, HEADER_SIZE + pcm.length + TAIL_GUARD_BYTES);
        int[] oldHeader = decodeHeader(guardBytes);
        if ((oldHeader != null && regionAddr + HEADER_SIZE + (long) oldHeader[1] * 2L > SCRATCH_END)
                || !regionIsFree(guardBytes, index)) {
            throw new RegionNotFreeException(regionAddr);
        }

        writeHalfwords(t, regionAddr, header);
        int tailSamples = TAIL_GUARD_BYTES / 2;
        int totalHalfwords = samples + tailSamples;
        for (int i = 0; i < totalHalfwords; i++) {
            int half = i < samples ? ((pcm[i * 2] & 0xFF) | ((pcm[i * 2 + 1] & 0xFF) << 8)) : 0;
            t.writeHalf(regionAddr + HEADER_SIZE + (long) i * 2L, half);
            if (listener != null && ((i + 1) % 500 == 0 || i + 1 == totalHalfwords)) {
                int done = (i + 1 == totalHalfwords) ? samples : Math.max(1, (int) (((long) (i + 1) * samples) / totalHalfwords));
                listener.onProgress(done, samples);
            }
        }

        long pcmVirt = regionAddr + HEADER_SIZE - 0x80000000L;
        long entryBase = SOUND_TABLE_ADDR + (long) index * ENTRY_SIZE;
        byte[] virtWord = new byte[4];
        byte[] byteLenWord = new byte[4];
        putU32LE(virtWord, 0, pcmVirt);
        putU32LE(byteLenWord, 0, (long) samples * 2L);
        writeHalfwords(t, entryBase + 4, virtWord);
        writeHalfwords(t, entryBase + 0x14, byteLenWord);

        byte[] readback = readBytes(t, entryBase, ENTRY_SIZE);
        boolean ok = u32LE(readback, 4) == pcmVirt && u32LE(readback, 0x14) == (long) samples * 2L;
        JSONObject res = new JSONObject();
        res.put("ok", ok);
        res.put("index", index);
        res.put("entry", toHex(readback));
        res.put("error", ok ? JSONObject.NULL : "table verification failed");
        return res;
    }

    public static JSONObject restoreSlot(Transport t, int index, String hex32) throws Exception {
        validateIndex(index);
        if (hex32 == null || hex32.length() != 64) {
            throw new IllegalArgumentException("原始表项必须为 32 字节 hex");
        }
        byte[] raw = fromHex(hex32);
        String problem = entryProblem(raw, index);
        if (problem != null || !isStockAddress(u32LE(raw, 4))) {
            throw new IllegalArgumentException("拒绝恢复: " + (problem != null
                    ? problem : "saved entry does not point into the firmware program image"));
        }
        requireWritable(t);
        long entryBase = SOUND_TABLE_ADDR + (long) index * ENTRY_SIZE;
        writeHalfwords(t, entryBase, raw);
        byte[] readback = readBytes(t, entryBase, ENTRY_SIZE);
        boolean ok = Arrays.equals(readback, raw);
        JSONObject res = new JSONObject();
        res.put("ok", ok);
        res.put("index", index);
        res.put("entry", toHex(readback));
        if (!ok) res.put("error", "恢复表项回读校验未通过");
        return res;
    }

    public static byte[] buildPostboot2Image(boolean includeCinema) {
        byte[] img = Base64.getDecoder().decode(OPTB_B64);
        if (img.length != 2048) {
            throw new IllegalStateException("unexpected postboot2 base image size");
        }
        if (!includeCinema) return img;
        if (u32LE(img, 0x150) != 0L) {
            throw new IllegalStateException("unexpected postboot2 table terminator");
        }
        int off = 0x150;
        for (long[] p : CINEMA_PATCHES) {
            putU32LE(img, off, p[0]);
            putU32LE(img, off + 4, p[2]); // stock
            putU32LE(img, off + 8, p[1]); // unlock
            off += 12;
        }
        putU32LE(img, off, 0L);
        return img;
    }

    public static byte[] makeStockPb2() {
        byte[] out = new byte[2048];
        Arrays.fill(out, (byte) 0xFF);
        long[] hdr = {
                0x44414F4CL, 0x0B3C7000L, 0x0B3C7000L, 0x0B3C7000L,
                0x0B3C7000L, 0x076E701CL, 0x076E701CL, 0xFFFFFFFFL
        };
        for (int i = 0; i < hdr.length; i++) {
            putU32LE(out, i * 4, hdr[i]);
        }
        return out;
    }

    public static String sha256Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        return toHex(md.digest(data));
    }

    public static boolean matchesPb2Image(byte[] buf, byte[] img) {
        if (buf == null || img == null || buf.length != PB2_SIZE || img.length != 2048) return false;
        for (int i = 0; i < 2048; i++) {
            if (i >= 0x7E0 && i < 0x7F0) continue; // runtime telemetry block
            if (buf[i] != img[i]) return false;
        }
        for (int i = 2048; i < PB2_SIZE; i++) {
            if ((buf[i] & 0xFF) != 0xFF) return false;
        }
        return true;
    }

    public static String[] classifyPb2Bytes(byte[] buf) throws Exception {
        String digest = sha256Hex(buf);
        if (STOCK_PB2_SHA256.equals(digest)) {
            return new String[]{"stock", digest};
        }
        byte[] stdImg = buildPostboot2Image(false);
        if (matchesPb2Image(buf, stdImg)) {
            return new String[]{"installed_standard", digest};
        }
        byte[] cinImg = buildPostboot2Image(true);
        if (matchesPb2Image(buf, cinImg)) {
            return new String[]{"installed_cinema", digest};
        }
        boolean hdrMatch = true;
        for (int i = 0; i < 0x28; i++) {
            if (buf[i] != stdImg[i]) {
                hdrMatch = false;
                break;
            }
        }
        if (hdrMatch) {
            for (int i = 2048; i < PB2_SIZE; i++) {
                if ((buf[i] & 0xFF) != 0xFF) {
                    hdrMatch = false;
                    break;
                }
            }
        }
        if (hdrMatch) {
            return new String[]{"upgrade", digest};
        }
        return new String[]{"unknown", digest};
    }

    private static byte[] encodeUiList(int[] qids, int flags) {
        byte[] out = new byte[(qids.length + 1) * 8];
        for (int k = 0; k < qids.length; k++) {
            int off = k * 8;
            out[off] = (byte) (qids[k] & 0xFF);
            out[off + 1] = (byte) ((qids[k] >>> 8) & 0xFF);
            out[off + 2] = (byte) (flags & 0xFF);
            out[off + 3] = (byte) ((flags >>> 8) & 0xFF);
        }
        int end = qids.length * 8;
        out[end] = (byte) 0xFF;
        out[end + 1] = (byte) 0xFF;
        return out;
    }

    private static byte[] encodeWlList(int[] qids) {
        byte[] out = new byte[(qids.length + 1) * 2];
        for (int k = 0; k < qids.length; k++) {
            out[k * 2] = (byte) (qids[k] & 0xFF);
            out[k * 2 + 1] = (byte) ((qids[k] >>> 8) & 0xFF);
        }
        out[qids.length * 2] = (byte) 0xFF;
        out[qids.length * 2 + 1] = (byte) 0xFF;
        return out;
    }

    public static void verifyUnlockSignatures(Transport t) throws Exception {
        for (long[] sig : SIG_CHECKS) {
            long addr = sig[0];
            int got = t.readHalf(addr) & 0xFFFF;
            if (got != (int) sig[1] && (sig[2] == -1L || got != (int) sig[2])) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "固件特征不匹配 (%s = 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9",
                        hexAddr(addr), got));
            }
        }
        for (long[] bound : HOOK_BOUNDARY_CHECKS) {
            long addr = bound[0];
            int expected = (int) bound[1];
            int got = t.readHalf(addr) & 0xFFFF;
            if (got != expected) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "Hook 边界锚点不匹配 (%s = 0x%04X，期望 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9",
                        hexAddr(addr), got, expected));
            }
        }
    }

    public static void verifyCinemaAnchors(Transport t) throws Exception {
        for (long[] patch : CINEMA_PATCHES) {
            long addr = patch[0];
            int got = t.readHalf(addr) & 0xFFFF;
            if (got != (int) patch[1] && got != (int) patch[2]) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "Cinema Mode 锚点不匹配 (%s = 0x%04X)，已拒绝写入",
                        hexAddr(addr), got));
            }
        }
    }

    public static JSONObject inspectUnlock(Transport t) throws Exception {
        JSONObject info = new JSONObject();
        info.put("totalAnchors", SIG_CHECKS.length);
        info.put("totalPatches", UNLOCK_PATCHES.length);
        info.put("totalCinemaPatches", CINEMA_PATCHES.length);
        try {
            verifyUnlockSignatures(t);
            int unlockedWords = 0;
            int stockWords = 0;
            for (long[] patch : UNLOCK_PATCHES) {
                int v = t.readHalf(patch[0]) & 0xFFFF;
                if (v == (int) patch[1]) unlockedWords++;
                if (v == (int) patch[2]) stockWords++;
            }
            int cinemaWords = 0;
            boolean cinemaSupported = true;
            for (long[] patch : CINEMA_PATCHES) {
                int v = t.readHalf(patch[0]) & 0xFFFF;
                if (v == (int) patch[1]) cinemaWords++;
                if (v != (int) patch[1] && v != (int) patch[2]) cinemaSupported = false;
            }
            int hook0 = t.readHalf(FLASH_HOOK_ADDR) & 0xFFFF;
            int hook1 = t.readHalf(FLASH_HOOK_ADDR + 2L) & 0xFFFF;
            boolean flashStaged = (hook0 == FLASH_HOOK_PATCH[0] && hook1 == FLASH_HOOK_PATCH[1]);

            boolean ramUnlocked = (unlockedWords == UNLOCK_PATCHES.length);
            boolean ramPartial = (!ramUnlocked) && (stockWords != UNLOCK_PATCHES.length);
            boolean ramCinema = (cinemaWords == CINEMA_PATCHES.length);

            String pb2State = "unknown";
            String pb2Sha256 = "";
            boolean pb2Supported = false;
            String pb2Error = null;
            try {
                byte[] pb2Buf = readBytes(t, PB2_RAM_BASE, PB2_SIZE);
                String[] pb2 = classifyPb2Bytes(pb2Buf);
                pb2State = pb2[0];
                pb2Sha256 = pb2[1];
                pb2Supported = !"unknown".equals(pb2State);
                if (!pb2Supported) {
                    pb2Error = "检测到非标准 postboot2 内存内容 (" + pb2Sha256.substring(0, 16)
                            + "...)，为安全已禁用 Flash 持久化写入（纯 RAM 模式仍可用）";
                }
            } catch (Exception pb2Err) {
                pb2Error = "读取 postboot2 失败 (" + pb2Err.getMessage()
                        + ")，为安全已禁用 Flash 持久化写入（纯 RAM 模式仍可用）";
            }

            boolean permanentInstalled = "installed_standard".equals(pb2State) || "installed_cinema".equals(pb2State);
            boolean permanentCinema = "installed_cinema".equals(pb2State);
            boolean unlocked = ramUnlocked || permanentInstalled;
            boolean cinemaMode = ramCinema || permanentCinema;
            boolean isStock = (stockWords == UNLOCK_PATCHES.length) && (cinemaWords == 0) && "stock".equals(pb2State);

            info.put("supported", true);
            info.put("firmware", "MC801 2.9");
            info.put("unlocked", unlocked);
            info.put("ramUnlocked", ramUnlocked);
            info.put("partial", ramPartial);
            info.put("fullyUnlocked", ramUnlocked || permanentInstalled);
            info.put("stock", isStock);
            info.put("unlockedWords", unlockedWords);
            info.put("verifiedAnchors", SIG_CHECKS.length);
            info.put("cinemaMode", cinemaMode);
            info.put("ramCinema", ramCinema);
            info.put("cinemaSupported", cinemaSupported);
            info.put("cinemaWords", cinemaWords);
            info.put("pb2State", pb2State);
            info.put("pb2Sha256", pb2Sha256);
            info.put("pb2Supported", pb2Supported);
            info.put("permanentInstalled", permanentInstalled);
            info.put("permanentCinema", permanentCinema);
            info.put("flashStaged", flashStaged);
            if (pb2Error != null) {
                info.put("pb2Error", pb2Error);
            }
        } catch (Exception err) {
            info.put("supported", false);
            info.put("unlocked", false);
            info.put("error", err.getMessage());
        }
        return info;
    }

    private static void writeBytesWithProgress(Transport t, long baseAddr, byte[] data,
                                               int[] doneRef, int total, int step,
                                               ProgressListener listener) throws Exception {
        for (int off = 0; off < data.length; off += 2) {
            int val = (data[off] & 0xFF) | ((data[off + 1] & 0xFF) << 8);
            t.writeHalf(baseAddr + off, val);
            doneRef[0]++;
            if (listener != null && (doneRef[0] % step == 0 || doneRef[0] == total)) {
                listener.onProgress(doneRef[0], total);
            }
        }
    }

    public static JSONObject applyUnlock(Transport t, boolean unlock, ProgressListener listener) throws Exception {
        return applyUnlock(t, unlock, false, listener);
    }

    public static JSONObject applyUnlock(Transport t, boolean unlock, boolean cinema,
                                         ProgressListener listener) throws Exception {
        JSONArray logs = new JSONArray();
        verifyUnlockSignatures(t);
        boolean cinemaCurrentlyActive = false;
        for (long[] patch : CINEMA_PATCHES) {
            if ((t.readHalf(patch[0]) & 0xFFFF) == (int) patch[1]) {
                cinemaCurrentlyActive = true;
                break;
            }
        }
        boolean wantCinema = unlock && cinema;
        boolean touchCinema = wantCinema || cinemaCurrentlyActive;
        if (touchCinema) {
            verifyCinemaAnchors(t);
        }
        logs.put(String.format(Locale.US, "特征校验通过：MC801 固件 2.9（%d/%d 锚点吻合）",
                SIG_CHECKS.length, SIG_CHECKS.length));

        byte[] ntscUiBlob = encodeUiList(NTSC_UI_NEW, 0x0101);
        byte[] palUiBlob = encodeUiList(PAL_UI_NEW, 0x0101);
        byte[] ntscWlBlob = encodeWlList(NTSC_WL_NEW);
        byte[] palWlBlob = encodeWlList(PAL_WL_NEW);
        int live0 = t.readHalf(LIVE_UI_BASE) & 0xFFFF;
        byte[] liveBlob = null;
        String liveLabel = null;
        if (unlock) {
            if (live0 == 0x0092 || live0 == 0x00ED) {
                liveBlob = encodeUiList(NTSC_UI_NEW, 0x0104);
                liveLabel = "NTSC MOV";
            } else if (live0 == 0x0093 || live0 == 0x00F3) {
                liveBlob = encodeUiList(PAL_UI_NEW, 0x0104);
                liveLabel = "PAL MOV";
            }
        } else {
            if (live0 == 0x00ED) {
                liveBlob = encodeUiList(NTSC_UI_STK, 0x0104);
                liveLabel = "NTSC MOV";
            } else if (live0 == 0x00F3) {
                liveBlob = encodeUiList(PAL_UI_STK, 0x0104);
                liveLabel = "PAL MOV";
            }
        }

        int total = UNLOCK_PATCHES.length + (touchCinema ? CINEMA_PATCHES.length : 0);
        if (unlock) {
            total += (ntscUiBlob.length + palUiBlob.length + ntscWlBlob.length + palWlBlob.length) / 2;
        }
        if (liveBlob != null) {
            total += liveBlob.length / 2;
        }
        int[] done = {0};

        if (unlock) {
            long[] bases = {NEW_NTSC_UI, NEW_PAL_UI, NEW_NTSC_WL, NEW_PAL_WL};
            byte[][] blobs = {ntscUiBlob, palUiBlob, ntscWlBlob, palWlBlob};
            String[] names = {"NTSC UI", "PAL UI", "NTSC WL", "PAL WL"};
            for (int idx = 0; idx < bases.length; idx++) {
                writeBytesWithProgress(t, bases[idx], blobs[idx], done, total, 32, listener);
                if (!Arrays.equals(readBytes(t, bases[idx], blobs[idx].length), blobs[idx])) {
                    throw new Exception("扩展表 " + names[idx] + " 回读校验不一致 (" + hexAddr(bases[idx]) + ")");
                }
            }
            logs.put("已写入并校验扩展表（6K/5.9K 置顶，保留全部原厂模式）");
        }

        for (long[] patch : UNLOCK_PATCHES) {
            long addr = patch[0];
            int target = (int) (unlock ? patch[1] : patch[2]);
            t.writeHalf(addr, target);
            int readback = t.readHalf(addr) & 0xFFFF;
            if (readback != target) {
                throw new Exception(String.format(Locale.US,
                        "回读校验不一致 %s：实际 0x%04X，期望 0x%04X",
                        hexAddr(addr), readback, target));
            }
            done[0]++;
            if (listener != null) listener.onProgress(done[0], total);
        }

        if (touchCinema) {
            for (long[] patch : CINEMA_PATCHES) {
                long addr = patch[0];
                int target = (int) (wantCinema ? patch[1] : patch[2]);
                t.writeHalf(addr, target);
                int readback = t.readHalf(addr) & 0xFFFF;
                if (readback != target) {
                    throw new Exception(String.format(Locale.US,
                            "Cinema Mode 回读校验不一致 %s：实际 0x%04X，期望 0x%04X",
                            hexAddr(addr), readback, target));
                }
                done[0]++;
                if (listener != null) listener.onProgress(done[0], total);
            }
        }

        if (liveBlob != null) {
            writeBytesWithProgress(t, LIVE_UI_BASE, liveBlob, done, total, 32, listener);
            logs.put("已实时刷新机内菜单列表（" + liveLabel + "）");
        }

        int verifiedWords = UNLOCK_PATCHES.length + (wantCinema ? CINEMA_PATCHES.length : 0);
        logs.put(unlock
                ? ("纯 RAM 解锁完成：6K 片门全开 + 5.9K + 实时 HDMI + 不限时录制" + (wantCinema ? " + Cinema Mode" : ""))
                : "恢复并校验完成：已还原全部 RAM 补丁为原厂默认状态");

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("unlocked", unlock);
        out.put("cinemaMode", wantCinema);
        out.put("verifiedWords", verifiedWords);
        out.put("logs", logs);
        return out;
    }

    private static final class HookRegionState {
        final String kind;
        final int[] words;
        HookRegionState(String kind, int[] words) {
            this.kind = kind;
            this.words = words;
        }
    }

    private static HookRegionState inspectHookRegion(Transport t) throws Exception {
        int[] cur = new int[4];
        for (int k = 0; k < 4; k++) {
            cur[k] = t.readHalf(FLASH_HOOK_REGION_ADDR + k * 2L) & 0xFFFF;
        }
        if (Arrays.equals(cur, FLASH_HOOK_REGION_STOCK)) {
            return new HookRegionState("stock", cur);
        }
        if (Arrays.equals(cur, FLASH_HOOK_REGION_TRAMP)) {
            return new HookRegionState("trampoline", cur);
        }
        if (cur[0] == FLASH_HOOK_REGION_STOCK[0]
                && cur[1] == FLASH_HOOK_PATCH[0] && cur[2] == FLASH_HOOK_PATCH[1]
                && cur[3] == FLASH_HOOK_REGION_STOCK[3]) {
            return new HookRegionState("staged", cur);
        }
        if (cur[0] == FLASH_HOOK_REGION_STOCK[0]
                && cur[1] == FLASH_HOOK_PATCH[0] && cur[2] == FLASH_HOOK_STOCK[1]
                && cur[3] == FLASH_HOOK_REGION_STOCK[3]) {
            return new HookRegionState("partial_hook", cur);
        }
        for (int k = 1; k < 4; k++) {
            boolean match = true;
            for (int i = 0; i < k; i++) {
                if (cur[i] != FLASH_HOOK_REGION_STOCK[i]) { match = false; break; }
            }
            for (int i = k; i < 4 && match; i++) {
                if (cur[i] != FLASH_HOOK_REGION_TRAMP[i]) { match = false; break; }
            }
            if (match) return new HookRegionState("partial_tramp_restore", cur);
        }
        return new HookRegionState("unknown", cur);
    }

    private static void writeHookRegion(Transport t, int[] target4) throws Exception {
        for (int k = 0; k < 4; k++) {
            t.writeHalf(FLASH_HOOK_REGION_ADDR + k * 2L, target4[k]);
        }
        int[] got = new int[4];
        for (int k = 0; k < 4; k++) {
            got[k] = t.readHalf(FLASH_HOOK_REGION_ADDR + k * 2L) & 0xFFFF;
        }
        if (!Arrays.equals(got, target4)) {
            throw new Exception(String.format(Locale.US,
                    "0x866930E8 指令回读校验失败 (实际 0x%04X 0x%04X 0x%04X 0x%04X)",
                    got[0], got[1], got[2], got[3]));
        }
    }

    public static void disarmFlashHookOnly(Transport t) throws Exception {
        t.writeHalf(FLASH_HOOK_ADDR, FLASH_HOOK_STOCK[0]);
        t.writeHalf(FLASH_HOOK_ADDR + 2L, FLASH_HOOK_STOCK[1]);
        int h0 = t.readHalf(FLASH_HOOK_ADDR) & 0xFFFF;
        int h1 = t.readHalf(FLASH_HOOK_ADDR + 2L) & 0xFFFF;
        if (h0 != FLASH_HOOK_STOCK[0] || h1 != FLASH_HOOK_STOCK[1]) {
            throw new Exception(String.format(Locale.US,
                    "卸载临时 Hook 回读校验失败 (0x%04X 0x%04X)", h0, h1));
        }
    }

    public static void clearFlashScratch(Transport t) throws Exception {
        for (int k = 0; k < FLASH_STUB.length; k++) {
            t.writeHalf(FLASH_LOADER_ADDR + k * 2L, 0xFFFF);
        }
        for (int k = 0; k < 10; k++) {
            t.writeHalf(FLASH_STATUS_ADDR + k * 2L, 0xFFFF);
        }
    }

    public static void disarmFlashHookAndScratch(Transport t) throws Exception {
        disarmFlashHookOnly(t);
        clearFlashScratch(t);
    }

    public static JSONObject stageFlashUnlock(Transport t, String action, boolean cinema,
                                              ProgressListener listener) throws Exception {
        if (!"install".equals(action) && !"uninstall".equals(action)) {
            throw new IllegalArgumentException("action must be install or uninstall");
        }
        boolean wantCinema = "install".equals(action) && cinema;
        verifyUnlockSignatures(t);
        byte[] pb2Buf = readBytes(t, PB2_RAM_BASE, PB2_SIZE);
        String[] pb2 = classifyPb2Bytes(pb2Buf);
        if ("unknown".equals(pb2[0])) {
            throw new UnsupportedFirmwareException(
                    "检测到非标准 postboot2 内存内容 (" + pb2[1].substring(0, 16) + "...)，已拒绝写入 Flash");
        }
        if (wantCinema) {
            verifyCinemaAnchors(t);
        }

        // Read-only pre-check of 0x866930E8 BEFORE writing any staging buffer or touching hooks.
        HookRegionState hookState = inspectHookRegion(t);
        if ("unknown".equals(hookState.kind)) {
            throw new Exception(String.format(Locale.US,
                    "0x866930E8 指令状态异常 (0x%04X 0x%04X 0x%04X 0x%04X)，已拒绝写入 Flash",
                    hookState.words[0], hookState.words[1], hookState.words[2], hookState.words[3]));
        }
        if ("staged".equals(hookState.kind)) {
            byte[] prevStatus = readBytes(t, FLASH_STATUS_ADDR, 20);
            if (u32LE(prevStatus, 0) == 1L) {
                throw new Exception("检测到尚未校验的已触发 Flash 提交，请先执行校验后再重新暂存");
            }
        }

        byte[] img = "install".equals(action) ? buildPostboot2Image(wantCinema) : makeStockPb2();
        byte[] stubBytes = new byte[FLASH_STUB.length * 2];
        for (int k = 0; k < FLASH_STUB.length; k++) {
            stubBytes[k * 2] = (byte) (FLASH_STUB[k] & 0xFF);
            stubBytes[k * 2 + 1] = (byte) ((FLASH_STUB[k] >>> 8) & 0xFF);
        }

        int total = img.length / 2 + 10 + FLASH_STUB.length + 2;
        int[] done = {0};
        // Stage image, zero status, and stage stub BEFORE modifying 0x866930E8 so any failure leaves
        // an existing permanent trampoline completely untouched.
        writeBytesWithProgress(t, FLASH_SRC_RAM, img, done, total, 32, listener);
        if (!Arrays.equals(readBytes(t, FLASH_SRC_RAM, img.length), img)) {
            throw new Exception("暂存区 0x870F0000 2048 字节回读校验不一致，已中止");
        }
        for (int k = 0; k < 10; k++) {
            t.writeHalf(FLASH_STATUS_ADDR + k * 2L, 0);
            done[0]++;
        }
        if (listener != null) listener.onProgress(done[0], total);

        writeBytesWithProgress(t, FLASH_LOADER_ADDR, stubBytes, done, total, 16, listener);
        if (!Arrays.equals(readBytes(t, FLASH_LOADER_ADDR, stubBytes.length), stubBytes)) {
            throw new Exception("Flash 加载器 0x870DD000 回读校验不一致，已中止");
        }

        boolean trampRestored = "trampoline".equals(hookState.kind) || "partial_tramp_restore".equals(hookState.kind);
        int[] rollbackTarget = ("stock".equals(hookState.kind) || "trampoline".equals(hookState.kind))
                ? hookState.words
                : FLASH_HOOK_REGION_STOCK;
        try {
            if (!Arrays.equals(hookState.words, FLASH_HOOK_REGION_STOCK)) {
                writeHookRegion(t, FLASH_HOOK_REGION_STOCK);
            }
            t.writeHalf(FLASH_HOOK_ADDR, FLASH_HOOK_PATCH[0]);
            done[0]++;
            t.writeHalf(FLASH_HOOK_ADDR + 2L, FLASH_HOOK_PATCH[1]);
            done[0]++;
            int h0 = t.readHalf(FLASH_HOOK_ADDR) & 0xFFFF;
            int h1 = t.readHalf(FLASH_HOOK_ADDR + 2L) & 0xFFFF;
            if (h0 != FLASH_HOOK_PATCH[0] || h1 != FLASH_HOOK_PATCH[1]) {
                throw new Exception(String.format(Locale.US,
                        "临时 Hook 回读校验不一致 (0x%04X 0x%04X)", h0, h1));
            }
        } catch (Exception err) {
            try {
                writeHookRegion(t, rollbackTarget);
            } catch (Exception ignored) {
                // Best-effort rollback if transport is still reachable.
            }
            throw err;
        }
        if (listener != null) listener.onProgress(total, total);

        JSONArray logs = new JSONArray();
        logs.put("postboot2 状态校验通过：" + pb2[0] + " (SHA-256: " + pb2[1].substring(0, 16) + "...)");
        if (trampRestored) logs.put("检测到已有持久跳板，已安全还原临时 Hook 区域");
        logs.put("2048 字节镜像与 Flash 写入存根已就绪，请在相机打开 MENU → 视频 → 录制质量 触发提交");

        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("staged", true);
        out.put("action", action);
        out.put("cinemaMode", wantCinema);
        out.put("pb2StateBefore", pb2[0]);
        out.put("logs", logs);
        return out;
    }

    public static JSONObject verifyFlashUnlock(Transport t, String action, boolean cinema,
                                               ProgressListener listener) throws Exception {
        if (!"install".equals(action) && !"uninstall".equals(action)) {
            throw new IllegalArgumentException("action must be install or uninstall");
        }
        boolean wantCinema = "install".equals(action) && cinema;
        verifyUnlockSignatures(t);

        byte[] statusRaw = readBytes(t, FLASH_STATUS_ADDR, 20);
        long ran = u32LE(statusRaw, 0);
        long wrc = u32LE(statusRaw, 4);
        long rrc = u32LE(statusRaw, 8);
        long hdr0 = u32LE(statusRaw, 12);
        long dst = u32LE(statusRaw, 16);
        if (ran != 1L) {
            JSONObject notYet = new JSONObject();
            notYet.put("ok", false);
            notYet.put("notTriggered", true);
            notYet.put("ran", ran);
            notYet.put("wrc", wrc);
            notYet.put("rrc", rrc);
            notYet.put("error", "尚未检测到相机菜单触发：请保持 USB 连接，在相机上打开 MENU → 视频 → 录制质量，看到列表后再点击「完成校验」。");
            return notYet;
        }

        // First disarm only the temporary hook (if still armed) so opening the menu again cannot
        // re-trigger Flash write, while preserving FLASH_STATUS_ADDR & FLASH_RB_RAM for retry.
        HookRegionState hookState = inspectHookRegion(t);
        if ("staged".equals(hookState.kind) || "partial_hook".equals(hookState.kind)) {
            disarmFlashHookOnly(t);
        }

        byte[] expected = "install".equals(action) ? buildPostboot2Image(wantCinema) : makeStockPb2();
        if (listener != null) listener.onProgress(1, 3);
        // If readBytes fails here (transient USB glitch), FLASH_STATUS_ADDR & FLASH_RB_RAM remain
        // intact so retrying verifyFlashUnlock can still verify the original commit.
        byte[] rb = readBytes(t, FLASH_RB_RAM, 2048);
        if (listener != null) listener.onProgress(2, 3);
        int mism = 0;
        for (int i = 0; i < 2048; i++) {
            if (rb[i] != expected[i]) mism++;
        }

        // Definitive verification outcome obtained: now clear loader stub and commit status scratch.
        Exception cleanupErr = null;
        try {
            clearFlashScratch(t);
        } catch (Exception ce) {
            cleanupErr = ce;
        }
        if (listener != null) listener.onProgress(3, 3);

        if (cleanupErr != null) {
            throw new Exception("写入后清理暂存区失败：" + cleanupErr.getMessage());
        }
        if (wrc != 0L || rrc != 0L) {
            throw new Exception(String.format(Locale.US,
                    "Flash 写入返回错误 (wrc=0x%08X rrc=0x%08X)，临时 Hook 已还原", wrc, rrc));
        }
        if (mism != 0) {
            throw new Exception("Flash 回读校验不一致（" + mism + "/2048 字节不匹配），临时 Hook 已还原");
        }

        JSONArray logs = new JSONArray();
        logs.put("VERIFIED 2048/2048 字节 Flash 回读完全一致 (" + action + (wantCinema ? "+cinema" : "") + ")，临时 Hook 已安全卸载");
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("verified", true);
        out.put("action", action);
        out.put("cinemaMode", wantCinema);
        out.put("verifiedBytes", 2048);
        out.put("ran", ran);
        out.put("wrc", wrc);
        out.put("rrc", rrc);
        out.put("hdr0", hexAddr(hdr0));
        out.put("dst", hexAddr(dst));
        out.put("logs", logs);
        return out;
    }

    public static JSONObject cancelFlashUnlock(Transport t) throws Exception {
        verifyUnlockSignatures(t);
        HookRegionState hookState = inspectHookRegion(t);
        if ("unknown".equals(hookState.kind)) {
            throw new UnsupportedFirmwareException(String.format(Locale.US,
                    "0x866930E8 指令状态异常 (0x%04X 0x%04X 0x%04X 0x%04X)，已拒绝执行取消清理",
                    hookState.words[0], hookState.words[1], hookState.words[2], hookState.words[3]));
        }

        byte[] statusRaw = readBytes(t, FLASH_STATUS_ADDR, 20);
        long ran = u32LE(statusRaw, 0);
        if (ran == 1L) {
            if ("staged".equals(hookState.kind) || "partial_hook".equals(hookState.kind)) {
                disarmFlashHookOnly(t);
            }
            JSONObject already = new JSONObject();
            already.put("ok", false);
            already.put("alreadyTriggered", true);
            already.put("error", "相机已通过菜单触发 Flash 写入，无法取消。临时 Hook 已卸载并保留了校验记录，请点击「完成校验」确认结果；如需恢复原厂请在校验后执行「卸载持久解锁」。");
            return already;
        }

        if ("stock".equals(hookState.kind) || "trampoline".equals(hookState.kind)) {
            JSONArray logs = new JSONArray();
            logs.put("当前无待取消的 Flash 暂存任务，未修改相机内存");
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("cancelled", false);
            out.put("alreadyClean", true);
            out.put("logs", logs);
            return out;
        }

        if ("partial_tramp_restore".equals(hookState.kind)) {
            writeHookRegion(t, FLASH_HOOK_REGION_STOCK);
            clearFlashScratch(t);
        } else {
            disarmFlashHookAndScratch(t);
        }
        JSONArray logs = new JSONArray();
        logs.put("已取消 Flash 提交并卸载临时 Hook 与暂存存根（未写入内部存储）");
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("cancelled", true);
        out.put("logs", logs);
        return out;
    }

    // -------------------------------------------------------------------------
    // Firmware Update RAM Unlock (MC801 FW 2.9, pure data-only when unlocking)
    // -------------------------------------------------------------------------

    private static byte[] readCached(Transport t, Map<Long, byte[]> cache, long addr, int length) throws Exception {
        long aligned = addr & ~0x3FFL;
        int skip = (int) (addr - aligned);
        int totalNeeded = skip + length;
        int blocks = (totalNeeded + BLOCK_DATA_LEN - 1) / BLOCK_DATA_LEN;
        byte[] all = new byte[blocks * BLOCK_DATA_LEN];
        for (int b = 0; b < blocks; b++) {
            long base = aligned + (long) b * BLOCK_DATA_LEN;
            byte[] page = cache.get(base);
            if (page == null) {
                page = t.readBlock(base);
                if (page == null || page.length != BLOCK_DATA_LEN) {
                    throw new Exception("读取内存块失败: " + hexAddr(base));
                }
                cache.put(base, page);
            }
            System.arraycopy(page, 0, all, b * BLOCK_DATA_LEN, BLOCK_DATA_LEN);
        }
        return Arrays.copyOfRange(all, skip, skip + length);
    }

    private static int readU8Cached(Transport t, Map<Long, byte[]> cache, long addr) throws Exception {
        return readCached(t, cache, addr, 1)[0] & 0xFF;
    }

    private static int readU16Cached(Transport t, Map<Long, byte[]> cache, long addr) throws Exception {
        byte[] b = readCached(t, cache, addr, 2);
        return (b[0] & 0xFF) | ((b[1] & 0xFF) << 8);
    }

    private static long readU32Cached(Transport t, Map<Long, byte[]> cache, long addr) throws Exception {
        return u32LE(readCached(t, cache, addr, 4), 0);
    }

    public static void writeByte(Transport t, long addr, int value) throws Exception {
        long aligned = addr & ~1L;
        byte[] curBytes = readBytes(t, aligned, 2);
        int cur = (curBytes[0] & 0xFF) | ((curBytes[1] & 0xFF) << 8);
        int newVal = ((addr & 1L) != 0)
                ? ((cur & 0x00FF) | ((value & 0xFF) << 8))
                : ((cur & 0xFF00) | (value & 0xFF));
        if (newVal == cur) return;
        t.writeHalf(aligned, newVal);
        byte[] rb = readBytes(t, aligned, 2);
        int got = (rb[0] & 0xFF) | ((rb[1] & 0xFF) << 8);
        if (got != newVal) {
            throw new Exception(String.format(Locale.US,
                    "回读校验不一致 %s：实际 0x%04X，期望 0x%04X", hexAddr(aligned), got, newVal));
        }
    }

    public static JSONObject inspectUpdateBypass(Transport t) throws Exception {
        return inspectUpdateBypass(t, null);
    }

    public static JSONObject inspectUpdateBypass(Transport t, Integer bodyVersion) throws Exception {
        JSONObject info = new JSONObject();
        info.put("supported", false);
        info.put("readyToFlash", false);
        info.put("verifyBypassed", false);
        info.put("menuUnlocked", false);
        info.put("canRestore", false);
        info.put("blockingGates", new JSONArray());
        info.put("safetyBlockingGates", new JSONArray());
        info.put("blockingGateDetails", new JSONArray());
        try {
            Map<Long, byte[]> cache = new HashMap<>();
            int ver = bodyVersion != null ? (bodyVersion & 0xFFFF) : readU16Cached(t, cache, VERSION_ADDR);
            if (ver != VERIFIED_BODY_VERSION) {
                throw new UnsupportedFirmwareException("仅支持初代 DC-S5 (MC801) 固件 2.9");
            }
            for (long[] anchor : UPD_CODE_ANCHORS) {
                int got = readU16Cached(t, cache, anchor[0]);
                if (got != (int) anchor[1]) {
                    throw new UnsupportedFirmwareException(String.format(Locale.US,
                            "固件指令锚点不匹配 (%s = 0x%04X，期望 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9",
                            hexAddr(anchor[0]), got, (int) anchor[1]));
                }
            }
            for (long[] anchor : UPD_MENU_ANCHORS) {
                int got = readU16Cached(t, cache, anchor[0]);
                if (got != (int) anchor[1]) {
                    throw new UnsupportedFirmwareException(String.format(Locale.US,
                            "固件指令锚点不匹配 (%s = 0x%04X，期望 0x%04X)，仅支持初代 DC-S5 (MC801) 固件 2.9",
                            hexAddr(anchor[0]), got, (int) anchor[1]));
                }
            }

            int codeRaw = readU16Cached(t, cache, UPD_CODE_ADDR);
            int switchRaw = readU16Cached(t, cache, UPD_SWITCH_ADDR);
            int menuCodeRaw = readU16Cached(t, cache, UPD_MENU_CODE_ADDR);
            int btnItemId = readU16Cached(t, cache, UPD_MENU_ITEM_ADDR);

            if (codeRaw != UPD_CODE_STOCK && codeRaw != UPD_CODE_ECDSA_ONLY && codeRaw != UPD_CODE_ALL) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "验签地址 %s 当前为 0x%04X，不符合 MC801 固件 2.9 特征", hexAddr(UPD_CODE_ADDR), codeRaw));
            }
            if (switchRaw != UPD_SWITCH_OFF && switchRaw != UPD_SWITCH_ON) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "跳签开关 %s 当前为 0x%04X，不是预期的 0x0000/0x0001", hexAddr(UPD_SWITCH_ADDR), switchRaw));
            }
            if (menuCodeRaw != UPD_MENU_CODE_STOCK && menuCodeRaw != UPD_MENU_CODE_UNLOCKED) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "菜单按钮指令 %s 当前为 0x%04X，不符合 MC801 固件 2.9 特征", hexAddr(UPD_MENU_CODE_ADDR), menuCodeRaw));
            }
            if (btnItemId != 0) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "菜单项表 %s 当前为 0x%04X，不是预期的 item 0", hexAddr(UPD_MENU_ITEM_ADDR), btnItemId));
            }

            int btnState = readU8Cached(t, cache, UPD_MENU_STATE_ADDR);
            int g1 = readU8Cached(t, cache, UPD_GATE1_BLOCK_ADDR);
            int g2 = readU8Cached(t, cache, UPD_GATE2_USB_2C_ADDR);
            int g3 = readU8Cached(t, cache, UPD_GATE3_USB_2B_ADDR);
            long g4 = readU32Cached(t, cache, UPD_GATE4_NET_EE0_ADDR);
            long g5 = readU32Cached(t, cache, UPD_GATE5_NET_EDC_ADDR);
            int g7 = readU8Cached(t, cache, UPD_GATE7_LOCK_ADDR);

            JSONArray blocking = new JSONArray();
            JSONArray safetyBlocking = new JSONArray();
            JSONArray details = new JSONArray();

            if (g1 != 0) addGate(blocking, safetyBlocking, details, "gate1", "usb", UPD_GATE1_BLOCK_ADDR, String.valueOf(g1), "USB/服务模式禁止更新标志 (0x88AA0DE4=" + g1 + ")");
            if (g2 != 0) addGate(blocking, safetyBlocking, details, "gate2", "usb", UPD_GATE2_USB_2C_ADDR, String.valueOf(g2), "USB/外设模式 4 (0x88CC0DCC=" + g2 + ")");
            if (g3 != 0) addGate(blocking, safetyBlocking, details, "gate3", "usb", UPD_GATE3_USB_2B_ADDR, String.valueOf(g3), "USB/外设模式 3 (0x88CC0DCB=" + g3 + ")");
            if (g4 != 0) addGate(blocking, safetyBlocking, details, "gate4", "safety", UPD_GATE4_NET_EE0_ADDR, String.format(Locale.US, "0x%X", g4), String.format(Locale.US, "无线/网络标志 (0x88CC1C80=0x%X)", g4));
            if (g5 != 0) addGate(blocking, safetyBlocking, details, "gate5", "safety", UPD_GATE5_NET_EDC_ADDR, String.format(Locale.US, "0x%X", g5), String.format(Locale.US, "无线/通信标志 (0x88CC1C7C=0x%X)", g5));
            if (g7 != 0) addGate(blocking, safetyBlocking, details, "gate7", "usb", UPD_GATE7_LOCK_ADDR, String.valueOf(g7), "全局锁定标志 (0x88CC1DA0=" + g7 + ")");

            String codeState = codeRaw == UPD_CODE_STOCK ? "stock"
                    : (codeRaw == UPD_CODE_ECDSA_ONLY ? "ecdsa-skip" : "all-skip");
            boolean switchOn = switchRaw == UPD_SWITCH_ON;
            boolean verifyBypassed = switchOn || "ecdsa-skip".equals(codeState) || "all-skip".equals(codeState);
            boolean menuCodeUnlocked = menuCodeRaw == UPD_MENU_CODE_UNLOCKED;
            boolean menuUnlocked = safetyBlocking.length() == 0
                    && (menuCodeUnlocked || (btnState == UPD_MENU_ENABLED && blocking.length() == 0));

            info.put("supported", true);
            info.put("firmware", "MC801 2.9");
            info.put("switchOn", switchOn);
            info.put("codeState", codeState);
            info.put("verifyBypassed", verifyBypassed);
            info.put("menuCodeUnlocked", menuCodeUnlocked);
            info.put("btnState", btnState);
            info.put("menuUnlocked", menuUnlocked);
            info.put("blockingGates", blocking);
            info.put("safetyBlockingGates", safetyBlocking);
            info.put("blockingGateDetails", details);
            info.put("readyToFlash", verifyBypassed && menuUnlocked && safetyBlocking.length() == 0);
            info.put("canRestore", switchOn || menuCodeUnlocked || btnState == UPD_MENU_ENABLED);
            info.put("codeRaw", hexWord(codeRaw));
            info.put("switchRaw", hexWord(switchRaw));
            info.put("menuCodeRaw", hexWord(menuCodeRaw));
        } catch (Exception err) {
            info.put("error", err.getMessage());
        }
        return info;
    }

    private static void addGate(JSONArray blocking, JSONArray safetyBlocking, JSONArray details,
                                String id, String kind, long addr, String valStr, String text) throws Exception {
        blocking.put(text);
        if ("safety".equals(kind)) {
            safetyBlocking.put(text);
        }
        JSONObject item = new JSONObject();
        item.put("id", id);
        item.put("kind", kind);
        item.put("addr", hexAddr(addr));
        item.put("value", valStr);
        details.put(item);
    }

    public static JSONObject applyUpdateBypass(Transport t, boolean enable, ProgressListener listener) throws Exception {
        JSONObject status = inspectUpdateBypass(t);
        if (!status.optBoolean("supported", false)) {
            throw new UnsupportedFirmwareException(status.optString("error", "当前固件不支持固件更新解锁"));
        }

        if (enable) {
            JSONArray safetyGates = status.optJSONArray("safetyBlockingGates");
            if (safetyGates != null && safetyGates.length() > 0) {
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < safetyGates.length(); i++) {
                    if (i > 0) sb.append("；");
                    sb.append(safetyGates.getString(i));
                }
                throw new Exception("检测到无线/网络限制未解除，已拒绝解锁（请先关闭相机 Wi-Fi/蓝牙后重试）：" + sb);
            }
            int total = 6;
            if (!status.optBoolean("switchOn", false)) {
                t.writeHalf(UPD_SWITCH_ADDR, UPD_SWITCH_ON);
                byte[] rb = readBytes(t, UPD_SWITCH_ADDR, 2);
                int got = (rb[0] & 0xFF) | ((rb[1] & 0xFF) << 8);
                if (got != UPD_SWITCH_ON) {
                    throw new Exception("回读校验不一致 " + hexAddr(UPD_SWITCH_ADDR) + "：期望 0x0001");
                }
            }
            if (listener != null) listener.onProgress(1, total);

            long[] usbGates = {UPD_GATE1_BLOCK_ADDR, UPD_GATE2_USB_2C_ADDR, UPD_GATE3_USB_2B_ADDR, UPD_GATE7_LOCK_ADDR};
            for (int i = 0; i < usbGates.length; i++) {
                writeByte(t, usbGates[i], 0);
                if (listener != null) listener.onProgress(i + 2, total);
            }

            writeByte(t, UPD_MENU_STATE_ADDR, UPD_MENU_ENABLED);
            if (listener != null) listener.onProgress(6, total);
        } else {
            int total = 3;
            if (status.optBoolean("switchOn", false)) {
                t.writeHalf(UPD_SWITCH_ADDR, UPD_SWITCH_OFF);
                byte[] rb = readBytes(t, UPD_SWITCH_ADDR, 2);
                int got = (rb[0] & 0xFF) | ((rb[1] & 0xFF) << 8);
                if (got != UPD_SWITCH_OFF) {
                    throw new Exception("回读校验不一致 " + hexAddr(UPD_SWITCH_ADDR) + "：期望 0x0000");
                }
            }
            if (listener != null) listener.onProgress(1, total);

            if (status.optBoolean("menuCodeUnlocked", false)) {
                t.writeHalf(UPD_MENU_CODE_ADDR, UPD_MENU_CODE_STOCK);
                byte[] rb = readBytes(t, UPD_MENU_CODE_ADDR, 2);
                int got = (rb[0] & 0xFF) | ((rb[1] & 0xFF) << 8);
                if (got != UPD_MENU_CODE_STOCK) {
                    throw new Exception(String.format(Locale.US,
                            "回读校验不一致 %s：期望 0x%04X", hexAddr(UPD_MENU_CODE_ADDR), UPD_MENU_CODE_STOCK));
                }
            }
            if (listener != null) listener.onProgress(2, total);

            writeByte(t, UPD_MENU_STATE_ADDR, UPD_MENU_GRAY);
            if (listener != null) listener.onProgress(3, total);
        }

        JSONObject after = inspectUpdateBypass(t);
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("updateBypass", after);
        return out;
    }

    // -------------------------------------------------------------------------
    // Read-Only Calibration / EEPROM Backup & General Physical RAM Dump
    // -------------------------------------------------------------------------

    public static void validateDumpRange(long start, long length) {
        if ((start % BLOCK_DATA_LEN) != 0 || length <= 0 || (length % BLOCK_DATA_LEN) != 0
                || start < DRAM_START || start + length > DRAM_END || length > MAX_DUMP_BYTES) {
            throw new IllegalArgumentException(String.format(Locale.US,
                    "地址范围无效：必须按 1 KiB 对齐，位于 %s–%s 内且单次不超过 %d MiB。",
                    hexAddr(DRAM_START), hexAddr(DRAM_END), MAX_DUMP_BYTES / (1024L * 1024L)));
        }
    }

    public static JSONObject readIdentifyOptional(Transport t) {
        try {
            byte[] raw = new byte[(IDENTIFY_LAST - IDENTIFY_FIRST + 1) * 2];
            int pos = 0;
            for (int idx = IDENTIFY_FIRST; idx <= IDENTIFY_LAST; idx++) {
                Integer word = t.readIdentifyWord(idx);
                if (word == null) return null;
                raw[pos++] = (byte) (word & 0xFF);
                raw[pos++] = (byte) ((word >>> 8) & 0xFF);
            }
            StringBuilder ascii = new StringBuilder(raw.length);
            for (byte b : raw) {
                int v = b & 0xFF;
                ascii.append((v >= 32 && v < 127) ? (char) v : '.');
            }
            JSONObject obj = new JSONObject();
            obj.put("hex", toHex(raw));
            obj.put("ascii", ascii.toString());
            return obj;
        } catch (Exception ignored) {
            return null;
        }
    }

    public static JSONObject dumpMemoryToStream(Transport t, long start, long length, OutputStream out,
                                                boolean includeIdentify, boolean requireV29,
                                                ProgressListener listener) throws Exception {
        validateDumpRange(start, length);
        if (out == null) throw new IllegalArgumentException("输出流无效");
        long t0 = System.currentTimeMillis();
        int ver = readBodyVersion(t);
        if (requireV29) {
            if (ver != VERIFIED_BODY_VERSION) {
                throw new UnsupportedFirmwareException(String.format(Locale.US,
                        "一键校准备份仅支持已验证的初代 DC-S5 (MC801) 固件 2.9 (0x0290)，当前为 0x%04X；请改用通用 RAM Dump", ver));
            }
            String problem = tableProblem(readBytes(t, SOUND_TABLE_ADDR, SLOT_COUNT * ENTRY_SIZE));
            if (problem != null) {
                throw new UnsupportedFirmwareException("一键校准备份机型校验未通过（" + problem + "）；请改用通用 RAM Dump");
            }
        }
        JSONObject identify = includeIdentify ? readIdentifyOptional(t) : null;
        int totalBlocks = (int) (length / BLOCK_DATA_LEN);
        MessageDigest sha = MessageDigest.getInstance("SHA-256");
        for (int i = 0; i < totalBlocks; i++) {
            byte[] block = t.readBlock(start + (long) i * BLOCK_DATA_LEN);
            if (block == null || block.length != BLOCK_DATA_LEN) {
                throw new Exception("读取内存块失败: " + hexAddr(start + (long) i * BLOCK_DATA_LEN));
            }
            out.write(block);
            sha.update(block);
            if (listener != null && ((i + 1) % 16 == 0 || i + 1 == totalBlocks)) {
                listener.onProgress(i + 1, totalBlocks);
            }
        }
        out.flush();

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("start", hexAddr(start));
        res.put("end", hexAddr(start + length));
        res.put("length", length);
        res.put("sha256", toHex(sha.digest()));
        res.put("body_version", hexWord(ver));
        res.put("elapsedMs", System.currentTimeMillis() - t0);
        if (identify != null) res.put("identify", identify);
        return res;
    }

    public static JSONObject dumpCalibrationZip(Transport t, OutputStream zipOut,
                                                ProgressListener listener) throws Exception {
        if (zipOut == null) throw new IllegalArgumentException("输出流无效");
        long t0 = System.currentTimeMillis();
        int ver = readBodyVersion(t);
        if (ver != VERIFIED_BODY_VERSION) {
            throw new UnsupportedFirmwareException(String.format(Locale.US,
                    "一键校准备份仅支持已验证的初代 DC-S5 (MC801) 固件 2.9 (0x0290)，当前为 0x%04X；请改用通用 RAM Dump", ver));
        }
        String problem = tableProblem(readBytes(t, SOUND_TABLE_ADDR, SLOT_COUNT * ENTRY_SIZE));
        if (problem != null) {
            throw new UnsupportedFirmwareException("一键校准备份机型校验未通过（" + problem + "）；请改用通用 RAM Dump");
        }

        JSONObject identify = readIdentifyOptional(t);
        int totalBlocks = CALIBRATION_LENGTH / BLOCK_DATA_LEN;
        byte[] raw = new byte[CALIBRATION_LENGTH];
        MessageDigest combinedSha = MessageDigest.getInstance("SHA-256");
        for (int i = 0; i < totalBlocks; i++) {
            byte[] block = t.readBlock(CALIBRATION_START + (long) i * BLOCK_DATA_LEN);
            if (block == null || block.length != BLOCK_DATA_LEN) {
                throw new Exception("读取校准内存块失败: " + hexAddr(CALIBRATION_START + (long) i * BLOCK_DATA_LEN));
            }
            System.arraycopy(block, 0, raw, i * BLOCK_DATA_LEN, BLOCK_DATA_LEN);
            combinedSha.update(block);
            if (listener != null && ((i + 1) % 16 == 0 || i + 1 == totalBlocks)) {
                listener.onProgress(i + 1, totalBlocks);
            }
        }

        String combinedFile = "eeprom_all_0x862A0000_512KiB.bin";
        String combinedHash = toHex(combinedSha.digest());

        JSONObject combinedObj = new JSONObject();
        combinedObj.put("file", combinedFile);
        combinedObj.put("start", hexAddr(CALIBRATION_START));
        combinedObj.put("end", hexAddr(CALIBRATION_START + CALIBRATION_LENGTH));
        combinedObj.put("length", CALIBRATION_LENGTH);
        combinedObj.put("sha256", combinedHash);

        JSONArray partitionsJson = new JSONArray();
        try (ZipOutputStream zos = new ZipOutputStream(zipOut)) {
            zos.putNextEntry(new ZipEntry(combinedFile));
            zos.write(raw);
            zos.closeEntry();

            for (CalibrationPartition part : CALIBRATION_PARTITIONS) {
                byte[] slice = Arrays.copyOfRange(raw, part.offset, part.offset + part.length);
                MessageDigest partSha = MessageDigest.getInstance("SHA-256");
                String hash = toHex(partSha.digest(slice));

                zos.putNextEntry(new ZipEntry(part.file));
                zos.write(slice);
                zos.closeEntry();

                JSONObject pObj = new JSONObject();
                pObj.put("id", part.id);
                pObj.put("label", part.label);
                pObj.put("file", part.file);
                pObj.put("start", hexAddr(part.start));
                pObj.put("end", hexAddr(part.start + part.length));
                pObj.put("length", part.length);
                pObj.put("sha256", hash);
                partitionsJson.put(pObj);
            }

            JSONObject manifest = new JSONObject();
            manifest.put("tool", "LumixTool");
            manifest.put("model", "DC-S5 (MC801)");
            manifest.put("bodyVersion", hexWord(ver));
            manifest.put("createdAt", Instant.now().toString());
            manifest.put("note", "Read-only RAM mirror backup of DC-S5 EEPROM/calibration regions (0x862A0000..0x86320000).");
            manifest.put("identify", identify != null ? identify : JSONObject.NULL);
            manifest.put("combined", combinedObj);
            manifest.put("partitions", partitionsJson);

            zos.putNextEntry(new ZipEntry("manifest.json"));
            zos.write(manifest.toString(2).getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();
            zos.finish();
        }

        JSONObject res = new JSONObject();
        res.put("ok", true);
        res.put("bodyVersion", hexWord(ver));
        res.put("identify", identify != null ? identify : JSONObject.NULL);
        res.put("totalBytes", CALIBRATION_LENGTH);
        res.put("elapsedMs", System.currentTimeMillis() - t0);
        res.put("combined", combinedObj);
        res.put("partitions", partitionsJson);
        return res;
    }
}
