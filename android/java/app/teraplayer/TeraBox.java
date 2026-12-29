package app.teraplayer;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Client for the endpoints TeraBox's own web app uses. They are undocumented,
 * so everything that could change on their side lives here.
 */
final class TeraBox {
    static final class ApiException extends IOException {
        final String code;
        ApiException(String code, String message) { super(message); this.code = code; }
    }

    private static final class Link {
        final String url;
        final long expires = System.currentTimeMillis() + 30 * 60 * 1000;
        Link(String url) { this.url = url; }
    }

    private static final String APP = "app_id=250528&web=1&channel=dubox&clienttype=0";
    private static final int PAGE_SIZE = 1000;
    private static final List<String> QUALITIES = Arrays.asList("1080", "720", "480", "360");

    final String host;
    private final Platform platform;
    private final Map<String, Link> links = new ConcurrentHashMap<>();
    private final Map<String, String> folders = new ConcurrentHashMap<>(); // shared file -> listing it came from

    TeraBox(Platform platform, String host) {
        this.platform = platform;
        this.host = host;
    }

    // ---------- HTTP ----------

    // One service under several names: files can be served from another one than the user signed in on.
    private static final Pattern OWN_HOST = Pattern.compile("(?:[a-z0-9-]+\\.)*(?:terabox\\.com|1024terabox\\.com|terabox\\.app)");
    private static final Pattern SESSION = Pattern.compile("(?:^|;\\s*)(ndus=[^;]+)");

    /** Cookies for a URL, adding the sign-in for TeraBox's own hosts and no others. */
    String cookiesFor(String url) throws IOException {
        String cookies = platform.cookies(url);
        if (cookies != null && SESSION.matcher(cookies).find()) return cookies;
        URL u = new URL(url);
        if (!"https".equals(u.getProtocol()) || !OWN_HOST.matcher(u.getHost()).matches()) return cookies;
        String home = platform.cookies(host + "/");
        Matcher session = SESSION.matcher(home == null ? "" : home);
        if (!session.find()) return cookies;
        return cookies == null || cookies.isEmpty() ? session.group(1) : cookies + "; " + session.group(1);
    }

    /** Follows redirects itself, so cookies are chosen anew for each host. */
    HttpURLConnection open(String url, String form, String range) throws IOException {
        for (int hop = 0; hop < 6; hop++) {
            URL u = new URL(url);
            if (!"https".equals(u.getProtocol()) && !url.startsWith(host + "/")) {
                throw new ApiException("API", "Refused an insecure link.");
            }
            HttpURLConnection c = (HttpURLConnection) u.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.setRequestProperty("User-Agent", platform.userAgent());
            c.setRequestProperty("Accept-Encoding", "identity");
            String cookies = cookiesFor(url);
            if (cookies != null) c.setRequestProperty("Cookie", cookies);
            if (range != null) c.setRequestProperty("Range", range);
            int status;
            try {
                if (form != null) {
                    c.setDoOutput(true);
                    c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                    c.getOutputStream().write(form.getBytes("UTF-8"));
                }
                status = c.getResponseCode();
            } catch (IOException e) {
                c.disconnect();
                throw new ApiException("NETWORK", "Could not reach " + u.getHost() + ". Check your connection.");
            }
            String next = c.getHeaderField("Location");
            if (status < 300 || status >= 400 || next == null) return c;
            finish(c);
            url = new URL(u, next).toString();
            form = null;
        }
        throw new ApiException("API", "TeraBox redirected too many times.");
    }

