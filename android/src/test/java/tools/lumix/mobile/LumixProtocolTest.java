package tools.lumix.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.Assert.*;

public class LumixProtocolTest {
    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    @Test
    public void wireFramesMatchS5SvcAndUnlockerSpec() throws Exception {
        byte[] rh = LumixProtocol.buildReadHalfFrame(0x868261B6L);
        assertEquals(16, rh.length);
        assertEquals(0x08, rh[0] & 0xFF);
        assertEquals(0x00, rh[1] & 0xFF);
        assertEquals(0xFF, rh[2] & 0xFF);
        assertEquals(0x9B, rh[3] & 0xFF);
        assertEquals(0x868261B6L, LumixProtocol.u32LE(rh, 4));
        assertEquals(LumixProtocol.frameSum(rh, 16), rh[14] & 0xFF);
        assertEquals(0, rh[15]);

        byte[] wh = LumixProtocol.buildWriteHalfFrame(0x868261B6L, 0x2000);
        assertEquals(16, wh.length);
        assertEquals(0x9C, wh[3] & 0xFF);
        assertEquals(0x00, wh[8] & 0xFF);
        assertEquals(0x20, wh[9] & 0xFF);
        assertEquals(LumixProtocol.frameSum(wh, 16), wh[14] & 0xFF);

        byte[] blk = LumixProtocol.buildReadBlockFrame(0x80000000L);
        assertEquals(1030, blk.length);
        assertEquals(0x01, blk[0] & 0xFF);
        assertEquals(0x5C, blk[3] & 0xFF);
        assertEquals(0x80000000L, LumixProtocol.u32LE(blk, 4));
        assertEquals(0x80000400L, LumixProtocol.u32LE(blk, 8));
        assertEquals(LumixProtocol.frameSum(blk, 1030), blk[1028] & 0xFF);
        assertEquals(0, blk[1029]);
    }

    @Test
    public void soundBurnScanGuardAndRestoreLifecycle() throws Exception {
        MockCameraTransport cam = new MockCameraTransport(false);
        LumixStorage storage = new LumixStorage(tempFolder.newFolder("lumix-store"));

        JSONObject inspected = LumixProtocol.inspectServiceDevice(cam);
        assertTrue(inspected.getBoolean("connected"));
        assertTrue(inspected.getBoolean("verified"));
        assertEquals("0x0290", inspected.getString("body_version"));
        assertFalse(inspected.getBoolean("custom"));

        JSONArray entries = inspected.getJSONArray("entries");
        assertEquals(28, entries.length());
        JSONObject synced = storage.syncSoundTable("0x0290", entries, false);
        assertTrue(synced.getBoolean("ok"));
        assertEquals(28, synced.getJSONObject("originals").length());
        String stockSlot1 = synced.getJSONObject("originals").getString("1");

        // Scan 8 MiB scratch RAM
        AtomicInteger scanProgressCalls = new AtomicInteger();
        JSONObject scan = LumixProtocol.scanScratch(cam, (done, total) -> {
            assertEquals(8192, total);
            scanProgressCalls.incrementAndGet();
        });
        assertTrue(scan.getBoolean("ok"));
        assertTrue(scanProgressCalls.get() > 0);
        assertEquals("0x8F000000", scan.getString("start"));

        // Apply custom PCM to slot #1 at 0x8F000000
        int samples = 1200;
        byte[] pcm = new byte[samples * 2];
        for (int i = 0; i < samples; i++) {
            int val = (i * 37) & 0x7FFF;
            pcm[i * 2] = (byte) (val & 0xFF);
            pcm[i * 2 + 1] = (byte) ((val >>> 8) & 0xFF);
        }
        JSONObject applyRes = LumixProtocol.applySlot(cam, 1, pcm, samples, 0x8F000000L, null);
        assertTrue(applyRes.getBoolean("ok"));

        // Verify slot #1 now points to virtual 0x0F000010 and length = samples * 2,
        // and that the 2 KiB silent DMA guard zone immediately following PCM is zeroed.
        JSONObject afterApply = LumixProtocol.inspectServiceDevice(cam);
        assertTrue(afterApply.getBoolean("custom"));
        assertEquals("0x0F000010", afterApply.getString("id1_addr"));
        assertEquals(samples * 2L, afterApply.getLong("id1_bytes"));
        long tailStart = 0x8F000000L + LumixProtocol.HEADER_SIZE + samples * 2L;
        for (int off = 0; off < LumixProtocol.TAIL_GUARD_BYTES; off += 2) {
            assertEquals(0, cam.readHalf(tailStart + off));
        }

        // Re-syncing sound table must NOT overwrite original stock backup of slot #1
        JSONObject resynced = storage.syncSoundTable("0x0290", afterApply.getJSONArray("entries"), false);
        assertEquals(stockSlot1, resynced.getJSONObject("originals").getString("1"));

        // Writing slot #2 at 0x8F000000 must fail guard with RegionNotFreeException (owned by slot #1)
        try {
            LumixProtocol.applySlot(cam, 2, pcm, samples, 0x8F000000L, null);
            fail("Expected RegionNotFreeException when slot #1 header occupies 0x8F000000");
        } catch (LumixProtocol.RegionNotFreeException err) {
            assertEquals("0x8F000000", err.address);
        }

        // Rewriting same slot #1 at 0x8F000000 succeeds
        JSONObject rewriteSame = LumixProtocol.applySlot(cam, 1, pcm, samples, 0x8F000000L, null);
        assertTrue(rewriteSame.getBoolean("ok"));

        // Restore slot #1 back to stock
        JSONObject restored = LumixProtocol.restoreSlot(cam, 1, stockSlot1);
        assertTrue(restored.getBoolean("ok"));
        JSONObject afterRestore = LumixProtocol.inspectServiceDevice(cam);
        assertFalse(afterRestore.getBoolean("custom"));
    }

