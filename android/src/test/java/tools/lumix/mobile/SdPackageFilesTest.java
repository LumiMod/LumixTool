package tools.lumix.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;

import static org.junit.Assert.*;

public class SdPackageFilesTest {
    private static final String A = "MODS/sample.txt", B = "MODS/other.txt";
    private static final byte[] CONTENT = {1, 2, (byte) 255};

    private String files(String... paths) throws Exception {
        JSONArray list = new JSONArray();
        for (String path : paths) list.put(new JSONObject().put("path", path).put("base64", "AQL/"));
        return list.toString();
    }

    private final Map<String, byte[]> disk = new HashMap<>();
    private String fault = "";
    private String events = "";

    private long listedSize = -1;

    private SdPackageFiles.OpenedFile read(String path) {
        events += "R";
        return disk.containsKey(path)
                ? new SdPackageFiles.OpenedFile(new ByteArrayInputStream(disk.get(path)), listedSize)
                : null;
    }

    private JSONObject verify(String json) throws Exception { return SdPackageFiles.verify(json, this::read); }
    private JSONObject copy(String json) throws Exception {
        return SdPackageFiles.copy(json, this::read, path -> {
            boolean created = !disk.containsKey(path);
            if (created) disk.put(path, new byte[0]);
            return new SdPackageFiles.Destination() {
                @Override public void write(byte[] bytes) throws IOException {
                    events += "W";
                    if (fault.equals("write")) throw new IOException();
                    if (!fault.equals("silent")) disk.put(path, bytes);
                }
                @Override public void sync() throws IOException {
                    events += "S";
                    if (fault.equals("sync")) throw new IOException();
                }
                @Override public void close() throws IOException {
                    events += "C";
                    if (fault.equals("close")) throw new IOException();
                    if (fault.equals("late") && B.equals(path)) disk.put(A, new byte[0]);
                }
                @Override public void discardIfCreated() { if (created) disk.remove(path); }
            };
        });
    }

    private interface Action { void run() throws Exception; }
    private void fails(String code, String path, Action action) {
        SdPackageFiles.Failure error = assertThrows(SdPackageFiles.Failure.class, action::run);
        assertEquals(code, error.code);
        assertEquals(path, error.path);
    }

    @Test public void copySyncClosesThenChecksAllIncludingSkippedFile() throws Exception {
        disk.put(A, CONTENT);
        JSONObject result = copy(files(A, B));
        assertEquals("RRWSCRRR", events);
        assertTrue(result.getBoolean("ok"));
        assertFalse(result.getBoolean("verifiedOnly"));
        assertEquals(2, result.getInt("files"));
        assertEquals(6, result.getInt("bytes"));
    }

    @Test public void verifyOnlyReadsAndReturnsCountAndBytes() throws Exception {
        disk.put(A, CONTENT);
        JSONObject result = verify(files(A));
        assertTrue(result.getBoolean("ok"));
        assertTrue(result.getBoolean("verifiedOnly"));
        assertEquals(1, result.getInt("files"));
        assertEquals(3, result.getInt("bytes"));
        assertEquals("R", events);
    }

    @Test public void verifyNeverRepairsMissingEmptyShortLongOrChangedFile() throws Exception {
        fails("SD_VERIFY", A, () -> verify(files(A)));
        assertTrue(disk.isEmpty());
        for (byte[] data : new byte[][] {{}, {1, 2}, {1, 2, -1, 0}, {1, 2, 0}}) {
            disk.put(A, data);
            fails("SD_VERIFY", A, () -> verify(files(A)));
            assertSame(data, disk.get(A));
        }
    }

    @Test public void verifiesAgainAfterReconnect() throws Exception {
        copy(files(A));
        disk.put(A, new byte[0]);
        fails("SD_VERIFY", A, () -> verify(files(A)));
    }

    @Test public void inconsistentListedSizeFailsWithoutOverwritingMatchingStream() throws Exception {
        disk.put(A, CONTENT);
        listedSize = 0;
        fails("SD_VERIFY", A, () -> copy(files(A)));
        fails("SD_VERIFY", A, () -> verify(files(A)));
        assertEquals("RRR", events);
        listedSize = CONTENT.length;
        assertTrue(verify(files(A)).getBoolean("ok"));
        disk.put(A, new byte[0]);
        fails("SD_VERIFY", A, () -> verify(files(A)));
    }

    @Test public void rejectsBadInputBeforeAccessingFirstFile() throws Exception {
        JSONArray list = new JSONArray(files(A, B));
        for (String invalid : new String[] {"", "  ", "?"}) {
            list.getJSONObject(1).put("base64", invalid);
            fails("SD_WRITE", B, () -> copy(list.toString()));
        }
        for (String bad : new String[]{"MODS/..", "MODS/../oops", "MODS/SAMPLE.txt", "LUT/..", "LUT/../oops"}) {
            fails("SD_WRITE", bad, () -> copy(files(A, bad)));
        }
        assertEquals("", events);
    }

    @Test public void acceptsLutFilesAndManifest() throws Exception {
        String lutFile = "LUT/CINEWARM.VLT";
        String lutList = "LUT/LIST.TXT";
        JSONObject copied = copy(files(lutFile, lutList));
        assertTrue(copied.getBoolean("ok"));
        assertEquals(2, copied.getInt("files"));
        JSONObject verified = verify(files(lutFile, lutList));
        assertTrue(verified.getBoolean("ok"));
        assertTrue(verified.getBoolean("verifiedOnly"));
    }

    @Test public void syncErrorStopsBeforeNextFileAndCloses() {
        fault = "sync";
        fails("SD_SYNC", A, () -> copy(files(A, B)));
        assertEquals("RWSC", events);
        assertTrue(disk.isEmpty());
    }

    @Test public void closeAndWriteErrorsFailAndCleanNewFileOnly() {
        for (String phase : new String[] {"write", "close"}) {
            fault = phase;
            fails("SD_WRITE", A, () -> copy(files(A)));
            assertTrue(disk.isEmpty());
        }
        fault = "write";
        disk.put(A, new byte[]{7});
        fails("SD_WRITE", A, () -> copy(files(A)));
        assertArrayEquals(new byte[]{7}, disk.get(A));
    }

    @Test public void failsIfProviderDiscardsWrites() {
        fault = "silent";
        fails("SD_VERIFY", A, () -> copy(files(A)));
        assertTrue(disk.isEmpty());
    }

    @Test public void detectsEarlierFileLostOnLastClose() {
        fault = "late";
        fails("SD_VERIFY", A, () -> copy(files(A, B)));
    }

    @Test public void readErrorNeverTriggersOverwrite() {
        fails("SD_VERIFY", A, () -> SdPackageFiles.copy(files(A),
                path -> { throw new IOException(); }, path -> { throw new AssertionError(); }));
    }

    @Test public void ordinaryExistingFileIsShortenedAndSynced() throws Exception {
        Path path = Files.createTempFile("sd-copy", ".txt");
        try {
            Files.write(path, new byte[10]);
            try (RandomAccessFile file = new RandomAccessFile(path.toFile(), "rw");
                 SdPackageFiles.Destination dest = SdPackageFiles.destination(
                         new FileOutputStream(file.getFD()), () -> {})) {
                dest.write(CONTENT);
                dest.sync();
            }
            assertArrayEquals(CONTENT, Files.readAllBytes(path));
        } finally {
            Files.deleteIfExists(path);
        }
    }
}
