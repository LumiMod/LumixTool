package tools.lumix.mobile;

import org.json.JSONObject;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

import static org.junit.Assert.*;

public class FirmwareSafetyTest {

    @Test
    public void aes5CbcAndCrc32MatchDesktopGoldenVector() {
        byte[] raw = new byte[32];
        for (int i = 0; i < 32; i++) raw[i] = (byte) ((i * 17 + 5) & 0xff);
        byte[] iv = LumixProtocol.fromHex("00112233445566778899aabbccddeeff");
        byte[] plain = FirmwareSafety.decryptAes5Cbc(raw, 0, 32, iv);
        assertEquals("c13b5a90bc37e1eff188fb733cbf2c82d8cb0aa1f0f65d511cb1dee1a507bfb5", LumixProtocol.toHex(plain));
        assertEquals(0x568cf9b1L, FirmwareSafety.computeCrc32(raw, 0, raw.length));
    }

    @Test
    public void thumbBranchWDecoderMatchesExpectedCaveTarget() {
        // B.W from 0x068C7274 to 0x070F8000
        long fromVa = 0x068C7274L;
        long toVa = 0x070F8000L;
        long disp = toVa - (fromVa + 4L);
        int s = (int) ((disp >>> 24) & 1);
        int i1 = (int) ((disp >>> 23) & 1);
        int i2 = (int) ((disp >>> 22) & 1);
        int j1 = (1 ^ s ^ i1) & 1;
        int j2 = (1 ^ s ^ i2) & 1;
        int imm10 = (int) ((disp >>> 12) & 0x3FF);
        int imm11 = (int) ((disp >>> 1) & 0x7FF);
        int hw1 = 0xF000 | (s << 10) | imm10;
        int hw2 = 0x9000 | (j1 << 13) | (j2 << 11) | imm11;

        assertEquals(Long.valueOf(toVa), FirmwareSafety.decodeThumbBranchW(fromVa, hw1, hw2));
        assertNull(FirmwareSafety.decodeThumbBranchW(fromVa, 0x9841, 0x2364));
    }

    @Test
    public void rejectsWrongFileSizeAndOversizedInput() throws Exception {
        FirmwareSafety.Options opts = new FirmwareSafety.Options();
        opts.lang = "en";
        opts.fileName = "tiny.bin";
        JSONObject small = FirmwareSafety.verifyBytes(new byte[1024], opts);
        assertTrue(small.getBoolean("ok"));
        assertFalse(small.getBoolean("safe"));
        assertEquals("DO_NOT_FLASH", small.getString("verdict"));
        assertTrue(small.getJSONArray("failures").getString(0).contains("Invalid file size"));

        // Oversized file is refused cleanly before streaming
        JSONObject huge = FirmwareSafety.verifyStream(new ByteArrayInputStream(new byte[0]),
                FirmwareSafety.MAX_READ_SIZE + 1L, opts);
        assertFalse(huge.getBoolean("ok"));
        assertTrue(huge.getString("error").contains("too large"));
    }