    @Test
    public void unverifiedFirmwareBlocksSoundWrites() throws Exception {
        MockCameraTransport cam = new MockCameraTransport(false);
        cam.setBodyVersion(0x0280);
        byte[] pcm = new byte[200];
        try {
            LumixProtocol.applySlot(cam, 1, pcm, 100, 0x8F000000L, null);
            fail("Expected UnsupportedFirmwareException on 0x0280");
        } catch (LumixProtocol.UnsupportedFirmwareException expected) {
            assertTrue(expected.getMessage().contains("0x0280"));
        }
    }

    @Test
    public void s5UnlockerV17Verifies47AnchorsPatchesRamCinemaAndFlashPersistence() throws Exception {
        MockCameraTransport cam = new MockCameraTransport(false);

        JSONObject before = LumixProtocol.inspectUnlock(cam);
        assertTrue(before.getBoolean("supported"));
        assertFalse(before.getBoolean("unlocked"));
        assertFalse(before.getBoolean("ramUnlocked"));
        assertFalse(before.getBoolean("cinemaMode"));
        assertTrue(before.getBoolean("stock"));
        assertEquals(47, before.getInt("verifiedAnchors"));
        assertEquals("stock", before.getString("pb2State"));

        // Apply RAM unlock + Cinema Mode
        JSONObject unlockRes = LumixProtocol.applyUnlock(cam, true, true, null);
        assertTrue(unlockRes.getBoolean("ok"));
        assertTrue(unlockRes.getBoolean("unlocked"));
        assertTrue(unlockRes.getBoolean("cinemaMode"));
        assertEquals(23, unlockRes.getInt("verifiedWords"));
        assertEquals(0x2000, cam.readHalf(0x868261B6L));
        assertEquals(0xBF00, cam.readHalf(0x866ACC9CL));
        assertEquals(0xBF00, cam.readHalf(0x8664425CL));
        assertEquals(0x00ED, cam.readHalf(LumixProtocol.NEW_NTSC_UI));
        assertEquals(0x00F3, cam.readHalf(LumixProtocol.NEW_PAL_UI));
        assertEquals(0x00ED, cam.readHalf(LumixProtocol.LIVE_UI_BASE));
        assertEquals(0xE006, cam.readHalf(0x86514FBCL));

        JSONObject mid = LumixProtocol.inspectUnlock(cam);
        assertTrue(mid.getBoolean("supported"));
        assertTrue(mid.getBoolean("unlocked"));
        assertTrue(mid.getBoolean("ramUnlocked"));
        assertTrue(mid.getBoolean("cinemaMode"));
        assertTrue(mid.getBoolean("ramCinema"));
        assertTrue(mid.getBoolean("fullyUnlocked"));

        // Restore stock RAM + Cinema Mode
        JSONObject restoreRes = LumixProtocol.applyUnlock(cam, false, false, null);
        assertTrue(restoreRes.getBoolean("ok"));
        assertFalse(restoreRes.getBoolean("unlocked"));
        assertFalse(restoreRes.getBoolean("cinemaMode"));
        assertEquals(0x4628, cam.readHalf(0x868261B6L));
        assertEquals(0xD1E7, cam.readHalf(0x866ACC9CL));
        assertEquals(0xD006, cam.readHalf(0x86514FBCL));
        assertEquals(0x0092, cam.readHalf(LumixProtocol.LIVE_UI_BASE));

        // Flash persistence: stage -> notTriggered -> simulate menu trigger -> verify -> inspect
        JSONObject staged = LumixProtocol.stageFlashUnlock(cam, "install", true, null);
        assertTrue(staged.getBoolean("ok"));
        assertTrue(staged.getBoolean("staged"));
        assertEquals(LumixProtocol.FLASH_HOOK_PATCH[0], cam.readHalf(LumixProtocol.FLASH_HOOK_ADDR));

        JSONObject notYet = LumixProtocol.verifyFlashUnlock(cam, "install", true, null);
        assertFalse(notYet.getBoolean("ok"));
        assertTrue(notYet.getBoolean("notTriggered"));
        assertEquals(LumixProtocol.FLASH_HOOK_PATCH[0], cam.readHalf(LumixProtocol.FLASH_HOOK_ADDR));

        cam.simulateFlashMenuTrigger();
        JSONObject verified = LumixProtocol.verifyFlashUnlock(cam, "install", true, null);
        assertTrue(verified.getBoolean("ok"));
        assertTrue(verified.getBoolean("verified"));
        assertEquals(LumixProtocol.FLASH_HOOK_STOCK[0], cam.readHalf(LumixProtocol.FLASH_HOOK_ADDR));

        JSONObject afterFlash = LumixProtocol.inspectUnlock(cam);
        assertEquals("installed_cinema", afterFlash.getString("pb2State"));
        assertTrue(afterFlash.getBoolean("permanentInstalled"));
        assertTrue(afterFlash.getBoolean("permanentCinema"));
        assertTrue(afterFlash.getBoolean("unlocked"));
        assertTrue(afterFlash.getBoolean("cinemaMode"));

        // Cancel flow disarms hook cleanly
        LumixProtocol.stageFlashUnlock(cam, "uninstall", false, null);
        JSONObject cancelled = LumixProtocol.cancelFlashUnlock(cam);
        assertTrue(cancelled.getBoolean("ok"));
        assertEquals(LumixProtocol.FLASH_HOOK_STOCK[0], cam.readHalf(LumixProtocol.FLASH_HOOK_ADDR));

        // Unknown postboot2 refuses Flash write while keeping RAM inspect supported
        byte[] customPb2 = new byte[2048];
        java.util.Arrays.fill(customPb2, (byte) 0x33);
        cam.setPb2Bytes(customPb2);
        try {
            LumixProtocol.stageFlashUnlock(cam, "install", false, null);
            fail("Expected UnsupportedFirmwareException for unknown postboot2");
        } catch (LumixProtocol.UnsupportedFirmwareException expected) {
            assertTrue(expected.getMessage().contains("postboot2"));
        }

        // Corrupting one signature anchor must abort unlock before writing any patch word
        cam.reset();
        cam.writeHalf(0x866B493AL, 0xDEAD);
        try {
            LumixProtocol.applyUnlock(cam, true, false, null);
            fail("Expected signature check to abort unlock");
        } catch (LumixProtocol.UnsupportedFirmwareException expected) {
            assertEquals(0x4628, cam.readHalf(0x868261B6L));
        }

        // Half-restored NTSC WL pointer must report partial instead of ramUnlocked=true
        cam.reset();
        LumixProtocol.applyUnlock(cam, true, false, null);
        cam.writeHalf(0x86462C34L, 0x5E30);
        JSONObject partialInfo = LumixProtocol.inspectUnlock(cam);
        assertTrue(partialInfo.getBoolean("supported"));
        assertFalse(partialInfo.getBoolean("ramUnlocked"));
        assertTrue(partialInfo.getBoolean("partial"));

        // MockCameraTransport writeHalf in PB2 range must be visible to both readHalf and readBlock
        cam.reset();
        cam.writeHalf(LumixProtocol.PB2_RAM_BASE, 0xBEEF);
        assertEquals(0xBEEF, cam.readHalf(LumixProtocol.PB2_RAM_BASE));
        byte[] pb2Blk = cam.readBlock(LumixProtocol.PB2_RAM_BASE);
        assertEquals((byte) 0xEF, pb2Blk[0]);
        assertEquals((byte) 0xBE, pb2Blk[1]);

        // Cancel when clean writes nothing and reports alreadyClean=true
        cam.reset();
        JSONObject cleanCancel = LumixProtocol.cancelFlashUnlock(cam);
        assertTrue(cleanCancel.getBoolean("ok"));
        assertFalse(cleanCancel.getBoolean("cancelled"));
        assertTrue(cleanCancel.getBoolean("alreadyClean"));

        // Cancel after camera menu trigger preserves status/readback and refuses false "not written"
        cam.reset();
        LumixProtocol.stageFlashUnlock(cam, "install", false, null);
        cam.simulateFlashMenuTrigger();
        JSONObject postTriggerCancel = LumixProtocol.cancelFlashUnlock(cam);
        assertFalse(postTriggerCancel.getBoolean("ok"));
        assertTrue(postTriggerCancel.getBoolean("alreadyTriggered"));
        assertEquals(LumixProtocol.FLASH_HOOK_STOCK[0], cam.readHalf(LumixProtocol.FLASH_HOOK_ADDR));
        // Subsequent verify still succeeds because FLASH_STATUS_ADDR and FLASH_RB_RAM were preserved
        JSONObject retryVerified = LumixProtocol.verifyFlashUnlock(cam, "install", false, null);
        assertTrue(retryVerified.getBoolean("ok"));
        assertTrue(retryVerified.getBoolean("verified"));

        // Transient readback failure during verify preserves commit record for retry, and
        // PB2 read failure during inspectUnlock still keeps RAM supported=true
        cam.reset();
        LumixProtocol.stageFlashUnlock(cam, "install", false, null);
        cam.simulateFlashMenuTrigger();
        final boolean[] failRbOnce = {true};
        final boolean[] failPb2 = {false};
        LumixProtocol.Transport flaky = new LumixProtocol.Transport() {
            @Override public int readHalf(long addr) throws Exception { return cam.readHalf(addr); }
            @Override public void writeHalf(long addr, int value) throws Exception { cam.writeHalf(addr, value); }
            @Override public byte[] readBlock(long alignedAddr) throws Exception {
                if (failRbOnce[0] && alignedAddr == LumixProtocol.FLASH_RB_RAM) {
                    failRbOnce[0] = false;
                    throw new Exception("transient usb readback glitch");
                }
                if (failPb2[0] && alignedAddr == LumixProtocol.PB2_RAM_BASE) {
                    throw new Exception("pb2 read error");
                }
                return cam.readBlock(alignedAddr);
            }
        };
        try {
            LumixProtocol.verifyFlashUnlock(flaky, "install", false, null);
            fail("Expected first verify to fail on transient readback error");
        } catch (Exception expected) {
            assertTrue(expected.getMessage().contains("transient usb readback glitch"));
        }
        JSONObject secondVerify = LumixProtocol.verifyFlashUnlock(flaky, "install", false, null);
        assertTrue(secondVerify.getBoolean("ok"));
        assertTrue(secondVerify.getBoolean("verified"));

        failPb2[0] = true;
        JSONObject pb2FailedInspect = LumixProtocol.inspectUnlock(flaky);
        assertTrue(pb2FailedInspect.getBoolean("supported"));
        assertFalse(pb2FailedInspect.getBoolean("pb2Supported"));
        assertTrue(pb2FailedInspect.getString("pb2Error").contains("pb2 read error"));
    }

