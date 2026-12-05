package tools.lumix.mobile;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Obtains a single, byte-identical official file for the two export names. */
final class OfficialRestore {
    static final class Failure extends IOException {
        final String code;
        Failure(String reason) { this(reason, null); }
        Failure(String reason, Throwable cause) {
            super("RESTORE_" + reason, cause);
            code = getMessage();
        }
    }

    interface Target {
        String name() throws IOException;
        long size() throws IOException;
        // Refuse to clobber nonempty content, even if a provider lists it as empty.
        FileOutputStream openEmpty() throws IOException;
        InputStream read() throws IOException;
        void discard();
    }

    private static final Object CACHE_LOCK = new Object();
    private final String modelId, fileName, recoveryName;
    private final Pin archivePin, imagePin;
    private final Path cache, zipPart, filePart;
    private final OfficialRestoreSource source;
    private String offeredId, offeredText;

    OfficialRestore(File privateDir, JSONObject spec, OfficialRestoreSource.Client client) throws Exception {
        modelId = spec.getString("modelId");
        fileName = spec.getString("fileName");
        recoveryName = spec.getString("recoveryName");
        if (!"dc-s5".equals(modelId) || !"2.9".equals(spec.getString("version"))
                || !"S5___V29.bin".equals(fileName) || !"MC801.upd".equals(recoveryName)) throw new Failure("SOURCE");
        archivePin = new Pin(spec.getLong("archiveBytes"), spec.getString("archiveSha256"));
        imagePin = new Pin(spec.getLong("fileBytes"), spec.getString("fileSha256"));
        source = new OfficialRestoreSource(spec, client);
        Path dir = privateDir.toPath().resolve("official-restore");
        cache = dir.resolve(fileName);
        zipPart = dir.resolve("archive.part");
        filePart = dir.resolve("image.part");
    }

    private void checkModel(JSONObject args) throws Failure {
        if (!modelId.equals(args.opt("modelId"))) throw new Failure("MODEL");
    }

    JSONObject get(JSONObject args) throws Exception {
        offeredId = offeredText = null;
        checkModel(args);
        synchronized (CACHE_LOCK) {
            prepareDir();
            if (cached()) return ready();
        }
        offeredText = source.agreement();
        offeredId = UUID.randomUUID().toString();
        return new JSONObject().put("ok", true).put("cached", false)
                .put("licenseText", offeredText).put("licenseId", offeredId);
    }

