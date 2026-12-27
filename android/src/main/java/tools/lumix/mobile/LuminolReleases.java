package tools.lumix.mobile;

import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletionService;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

final class LuminolReleases {
    private static final Pattern REPO_RE = Pattern.compile("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$");
    private static final Pattern TAG_RE = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");
    private static final Pattern SD_ZIP_RE = Pattern.compile("^luminol-sd-.+\\.zip$", Pattern.CASE_INSENSITIVE);
    private static final Pattern S5P_ENTRY_RE = Pattern.compile("^MODS/([A-Za-z0-9_]{1,8}\\.s5p)$", Pattern.CASE_INSENSITIVE);
    private static final Pattern S5P_NAME_RE = Pattern.compile("^[A-Za-z0-9_]{1,8}\\.s5p$", Pattern.CASE_INSENSITIVE);
    private static final Pattern SHA_LINE_RE = Pattern.compile("^([a-fA-F0-9]{64})\\s+[*]?(.+)$");

    private static final String DEFAULT_GITHUB_REPO = "LumiMod/Luminol";
    private static final int MAX_JSON_BYTES = 2 * 1024 * 1024;
    private static final int MAX_ZIP_BYTES = 16 * 1024 * 1024;
    private static final int MAX_ENTRY_BYTES = 4 * 1024 * 1024;
    private static final int MAX_TOTAL_UNZIPPED = 16 * 1024 * 1024;
    private static final int MAX_ZIP_ENTRIES = 128;

    private LuminolReleases() {}

    static JSONObject listReleases(String sourceId, String repoOverride, JSONObject repos) {
        if ("github".equals(sourceId) || "gitee".equals(sourceId)) {
            String repo = (repoOverride != null && !repoOverride.trim().isEmpty())
                    ? repoOverride
                    : (repos != null ? repos.optString(sourceId, "") : "");
            return listSingleSource(sourceId, repo);
        }
        List<String[]> candidates = resolveCandidates(repoOverride, repos);
        if (candidates.isEmpty()) {
            return errorJson("LUMINOL_NOT_CONFIGURED", "未配置可用的发布源仓库地址。");
        }
        if (candidates.size() == 1) {
            return listSingleSource(candidates.get(0)[0], candidates.get(0)[1]);
        }
        ExecutorService pool = Executors.newFixedThreadPool(candidates.size());
        try {
            CompletionService<JSONObject> cs = new ExecutorCompletionService<>(pool);
            for (final String[] c : candidates) {
                cs.submit(() -> listSingleSource(c[0], c[1]));
            }
            JSONObject firstOkEmpty = null;
            JSONObject lastFailure = null;
            for (int i = 0; i < candidates.size(); i++) {
                try {
                    Future<JSONObject> f = cs.take();
                    JSONObject res = f.get();
                    if (res != null && res.optBoolean("ok", false)) {
                        JSONArray rels = res.optJSONArray("releases");
                        if (rels != null && rels.length() > 0) {
                            return res;
                        }
                        if (firstOkEmpty == null) firstOkEmpty = res;
                    } else if (res != null) {
                        lastFailure = res;
                    }
                } catch (Exception e) {
                    lastFailure = errorJson("LUMINOL_NETWORK", e.getMessage() != null ? e.getMessage() : e.toString());
                }
            }
            return firstOkEmpty != null ? firstOkEmpty
                    : (lastFailure != null ? lastFailure : errorJson("LUMINOL_NETWORK", "所有镜像源均不可用。"));
        } finally {
            pool.shutdownNow();
        }
    }

    private static List<String[]> resolveCandidates(String repoOverride, JSONObject repos) {
        List<String[]> list = new ArrayList<>();
        String ghRepo = repos != null ? repos.optString("github", "").trim() : "";
        if (ghRepo.isEmpty()) ghRepo = DEFAULT_GITHUB_REPO;
        if (REPO_RE.matcher(ghRepo).matches()) {
            list.add(new String[]{"github", ghRepo});
        }
        String giteeRepo = repos != null ? repos.optString("gitee", "").trim() : "";
        if (giteeRepo.isEmpty() && repoOverride != null) giteeRepo = repoOverride.trim();
        if (REPO_RE.matcher(giteeRepo).matches()) {
            list.add(new String[]{"gitee", giteeRepo});
        }
        return list;
    }

