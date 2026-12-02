package tools.lumix.mobile;

import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/**
 * In-memory simulated DC-S5 (MC801 FW 2.9, body version 0x0290) implementing LumixProtocol.Transport.
 * Keeps simulated writes strictly in volatile Java memory and never touches real hardware or real backups.
 */
public final class MockCameraTransport implements LumixProtocol.Transport {
    // Stock v2.9 sound table {virtAddr, byteLen, configPtr} from docs/SOUND_TABLE.md §2
    private static final long[][] STOCK_SLOTS = {
            {0x06A97580L, 24064L, 0x06BE7D80L},
            {0x06AA3180L, 14464L, 0x06BFF580L},
            {0x06AAA280L, 14464L, 0x06C0D780L},
            {0x06AB1380L, 14464L, 0x06C1B900L},
            {0x06B22980L, 41216L, 0x06CFEB00L},
            {0x06B51F00L, 95104L, 0x06D5D600L},
            {0x06B2CA80L, 152704L, 0x06D12D00L},
            {0x06B69280L, 200704L, 0x06D8BD00L},
            {0x06A82500L, 18304L, 0x06BBDC80L},
            {0x06A86C80L, 47104L, 0x06BC6B80L},
            {0x06A92480L, 20736L, 0x06BDDB80L},
            {0x06AD4780L, 8064L, 0x06C62100L},
            {0x06AF9C80L, 8064L, 0x06CACD00L},
            {0x06B1EA80L, 8064L, 0x06CF6B00L},
            {0x06ACB180L, 19200L, 0x06C4F500L},
            {0x06AF0680L, 19200L, 0x06C9A100L},
            {0x06B17980L, 14464L, 0x06CE8900L},
            {0x06AC1B80L, 19200L, 0x06C3C900L},
            {0x06AE4A80L, 24064L, 0x06C82900L},
            {0x06B0BD80L, 24064L, 0x06CD1100L},
            {0x06AB8480L, 19328L, 0x06C29B00L},
            {0x06AD8680L, 25088L, 0x06C6A100L},
            {0x06AFDB80L, 28928L, 0x06CB4D00L},
            {0x06B9A280L, 3072L, 0x06DEDD00L},
            {0x06A82500L, 18304L, 0x06BBDC80L},
            {0x06B9AE80L, 18048L, 0x06DEF500L},
            {0x06B9F500L, 102400L, 0x06DF8200L},
            {0x06BB8500L, 22400L, 0x06E2A200L},
    };

    private final byte[] scratch = new byte[(int) (LumixProtocol.SCRATCH_END - LumixProtocol.SCRATCH_START)];
    private final byte[] tableWindow = new byte[2048]; // covers 0x86E35000..0x86E35800
    private final byte[] pb2Mem = new byte[LumixProtocol.PB2_SIZE]; // covers 0x876E7000..0x87707000
    private final Map<Long, Integer> halfwords = new HashMap<>();
    private final boolean interactivePacing;

    public MockCameraTransport(boolean interactivePacing) {
        this.interactivePacing = interactivePacing;
        reset();
    }