    JSONObject fetch(JSONObject args) throws Exception {
        checkModel(args);
        if (offeredId == null || !offeredId.equals(args.opt("licenseId"))
                || !Boolean.TRUE.equals(args.opt("accepted"))) throw new Failure("LICENSE");
        String acceptedText = offeredText;
        offeredId = offeredText = null;
        synchronized (CACHE_LOCK) {
            prepareDir();
            if (cached()) return ready();
            if (!acceptedText.equals(source.agreement())) throw new Failure("LICENSE");
            try {
                try (InputStream in = source.archive(); FileOutputStream out = new FileOutputStream(zipPart.toFile())) {
                    if (!archivePin.transfer(in, out)) throw new Failure("SOURCE");
                }
                try (ZipFile zip = new ZipFile(zipPart.toFile())) {
                    ZipEntry entry = zip.getEntry(fileName);
                    if (zip.size() != 1 || entry == null || entry.isDirectory()
                            || !fileName.equals(entry.getName()) || entry.getSize() != imagePin.size) throw new Failure("SOURCE");
                    try (InputStream in = zip.getInputStream(entry);
                         FileOutputStream out = new FileOutputStream(filePart.toFile())) {
                        if (!imagePin.transfer(in, out)) throw new Failure("SOURCE");
                        out.getFD().sync();
                    }
                }
                if (!imagePin.matches(filePart)) throw new Failure("CACHE");
                Files.move(filePart, cache, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                return ready();
            } catch (Failure problem) {
                throw problem;
            } catch (java.util.zip.ZipException problem) {
                throw new Failure("SOURCE", problem);
            } catch (IOException problem) {
                throw new Failure("CACHE", problem);
            } finally {
                cleanup();
            }
        }
    }

    private static JSONObject ready() throws Exception {
        return new JSONObject().put("ok", true).put("cached", true);
    }

    private void prepareDir() throws Failure {
        try {
            Files.createDirectories(cache.getParent());
            cleanup();
        } catch (IOException e) { throw new Failure("CACHE", e); }
    }

    private void cleanup() throws Failure {
        try {
            Files.deleteIfExists(zipPart);
            Files.deleteIfExists(filePart);
        } catch (IOException e) { throw new Failure("CACHE", e); }
    }

    private boolean cached() throws Failure {
        try {
            return !Files.notExists(cache) && imagePin.matches(cache);
        } catch (IOException e) { throw new Failure("CACHE", e); }
    }

    String exportName(JSONObject args) throws Failure {
        checkModel(args);
        String name;
        if ("bin".equals(args.opt("kind"))) name = fileName;
        else if ("upd".equals(args.opt("kind"))) name = recoveryName;
        else throw new Failure("TARGET");
        if (!cached()) throw new Failure("CACHE");
        return name;
    }

    JSONObject save(String name, Target target) throws Exception {
        if (!fileName.equals(name) && !recoveryName.equals(name)) throw new Failure("TARGET");
        boolean disposable = false, success = false;
        try {
            boolean exactName = name.equals(target.name());
            long size = target.size();
            if (size <= 0) {
                try (FileOutputStream out = target.openEmpty()) {
                    disposable = true;
                    if (!exactName) throw new Failure("TARGET");
                    try (InputStream in = openCache()) {
                        if (!imagePin.transfer(in, out)) throw new Failure("CACHE");
                    }
                    out.flush();
                    out.getFD().sync();
                }
            }
            if (!exactName) throw new Failure("TARGET");
            // Ask the provider again after closing the descriptor. A successful write
            // alone cannot establish that all the bytes are readable from the destination.
            try (InputStream in = target.read()) {
                if (!imagePin.transfer(in, null)) throw new Failure("VERIFY");
                size = target.size();
                if (!name.equals(target.name()) || (size >= 0 && size != imagePin.size)) throw new Failure("VERIFY");
            } catch (IOException e) { throw new Failure("VERIFY", e); }
            success = true;
            return new JSONObject().put("ok", true).put("verified", true)
                    .put("name", name).put("bytes", imagePin.size).put("sha256", imagePin.sha);
        } catch (Failure problem) {
            throw problem;
        } catch (IOException problem) {
            throw new Failure("TARGET", problem);
        } finally {
            if (disposable && !success) target.discard();
        }
    }

    private InputStream openCache() throws Failure {
        try { return Files.newInputStream(cache); }
        catch (IOException e) { throw new Failure("CACHE", e); }
    }

    private static final class Pin {
        final long size;
        final String sha;
        final byte[] bytes = new byte[32];

        Pin(long size, String sha) throws Failure {
            if (size <= 0 || size > 128L * 1024 * 1024 || !sha.matches("[0-9a-f]{64}")) throw new Failure("SOURCE");
            this.size = size;
            this.sha = sha;
            for (int i = 0; i < bytes.length; ++i) bytes[i] = (byte) Integer.parseInt(sha.substring(i*2, i*2+2), 16);
        }

        boolean matches(Path path) throws IOException {
            if (Files.size(path) != size) return false;
            try (InputStream in = Files.newInputStream(path)) { return transfer(in, null); }
        }

        boolean transfer(InputStream in, OutputStream out) throws IOException {
            MessageDigest md;
            try { md = MessageDigest.getInstance("SHA-256"); }
            catch (NoSuchAlgorithmException e) { throw new IOException(e); }
            long count = 0;
            byte[] buffer = new byte[65536];
            for (int n; (n = in.read(buffer)) != -1; ) {
                if (Thread.currentThread().isInterrupted()) throw new IOException("Interrupted");
                count += n;
                if (count > size) return false;
                md.update(buffer, 0, n);
                if (out != null) out.write(buffer, 0, n);
            }
            return count == size && MessageDigest.isEqual(bytes, md.digest());
        }
    }
}
