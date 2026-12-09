package tools.lumix.mobile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.Closeable;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Opaque file copy and read-only verification. Paths are relative to the selected tree. */
final class SdPackageFiles {
    private static final int MAX_BYTES = 3 * 1024 * 1024;

    static final class OpenedFile {
        final InputStream stream;
        final long listedSize;

        OpenedFile(InputStream stream, long listedSize) {
            this.stream = stream;
            this.listedSize = listedSize;
        }
    }

    interface Reader {
        // Return null only if the path doesn't exist. Throw on errors opening an existing file.
        OpenedFile read(String path) throws Exception;
    }

    interface Writer {
        Destination open(String path) throws Exception;
    }

    interface Destination extends Closeable {
        void write(byte[] bytes) throws IOException;
        void sync() throws IOException;
        void discardIfCreated();
    }

    static Destination destination(FileOutputStream out, Runnable discardIfCreated) {
        return new Destination() {
            @Override public void write(byte[] bytes) throws IOException {
                // Open without truncation. Remove an old tail only after writing the new bytes.
                out.getChannel().position(0);
                out.write(bytes);
                out.flush();
                if (out.getChannel().size() > bytes.length) out.getChannel().truncate(bytes.length);
            }
            @Override public void sync() throws IOException { out.getFD().sync(); }
            @Override public void close() throws IOException { out.close(); }
            @Override public void discardIfCreated() { discardIfCreated.run(); }
        };
    }

    static final class Failure extends IOException {
        final String code;
        final String path;

        Failure(String code, String path, Exception cause) {
            super((path.isEmpty() ? "" : path + " ") +
                    (cause.getMessage() == null ? cause.getClass().getSimpleName() : cause.getMessage()), cause);
            this.code = code;
            this.path = path;
        }
    }

    private static Map<String, byte[]> parse(String json, String code) throws Failure {
        Map<String, byte[]> files = new LinkedHashMap<>();
        Set<String> paths = new HashSet<>();
        String path = "";
        try {
            JSONArray list = new JSONArray(json);
            if (list.length() == 0 || list.length() > 64) throw new IOException("文件列表无效。");
            for (int i = 0; i < list.length(); ++i) {
                path = "";
                JSONObject file = list.getJSONObject(i);
                path = file.getString("path").replace('\\', '/');
                if ("S5_DK.BIN".equalsIgnoreCase(path)) path = "S5_DK.BIN";
                else if (!path.matches("(?:MODS|LUT)/[A-Za-z0-9_.-]{1,64}") || path.endsWith(".")) {
                    throw new IOException("文件名无效。");
                }
                if (!paths.add(path.toLowerCase(Locale.ROOT))) throw new IOException("重复的文件名。");
                if (!(file.get("base64") instanceof String)) throw new IOException("文件内容无效。");
                String encoded = file.getString("base64").replaceAll("[ \\t\\r\\n]", "");
                if (encoded.length() > ((MAX_BYTES + 2) / 3) * 4) throw new IOException("文件过大。");
                byte[] bytes = Base64.getDecoder().decode(encoded);
                if (bytes.length == 0 || bytes.length > MAX_BYTES) throw new IOException("文件大小异常。");
                files.put(path, bytes);
            }
        } catch (Exception e) {
            throw new Failure(code, path, e);
        }
        return files;
    }

    static JSONObject verify(String json, Reader reader) throws Exception {
        return verifyAll(parse(json, "SD_VERIFY"), reader).put("verifiedOnly", true);
    }

    static JSONObject copy(String json, Reader reader, Writer writer) throws Exception {
        Map<String, byte[]> files = parse(json, "SD_WRITE");
        for (Map.Entry<String, byte[]> file : files.entrySet()) {
            String path = file.getKey();
            byte[] expected = file.getValue();
            // A stale directory size should never prompt an overwrite of matching contents.
            if (matches(reader, path, expected, false)) continue;
            Destination destination = null;
            boolean checked = false;
            try {
                destination = writer.open(path);
                try (Destination out = destination) {
                    out.write(expected);
                    try {
                        out.sync();
                    } catch (Exception e) {
                        throw new Failure("SD_SYNC", path, e);
                    }
                }
                requireMatch(reader, path, expected);
                checked = true;
            } catch (Failure e) {
                throw e;
            } catch (Exception e) {
                throw new Failure("SD_WRITE", path, e);
            } finally {
                if (!checked && destination != null) destination.discardIfCreated();
            }
        }
        // Query every path again after closing the final write, including skipped files.
        return verifyAll(files, reader).put("verifiedOnly", false);
    }

    private static JSONObject verifyAll(Map<String, byte[]> files, Reader reader) throws Exception {
        int bytes = 0;
        for (Map.Entry<String, byte[]> file : files.entrySet()) {
            requireMatch(reader, file.getKey(), file.getValue());
            bytes += file.getValue().length;
        }
        return new JSONObject().put("ok", true).put("files", files.size()).put("bytes", bytes);
    }

    private static void requireMatch(Reader reader, String path, byte[] expected) throws Failure {
        if (!matches(reader, path, expected, true)) {
            throw new Failure("SD_VERIFY", path, new IOException("文件缺失或内容不一致。"));
        }
    }

    private static boolean matches(Reader reader, String path, byte[] expected, boolean checkSize) throws Failure {
        try {
            OpenedFile file = reader.read(path);
            if (file == null) return false;
            try (BufferedInputStream in = new BufferedInputStream(file.stream)) {
                for (byte value : expected) if (in.read() != (value & 0xff)) return false;
                if (in.read() != -1) return false;
                if (checkSize && file.listedSize >= 0 && file.listedSize != expected.length) {
                    throw new IOException("目录显示 " + file.listedSize + " 字节，应为 " + expected.length + " 字节。");
                }
                return true;
            }
        } catch (Exception e) {
            throw new Failure("SD_VERIFY", path, e);
        }
    }
}
