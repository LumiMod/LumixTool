package tools.lumix.mobile;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Assume;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Collections;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

public class OfficialRestoreTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private static final String BIN = "S5___V29.bin", UPD = "MC801.upd";
    private static final String POST = "MODEL=S5___V29.zip&submit=Accepted";
    private static final byte[] SAMPLE = bytes("ordinary file fixture");
    private String page = "<body><iframe src='../../license_en.html'></iframe>"
            + "<form method='POST' action='/support/cgi-bin/global_cs/dsc/download_s.cgi'>"
            + "<input type='hidden' value='S5___V29.zip' name='MODEL'>"
            + "<input type=submit name=submit value=Accepted></form></body>";
    private String license;
    private JSONObject spec;
    private Path cache;
    private File privateDir;
    private OfficialRestore restore;
    private byte[] archive;
    private int posts, gets;

    private static JSONObject actualSpec() throws Exception {
        return new JSONObject(new String(Files.readAllBytes(Paths.get("../app/src/official-restore.json")), StandardCharsets.UTF_8));
    }

    @Before public void setup() throws Exception {
        privateDir = tmp.newFolder("private");
        cache = privateDir.toPath().resolve("official-restore").resolve(BIN);
        StringBuilder html = new StringBuilder("<body><h1>End User License Agreement</h1><script>excluded</script>");
        for (int i = 1; i <= 17; i++) html.append("<p>Article ").append(i).append("<br>A   &amp; <i>B</i></p>");
        license = html.append("</body>").toString();
        spec = actualSpec().put("fileBytes", SAMPLE.length).put("fileSha256", sha(SAMPLE));
        setArchive(zip(BIN));
    }

    private void setArchive(byte[] data) throws Exception {
        archive = data;
        spec.put("archiveBytes", data.length).put("archiveSha256", sha(data));
        restore = new OfficialRestore(privateDir, spec, this::mock);
    }

    private InputStream mock(URI url, String post, long length) {
        if (post != null) {
            posts++;
            assertEquals(spec.optString("formUrl"), url.toString());
            assertEquals(POST, post);
            assertEquals(spec.optLong("archiveBytes"), length);
            return new ByteArrayInputStream(archive);
        }
        gets++;
        if (url.toString().equals(spec.optString("licenseUrl"))) return new ByteArrayInputStream(bytes(license));
        assertEquals(spec.optString("licensePageUrl"), url.toString());
        return new ByteArrayInputStream(bytes(page));
    }

    private static byte[] bytes(String text) { return text.getBytes(StandardCharsets.UTF_8); }
    private static String sha(byte[] bytes) throws Exception {
        StringBuilder hex = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(bytes)) hex.append(String.format("%02x", b));
        return hex.toString();
    }
    private static byte[] zip(String... names) throws IOException {
        ByteArrayOutputStream stream = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(stream)) {
            for (String name : names) {
                zip.putNextEntry(new ZipEntry(name));
                zip.write(SAMPLE);
                zip.closeEntry();
            }
        }
        return stream.toByteArray();
    }
    private JSONObject args() throws Exception { return new JSONObject().put("modelId", "dc-s5"); }
    private JSONObject accept() throws Exception {
        return args().put("accepted", true).put("licenseId", restore.get(args()).getString("licenseId"));
    }
    interface Attempt { void run() throws Exception; }
    private static void rejects(String code, Attempt attempt) {
        OfficialRestore.Failure error = assertThrows(OfficialRestore.Failure.class, attempt::run);
        assertEquals("RESTORE_" + code, error.code);
    }
    private void assertNoCache() {
        String[] names = cache.getParent().toFile().list();
        assertNotNull(names);
        assertArrayEquals(new String[0], names);
    }

    @Test public void noRequestBeforeUserOpensRestoreAndNoPostForLicense() throws Exception {
        assertEquals(0, gets);
        JSONObject offer = restore.get(args());
        assertTrue(offer.getBoolean("ok"));
        assertFalse(offer.getBoolean("cached"));
        String text = offer.getString("licenseText");
        StringBuilder expected = new StringBuilder("End User License Agreement");
        for (int i = 1; i <= 17; i++) expected.append("\n\nArticle ").append(i).append("\nA & B");
        assertEquals(expected.toString(), text);
        assertEquals(2, gets);
        assertEquals(0, posts);
        assertNoCache();
    }

    @Test public void refusesUnsupportedModelsAndArbitraryNames() throws Exception {
        JSONObject invalid = args().put("modelId", "dc-s5d");
        rejects("MODEL", () -> restore.get(invalid));
        rejects("MODEL", () -> restore.fetch(invalid));
        rejects("MODEL", () -> restore.exportName(invalid));
        rejects("TARGET", () -> restore.exportName(args().put("kind", "elsewhere")));
        rejects("CACHE", () -> restore.exportName(args().put("kind", "upd")));
        assertEquals(0, posts + gets);
    }

    @Test public void demandsAffirmativeBooleanAndCurrentSingleUseOffer() throws Exception {
        rejects("LICENSE", () -> restore.fetch(args().put("accepted", true)));
        JSONObject previous = accept();
        JSONObject next = accept();
        rejects("LICENSE", () -> restore.fetch(previous));
        rejects("LICENSE", () -> restore.fetch(next.put("accepted", false)));
        rejects("LICENSE", () -> restore.fetch(next.put("accepted", "true")));
        assertEquals(0, posts);
        assertTrue(restore.fetch(next.put("accepted", true)).getBoolean("cached"));
        rejects("LICENSE", () -> restore.fetch(next));
        assertEquals(1, posts);
    }

    @Test public void changesInLicenseOrFormRequireFreshConsent() throws Exception {
        JSONObject first = accept();
        license = license.replace("Article 4", "Article 4 revision");
        rejects("LICENSE", () -> restore.fetch(first));
        JSONObject second = accept();
        page = page.replace("S5___V29.zip", "S5___V30.zip");
        rejects("SOURCE", () -> restore.fetch(second));
        assertEquals(0, posts);
    }

    @Test public void rejectsChangedLicenseLinksAndForms() {
        String valid = page;
        for (String bad : Arrays.asList(valid.replace("POST", "GET"), valid.replace("Accepted", "Other"),
                valid.replace("license_en.html", "terms.html"), valid.replace("download_s.cgi", "other.cgi"),
                valid.replace("<input type=submit", "</form><form><input type=submit"),
                valid.replace("type=submit", "type=submit formaction='alt.cgi'"),
                valid.replace("name='MODEL'", "name='MODEL' disabled"))) {
            page = bad;
            rejects("SOURCE", () -> restore.get(args()));
        }
        page = valid;
        license = license.replace("Article 17", "");
        rejects("LICENSE", () -> restore.get(args()));
        license = String.join("", Collections.nCopies(300, license + license));
        rejects("LICENSE", () -> restore.get(args()));
        assertEquals(0, posts);
    }

    @Test public void trustedHostRequiresHttpsAndStandardPort() throws Exception {
        String host = "av.jpn.support.panasonic.com";
        for (String url : Arrays.asList("http://" + host, "https://" + host + ".example.org",
                "https://example.org", "https://" + host + ":8080", "https://user@" + host)) {
            rejects("SOURCE", () -> OfficialRestoreSource.checked(URI.create(url)));
        }
        URI valid = URI.create("https://" + host);
        assertEquals(valid, OfficialRestoreSource.checked(valid));
    }

    @Test public void dismissesArchiveLengthAndDigestMismatchAndCleansTemporaryFiles() throws Exception {
        byte[] real = archive;
        for (int delta : new int[]{-1, 0, 1}) {
            archive = Arrays.copyOf(real, real.length + delta);
            if (delta == 0) archive[0] ^= 1;
            JSONObject agreement = accept();
            rejects("SOURCE", () -> restore.fetch(agreement));
            rejects("LICENSE", () -> restore.fetch(agreement));
            assertNoCache();
        }
    }

    @Test public void rejectsWrongEntryUnexpectedEntriesAndBadImage() throws Exception {
        for (byte[] bad : new byte[][]{zip("nested/" + BIN), zip(UPD), zip(BIN, UPD), bytes("other")}) {
            setArchive(bad);
            rejects("SOURCE", () -> restore.fetch(accept()));
            assertNoCache();
        }
        spec.put("fileBytes", SAMPLE.length + 1);
        setArchive(zip(BIN));
        rejects("SOURCE", () -> restore.fetch(accept()));
        spec.put("fileBytes", SAMPLE.length).put("fileSha256", sha(bytes("other")));
        setArchive(zip(BIN));
        rejects("SOURCE", () -> restore.fetch(accept()));
        assertNoCache();
    }

    @Test public void cacheRecheckedAcrossSessionsAndBeforeEachSave() throws Exception {
        restore.fetch(accept());
        OfficialRestore offline = new OfficialRestore(privateDir, spec, (uri, post, size) -> { throw new IOException(); });
        assertTrue(offline.get(args()).getBoolean("cached"));
        assertEquals(BIN, offline.exportName(args().put("kind", "bin")));
        Files.write(cache, new byte[SAMPLE.length]);
        rejects("CACHE", () -> offline.exportName(args().put("kind", "bin")));
        LocalTarget dest = new LocalTarget(BIN);
        rejects("CACHE", () -> offline.save(BIN, dest));
        assertFalse(dest.file.exists());
        rejects("NETWORK", () -> offline.get(args()));
        restore.fetch(accept());
        assertTrue(offline.get(args()).getBoolean("cached"));
        assertArrayEquals(SAMPLE, Files.readAllBytes(cache));
        assertArrayEquals(new String[]{BIN}, cache.getParent().toFile().list());
    }

    class LocalTarget implements OfficialRestore.Target {
        File file;
        FileOutputStream out;
        int reads;
        LocalTarget(String name) throws IOException { file = tmp.newFile(name); }
        public String name() { return file.getName(); }
        public long size() { return file.length(); }
        public FileOutputStream openEmpty() throws IOException {
            assertEquals(0L, file.length());
            out = new FileOutputStream(file);
            return out;
        }
        public InputStream read() throws IOException {
            reads++;
            if (out != null) assertFalse(out.getChannel().isOpen());
            return Files.newInputStream(file.toPath());
        }
        public void discard() { assertTrue(file.delete()); }
    }

    private void checkExports() throws Exception {
        assertTrue(restore.get(args()).getBoolean("cached"));
        for (String kind : new String[]{"upd", "bin"}) {
            String name = restore.exportName(args().put("kind", kind));
            assertEquals("upd".equals(kind) ? UPD : BIN, name);
            LocalTarget dest = new LocalTarget(name);
            JSONObject result = restore.save(name, dest);
            assertTrue(result.getBoolean("ok"));
            assertTrue(result.getBoolean("verified"));
            assertEquals(spec.getLong("fileBytes"), result.getLong("bytes"));
            assertEquals(spec.getString("fileSha256"), result.getString("sha256"));
            assertEquals(name, result.getString("name"));
            assertEquals(1, dest.reads);
            assertEquals(spec.getLong("fileBytes"), dest.file.length());
        }
    }

    @Test public void exportsBothNamesFromOneDownloadAndReadsBothAfterClose() throws Exception {
        restore.fetch(accept());
        int original = gets;
        checkExports();
        assertEquals(original, gets);
        assertEquals(1, posts);
    }

    @Test public void refusesRenamedOutputAndPreservesExistingData() throws Exception {
        restore.fetch(accept());
        LocalTarget renamed = new LocalTarget("S5___V29 (1).bin");
        rejects("TARGET", () -> restore.save(BIN, renamed));
        assertFalse(renamed.file.exists());
        LocalTarget existing = new LocalTarget(UPD);
        byte[] other = bytes("user content");
        Files.write(existing.file.toPath(), other);
        rejects("VERIFY", () -> restore.save(UPD, existing));
        assertArrayEquals(other, Files.readAllBytes(existing.file.toPath()));
        Files.write(existing.file.toPath(), SAMPLE);
        assertTrue(restore.save(UPD, existing).getBoolean("verified"));
        assertNull(existing.out);
    }

    @Test public void failedSyncOrReadbackDiscardsNewFile() throws Exception {
        restore.fetch(accept());
        LocalTarget sync = new LocalTarget(BIN) {
            @Override public FileOutputStream openEmpty() throws IOException {
                return new FileOutputStream(file) {
                    @Override public void flush() throws IOException { close(); }
                };
            }
        };
        rejects("TARGET", () -> restore.save(BIN, sync));
        assertFalse(sync.file.exists());
        assertEquals(0, sync.reads);
        LocalTarget damaged = new LocalTarget(UPD) {
            @Override public InputStream read() { return new ByteArrayInputStream(new byte[SAMPLE.length]); }
        };
        rejects("VERIFY", () -> restore.save(UPD, damaged));
        assertFalse(damaged.file.exists());
        assertArrayEquals(SAMPLE, Files.readAllBytes(cache));
    }

    @Test public void optionalLocalOfficialArchiveNeverUsesNetwork() throws Exception {
        String file = System.getenv("LUMIX_OFFICIAL_RESTORE_ZIP");
        Assume.assumeNotNull(file);
        spec = actualSpec();
        restore = new OfficialRestore(privateDir, spec, (uri, post, size) ->
                post == null ? mock(uri, null, size) : Files.newInputStream(Paths.get(file)));
        restore.fetch(accept());
        checkExports();
    }

    @Test public void optionalLiveLicenseReadNeverSubmitsForm() throws Exception {
        Assume.assumeTrue("1".equals(System.getenv("LUMIX_RESTORE_READ_LICENSE")));
        restore = new OfficialRestore(privateDir, actualSpec(), (uri, post, size) -> {
            assertNull(post);
            return OfficialRestoreSource.request(uri, null, 0, uri);
        });
        String text = restore.get(args()).getString("licenseText");
        assertTrue(text.startsWith("End User License Agreement\n"));
        assertTrue(text.contains("Article 17"));
        assertTrue(text.length() > 8000);
    }
}