    public synchronized void reset() {
        int span = scratch.length;
        Arrays.fill(scratch, (byte) 0x55);
        int e1 = ((int) (span * 0.20) / 1024) * 1024;
        int e2 = ((int) (span * 0.30) / 1024) * 1024;
        int e3 = ((int) (span * 0.45) / 1024) * 1024;
        int e4 = ((int) (span * 0.80) / 1024) * 1024;
        Arrays.fill(scratch, e1, e2, (byte) 0xA7);
        Arrays.fill(scratch, e2, e3, (byte) 0x00);
        Arrays.fill(scratch, e4, span, (byte) 0xA7);

        Arrays.fill(tableWindow, (byte) 0x00);
        int tableOffset = (int) (LumixProtocol.SOUND_TABLE_ADDR - 0x86E35000L);
        for (int i = 0; i < LumixProtocol.SLOT_COUNT; i++) {
            int base = tableOffset + i * 32;
            long virt = STOCK_SLOTS[i][0];
            long bytes = STOCK_SLOTS[i][1];
            long cfg = STOCK_SLOTS[i][2];
            LumixProtocol.putU32LE(tableWindow, base, i);
            LumixProtocol.putU32LE(tableWindow, base + 4, virt);
            LumixProtocol.putU32LE(tableWindow, base + 8, virt + bytes);
            LumixProtocol.putU32LE(tableWindow, base + 12, cfg);
            LumixProtocol.putU32LE(tableWindow, base + 16, cfg + 0x100L);
            LumixProtocol.putU32LE(tableWindow, base + 20, bytes);
            LumixProtocol.putU32LE(tableWindow, base + 24, cfg);
            LumixProtocol.putU32LE(tableWindow, base + 28, 1L);
        }

        halfwords.clear();
        halfwords.put(LumixProtocol.VERSION_ADDR, LumixProtocol.VERIFIED_BODY_VERSION);
        for (long[] sig : LumixProtocol.SIG_CHECKS) {
            halfwords.put(sig[0], (int) sig[1]);
        }
        for (long[] bound : LumixProtocol.HOOK_BOUNDARY_CHECKS) {
            halfwords.put(bound[0], (int) bound[1]);
        }
        for (int k = 0; k < LumixProtocol.FLASH_HOOK_REGION_STOCK.length; k++) {
            halfwords.put(LumixProtocol.FLASH_HOOK_REGION_ADDR + k * 2L, LumixProtocol.FLASH_HOOK_REGION_STOCK[k]);
        }
        for (long[] patch : LumixProtocol.UNLOCK_PATCHES) {
            halfwords.put(patch[0], (int) patch[2]); // stock by default
        }
        for (long[] patch : LumixProtocol.CINEMA_PATCHES) {
            halfwords.put(patch[0], (int) patch[2]); // stock by default
        }
        halfwords.put(LumixProtocol.LIVE_UI_BASE, 0x0092);
        Arrays.fill(pb2Mem, (byte) 0xFF);
        byte[] stockPb2 = LumixProtocol.makeStockPb2();
        System.arraycopy(stockPb2, 0, pb2Mem, 0, stockPb2.length);
        // Real-Time LUT anchors (stock MC801 FW 2.9)
        halfwords.put(LumixProtocol.LUT_HOOK_ADDR, 0xE92D);
        halfwords.put(LumixProtocol.LUT_HOOK_ADDR + 2, 0x43F0);
        halfwords.put(LumixProtocol.LUT_HOOK_ADDR + 4, 0x4604);
        halfwords.put(LumixProtocol.LUT_HOOK_ADDR + 6, 0x6800);
        halfwords.put(LumixProtocol.LUT_PLAYBACK_PREV_ADDR, 0x4208);
        halfwords.put(LumixProtocol.LUT_PLAYBACK_ADDR, 0xD013);
        halfwords.put(LumixProtocol.LUT_VA_MON_ADDR, 1);
        halfwords.put(LumixProtocol.LUT_VA_ID_ADDR, 1);
        for (int s = 0; s < 5; s++) {
            long ptr = 0x062B6000L + (long) s * 0xC00L;
            long base = LumixProtocol.LUT_SLOTS_PTR_ADDR + (long) s * 4L;
            halfwords.put(base, (int) (ptr & 0xFFFF));
            halfwords.put(base + 2, (int) ((ptr >>> 16) & 0xFFFF));
        }
        // Firmware Update RAM Unlock anchors & stock state (MC801 FW 2.9)
        for (long[] anchor : LumixProtocol.UPD_CODE_ANCHORS) {
            halfwords.put(anchor[0], (int) anchor[1]);
        }
        for (long[] anchor : LumixProtocol.UPD_MENU_ANCHORS) {
            halfwords.put(anchor[0], (int) anchor[1]);
        }
        halfwords.put(LumixProtocol.UPD_CODE_ADDR, LumixProtocol.UPD_CODE_STOCK);
        halfwords.put(LumixProtocol.UPD_SWITCH_ADDR, LumixProtocol.UPD_SWITCH_OFF);
        halfwords.put(LumixProtocol.UPD_MENU_CODE_ADDR, LumixProtocol.UPD_MENU_CODE_STOCK);
        halfwords.put(LumixProtocol.UPD_MENU_ITEM_ADDR, 0x0000);
        // 0x88A749BE (even) = btnState=2 (gray)
        halfwords.put(LumixProtocol.UPD_MENU_STATE_ADDR, LumixProtocol.UPD_MENU_GRAY);
        // 0x88AA0DE4 (even) = gate1=1 (USB/service mode active by default)
        halfwords.put(LumixProtocol.UPD_GATE1_BLOCK_ADDR, 0x0001);
        // 0x88CC0DCA..0x88CC0DCC: gate3 (0x88CC0DCB) = 0, gate2 (0x88CC0DCC) = 0
        halfwords.put(LumixProtocol.UPD_GATE3_USB_2B_ADDR & ~1L, 0x0000);
        halfwords.put(LumixProtocol.UPD_GATE2_USB_2C_ADDR, 0x0000);
        // Wireless safety gates (gate4 / gate5) = 0 by default
        halfwords.put(LumixProtocol.UPD_GATE5_NET_EDC_ADDR, 0x0000);
        halfwords.put(LumixProtocol.UPD_GATE5_NET_EDC_ADDR + 2, 0x0000);
        halfwords.put(LumixProtocol.UPD_GATE4_NET_EE0_ADDR, 0x0000);
        halfwords.put(LumixProtocol.UPD_GATE4_NET_EE0_ADDR + 2, 0x0000);
        // gate7 = 0
        halfwords.put(LumixProtocol.UPD_GATE7_LOCK_ADDR, 0x0000);
    }