    private static JSONObject listSingleSource(String provider, String repoOverride) {
        long startedAt = System.currentTimeMillis();
        try {
            String repo = resolveRepo(provider, repoOverride);
            String url = "gitee".equals(provider)
                    ? "https://gitee.com/api/v5/repos/" + repo + "/releases?page=1&per_page=20&direction=desc"
                    : "https://api.github.com/repos/" + repo + "/releases?per_page=20";
            String accept = "github".equals(provider) ? "application/vnd.github+json" : "application/json";
            byte[] raw = fetchBytes(url, provider, MAX_JSON_BYTES, 25_000, accept);
            JSONArray rawList = new JSONArray(new String(raw, StandardCharsets.UTF_8));
            JSONArray releases = normalizeReleaseList(provider, rawList, repo);
            long latencyMs = Math.max(1L, System.currentTimeMillis() - startedAt);
            return new JSONObject()
                    .put("ok", true)
                    .put("source", provider)
                    .put("repo", repo)
                    .put("latencyMs", latencyMs)
                    .put("releases", releases);
        } catch (ReleaseException e) {
            return errorJson(e.code, e.getMessage());
        } catch (Exception e) {
            return errorJson("LUMINOL_NETWORK", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    static JSONObject fetchRelease(String sourceId, String repoOverride, JSONObject repos, String rawTag, JSONObject providedRelease, File cacheRoot) {
        String tag = validateTag(rawTag != null && !rawTag.isEmpty()
                ? rawTag
                : (providedRelease != null ? providedRelease.optString("tag", "") : ""));
        if (tag.isEmpty()) return errorJson("LUMINOL_SOURCE", "版本号无效。");

        if ("github".equals(sourceId) || "gitee".equals(sourceId)) {
            String repo = (repoOverride != null && !repoOverride.trim().isEmpty())
                    ? repoOverride
                    : (repos != null ? repos.optString(sourceId, "") : "");
            return fetchSingleSource(sourceId, repo, tag, providedRelease, cacheRoot, -1L);
        }

        List<String[]> candidates = resolveCandidates(repoOverride, repos);
        if (candidates.isEmpty()) {
            return errorJson("LUMINOL_NOT_CONFIGURED", "未配置可用的发布源仓库地址。");
        }
        if (candidates.size() == 1) {
            return fetchSingleSource(candidates.get(0)[0], candidates.get(0)[1], tag, null, cacheRoot, -1L);
        }

        ExecutorService pool = Executors.newFixedThreadPool(candidates.size());
        try {
            CompletionService<JSONObject> cs = new ExecutorCompletionService<>(pool);
            for (final String[] c : candidates) {
                cs.submit(() -> listSingleSource(c[0], c[1]));
            }
            JSONObject lastError = null;
            for (int i = 0; i < candidates.size(); i++) {
                try {
                    JSONObject listed = cs.take().get();
                    if (listed == null || !listed.optBoolean("ok", false)) {
                        if (listed != null) lastError = listed;
                        continue;
                    }
                    JSONObject rel = findTag(listed.optJSONArray("releases"), tag);
                    if (rel == null) continue;
                    String winSource = listed.optString("source", "github");
                    String winRepo = listed.optString("repo", "");
                    long latencyMs = listed.optLong("latencyMs", -1L);
                    JSONObject pkg = fetchSingleSource(winSource, winRepo, tag, rel, cacheRoot, latencyMs);
                    if (pkg.optBoolean("ok", false)) {
                        return pkg;
                    }
                    lastError = pkg;
                } catch (Exception e) {
                    lastError = errorJson("LUMINOL_NETWORK", e.getMessage() != null ? e.getMessage() : e.toString());
                }
            }
            return lastError != null ? lastError : errorJson("LUMINOL_NOT_FOUND", "未找到版本 " + tag + "。");
        } finally {
            pool.shutdownNow();
        }
    }

    private static JSONObject findTag(JSONArray arr, String tag) {
        if (arr == null) return null;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject item = arr.optJSONObject(i);
            if (item != null && tag.equals(item.optString("tag", ""))) return item;
        }
        return null;
    }

    private static JSONObject fetchSingleSource(String provider, String repoOverride, String tag, JSONObject providedRelease, File cacheRoot, long probedLatencyMs) {
        try {
            String repo = resolveRepo(provider, repoOverride);
            long latencyMs = probedLatencyMs;
            JSONObject rel = providedRelease;
            if (rel == null || rel.optJSONObject("sdZipAsset") == null || rel.optJSONObject("sdZipAsset").optString("url", "").isEmpty()) {
                JSONObject listed = listSingleSource(provider, repo);
                if (!listed.optBoolean("ok", false)) return listed;
                latencyMs = listed.optLong("latencyMs", -1L);
                rel = findTag(listed.optJSONArray("releases"), tag);
                if (rel == null) throw new ReleaseException("LUMINOL_NOT_FOUND", "未找到版本 " + tag + "。");
            }

            JSONObject sdZipAsset = rel.optJSONObject("sdZipAsset");
            JSONObject manifestAsset = rel.optJSONObject("manifestAsset");
            JSONObject sha256Asset = rel.optJSONObject("sha256Asset");
            if (sdZipAsset == null || sdZipAsset.optString("url", "").isEmpty()) {
                throw new ReleaseException("LUMINOL_NOT_FOUND", "Release 缺少 SD 压缩包。");
            }

            String safeRepo = repo.replaceAll("[^A-Za-z0-9._-]+", "_");
            File relCacheDir = cacheRoot != null
                    ? new File(new File(new File(cacheRoot, "luminol"), provider + "-" + safeRepo), tag)
                    : null;

            Map<String, String> sumsMap = null;
            if (sha256Asset != null && !sha256Asset.optString("url", "").isEmpty()) {
                File sumsFile = relCacheDir != null ? new File(relCacheDir, "SHA256SUMS.txt") : null;
                byte[] sumsBytes = readFileOrNull(sumsFile);
                if (sumsBytes == null) {
                    sumsBytes = fetchBytes(sha256Asset.optString("url"), provider, 256 * 1024, 25_000, "*/*");
                    writeAtomicQuietly(sumsFile, sumsBytes);
                }
                sumsMap = parseSha256Sums(new String(sumsBytes, StandardCharsets.UTF_8));
            }

            String zipName = sdZipAsset.optString("name", "luminol-sd.zip");
            String expectedZipSha = sumsMap != null ? sumsMap.get(zipName.toLowerCase(Locale.ROOT)) : null;
            File zipCacheFile = relCacheDir != null ? new File(relCacheDir, zipName) : null;
            byte[] zipBytes = null;
            boolean cached = false;
            byte[] diskZip = readFileOrNull(zipCacheFile);
            if (diskZip != null && (expectedZipSha == null || expectedZipSha.equalsIgnoreCase(sha256Hex(diskZip)))) {
                zipBytes = diskZip;
                cached = true;
            }
            if (zipBytes == null) {
                zipBytes = fetchBytes(sdZipAsset.optString("url"), provider, MAX_ZIP_BYTES, 90_000, "*/*");
                if (expectedZipSha != null && !expectedZipSha.equalsIgnoreCase(sha256Hex(zipBytes))) {
                    throw new ReleaseException("LUMINOL_VERIFY", "SHA-256 校验失败: " + zipName);
                }
                writeAtomicQuietly(zipCacheFile, zipBytes);
            }

            JSONObject manifestJson = null;
            if (manifestAsset != null && !manifestAsset.optString("url", "").isEmpty()) {
                String manifestName = manifestAsset.optString("name", "mod_manifest.json");
                String expectedManifestSha = sumsMap != null ? sumsMap.get(manifestName.toLowerCase(Locale.ROOT)) : null;
                File manifestCacheFile = relCacheDir != null ? new File(relCacheDir, "mod_manifest.json") : null;
                byte[] manifestBytes = readFileOrNull(manifestCacheFile);
                if (manifestBytes != null && expectedManifestSha != null && !expectedManifestSha.equalsIgnoreCase(sha256Hex(manifestBytes))) {
                    manifestBytes = null;
                }
                if (manifestBytes == null) {
                    try {
                        manifestBytes = fetchBytes(manifestAsset.optString("url"), provider, MAX_JSON_BYTES, 25_000, "application/json");
                        if (expectedManifestSha != null && !expectedManifestSha.equalsIgnoreCase(sha256Hex(manifestBytes))) {
                            throw new ReleaseException("LUMINOL_VERIFY", "SHA-256 校验失败: mod_manifest.json");
                        }
                        writeAtomicQuietly(manifestCacheFile, manifestBytes);
                    } catch (ReleaseException e) {
                        if ("LUMINOL_VERIFY".equals(e.code)) throw e;
                        manifestBytes = null;
                    }
                }
                if (manifestBytes != null) {
                    try {
                        manifestJson = new JSONObject(new String(manifestBytes, StandardCharsets.UTF_8));
                    } catch (Exception ignored) {
                        manifestJson = null;
                    }
                }
            }

            JSONObject pkg = buildReleasePackage(provider, repo, tag, zipBytes, manifestJson, expectedZipSha != null, cached);
            if (latencyMs > 0) pkg.put("latencyMs", latencyMs);
            return pkg;
        } catch (ReleaseException e) {
            return errorJson(e.code, e.getMessage());
        } catch (Exception e) {
            return errorJson("LUMINOL_NETWORK", e.getMessage() != null ? e.getMessage() : e.toString());
        }
    }

    private static String resolveRepo(String provider, String repoOverride) throws ReleaseException {
        String candidate = repoOverride != null ? repoOverride.trim() : "";
        if (candidate.isEmpty() && "github".equals(provider)) {
            candidate = DEFAULT_GITHUB_REPO;
        }
        if (!REPO_RE.matcher(candidate).matches()) {
            throw new ReleaseException(
                    "LUMINOL_NOT_CONFIGURED",
                    "gitee".equals(provider) ? "尚未配置 Gitee 仓库地址（owner/repo）。" : "GitHub 仓库地址配置无效。"
            );
        }
        return candidate;
    }

    private static String validateTag(String raw) {
        String value = raw != null ? raw.trim() : "";
        if (value.isEmpty() || value.contains("..") || !TAG_RE.matcher(value).matches()) return "";
        return value;
    }

    private static boolean isAllowedUrl(String href, String provider) {
        try {
            URI uri = new URI(href);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            if (uri.getUserInfo() != null) return false;
            String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
            if ("github".equals(provider)) {
                return "api.github.com".equals(host)
                        || "github.com".equals(host)
                        || host.endsWith(".githubusercontent.com");
            }
            if ("gitee".equals(provider)) {
                return "gitee.com".equals(host) || host.endsWith(".gitee.com");
            }
            return false;
        } catch (Exception e) {
            return false;
        }
    }

    private static byte[] fetchBytes(String initialUrl, String provider, int maxBytes, int timeoutMs, String accept) throws ReleaseException {
        String current = initialUrl;
        for (int hop = 0; hop < 6; hop++) {
            if (!isAllowedUrl(current, provider)) {
                throw new ReleaseException("LUMINOL_SOURCE", "不允许访问的下载地址: " + current);
            }
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(current).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setRequestMethod("GET");
                conn.setRequestProperty("Accept", accept);
                conn.setRequestProperty("User-Agent", "LumixTool-Luminol-Updater/1.0");
                int status = conn.getResponseCode();
                if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                    String location = conn.getHeaderField("Location");
                    if (location == null || location.trim().isEmpty()) {
                        throw new ReleaseException("LUMINOL_NETWORK", "重定向缺少目标地址。");
                    }
                    current = new URL(new URL(current), location).toString();
                    continue;
                }
                if (status < 200 || status >= 300) {
                    String code = status == 404 ? "LUMINOL_NOT_FOUND" : status == 403 ? "LUMINOL_RATE_LIMIT" : "LUMINOL_NETWORK";
                    throw new ReleaseException(code, "HTTP " + status);
                }
                try (InputStream in = conn.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[16384];
                    int total = 0;
                    int read;
                    while ((read = in.read(buf)) >= 0) {
                        total += read;
                        if (total > maxBytes) {
                            throw new ReleaseException("LUMINOL_VERIFY", "下载文件超出大小限制。");
                        }
                        out.write(buf, 0, read);
                    }
                    return out.toByteArray();
                }
            } catch (ReleaseException e) {
                throw e;
            } catch (IOException e) {
                throw new ReleaseException("LUMINOL_NETWORK", e.getMessage() != null ? e.getMessage() : "网络请求失败。");
            } finally {
                if (conn != null) conn.disconnect();
            }
        }
        throw new ReleaseException("LUMINOL_NETWORK", "重定向次数过多。");
    }