    @Test
    public void externalUrlAllowlistPermitsOnlyGithubRepo() {
        assertTrue(CameraActivity.isAllowedExternalUrl("https://github.com/USER-HFC/Lumix_Tool"));
        assertFalse(CameraActivity.isAllowedExternalUrl("http://github.com/USER-HFC/Lumix_Tool"));
        assertFalse(CameraActivity.isAllowedExternalUrl("https://github.com/USER-HFC/Lumix_Tool/evil"));
        assertFalse(CameraActivity.isAllowedExternalUrl("https://example.com"));
        assertFalse(CameraActivity.isAllowedExternalUrl(""));
        assertFalse(CameraActivity.isAllowedExternalUrl(null));
    }

    @Test
    public void firmwareUpdateBypassUnlockRestoreAndSafetyGateBlocking() throws Exception {
        MockCameraTransport cam = new MockCameraTransport(false);

        JSONObject inspected = LumixProtocol.inspectServiceDevice(cam);
        JSONObject bypassBefore = inspected.getJSONObject("updateBypass");
        assertTrue(bypassBefore.getBoolean("supported"));
        assertFalse(bypassBefore.getBoolean("readyToFlash"));
        assertFalse(bypassBefore.getBoolean("verifyBypassed"));
        assertEquals("0x0000", bypassBefore.getString("switchRaw"));
        assertEquals(1, bypassBefore.getJSONArray("blockingGates").length());

        // Apply 6-step data-only unlock
        AtomicInteger unlockSteps = new AtomicInteger();
        JSONObject unlocked = LumixProtocol.applyUpdateBypass(cam, true, (done, total) -> {
            assertEquals(6, total);
            unlockSteps.set(done);
        });
        assertTrue(unlocked.getBoolean("ok"));
        assertEquals(6, unlockSteps.get());
        JSONObject bypassAfter = unlocked.getJSONObject("updateBypass");
        assertTrue(bypassAfter.getBoolean("readyToFlash"));
        assertTrue(bypassAfter.getBoolean("verifyBypassed"));
        assertTrue(bypassAfter.getBoolean("menuUnlocked"));
        assertTrue(bypassAfter.getBoolean("canRestore"));
        assertEquals(0x0001, cam.readHalf(LumixProtocol.UPD_SWITCH_ADDR));
        // Must NEVER patch executable Thumb code at UPD_MENU_CODE_ADDR
        assertEquals(LumixProtocol.UPD_MENU_CODE_STOCK, cam.readHalf(LumixProtocol.UPD_MENU_CODE_ADDR));

        // Restore 3-step stock RAM state
        AtomicInteger restoreSteps = new AtomicInteger();
        JSONObject restored = LumixProtocol.applyUpdateBypass(cam, false, (done, total) -> {
            assertEquals(3, total);
            restoreSteps.set(done);
        });
        assertTrue(restored.getBoolean("ok"));
        assertEquals(3, restoreSteps.get());
        assertFalse(restored.getJSONObject("updateBypass").getBoolean("readyToFlash"));
        assertEquals(0x0000, cam.readHalf(LumixProtocol.UPD_SWITCH_ADDR));

        // Safety gate (Gate 4 wireless flag) must block unlock cleanly
        cam.writeHalf(LumixProtocol.UPD_GATE4_NET_EE0_ADDR, 0x0001);
        JSONObject blocked = LumixProtocol.inspectUpdateBypass(cam);
        assertEquals(1, blocked.getJSONArray("safetyBlockingGates").length());
        try {
            LumixProtocol.applyUpdateBypass(cam, true, null);
            fail("Expected wireless safety gate to block unlock");
        } catch (Exception expected) {
            assertTrue(expected.getMessage().contains("无线"));
            assertEquals(0x0000, cam.readHalf(LumixProtocol.UPD_SWITCH_ADDR));
        }
    }