    public synchronized void setBodyVersion(int version) {
        halfwords.put(LumixProtocol.VERSION_ADDR, version & 0xFFFF);
    }

    public synchronized void setPb2Bytes(byte[] head) {
        Arrays.fill(pb2Mem, (byte) 0xFF);
        if (head != null) {
            System.arraycopy(head, 0, pb2Mem, 0, Math.min(head.length, pb2Mem.length));
        }
    }

    /** Simulate the camera executing FLASH_STUB when user opens Menu -> Video -> Rec Quality. */
    public synchronized void simulateFlashMenuTrigger() {
        int h0 = readHalf(LumixProtocol.FLASH_HOOK_ADDR);
        int h1 = readHalf(LumixProtocol.FLASH_HOOK_ADDR + 2L);
        if (h0 != LumixProtocol.FLASH_HOOK_PATCH[0] || h1 != LumixProtocol.FLASH_HOOK_PATCH[1]) {
            return;
        }
        for (int off = 0; off < 2048; off += 2) {
            int val = readHalf(LumixProtocol.FLASH_SRC_RAM + off);
            pb2Mem[off] = (byte) (val & 0xFF);
            pb2Mem[off + 1] = (byte) ((val >>> 8) & 0xFF);
            halfwords.put(LumixProtocol.FLASH_RB_RAM + off, val);
        }
        // ran=1, wrc=0, rrc=0, hdr0=0x44414F4C, dst=0x076E7000
        long[] words = {1L, 0L, 0L, 0x44414F4CL, 0x076E7000L};
        for (int i = 0; i < words.length; i++) {
            long addr = LumixProtocol.FLASH_STATUS_ADDR + i * 4L;
            halfwords.put(addr, (int) (words[i] & 0xFFFFL));
            halfwords.put(addr + 2L, (int) ((words[i] >>> 16) & 0xFFFFL));
        }
    }

    @Override
    public synchronized Integer readIdentifyWord(int index) {
        if (index < LumixProtocol.IDENTIFY_FIRST || index > LumixProtocol.IDENTIFY_LAST) return null;
        byte[] idBuf = new byte[32];
        byte[] text = "MC801 MOCK CALIBRATION".getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        System.arraycopy(text, 0, idBuf, 0, text.length);
        int off = (index - LumixProtocol.IDENTIFY_FIRST) * 2;
        return (idBuf[off] & 0xFF) | ((idBuf[off + 1] & 0xFF) << 8);
    }

