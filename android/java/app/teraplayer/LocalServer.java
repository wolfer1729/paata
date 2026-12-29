package app.teraplayer;

import java.io.BufferedOutputStream;
import java.io.BufferedInputStream;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.security.MessageDigest;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Serves the player UI and relays media from TeraBox. Listens on the phone
 * itself only, under a secret path, so other apps cannot use the session.
 */
final class LocalServer {
    private static final int PORT = 47863; // fixed, because what the page has stored belongs to the address
    private static final Pattern URI_ATTRIBUTE = Pattern.compile("URI=\"([^\"]+)\"");
    private static final Map<String, String> MIME = new HashMap<>();
    static {
        String[] types = {
            "html=text/html; charset=utf-8", "css=text/css; charset=utf-8", "js=text/javascript; charset=utf-8",
            "mp4=video/mp4", "m4v=video/mp4", "mov=video/mp4", "webm=video/webm", "mkv=video/webm", "ogv=video/ogg",
            "mp3=audio/mpeg", "m4a=audio/mp4", "aac=audio/aac", "flac=audio/flac", "wav=audio/wav", "ogg=audio/ogg", "opus=audio/ogg",
            "jpg=image/jpeg", "jpeg=image/jpeg", "png=image/png", "gif=image/gif", "webp=image/webp", "bmp=image/bmp",
        };
        for (String t : types) MIME.put(t.substring(0, t.indexOf('=')), t.substring(t.indexOf('=') + 1));
    }

    private final Platform platform;
    private final String[] hosts;
    private final String prefix;
    private final ServerSocket socket;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private volatile TeraBox api;
    private volatile String trouble = ""; // what went wrong the last time a file was asked for
    private final Saver saver;

    LocalServer(Platform platform, String... hosts) throws IOException {
        this.platform = platform;
        this.hosts = hosts;
        String token = platform.get("token", "");
        if (token.isEmpty()) {
            token = UUID.randomUUID().toString();
            platform.put("token", token);
        }
        prefix = "/" + token + "/";
        api = new TeraBox(platform, platform.get("host", hosts[0]));
        saver = new Saver(platform, () -> api);
        System.setProperty("http.maxConnections", "8"); // kept open per host, one for each song being read
        socket = bind(PORT);
        pool.execute(this::accept);
    }

    /** Waits a little for the port: just after a restart, the server before this one can still hold it. */
    static ServerSocket bind(int port) throws IOException {
        InetAddress local = InetAddress.getByName("127.0.0.1");
        for (int tries = 0; tries < 20; tries++) {
            try {
                return new ServerSocket(port, 50, local);
            } catch (IOException busy) {
                try { Thread.sleep(100); } catch (InterruptedException e) { break; }
            }
        }
        return new ServerSocket(0, 50, local);
    }

    String url() { return "http://127.0.0.1:" + socket.getLocalPort() + prefix; }

    void close() {
        saver.close();
        try { socket.close(); } catch (IOException ignored) { }
        pool.shutdownNow();
    }

    /** Switches to the address the user signed in on, if the session really works there. */
    void signedIn(String host) throws Exception {
        TeraBox candidate = new TeraBox(platform, host);
        candidate.list("/");
        platform.put("host", host);
        api = candidate;
    }

    private void accept() {
        while (!socket.isClosed()) {
            try {
                Socket client = socket.accept();
                pool.execute(() -> serve(client));
            } catch (IOException | java.util.concurrent.RejectedExecutionException e) {
                // closed, or a client that gave up; the loop condition decides
            }
        }
    }

    // ---------- requests ----------

    private static String readLine(InputStream in) throws IOException {
        StringBuilder line = new StringBuilder();
        for (int c; (c = in.read()) != -1 && c != '\n'; ) {
            if (c != '\r') line.append((char) c);
            if (line.length() > 32768) throw new IOException("Request too long");
        }
        return line.toString();
    }