    /** Reads what little is left, so the connection can be used again: opening one takes longer than the answer. */
    private static void finish(HttpURLConnection c) throws IOException {
        InputStream in = c.getResponseCode() >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in != null) readText(in);
    }

    static String readText(InputStream in) throws IOException {
        try (InputStream s = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = s.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }

    static String enc(String s) {
        try {
            return URLEncoder.encode(s, "UTF-8");
        } catch (IOException e) {
            throw new AssertionError(e);
        }
    }

    private String text(String path, String query, String form) throws IOException {
        HttpURLConnection c = open(host + path + "?" + APP + query, form, null);
        if (c.getResponseCode() != 200) {
            c.disconnect();
            throw new ApiException("API", "TeraBox answered with HTTP " + c.getResponseCode() + ".");
        }
        return readText(c.getInputStream()); // read to the end, so the connection can be used again
    }

    private JSONObject json(String path, String query, String form) throws IOException {
        JSONObject data;
        try {
            data = new JSONObject(text(path, query, form));
        } catch (JSONException e) {
            throw new ApiException("API", "TeraBox sent an unexpected reply.");
        }
        int errno = data.optInt("errno");
        if (errno != 0) throw describe(errno);
        return data;
    }

    private static ApiException describe(int errno) {
        switch (errno) {
            case -6: return new ApiException("LOGIN", "You are signed out of TeraBox. Please sign in again.");
            case 105: case 140: case -21: return new ApiException("GONE", "This link has expired, was removed or is wrong.");
            case 460030: return new ApiException("VERIFY", "TeraBox wants to check that you are a person.");
            case -9: return new ApiException("MISSING", "That file or folder no longer exists.");
            case 4000020: return new ApiException("VERIFY", "TeraBox wants to check that you are a person.");
            default: return new ApiException("API", "TeraBox returned error " + errno + ".");
        }
    }

    // ---------- files ----------

    /** Lists a folder of the account, or of a shared link when dir is "share:id:/folder". */
    JSONArray list(String dir) throws IOException, JSONException {
        if (dir.startsWith(SHARE)) return listShare(dir);
        JSONArray files = new JSONArray();
        for (int page = 1; ; page++) {
            JSONArray batch = json("/api/list", "&order=name&desc=0&showempty=0&num=" + PAGE_SIZE
                    + "&page=" + page + "&dir=" + enc(dir), null).optJSONArray("list");
            int count = batch == null ? 0 : batch.length();
            for (int i = 0; i < count; i++) {
                JSONObject f = batch.getJSONObject(i);
                files.put(describeFile(f, f.getString("path")));
            }
            if (count < PAGE_SIZE) return files;
        }
    }

    private static JSONObject describeFile(JSONObject f, String path) throws JSONException {
        JSONObject thumbs = f.optJSONObject("thumbs");
        String thumb = "";
        for (String key : new String[] {"url2", "url3", "url1"}) {
            if (thumb.isEmpty() && thumbs != null) thumb = thumbs.optString(key);
        }
        return new JSONObject()
                .put("path", path)
                .put("name", f.getString("server_filename"))
                .put("size", f.optLong("size"))
                .put("isDir", f.optInt("isdir") == 1)
                .put("modified", f.optLong("server_mtime"))
                .put("duration", f.optLong("duration"))
                .put("thumb", thumb);
    }

    // ---------- shared links ----------

    static final String SHARE = "share:";
    private static final Pattern LINK_ID = Pattern.compile("(?:/s/1|[?&]surl=)([A-Za-z0-9_-]{6,})");

    /** The id inside a pasted link, or null. */
    static String linkId(String link) {
        Matcher m = LINK_ID.matcher(link);
        return m.find() ? m.group(1) : null;
    }

    /** Listings also carry the file links, when TeraBox gives this visitor any. */
    private JSONArray listShare(String dir) throws IOException, JSONException {
        String[] parts = dir.split(":", 3);
        String root = SHARE + parts[1] + ":";
        String where = parts[2].equals("/") ? "&root=1" : "&dir=" + enc(parts[2]);
        JSONArray files = new JSONArray();
        Set<String> seen = new HashSet<>();
        for (int page = 1; ; page++) {
            JSONObject reply;
            try {
                reply = json("/share/list", "&shorturl=" + enc(parts[1]) + where + "&by=name&order=asc&num=100&page=" + page, null);
            } catch (ApiException e) {
                if ("MISSING".equals(e.code)) throw new ApiException("VERIFY", "This link needs a password.");
                throw e;
            }
            JSONArray batch = reply.optJSONArray("list");
            boolean more = false;
            for (int i = 0; batch != null && i < batch.length(); i++) {
                JSONObject f = batch.getJSONObject(i);
                String path = root + f.getString("path");
                if (!seen.add(path)) continue;
                more = true;
                files.put(describeFile(f, path));
                folders.put(path, dir);
                String url = f.optString("dlink");
                if (!url.isEmpty()) links.put(path, new Link(url)); else links.remove(path);
            }
            if (!more) return files; // pages can be shorter than asked for, so stop at the first with nothing new
        }
    }

    private String shareLink(String path) throws IOException, JSONException {
        String folder = folders.get(path);
        if (folder == null) { // not listed since the app started
            folder = path.substring(0, Math.max(path.lastIndexOf('/'), path.indexOf('/') + 1));
            listShare(SHARE + path.split(":", 3)[1] + ":/");
            if (!folders.containsKey(path)) listShare(folder);
        } else {
            listShare(folder);
        }
        Link link = links.get(path);
        if (link != null) return link.url;
        if (!folders.containsKey(path)) throw describe(-9);
        String cookies = platform.cookies(host + "/");
        if (cookies == null || !cookies.contains("ndus=")) {
            throw new ApiException("LOGIN", "TeraBox did not give visitors a link to play this file. Sign in with any TeraBox account and try again.");
        }
        throw new ApiException("API", "TeraBox did not give a link to play this shared file.");
    }

    /** Temporary direct link to the original file. */
    String link(String path, boolean fresh) throws IOException, JSONException {
        Link cached = links.get(path);
        if (!fresh && cached != null && cached.expires > System.currentTimeMillis()) return cached.url;
        if (path.startsWith(SHARE)) return shareLink(path);

        JSONObject meta = json("/api/filemetas", "", "dlink=1&target=" + enc(new JSONArray().put(path).toString()));
        JSONArray found = meta.optJSONArray("info");
        if (found == null) found = meta.optJSONArray("list");
        if (found == null || found.length() == 0) throw describe(-9);
        String url = found.getJSONObject(0).optString("dlink");
        if (url.isEmpty()) {
            JSONObject home = json("/api/home/info", "", null).getJSONObject("data");
            JSONArray dl = json("/api/download", "", "type=dlink"
                    + "&fidlist=" + enc("[" + found.getJSONObject(0).getLong("fs_id") + "]")
                    + "&sign=" + enc(sign(home.getString("sign3"), home.getString("sign1")))
                    + "&timestamp=" + home.getLong("timestamp")).optJSONArray("dlink");
            if (dl != null && dl.length() > 0) url = dl.getJSONObject(0).optString("dlink");
        }
        if (url.isEmpty()) throw new ApiException("API", "TeraBox did not provide a link for this file.");
        links.put(path, new Link(url));
        return url;
    }

    /**
     * Opens the original file. Renews a link that no longer works, and asks again when the connection was lost:
     * one that was kept open is often dead once the phone has changed networks.
     */
    HttpURLConnection media(String path, String range) throws IOException, JSONException {
        long start = System.nanoTime();
        boolean fresh = false;
        for (int lost = 0; ; ) {
            HttpURLConnection c;
            try {
                c = open(link(path, fresh), null, range);
            } catch (ApiException e) {
                if (!"NETWORK".equals(e.code) || ++lost > 2 || System.nanoTime() - start > 5_000_000_000L) throw e;
                try {
                    Thread.sleep(200);
                } catch (InterruptedException stop) {
                    throw e;
                }
                continue;
            }
            int status = c.getResponseCode();
            if (fresh || status == 416 || (status < 400 && !isMessage(c))) return c;
            c.disconnect();
            fresh = true;
        }
    }

    /** Whether TeraBox sent words about a problem in place of the file. */
    static boolean isMessage(HttpURLConnection c) {
        String type = String.valueOf(c.getContentType()).toLowerCase(java.util.Locale.ROOT);
        return type.startsWith("application/json") || type.startsWith("text/html");
    }

    /** Fetches the links of many of the account's own files in one go. */
    void prepare(List<String> paths) throws IOException, JSONException {
        JSONArray target = new JSONArray();
        for (String p : paths) {
            Link cached = links.get(p);
            if (!p.startsWith(SHARE) && (cached == null || cached.expires < System.currentTimeMillis())) target.put(p);
        }
        if (target.length() == 0) return;
        JSONObject meta = json("/api/filemetas", "", "dlink=1&target=" + enc(target.toString()));
        JSONArray found = meta.optJSONArray("info");
        if (found == null) found = meta.optJSONArray("list");
        for (int i = 0; found != null && i < found.length(); i++) {
            String path = found.getJSONObject(i).optString("path"), url = found.getJSONObject(i).optString("dlink");
            if (!path.isEmpty() && !url.isEmpty()) links.put(path, new Link(url));
        }
    }

    /**
     * Song details inside a file. Asks for exactly the parts needed, because
     * TeraBox holds downloads back for a while once it has sent a few megabytes.
     */
    Tags tags(String path, long size, boolean wantCover) throws IOException {
        String[] direct = {null}; // where the link leads, to go there at once for a second part
        return Tags.read((at, count) -> {
            String range = "bytes=" + at + "-" + (at + count - 1);
            HttpURLConnection c;
            try {
                c = direct[0] == null ? media(path, range) : open(direct[0], null, range);
            } catch (JSONException e) {
                throw new ApiException("API", "TeraBox sent an unexpected reply.");
            }
            int status = c.getResponseCode();
            if (status != 206 && (status != 200 || at > 0)) {
                c.disconnect();
                if (status == 416) return new byte[0];
                throw new ApiException("API", "TeraBox answered with HTTP " + status + ".");
            }
            direct[0] = c.getURL().toString();
            byte[] out = new byte[count];
            int n = 0;
            InputStream in = c.getInputStream();
            for (int r; n < count && (r = in.read(out, n, count - n)) > 0; ) n += r;
            if (n < count || in.read() < 0) in.close(); else c.disconnect(); // the whole file came instead
            return Arrays.copyOf(out, n);
        }, size, wantCover);
    }

    /** Converted HLS playlist; throws NOSTREAM when there is none at this quality. */
    String playlist(String path, String quality) throws IOException {
        if (!QUALITIES.contains(quality)) throw new ApiException("API", "Unknown quality.");
        if (path.startsWith(SHARE)) throw new ApiException("NOSTREAM", "Shared files play in original quality.");
        String body = text("/api/streaming", "&type=M3U8_AUTO_" + quality + "&path=" + enc(path), null);
        if (body.trim().startsWith("#EXTM3U")) return body;
        int errno = 0;
        try {
            errno = new JSONObject(body).optInt("errno");
        } catch (JSONException ignored) {
            // reported as error 0 below
        }
        if (errno == -6) throw describe(errno);
        throw new ApiException("NOSTREAM", "No " + quality + "p stream for this file (error " + errno + ").");
    }

    private static final String[] FORMATS = {
        "avc1=H.264", "hvc1=H.265", "hev1=H.265", "av01=AV1", "vp09=VP9", "mp4v=MPEG-4", "V_MPEG4/ISO/AVC=H.264", "V_MPEGH=H.265",
        "V_AV1=AV1", "V_VP9=VP9", "V_VP8=VP8", "mp4a=AAC", "ac-3=AC-3", "ec-3=E-AC-3", "A_AAC=AAC", "A_AC3=AC-3", "A_EAC3=E-AC-3",
        "A_DTS=DTS", "A_OPUS=Opus", "A_VORBIS=Vorbis",
    };

    /** Tries every way to play a file and says what came back, without names or links. */
    String diagnose(String path, boolean video) throws JSONException {
        StringBuilder out = new StringBuilder();
        if (video && !path.startsWith(SHARE)) {
            for (String q : new String[] {"720", "480", "360"}) {
                String result;
                try {
                    playlist(path, q);
                    result = "ok";
                } catch (IOException e) {
                    Matcher m = Pattern.compile("error (-?\\d+)").matcher(String.valueOf(e.getMessage()));
                    result = m.find() ? "error " + m.group(1) : e.getMessage();
                }
                out.append(q).append("p: ").append(result).append("; ");
            }
        }
        out.append("original: ");
        HttpURLConnection c = null;
        try {
            c = media(path, "bytes=0-524287");
            int status = c.getResponseCode();
            String range = c.getHeaderField("Content-Range");
            String head = sample(status >= 400 ? c.getErrorStream() : c.getInputStream());
            String sent = cookiesFor(c.getURL().toString());
            out.append(c.getURL().getHost()).append(sent != null && sent.contains("ndus=") ? " (signed in)" : " (no sign-in)")
                    .append(", HTTP ").append(status).append(", ").append(c.getContentType());
            Matcher error = Pattern.compile("\"(?:errno|error_code)\"\\s*:\\s*(-?\\d+)").matcher(head);
            if (head.startsWith("{") && error.find()) return out.append(", error ").append(error.group(1)).toString();
            if (status >= 400) return out.toString();
            out.append(", ").append(container(head));
            String formats = formats(head);
            if (formats.isEmpty() && status == 206 && range != null) { // mp4 can keep this at the end
                long size = Long.parseLong(range.substring(range.lastIndexOf('/') + 1));
                c.disconnect();
                c = media(path, "bytes=" + Math.max(0, size - 2_000_000) + "-" + (size - 1));
                formats = formats(sample(c.getInputStream()));
            }
            out.append(formats);
        } catch (IOException | NumberFormatException e) {
            out.append(e.getMessage());
        } finally {
            if (c != null) c.disconnect();
        }
        return out.toString();
    }

    private static String sample(InputStream in) throws IOException {
        if (in == null) return "";
        try (InputStream s = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; out.size() < 2_000_000 && (n = s.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString("ISO-8859-1");
        }
    }

    private static String container(String head) {
        if (head.startsWith("ftyp", 4)) return "MP4";
        if (head.startsWith("\u001aE\u00df\u00a3")) return "MKV/WebM";
        if (head.startsWith("RIFF")) return head.startsWith("AVI", 8) ? "AVI" : "WAV";
        if (head.startsWith("ID3") || head.startsWith("\u00ff\u00fb")) return "MP3";
        if (head.startsWith("FLV")) return "FLV";
        if (head.startsWith("G")) return "MPEG-TS";
        if (head.startsWith("<")) return "a web page, not media";
        return "unknown type";
    }

    private static String formats(String data) {
        Set<String> found = new java.util.LinkedHashSet<>();
        for (String f : FORMATS) if (data.contains(f.substring(0, f.indexOf('=')))) found.add(f.substring(f.indexOf('=') + 1));
        return found.isEmpty() ? "" : " " + String.join(" + ", found);
    }

    /** The /api/download signature: RC4 of data under key, both supplied by TeraBox. */
    static String sign(String key, String data) {
        int[] s = new int[256];
        for (int i = 0; i < 256; i++) s[i] = i;
        for (int i = 0, j = 0; i < 256; i++) {
            j = (j + s[i] + key.charAt(i % key.length())) % 256;
            int t = s[i]; s[i] = s[j]; s[j] = t;
        }
        byte[] out = new byte[data.length()];
        for (int n = 0, i = 0, j = 0; n < out.length; n++) {
            i = (i + 1) % 256;
            j = (j + s[i]) % 256;
            int t = s[i]; s[i] = s[j]; s[j] = t;
            out[n] = (byte) (data.charAt(n) ^ s[(s[i] + s[j]) % 256]);
        }
        return java.util.Base64.getEncoder().encodeToString(out);
    }
}