    @Override
    public synchronized int readHalf(long addr) {
        long a = addr & 0xFFFFFFFFL;
        if (a >= LumixProtocol.SCRATCH_START && a + 2 <= LumixProtocol.SCRATCH_END) {
            int off = (int) (a - LumixProtocol.SCRATCH_START);
            return (scratch[off] & 0xFF) | ((scratch[off + 1] & 0xFF) << 8);
        }
        if (a >= 0x86E35000L && a + 2 <= 0x86E35800L) {
            int off = (int) (a - 0x86E35000L);
            return (tableWindow[off] & 0xFF) | ((tableWindow[off + 1] & 0xFF) << 8);
        }
        if (a >= LumixProtocol.PB2_RAM_BASE && a + 2 <= LumixProtocol.PB2_RAM_BASE + LumixProtocol.PB2_SIZE) {
            int off = (int) (a - LumixProtocol.PB2_RAM_BASE);
            return (pb2Mem[off] & 0xFF) | ((pb2Mem[off + 1] & 0xFF) << 8);
        }
        Integer v = halfwords.get(a);
        return v != null ? (v & 0xFFFF) : 0;
    }

    @Override
    public synchronized void writeHalf(long addr, int value) throws Exception {
        long a = addr & 0xFFFFFFFFL;
        int v = value & 0xFFFF;
        if (a >= LumixProtocol.SCRATCH_START && a + 2 <= LumixProtocol.SCRATCH_END) {
            int off = (int) (a - LumixProtocol.SCRATCH_START);
            scratch[off] = (byte) (v & 0xFF);
            scratch[off + 1] = (byte) ((v >>> 8) & 0xFF);
            if (interactivePacing && (off % 4096 == 0)) {
                Thread.sleep(1L);
            }
            return;
        }
        if (a >= 0x86E35000L && a + 2 <= 0x86E35800L) {
            int off = (int) (a - 0x86E35000L);
            tableWindow[off] = (byte) (v & 0xFF);
            tableWindow[off + 1] = (byte) ((v >>> 8) & 0xFF);
            return;
        }
        if (a >= LumixProtocol.PB2_RAM_BASE && a + 2 <= LumixProtocol.PB2_RAM_BASE + LumixProtocol.PB2_SIZE) {
            int off = (int) (a - LumixProtocol.PB2_RAM_BASE);
            pb2Mem[off] = (byte) (v & 0xFF);
            pb2Mem[off + 1] = (byte) ((v >>> 8) & 0xFF);
            return;
        }
        halfwords.put(a, v);
    }

    @Override
    public synchronized byte[] readBlock(long alignedAddr) throws Exception {
        long a = alignedAddr & 0xFFFFFFFFL;
        if ((a & 0x3FFL) != 0) {
            throw new IllegalArgumentException("Unaligned block address: " + LumixProtocol.hexAddr(a));
        }
        if (a >= LumixProtocol.SCRATCH_START && a + 1024 <= LumixProtocol.SCRATCH_END) {
            int off = (int) (a - LumixProtocol.SCRATCH_START);
            if (interactivePacing && (off % (256 * 1024) == 0)) {
                Thread.sleep(18L);
            }
            return Arrays.copyOfRange(scratch, off, off + 1024);
        }
        if (a >= 0x86E35000L && a + 1024 <= 0x86E35800L) {
            int off = (int) (a - 0x86E35000L);
            return Arrays.copyOfRange(tableWindow, off, off + 1024);
        }
        if (a >= LumixProtocol.PB2_RAM_BASE && a + 1024 <= LumixProtocol.PB2_RAM_BASE + LumixProtocol.PB2_SIZE) {
            int off = (int) (a - LumixProtocol.PB2_RAM_BASE);
            return Arrays.copyOfRange(pb2Mem, off, off + 1024);
        }
        byte[] block = new byte[1024];
        for (int off = 0; off < 1024; off += 2) {
            Integer v = halfwords.get(a + off);
            if (v != null) {
                block[off] = (byte) (v & 0xFF);
                block[off + 1] = (byte) ((v >>> 8) & 0xFF);
            }
        }
        return block;
    }
}