    private void serve(Socket client) {
        try (Socket s = client) {
            s.setSoTimeout(15000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            OutputStream out = new BufferedOutputStream(s.getOutputStream(), 65536);
            String[] request = readLine(in).split(" ");
            String range = null;
            int length = 0;
            for (String h; !(h = readLine(in)).isEmpty(); ) {
                if (h.toLowerCase(Locale.ROOT).startsWith("range:")) range = h.substring(6).trim();
                if (h.toLowerCase(Locale.ROOT).startsWith("content-length:")) length = Integer.parseInt(h.substring(15).trim());
            }
            if (request.length < 2) return;
            if (!request[1].startsWith(prefix) || length < 0 || length > 16_000_000) {
                send(out, 404, "text/plain", "Not found");
                return;
            }
            String target = request[1].substring(prefix.length());
            int q = target.indexOf('?');
            Map<String, String> query = new HashMap<>();
            if (q >= 0) parse(target.substring(q + 1), query);
            if (length > 0) {
                byte[] body = new byte[length];
                new DataInputStream(in).readFully(body);
                parse(new String(body, "UTF-8"), query);
            }
            route(q >= 0 ? target.substring(0, q) : target, query, range, out);
        } catch (IOException | NumberFormatException e) {
            // the player closed the connection, which it does on every seek
        }
    }

    private static void parse(String pairs, Map<String, String> into) throws IOException {
        for (String pair : pairs.split("&")) {
            int eq = pair.indexOf('=');
            if (eq > 0) into.put(pair.substring(0, eq), URLDecoder.decode(pair.substring(eq + 1), "UTF-8"));
        }
    }

    private void route(String path, Map<String, String> q, String range, OutputStream out) throws IOException {
        TeraBox box = api;
        HttpURLConnection upstream = null;
        try {
            if (path.startsWith("api/")) {
                send(out, 200, "application/json; charset=utf-8", call(path.substring(4), q));
                return;
            }
            switch (path) {
                case "media":
                    File copy = saver.copy(q.get("path"));
                    if (copy != null) { local(copy, MIME.get(extension(q.get("path"))), range, out); return; }
                    trouble = "";
                    upstream = box.media(q.get("path"), range);
                    int got = upstream.getResponseCode();
                    if (got >= 400) trouble = "HTTP " + got;
                    else if (TeraBox.isMessage(upstream)) throw new TeraBox.ApiException("API", "TeraBox sent a message instead of the file.");
                    break;
                case "cover":
                    cover(q.get("id"), q.containsKey("small"), out);
                    return;
                case "hls":
                    send(out, 200, "application/vnd.apple.mpegurl",
                            rewrite(box.playlist(q.get("path"), q.get("q")), box.host + "/api/streaming"));
                    return;
                case "segment":
                    upstream = box.open(q.get("u"), null, range);
                    String type = upstream.getContentType();
                    if (upstream.getResponseCode() == 200 && type != null && type.toLowerCase(Locale.ROOT).contains("mpegurl")) {
                        send(out, 200, "application/vnd.apple.mpegurl",
                                rewrite(TeraBox.readText(upstream.getInputStream()), upstream.getURL().toString()));
                        return;
                    }
                    break;
                default:
                    asset(path.isEmpty() ? "index.html" : path, out);
                    return;
            }
        } catch (TeraBox.ApiException e) {
            if (upstream != null) upstream.disconnect();
            // hls.js retries 5xx but not 4xx, so a missing quality falls through at once
            if (path.equals("media")) trouble = e.getMessage();
            int status = "LOGIN".equals(e.code) ? 401 : "NOSTREAM".equals(e.code) || "MISSING".equals(e.code) ? 404 : 502;
            send(out, status, "text/plain; charset=utf-8", e.getMessage());
            return;
        } catch (Exception e) {
            if (upstream != null) upstream.disconnect();
            if (path.equals("media")) trouble = e.getClass().getSimpleName();
            send(out, 502, "text/plain; charset=utf-8", "Unexpected reply from TeraBox.");
            return;
        }
        try {
            relay(upstream, MIME.get(extension(q.get("path"))), out);
        } finally {
            upstream.disconnect();
        }
    }

    private String call(String name, Map<String, String> q) {
        try {
            Object value = true;
            switch (name) {
                case "state":
                    String cookies = platform.cookies(api.host + "/");
                    value = new JSONObject()
                            .put("hosts", new JSONArray(java.util.Arrays.asList(hosts)))
                            .put("version", platform.version())
                            .put("sources", new JSONArray(platform.get("sources", "[]")))
                            .put("hidden", new JSONArray(platform.get("hidden", "[]")))
                            .put("playlists", new JSONArray(platform.get("playlists", "[]")))
                            .put("favourites", new JSONArray(platform.get("favourites", "[]")))
                            .put("recent", new JSONArray(platform.get("recent", "[]")))
                            .put("saved", new JSONArray(saver.saved()))
                            .put("waiting", new JSONArray(saver.waiting()))
                            .put("signedIn", cookies != null && cookies.contains("ndus="));
                    break;
                case "list": value = api.list(q.get("dir")); break;
                case "sources": case "hidden": case "playlists": case "favourites": case "recent":
                    platform.put(name, new JSONArray(q.get("list")).toString());
                    break;
                case "save": if (saver.add(new JSONArray(q.get("list")))) pool.execute(saver::work); break;
                case "unsave": saver.remove(new JSONArray(q.get("paths"))); break;
                case "saving": value = saver.progress(); break;
                case "tags": startTags(new JSONArray(q.get("list")), "1".equals(q.get("covers"))); break;
                case "details": value = details(api, q.get("path"), Long.parseLong(q.get("size")), true); break;
                case "tagged": value = tagged(); break;
                case "covers": value = keepCovers(new JSONArray(q.get("keep"))); break;
                case "update": value = update(); break;
                case "install": install(q.get("version")); break;
                case "id": value = String.valueOf(TeraBox.linkId(q.get("link"))); break;
                case "diagnose": value = (trouble.isEmpty() ? "" : "first: " + trouble + "; ") + api.diagnose(q.get("path"), "video".equals(q.get("kind"))); break;
                case "check": api.link(q.get("path"), true); break; // why a file will not play
                case "verify":
                    if (!q.get("id").matches("[A-Za-z0-9_-]+")) throw new IOException("Unknown link.");
                    platform.verify(api.host + "/sharing/link?surl=" + q.get("id"));
                    break;
                case "upload": platform.upload(api.host + "/main?category=all&path=" + TeraBox.enc(q.get("dir"))); break;
                case "logout": platform.clearCookies(); api = new TeraBox(platform, api.host); break;
                case "login":
                    if (!java.util.Arrays.asList(hosts).contains(q.get("host"))) throw new IOException("Unknown TeraBox address.");
                    platform.login(q.get("host"));
                    break;
                default: throw new IOException("Unknown request.");
            }
            return new JSONObject().put("value", value).toString();
        } catch (Exception e) {
            String code = e instanceof TeraBox.ApiException ? ((TeraBox.ApiException) e).code : "APP";
            return "{\"error\":{\"code\":" + JSONObject.quote(code) + ",\"message\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}}";
        }
    }

    // ---------- app updates ----------

    private HttpURLConnection release(String path, boolean follow) throws IOException {
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(platform.releases() + path).openConnection();
            c.setInstanceFollowRedirects(follow);
            c.setConnectTimeout(15000);
            c.setReadTimeout(30000);
            c.getResponseCode();
            return c;
        } catch (IOException e) {
            throw new IOException("Could not reach GitHub. Check your connection.");
        }
    }