    @Test
    public void ramDumpAndCalibrationZipBackupLifecycle() throws Exception {
        MockCameraTransport cam = new MockCameraTransport(false);

        // 0x38 identify frame format & mock read
        byte[] idFrame = LumixProtocol.buildReadIdentifyFrame(0x3F80, LumixProtocol.IDENTIFY_AREA);
        assertEquals(16, idFrame.length);
        assertEquals(0x38, idFrame[3] & 0xFF);
        assertEquals(0x80, idFrame[4] & 0xFF);
        assertEquals(0x3F, idFrame[5] & 0xFF);
        assertEquals(0x20, idFrame[6] & 0xFF);

        // General RAM dump streams directly to OutputStream with SHA-256 & progress
        ByteArrayOutputStream dumpOut = new ByteArrayOutputStream();
        AtomicInteger dumpBlocks = new AtomicInteger();
        JSONObject dumpRes = LumixProtocol.dumpMemoryToStream(
                cam, 0x862E0000L, 128L * 1024L, dumpOut, false, false, (done, total) -> {
                    assertEquals(128, total);
                    dumpBlocks.set(done);
                });
        assertTrue(dumpRes.getBoolean("ok"));
        assertEquals(128 * 1024, dumpOut.size());
        assertEquals(128, dumpBlocks.get());
        assertEquals("0x862E0000", dumpRes.getString("start"));
        assertEquals("0x86300000", dumpRes.getString("end"));
        assertEquals(64, dumpRes.getString("sha256").length());

        // Range validation rejects unaligned or out-of-DRAM ranges
        try {
            LumixProtocol.validateDumpRange(0x862E0001L, 1024);
            fail("Expected unaligned address rejection");
        } catch (IllegalArgumentException expected) {}

        // One-click 512 KiB calibration ZIP backup
        ByteArrayOutputStream zipBytes = new ByteArrayOutputStream();
        JSONObject calRes = LumixProtocol.dumpCalibrationZip(cam, zipBytes, null);
        assertTrue(calRes.getBoolean("ok"));
        assertEquals(512 * 1024, calRes.getInt("totalBytes"));
        assertEquals("0x0290", calRes.getString("bodyVersion"));
        assertTrue(calRes.getJSONObject("identify").getString("ascii").contains("MC801 MOCK CALIBRATION"));
        assertEquals(4, calRes.getJSONArray("partitions").length());

        Map<String, byte[]> entries = new HashMap<>();
        try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(zipBytes.toByteArray()))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[4096];
                int n;
                while ((n = zis.read(chunk)) > 0) buf.write(chunk, 0, n);
                entries.put(entry.getName(), buf.toByteArray());
            }
        }
        assertEquals(6, entries.size());
        assertEquals(512 * 1024, entries.get("eeprom_all_0x862A0000_512KiB.bin").length);
        assertEquals(128 * 1024, entries.get("eep_ow_a_0x862A0000.bin").length);
        assertEquals(128 * 1024, entries.get("eep_ow_b_0x862C0000.bin").length);
        assertEquals(128 * 1024, entries.get("eep_adj_0x862E0000.bin").length);
        assertEquals(128 * 1024, entries.get("eep_fix_0x86300000.bin").length);
        JSONObject manifest = new JSONObject(new String(entries.get("manifest.json"), StandardCharsets.UTF_8));
        assertEquals("LumixTool", manifest.getString("tool"));
        assertEquals("0x0290", manifest.getString("bodyVersion"));
        assertEquals(4, manifest.getJSONArray("partitions").length());

        // Unverified body version must refuse one-click calibration backup
        cam.setBodyVersion(0x0280);
        try {
            LumixProtocol.dumpCalibrationZip(cam, new ByteArrayOutputStream(), null);
            fail("Expected UnsupportedFirmwareException on 0x0280");
        } catch (LumixProtocol.UnsupportedFirmwareException expected) {
            assertTrue(expected.getMessage().contains("0x0280"));
        }
    }
}
