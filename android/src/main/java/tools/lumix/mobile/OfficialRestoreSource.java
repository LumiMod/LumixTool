package tools.lumix.mobile;

import static tools.lumix.mobile.OfficialRestore.Failure;

import org.json.JSONObject;
import org.jsoup.Jsoup;
import org.jsoup.nodes.Document;
import org.jsoup.nodes.Element;
import org.jsoup.nodes.Node;
import org.jsoup.nodes.TextNode;
import org.jsoup.select.Elements;
import org.jsoup.select.NodeVisitor;

import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

/** Native HTTPS requests to the official license page and its download form. */
final class OfficialRestoreSource {
    private static final String HOST = "av.jpn.support.panasonic.com";
    private static final int PAGE_LIMIT = 256 * 1024;

    interface Client {
        InputStream open(URI uri, String post, long archiveBytes) throws IOException;
    }

    private final Client client;
    private final URI page, license, form;
    private final String archiveName;
    private final long archiveBytes;

    OfficialRestoreSource(JSONObject spec, Client client) throws Exception {
        page = checked(URI.create(spec.getString("licensePageUrl")));
        license = checked(URI.create(spec.getString("licenseUrl")));
        form = checked(URI.create(spec.getString("formUrl")));
        archiveName = spec.getString("archiveName");
        archiveBytes = spec.getLong("archiveBytes");
        if (!"S5___V29.zip".equals(archiveName)) throw new Failure("SOURCE");
        this.client = client != null ? client : (uri, post, size) -> request(uri, post, size, page);
    }

    String agreement() throws Failure {
        Document doc = html(page);
        Elements frames = doc.select("iframe");
        if (!doc.select("base").isEmpty() || frames.size() != 1
                || !license.toString().equals(frames.first().absUrl("src"))
                || doc.select("form[method=post]").size() != 1) throw new Failure("SOURCE");
        Elements models = doc.select("input[name=MODEL]");
        if (models.size() != 1) throw new Failure("SOURCE");
        Element model = models.first();
        Element submitForm = model.closest("form");
        if (submitForm == null || !form.toString().equals(submitForm.absUrl("action"))
                || !"post".equalsIgnoreCase(submitForm.attr("method"))
                || submitForm.select("input[name]").size() != 2
                || !"hidden".equalsIgnoreCase(model.attr("type")) || !"MODEL".equals(model.attr("name"))
                || !archiveName.equals(model.attr("value")) || model.hasAttr("disabled") || model.hasAttr("form")) {
            throw new Failure("SOURCE");
        }
        Elements submits = submitForm.select("input[type=submit][name=submit]");
        if (submits.size() != 1 || !"submit".equals(submits.first().attr("name"))
                || !"Accepted".equals(submits.first().attr("value"))
                || submits.first().hasAttr("disabled") || submits.first().hasAttr("form")
                || submits.first().hasAttr("formmethod") || submits.first().hasAttr("formaction")) {
            throw new Failure("SOURCE");
        }
        Element body = html(license).body();
        if (!"End User License Agreement".equals(body.select("h1").text())) throw new Failure("LICENSE");
        body.select("script, style, noscript, template").remove();
        StringBuilder text = new StringBuilder();
        body.traverse(new NodeVisitor() {
            @Override public void head(Node node, int depth) {
                if (node instanceof TextNode) text.append(((TextNode) node).text());
                if ("br".equals(node.nodeName())) text.append('\n');
            }
            @Override public void tail(Node node, int depth) {
                if (node instanceof Element && ((Element) node).isBlock()) text.append("\n\n");
            }
        });
        String result = text.toString().replaceAll("[\\t \\xA0]+", " ")
                .replaceAll(" *\n *", "\n").replaceAll("\n{3,}", "\n\n").trim();
        for (int i = 1; i <= 17; i++) {
            if (!Pattern.compile("(?m)^Article " + i + "\\b").matcher(result).find()) throw new Failure("LICENSE");
        }
        return result;
    }

