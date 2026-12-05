package tools.lumix.mobile;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;

/** Owns the request across the destination picker. Pending fields belong to
 * the UI thread, and all license, cache and document I/O to the worker. */
final class OfficialRestoreBridge {
    static final int SAVE = 8;
    private static final String GET = "getOfficialRestore";
    private static final String FETCH = "fetchOfficialRestore";
    private static final String EXPORT = "saveOfficialRestore";
    private final Activity activity;
    private final BiConsumer<String, JSONObject> resolve;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private OfficialRestore restore;
    private String pendingId, pendingName;

    OfficialRestoreBridge(Activity activity, BiConsumer<String, JSONObject> resolve) {
        this.activity = activity;
        this.resolve = resolve;
    }

    boolean invoke(String id, String method, String json) {
        if (!GET.equals(method) && !FETCH.equals(method) && !EXPORT.equals(method)) return false;
        activity.runOnUiThread(() -> {
            if (worker.isShutdown() || id == null || id.isEmpty()) return;
            if (pendingId != null) {
                resolve.accept(id, failure(null, "BUSY"));
                return;
            }
            pendingId = id;
            worker.execute(() -> {
                try {
                    JSONObject args = new JSONObject(json);
                    if (restore == null) restore = load();
                    if (GET.equals(method)) finish(restore.get(args));
                    else if (FETCH.equals(method)) finish(restore.fetch(args));
                    else choose(restore.exportName(args));
                } catch (Exception e) { finish(failure(e, "SOURCE")); }
            });
        });
        return true;
    }

    private OfficialRestore load() throws Exception {
        try (InputStream in = activity.getAssets().open("official-restore.json")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buf = new byte[1024];
            for (int n; (n = in.read(buf)) >= 0; ) bytes.write(buf, 0, n);
            JSONObject spec = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            return new OfficialRestore(activity.getNoBackupFilesDir(), spec, null);
        }
    }

    private void choose(String name) {
        activity.runOnUiThread(() -> {
            if (worker.isShutdown()) return;
            pendingName = name;
            try {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, name)
                        .putExtra(Intent.EXTRA_LOCAL_ONLY, true);
                activity.startActivityForResult(intent, SAVE);
            } catch (Exception e) { finish(failure(e, "TARGET")); }
        });
    }

    void onResult(int code, Intent data) {
        String name = pendingName;
        if (worker.isShutdown() || name == null) return;
        pendingName = null;
        if (code != Activity.RESULT_OK) {
            JSONObject cancelled = new JSONObject();
            try { cancelled.put("canceled", true); } catch (Exception ignored) {}
            finish(cancelled);
            return;
        }
        Uri uri = data == null ? null : data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            finish(failure(null, "TARGET"));
            return;
        }
        worker.execute(() -> {
            try { finish(restore.save(name, new Document(activity.getContentResolver(), uri))); }
            catch (Exception e) { finish(failure(e, "TARGET")); }
        });
    }

    private static JSONObject failure(Exception problem, String reason) {
        String code = problem instanceof OfficialRestore.Failure
                ? ((OfficialRestore.Failure) problem).code : "RESTORE_" + reason;
        JSONObject result = new JSONObject();
        try { result.put("ok", false).put("code", code); } catch (Exception ignored) {}
        return result;
    }

    private void finish(JSONObject result) {
        activity.runOnUiThread(() -> {
            if (worker.isShutdown()) return;
            String id = pendingId;
            pendingId = pendingName = null;
            resolve.accept(id, result);
        });
    }

    void close() {
        worker.shutdownNow();
    }

    private static final class Document implements OfficialRestore.Target {
        private final ContentResolver resolver;
        private final Uri uri;
        Document(ContentResolver resolver, Uri uri) {
            this.resolver = resolver;
            this.uri = uri;
        }

        @Override public String name() throws IOException {
            try (Cursor row = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (row == null || !row.moveToFirst()) throw new IOException();
                return row.getString(row.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME));
            }
        }

        @Override public long size() throws IOException {
            try (Cursor row = resolver.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
                if (row == null || !row.moveToFirst()) throw new IOException();
                int size = row.getColumnIndex(OpenableColumns.SIZE);
                return size == -1 || row.isNull(size) ? -1 : row.getLong(size);
            }
        }

        @Override public FileOutputStream openEmpty() throws IOException {
            ParcelFileDescriptor fd = resolver.openFileDescriptor(uri, "rw");
            if (fd == null) throw new IOException();
            if (fd.getStatSize() != 0) {
                fd.close();
                throw new IOException();
            }
            return new ParcelFileDescriptor.AutoCloseOutputStream(fd);
        }

        @Override public InputStream read() throws IOException {
            InputStream in = resolver.openInputStream(uri);
            if (in == null) throw new IOException();
            return in;
        }

        @Override public void discard() {
            try { DocumentsContract.deleteDocument(resolver, uri); } catch (Exception ignored) {}
        }
    }
}