    private static JSONArray normalizeReleaseList(String provider, JSONArray rawList, String repo) throws Exception {
        JSONArray out = new JSONArray();
        for (int i = 0; i < rawList.length(); i++) {
            JSONObject rel = rawList.optJSONObject(i);
            if (rel == null || rel.optBoolean("draft", false)) continue;
            String tag = validateTag(rel.optString("tag_name", ""));
            if (tag.isEmpty()) continue;
            JSONArray assets = rel.optJSONArray("assets");
            JSONObject sdZip = null;
            JSONObject manifest = null;
            JSONObject sha256 = null;
            if (assets != null) {
                for (int j = 0; j < assets.length(); j++) {
                    JSONObject a = assets.optJSONObject(j);
                    if (a == null) continue;
                    String name = a.optString("name", "").trim();
                    String url = a.optString("browser_download_url", "").trim();
                    long size = a.optLong("size", 0);
                    if (name.isEmpty() || url.isEmpty() || !isAllowedUrl(url, provider)) continue;
                    JSONObject norm = new JSONObject().put("name", name).put("url", url).put("size", size);
                    if (SD_ZIP_RE.matcher(name).matches()) sdZip = norm;
                    else if ("mod_manifest.json".equalsIgnoreCase(name)) manifest = norm;
                    else if ("sha256sums.txt".equalsIgnoreCase(name)) sha256 = norm;
                }
            }
            if (sdZip == null) continue;
            String name = rel.optString("name", "").trim();
            if (name.isEmpty()) name = "Luminol " + tag;
            String publishedAt = rel.optString("published_at", "");
            if (publishedAt.isEmpty()) publishedAt = rel.optString("created_at", "");
            String htmlUrl = rel.optString("html_url", "");
            if (htmlUrl.isEmpty()) {
                htmlUrl = ("gitee".equals(provider) ? "https://gitee.com/" : "https://github.com/")
                        + repo + "/releases/tag/" + tag;
            }
            JSONObject item = new JSONObject()
                    .put("tag", tag)
                    .put("name", name)
                    .put("publishedAt", publishedAt)
                    .put("prerelease", rel.optBoolean("prerelease", false))
                    .put("htmlUrl", htmlUrl)
                    .put("sdZipAsset", sdZip);
            if (manifest != null) item.put("manifestAsset", manifest);
            if (sha256 != null) item.put("sha256Asset", sha256);
            out.put(item);
        }
        return out;
    }