    /** GitHub sends "latest" on to the newest release, whose address ends in its version. */
    private JSONObject update() throws Exception {
        HttpURLConnection c = release("/latest", false);
        String to = c.getHeaderField("Location");
        c.disconnect();
        Matcher m = Pattern.compile("/tag/v(\\d+(?:\\.\\d+)*)$").matcher(to == null ? "" : to);
        if (!m.find()) throw new IOException("GitHub did not say which version is newest. Try again later.");
        return new JSONObject().put("latest", m.group(1)).put("newer", newer(m.group(1), platform.version()));
    }

    static boolean newer(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int d = (i < x.length ? Integer.parseInt(x[i]) : 0) - (i < y.length ? Integer.parseInt(y[i]) : 0);
            if (d != 0) return d > 0;
        }
        return false;
    }

    private void install(String version) throws IOException {
        if (version == null || !version.matches("\\d+(\\.\\d+)*")) throw new IOException("Unknown version.");
        HttpURLConnection c = release("/download/v" + version + "/Paata.apk", true);
        try {
            if (c.getResponseCode() != 200) throw new IOException("The update could not be downloaded. Try again later.");
            try (InputStream in = c.getInputStream()) { platform.install(in); }
        } finally {
            c.disconnect();
        }
    }

    // ---------- song details ----------

    /** Songs being read in the background; the page collects the results as they come. */
    private final class TagJob {
        final Deque<JSONObject> todo = new ArrayDeque<>();
        final List<JSONObject> done = new ArrayList<>();
        final TeraBox box = api;
        int left, failures;
        boolean covers;

        /** The next song. Links are fetched for many songs ahead, by whoever finds theirs missing. */
        private JSONObject next() {
            synchronized (this) { return todo.poll(); }
        }

        private void prepare(JSONObject song) throws Exception {
            synchronized (box) { // one at a time, so the others find their links ready
                String path = song.getString("path");
                if (ready.contains(path)) return;
                List<String> batch = new ArrayList<>();
                batch.add(path);
                synchronized (this) {
                    for (JSONObject s : todo) { if (batch.size() >= 50) break; batch.add(s.getString("path")); }
                }
                ready.addAll(batch);
                box.prepare(batch);
            }
        }
        private final Set<String> ready = new HashSet<>();

        void work() {
            for (JSONObject song; job == this && (song = next()) != null; ) {
                JSONObject result = new JSONObject();
                try {
                    prepare(song);
                    result = details(box, song.getString("path"), song.getLong("size"), covers);
                    synchronized (this) { failures = 0; }
                } catch (Exception e) {
                    String code = e instanceof TeraBox.ApiException ? ((TeraBox.ApiException) e).code : "";
                    synchronized (this) {
                        // Signed out, checked or offline: asking for hundreds more would not help.
                        if (code.equals("LOGIN") || code.equals("VERIFY") || ++failures > 20) { left -= todo.size(); todo.clear(); }
                        else if (!song.has("again")) { // often works a moment later
                            try { todo.add(song.put("again", true)); } catch (org.json.JSONException never) { throw new AssertionError(never); }
                            continue;
                        }
                    }
                }
                try {
                    result.put("path", song.getString("path")).put("size", song.getLong("size"));
                } catch (org.json.JSONException e) {
                    throw new AssertionError(e);
                }
                synchronized (this) { left--; done.add(result); }
            }
        }
    }
    private volatile TagJob job;

    private void startTags(JSONArray list, boolean covers) throws Exception {
        TagJob j = new TagJob();
        j.covers = covers;
        for (int i = 0; i < list.length(); i++) j.todo.add(list.getJSONObject(i));
        j.left = list.length();
        job = j;
        for (int i = 0; i < (covers ? 3 : 8); i++) pool.execute(j::work);
    }

    private JSONObject tagged() throws Exception {
        TagJob j = job;
        JSONArray done = new JSONArray();
        if (j == null) return new JSONObject().put("done", done).put("left", 0);
        synchronized (j) {
            for (JSONObject o : j.done) done.put(o);
            j.done.clear();
            return new JSONObject().put("done", done).put("left", j.left);
        }
    }

    private JSONObject details(TeraBox box, String path, long size, boolean withCover) throws Exception {
        Tags t = box.tags(path, size, withCover);
        String id = "";
        byte[] picture = t.cover == null ? null : platform.shrink(t.cover, 600);
        if (picture != null) {
            StringBuilder hex = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-1").digest(picture)) hex.append(String.format("%02x", b));
            id = hex.toString();
            File file = new File(platform.covers(), id);
            if (!file.exists()) write(file, picture);
        }
        return new JSONObject().put("title", t.title).put("album", t.album).put("artist", t.artist).put("track", t.track).put("cover", id)
                .put("language", t.language).put("genre", t.genre).put("pic", t.coverSize);
    }

    /** Writes under another name first, so that nobody reads half a picture. */
    private static void write(File file, byte[] content) throws IOException {
        File part = File.createTempFile("new", null, file.getParentFile());
        try (OutputStream o = new FileOutputStream(part)) { o.write(content); }
        if (!part.renameTo(file)) part.delete();
    }

    private static final int SMALL = 176; // sharp in a list row on any phone
    /** The version of a cover for list rows, made when first asked for. */
    private File small(File cover) throws IOException {
        File file = new File(cover.getPath() + ".small");
        if (file.exists()) return file;
        byte[] whole = new byte[(int) cover.length()];
        try (DataInputStream in = new DataInputStream(new FileInputStream(cover))) { in.readFully(whole); }
        byte[] picture = platform.shrink(whole, SMALL);
        if (picture != null) write(file, picture);
        return file.exists() ? file : cover;
    }

    /**
     * Deletes covers not used for a month, never sooner: the page can start without its
     * stored list, and would then ask to keep none. Returns those that are missing.
     */
    private JSONArray keepCovers(JSONArray keep) {
        JSONArray missing = new JSONArray();
        Set<String> wanted = new HashSet<>();
        for (int i = 0; i < keep.length(); i++) { wanted.add(keep.optString(i)); wanted.add(keep.optString(i) + ".small"); }
        for (int i = 0; i < keep.length(); i++) if (!new File(platform.covers(), keep.optString(i)).exists()) missing.put(keep.optString(i));
        long now = System.currentTimeMillis(), day = 24 * 60 * 60 * 1000L;
        File[] files = platform.covers().listFiles();
        if (files != null) for (File f : files) {
            if (wanted.contains(f.getName())) { if (f.lastModified() < now - day) f.setLastModified(now); }
            else if (f.lastModified() < now - 30 * day) f.delete();
        }
        return missing;
    }

    private void cover(String id, boolean small, OutputStream out) throws IOException {
        File file = id != null && id.matches("[0-9a-f]{40}") ? new File(platform.covers(), id) : null;
        if (file == null || !file.exists()) { send(out, 404, "text/plain", "Not found"); return; }
        if (small) file = small(file);
        try (InputStream in = new FileInputStream(file)) {
            head(out, 200, "image/jpeg", "Content-Length: " + file.length() + "\r\nCache-Control: max-age=31536000, immutable\r\n"); // named by its content
            copy(in, out);
        }
    }

    // ---------- responses ----------

    private static String extension(String path) {
        return path == null ? "" : path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
    }

    /** Points every address in a playlist back at this server. */
    static String rewrite(String playlist, String base) throws IOException {
        StringBuilder out = new StringBuilder();
        for (String line : playlist.split("\r?\n")) {
            if (line.startsWith("#")) {
                Matcher m = URI_ATTRIBUTE.matcher(line);
                StringBuffer tag = new StringBuffer();
                while (m.find()) m.appendReplacement(tag, Matcher.quoteReplacement("URI=\"" + segment(base, m.group(1)) + "\""));
                line = m.appendTail(tag).toString();
            } else if (!line.trim().isEmpty()) {
                line = segment(base, line.trim());
            }
            out.append(line).append('\n');
        }
        return out.toString();
    }

    private static String segment(String base, String uri) throws IOException {
        return "segment?u=" + TeraBox.enc(new URL(new URL(base), uri).toString());
    }

    private void asset(String name, OutputStream out) throws IOException {
        InputStream in;
        try {
            if (name.contains("/")) throw new IOException("No such file");
            in = platform.asset(name);
        } catch (IOException e) {
            send(out, 404, "text/plain", "Not found");
            return;
        }
        try (InputStream body = in) {
            head(out, 200, MIME.get(extension(name)), null);
            copy(body, out);
        }
    }

    private static final Pattern RANGE = Pattern.compile("bytes=(\\d+)-(\\d*)");

    /** A file on the phone, or the part of it that was asked for. */
    private static void local(File file, String type, String range, OutputStream out) throws IOException {
        long size = file.length(), from = 0, to = size - 1;
        Matcher m = RANGE.matcher(range == null ? "" : range);
        boolean part = m.matches();
        if (part) {
            from = Long.parseLong(m.group(1));
            if (!m.group(2).isEmpty()) to = Math.min(to, Long.parseLong(m.group(2)));
            if (from > to) {
                head(out, 416, type, "Content-Range: bytes */" + size + "\r\nContent-Length: 0\r\n");
                out.flush();
                return;
            }
        }
        try (java.io.RandomAccessFile in = new java.io.RandomAccessFile(file, "r")) {
            in.seek(from);
            head(out, part ? 206 : 200, type, "Accept-Ranges: bytes\r\nContent-Length: " + (to - from + 1) + "\r\n"
                    + (part ? "Content-Range: bytes " + from + "-" + to + "/" + size + "\r\n" : ""));
            byte[] buf = new byte[65536];
            for (long left = to - from + 1; left > 0; ) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, left));
                if (n < 0) break;
                out.write(buf, 0, n);
                left -= n;
            }
            out.flush();
        }
    }

    private static void relay(HttpURLConnection up, String type, OutputStream out) throws IOException {
        int status = up.getResponseCode();
        StringBuilder extra = new StringBuilder();
        for (String h : new String[] {"Content-Length", "Content-Range", "Accept-Ranges"}) {
            String v = up.getHeaderField(h);
            if (v != null) extra.append(h).append(": ").append(v).append("\r\n");
        }
        InputStream body = status >= 400 ? up.getErrorStream() : up.getInputStream();
        head(out, status, type != null ? type : up.getContentType(), extra.toString());
        if (body != null) copy(body, out); else out.flush();
    }

    private static void send(OutputStream out, int status, String type, String body) throws IOException {
        byte[] bytes = body.getBytes("UTF-8");
        head(out, status, type, "Content-Length: " + bytes.length + "\r\n");
        copy(new ByteArrayInputStream(bytes), out);
    }

    private static void head(OutputStream out, int status, String type, String extra) throws IOException {
        out.write(("HTTP/1.1 " + status + " -\r\nConnection: close\r\n" + (extra != null && extra.contains("Cache-Control") ? "" : "Cache-Control: no-store\r\n")
                + "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n"
                + (type == null ? "" : "Content-Type: " + type + "\r\n") + (extra == null ? "" : extra) + "\r\n").getBytes("UTF-8"));
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[65536];
        for (int n; (n = in.read(buf)) > 0; ) {
            out.write(buf, 0, n);
            out.flush();
        }
        out.flush();
    }
}