    InputStream archive() throws Failure {
        return open(form, "MODEL=" + archiveName + "&submit=Accepted", archiveBytes);
    }

    private InputStream open(URI uri, String post, long size) throws Failure {
        try {
            return client.open(uri, post, size);
        } catch (Failure problem) {
            throw problem;
        } catch (IOException problem) {
            throw new Failure("NETWORK", problem);
        }
    }

    private Document html(URI uri) throws Failure {
        byte[] bytes;
        try (InputStream in = open(uri, null, 0)) {
            ByteArrayOutputStream content = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            for (int n; (n = in.read(buffer)) != -1; ) {
                if (content.size() + n > PAGE_LIMIT) throw new Failure("LICENSE");
                content.write(buffer, 0, n);
            }
            bytes = content.toByteArray();
        } catch (Failure problem) {
            throw problem;
        } catch (IOException problem) {
            throw new Failure("NETWORK", problem);
        }
        try {
            String raw = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
            if (!raw.toLowerCase(Locale.ROOT).contains("</body>")) throw new Failure("LICENSE");
            return Jsoup.parse(raw, uri.toString());
        } catch (IOException problem) {
            throw new Failure("LICENSE", problem);
        }
    }

    static URI checked(URI uri) throws Failure {
        if (!"https".equalsIgnoreCase(uri.getScheme()) || !HOST.equalsIgnoreCase(uri.getHost())
                || uri.getRawUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)
                || uri.getRawFragment() != null) throw new Failure("SOURCE");
        return uri;
    }

    static InputStream request(URI uri, String post, long archiveBytes, URI page) throws IOException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(archiveBytes == 0 ? 60 : 900);
        for (int i = 0; i <= 4; i++) {
            checkTime(deadline);
            HttpsURLConnection conn = (HttpsURLConnection) checked(uri).toURL().openConnection();
            boolean handedOff = false;
            try {
                conn.setUseCaches(false);
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(30000);
                conn.setRequestProperty("Accept-Encoding", "identity");
                if (post != null) {
                    conn.setRequestMethod("POST");
                    conn.setRequestProperty("Referer", page.toString());
                    conn.setRequestProperty("Origin", "https://" + HOST);
                    conn.setDoOutput(true);
                    byte[] encoded = post.getBytes(StandardCharsets.US_ASCII);
                    conn.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                    conn.setFixedLengthStreamingMode(encoded.length);
                    try (OutputStream out = conn.getOutputStream()) { out.write(encoded); }
                }
                int status = conn.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String location = conn.getHeaderField("Location");
                    if (archiveBytes == 0 || location == null || location.isEmpty()
                            || (post != null && (status == 307 || status == 308))) throw new Failure("SOURCE");
                    try { uri = checked(uri.resolve(location)); }
                    catch (IllegalArgumentException e) { throw new Failure("SOURCE", e); }
                    post = null;
                    continue;
                }
                if (status != 200) throw new Failure("NETWORK");
                long length = conn.getContentLengthLong();
                if (archiveBytes > 0 && length >= 0 && length != archiveBytes) throw new Failure("SOURCE");
                if (archiveBytes == 0 && length > PAGE_LIMIT) throw new Failure("LICENSE");
                InputStream in = conn.getInputStream();
                handedOff = true;
                return new FilterInputStream(in) {
                    @Override public int read(byte[] buf, int off, int len) throws IOException {
                        checkTime(deadline);
                        try { return super.read(buf, off, len); }
                        catch (IOException e) { throw new Failure("NETWORK", e); }
                    }
                    @Override public void close() throws IOException {
                        try { super.close(); } finally { conn.disconnect(); }
                    }
                };
            } finally {
                if (!handedOff) conn.disconnect();
            }
        }
        throw new Failure("SOURCE");
    }

    private static void checkTime(long deadline) throws Failure {
        if (Thread.currentThread().isInterrupted() || deadline - System.nanoTime() <= 0) throw new Failure("NETWORK");
    }
}