    private static Map<String, String> parseSha256Sums(String text) {
        Map<String, String> map = new HashMap<>();
        if (text == null) return map;
        for (String rawLine : text.split("\\r?\\n")) {
            String line = rawLine.trim();
            if (line.isEmpty() || line.startsWith("#")) continue;
            Matcher m = SHA_LINE_RE.matcher(line);
            if (!m.matches()) continue;
            String path = m.group(2).trim().replace('\\', '/');
            int slash = path.lastIndexOf('/');
            String base = slash >= 0 ? path.substring(slash + 1) : path;
            if (!base.isEmpty()) {
                map.put(base.toLowerCase(Locale.ROOT), m.group(1).toLowerCase(Locale.ROOT));
            }
        }
        return map;
    }

    private static Set<String> parseModListTxt(String text) {
        Set<String> active = new HashSet<>();
        if (text == null) return active;
        for (String rawLine : text.split("\\r?\\n")) {
            int hash = rawLine.indexOf('#');
            String cleaned = (hash >= 0 ? rawLine.substring(0, hash) : rawLine).trim();
            if (S5P_NAME_RE.matcher(cleaned).matches()) {
                active.add(cleaned.toLowerCase(Locale.ROOT));
            }
        }
        return active;
    }

    private static JSONObject buildReleasePackage(
            String source, String repo, String tag, byte[] zipBytes,
            JSONObject manifestJson, boolean verified, boolean cached) throws Exception {
        byte[] coreBuf = null;
        String listTxt = "";
        Map<String, byte[]> s5pBytes = new HashMap<>();
        Map<String, String> s5pNames = new HashMap<>();

        int entryCount = 0;
        int totalUnzipped = 0;
        try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                entryCount++;
                if (entryCount > MAX_ZIP_ENTRIES) {
                    throw new ReleaseException("LUMINOL_VERIFY", "ZIP 条目数超出限制。");
                }
                if (entry.isDirectory()) continue;
                String norm = entry.getName().replace('\\', '/').replaceAll("^/+", "");
                if (norm.isEmpty() || norm.contains("..")) {
                    throw new ReleaseException("LUMINOL_VERIFY", "ZIP 包含非法路径: " + entry.getName());
                }
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int entryBytes = 0;
                int n;
                while ((n = zis.read(buf)) >= 0) {
                    entryBytes += n;
                    totalUnzipped += n;
                    if (entryBytes > MAX_ENTRY_BYTES || totalUnzipped > MAX_TOTAL_UNZIPPED) {
                        throw new ReleaseException("LUMINOL_VERIFY", "ZIP 解压体积超限: " + norm);
                    }
                    baos.write(buf, 0, n);
                }
                byte[] content = baos.toByteArray();
                String upper = norm.toUpperCase(Locale.ROOT);
                if ("S5_DK.BIN".equals(upper)) {
                    coreBuf = content;
                } else if ("MODS/LIST.TXT".equals(upper)) {
                    listTxt = new String(content, StandardCharsets.UTF_8);
                } else {
                    Matcher m = S5P_ENTRY_RE.matcher(norm);
                    if (m.matches()) {
                        String filename = m.group(1);
                        String key = filename.toLowerCase(Locale.ROOT);
                        s5pNames.put(key, filename);
                        s5pBytes.put(key, content);
                    }
                }
            }
        }

        if (coreBuf == null || coreBuf.length == 0) {
            throw new ReleaseException("LUMINOL_VERIFY", "Release 包内缺少 S5_DK.BIN。");
        }
        String coreSha = sha256Hex(coreBuf);
        if (manifestJson != null) {
            String expectedCoreSha = manifestJson.optString("sha256", "");
            if (!expectedCoreSha.isEmpty() && !expectedCoreSha.equalsIgnoreCase(coreSha)) {
                throw new ReleaseException("LUMINOL_VERIFY", "S5_DK.BIN 与 mod_manifest.json 校验不一致。");
            }
        }

        Map<String, JSONObject> manifestPlugins = new HashMap<>();
        if (manifestJson != null && manifestJson.optJSONArray("plugins") != null) {
            JSONArray mp = manifestJson.optJSONArray("plugins");
            for (int i = 0; i < mp.length(); i++) {
                JSONObject item = mp.optJSONObject(i);
                if (item != null && !item.optString("name", "").isEmpty()) {
                    manifestPlugins.put(item.optString("name").toLowerCase(Locale.ROOT), item);
                }
            }
        }

        Set<String> activeSet = parseModListTxt(listTxt);
        List<JSONObject> pluginList = new ArrayList<>();
        for (Map.Entry<String, byte[]> kv : s5pBytes.entrySet()) {
            String key = kv.getKey();
            String filename = s5pNames.get(key);
            byte[] content = kv.getValue();
            String sha = sha256Hex(content);
            JSONObject fromManifest = manifestPlugins.get(key);
            if (fromManifest != null) {
                String expectedSha = fromManifest.optString("sha256", "");
                if (!expectedSha.isEmpty() && !expectedSha.equalsIgnoreCase(sha)) {
                    throw new ReleaseException("LUMINOL_VERIFY", "插件校验失败: " + filename);
                }
            }
            boolean defaultEnabled = !activeSet.isEmpty()
                    ? activeSet.contains(key)
                    : (fromManifest != null && fromManifest.optBoolean("default_enabled", false));
            String stem = filename.replaceAll("(?i)\\.s5p$", "");
            JSONObject p = new JSONObject()
                    .put("name", filename)
                    .put("path", "MODS/" + filename)
                    .put("size", content.length)
                    .put("sha256", sha)
                    .put("base64", Base64.encodeToString(content, Base64.NO_WRAP))
                    .put("title", fromManifest != null ? fromManifest.optString("title", stem) : stem)
                    .put("title_zh", fromManifest != null ? fromManifest.optString("title_zh", "") : "")
                    .put("description", fromManifest != null ? fromManifest.optString("description", "") : "")
                    .put("description_zh", fromManifest != null ? fromManifest.optString("description_zh", "") : "")
                    .put("tier", fromManifest != null ? fromManifest.optString("tier", "") : "")
                    .put("default_enabled", defaultEnabled)
                    .put("order", fromManifest != null && fromManifest.has("order") ? fromManifest.optInt("order", 200) : 200)
                    .put("conflicts_with", fromManifest != null && fromManifest.optJSONArray("conflicts_with") != null
                            ? fromManifest.optJSONArray("conflicts_with")
                            : new JSONArray())
                    .put("requires_net_fw", fromManifest != null && fromManifest.optBoolean("requires_net_fw", false));
            pluginList.add(p);
        }

        Collections.sort(pluginList, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject a, JSONObject b) {
                int oa = a.optInt("order", 200);
                int ob = b.optInt("order", 200);
                if (oa != ob) return Integer.compare(oa, ob);
                return a.optString("name", "").compareTo(b.optString("name", ""));
            }
        });

        JSONArray pluginsArr = new JSONArray();
        JSONArray defaultArr = new JSONArray();
        for (JSONObject p : pluginList) {
            pluginsArr.put(p);
            if (p.optBoolean("default_enabled", false)) {
                defaultArr.put(p.optString("name"));
            }
        }

        return new JSONObject()
                .put("ok", true)
                .put("source", source)
                .put("repo", repo)
                .put("tag", tag)
                .put("cached", cached)
                .put("verified", verified)
                .put("core", new JSONObject()
                        .put("path", "S5_DK.BIN")
                        .put("size", coreBuf.length)
                        .put("sha256", coreSha)
                        .put("base64", Base64.encodeToString(coreBuf, Base64.NO_WRAP)))
                .put("plugins", pluginsArr)
                .put("defaultEnabled", defaultArr);
    }

    private static byte[] readFileOrNull(File file) {
        if (file == null || !file.isFile()) return null;
        try (FileInputStream fis = new FileInputStream(file); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = fis.read(buf)) >= 0) out.write(buf, 0, n);
            return out.toByteArray();
        } catch (IOException e) {
            return null;
        }
    }

    private static void writeAtomicQuietly(File file, byte[] data) {
        if (file == null || data == null) return;
        File parent = file.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) return;
        File tmp = new File(parent, file.getName() + "." + UUID.randomUUID() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(tmp)) {
            fos.write(data);
            fos.getFD().sync();
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return;
        }
        if (!tmp.renameTo(file)) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        }
    }

    private static String sha256Hex(byte[] data) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] digest = md.digest(data);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static JSONObject errorJson(String code, String message) {
        JSONObject err = new JSONObject();
        try {
            err.put("ok", false);
            err.put("code", code);
            err.put("error", message != null ? message : "请求失败。");
        } catch (Exception ignored) {
        }
        return err;
    }

    private static final class ReleaseException extends Exception {
        final String code;

        ReleaseException(String code, String message) {
            super(message);
            this.code = code;
        }
    }
}