    @Test
    public void streamingVerifierDetectsDangerousHeaderFlagsAndFlashAddrTampering() throws Exception {
        // Build a lightweight virtual 90,238,464-byte stream with valid header prefix + zeroed body
        // (avoids allocating 90 MB in unit test JVM while exercising full streaming path!)
        final byte[] hdr = new byte[FirmwareSafety.HEADER_PREFIX_SIZE];
        byte[] hdrA = LumixProtocol.fromHex("5550440000020000000200004d433830310000000000000000000000");
        byte[] hdrB = LumixProtocol.fromHex("0400010050141007000000000300000000000000030000000002000000ec6005");
        System.arraycopy(hdrA, 0, hdr, 0, hdrA.length);
        // BCD version 0x0300
        hdr[0x1C] = 0x00; hdr[0x1D] = 0x03;
        hdr[0x1E] = 0x00; hdr[0x1F] = 0x03;
        System.arraycopy(hdrB, 0, hdr, 0x20, hdrB.length);
        // Deliberately tamper hdr[0x20..0x23] bit17 (full NAND erase)
        LumixProtocol.putU32LE(hdr, 0x20, 0x00030004L);
        System.arraycopy(hdr, 0, hdr, 0x2A0, 0x40);
        LumixProtocol.putU32LE(hdr, 0x2E0, 0x00001400L);
        LumixProtocol.putU32LE(hdr, 0x2E4, 0x0560D800L);
        LumixProtocol.putU32LE(hdr, 0x2E8, 48L);

        for (int i = 0; i < FirmwareSafety.V29_STOCK_COMPONENTS.length; i++) {
            FirmwareSafety.ComponentSpec spec = FirmwareSafety.V29_STOCK_COMPONENTS[i];
            int o = FirmwareSafety.TABLE_BASE + i * FirmwareSafety.ENTRY_SIZE;
            byte[] nm = spec.name.getBytes(StandardCharsets.US_ASCII);
            System.arraycopy(nm, 0, hdr, o, nm.length);
            LumixProtocol.putU32LE(hdr, o + 0x0C, spec.relOff);
            LumixProtocol.putU32LE(hdr, o + 0x10, spec.bytes);
            // Tamper flash_addr of component 0 (loader1)
            LumixProtocol.putU32LE(hdr, o + 0x14, i == 0 ? 0x01FE0000L : spec.flashAddr);
            LumixProtocol.putU32LE(hdr, o + 0x18, spec.enc);
        }

        InputStream virtual90M = new InputStream() {
            int pos = 0;
            @Override public int read() {
                if (pos >= FirmwareSafety.EXPECTED_FILE_SIZE) return -1;
                int v = pos < hdr.length ? (hdr[pos] & 0xFF) : 0;
                pos++;
                return v;
            }
            @Override public int read(byte[] b, int off, int len) throws IOException {
                if (pos >= FirmwareSafety.EXPECTED_FILE_SIZE) return -1;
                int avail = Math.min(len, FirmwareSafety.EXPECTED_FILE_SIZE - pos);
                if (pos < hdr.length) {
                    int fromHdr = Math.min(avail, hdr.length - pos);
                    System.arraycopy(hdr, pos, b, off, fromHdr);
                    pos += fromHdr;
                    return fromHdr;
                }
                java.util.Arrays.fill(b, off, off + avail, (byte) 0);
                pos += avail;
                return avail;
            }
        };

        FirmwareSafety.Options opts = new FirmwareSafety.Options();
        opts.lang = "zh";
        opts.fileName = "tampered.bin";
        JSONObject res = FirmwareSafety.verifyStream(virtual90M, FirmwareSafety.EXPECTED_FILE_SIZE, opts);
        assertTrue(res.getBoolean("ok"));
        assertFalse(res.getBoolean("safe"));
        assertEquals("DO_NOT_FLASH", res.getString("verdict"));
        assertEquals("MC801", res.getJSONObject("summary").getString("model"));
        assertEquals("V3.0", res.getJSONObject("summary").getString("versionText"));
        String allFails = res.getJSONArray("failures").toString();
        assertTrue("Expected hdr[0x20] redline failure", allFails.contains("0x00030004"));
        assertTrue("Expected flash_addr redline failure", allFails.contains("flash_addr"));
    }

    @Test
    public void copyStreamVerifiedChecksSizeAndSha256() throws Exception {
        byte[] payload = new byte[4096];
        for (int i = 0; i < payload.length; i++) payload[i] = (byte) ((i * 31 + 7) & 0xFF);
        String expectedSha = LumixProtocol.toHex(MessageDigest.getInstance("SHA-256").digest(payload));

        ByteArrayOutputStream dst = new ByteArrayOutputStream();
        JSONObject ok = FirmwareSafety.copyStreamVerified(
                new ByteArrayInputStream(payload), dst, payload.length, expectedSha, null);
        assertTrue(ok.getBoolean("ok"));
        assertEquals(payload.length, ok.getLong("bytes"));
        assertEquals(expectedSha, ok.getString("sha256"));
        assertArrayEquals(payload, dst.toByteArray());

        // Mismatched SHA-256 must throw
        try {
            FirmwareSafety.copyStreamVerified(
                    new ByteArrayInputStream(payload), new ByteArrayOutputStream(), payload.length,
                    "0000000000000000000000000000000000000000000000000000000000000000", null);
            fail("Expected SHA-256 mismatch error");
        } catch (Exception expected) {
            assertTrue(expected.getMessage().contains("SHA-256"));
        }
    }
}
