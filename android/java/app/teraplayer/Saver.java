package app.teraplayer;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Copies files to the phone, for playing without internet. One at a time,
 * because TeraBox limits how much it sends. What is left to do is remembered,
 * so it goes on after a lost connection or a restart.
 */
final class Saver {
    interface Source { TeraBox get(); }

    private static final long SPARE = 200_000_000; // left free for the rest of the phone
    private static final Object WRITING = new Object(); // an old server may still be stopping when the next one starts

    private final Platform platform;
    private final Source source;
    private final Map<String, JSONObject> saved = new LinkedHashMap<>(); // path -> file, as the page describes it
    private final Map<String, JSONObject> todo = new LinkedHashMap<>();
    private final Set<String> failed = new HashSet<>(); // in todo, but passed over until the next start
    private List<JSONObject> done = new ArrayList<>(); // for the page to collect
    private List<String> gone = new ArrayList<>();
    private String error = "", now = "";
    private long at, total;
    private boolean running, closed;
    private HttpURLConnection connection;

    Saver(Platform platform, Source source) {
        this.platform = platform;
        this.source = source;
        load("saved", saved);
        load("toSave", todo);
        Set<String> used = new HashSet<>();
        for (JSONObject f : new ArrayList<>(saved.values())) {
            File file = file(f);
            if (file.exists()) used.add(file.getName()); else saved.remove(f.optString("path"));
        }
        for (JSONObject f : todo.values()) used.add(part(f).getName());
        File[] files = platform.saved().listFiles();
        if (files != null) for (File f : files) if (!used.contains(f.getName())) f.delete();
    }

    private void load(String key, Map<String, JSONObject> into) {
        try {
            JSONArray list = new JSONArray(platform.get(key, "[]"));
            for (int i = 0; i < list.length(); i++) into.put(list.getJSONObject(i).getString("path"), list.getJSONObject(i));
        } catch (JSONException e) {
            throw new AssertionError(e); // only written below
        }
    }

    private void store() {
        platform.put("saved", new JSONArray(saved.values()).toString());
        platform.put("toSave", new JSONArray(todo.values()).toString());
    }

    private File named(String text, String end) {
        try {
            StringBuilder hex = new StringBuilder();
            for (byte b : MessageDigest.getInstance("SHA-1").digest(text.getBytes("UTF-8"))) hex.append(String.format("%02x", b));
            return new File(platform.saved(), hex + end);
        } catch (IOException | java.security.NoSuchAlgorithmException e) {
            throw new AssertionError(e);
        }
    }
    private File file(JSONObject f) { return named(f.optString("path"), ""); }
    /** Half a file is only continued if the original has not changed. */
    private File part(JSONObject f) { return named(f.optString("path") + "|" + f.optLong("size") + "|" + f.optLong("modified"), ".part"); }

    // ---------- for the page ----------

    synchronized Collection<JSONObject> saved() { return new ArrayList<>(saved.values()); }
    synchronized Collection<JSONObject> waiting() { return new ArrayList<>(todo.values()); }

    /** The copy on the phone, or null. */
    synchronized File copy(String path) {
        JSONObject f = saved.get(path);
        File file = f == null ? null : file(f);
        return file != null && file.exists() ? file : null;
    }

    /** Adds files and starts, or with none tries again what is left. */
    synchronized boolean add(JSONArray files) throws JSONException {
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.getJSONObject(i);
            String path = f.getString("path");
            if (!saved.containsKey(path) && !todo.containsKey(path)) todo.put(path, f);
        }
        store();
        failed.clear();
        error = "";
        if (running || closed || todo.isEmpty()) { notifyAll(); return false; }
        return running = true; // the caller then runs work()
    }

    synchronized void remove(JSONArray paths) throws JSONException {
        for (int i = 0; i < paths.length(); i++) {
            String path = paths.getString(i);
            JSONObject f = todo.remove(path);
            if (f != null && !path.equals(now)) part(f).delete(); // the one being written is deleted by its writer
            f = saved.remove(path);
            if (f != null) file(f).delete();
        }
        if (todo.isEmpty()) error = "";
        store();
        notifyAll();
    }

    synchronized JSONObject progress() throws JSONException {
        JSONObject o = new JSONObject().put("left", todo.size()).put("now", now).put("percent", percent())
                .put("done", new JSONArray(done)).put("gone", new JSONArray(gone)).put("error", error);
        done = new ArrayList<>();
        gone = new ArrayList<>();
        return o;
    }

    private int percent() { return total > 0 ? (int) (at * 100 / total) : 0; }

    synchronized void close() {
        closed = true;
        notifyAll();
        if (running) platform.saving("", 0, 0);
        HttpURLConnection c = connection;
        if (c != null) new Thread(c::disconnect).start(); // not allowed on Android's main thread
    }

    // ---------- the work ----------

    private synchronized JSONObject next() {
        now = "";
        at = total = 0;
        if (!closed && error.isEmpty()) for (JSONObject f : todo.values()) {
            if (failed.contains(f.optString("path"))) continue;
            now = f.optString("path");
            platform.saving(f.optString("name"), todo.size(), 0);
            return f;
        }
        if (error.isEmpty() && !todo.isEmpty()) error = "TeraBox did not send them."; // only failed ones are left
        running = false;
        if (!closed) platform.saving("", 0, 0);
        return null;
    }

    private synchronized boolean wanted(String path) { return !closed && todo.containsKey(path); }

    void work() {
        synchronized (WRITING) {
            int tries = 0, failures = 0;
            for (JSONObject f; (f = next()) != null; ) {
                String path = f.optString("path");
                long before = part(f).length();
                try {
                    boolean complete = fetch(f, path);
                    synchronized (this) {
                        if (complete && wanted(path) && part(f).renameTo(file(f))) {
                            todo.remove(path);
                            saved.put(path, f);
                            done.add(f);
                            store();
                        } else if (!closed) {
                            part(f).delete();
                        }
                    }
                    tries = failures = 0;
                } catch (Exception e) {
                    String code = e instanceof TeraBox.ApiException ? ((TeraBox.ApiException) e).code : e instanceof IOException ? "NETWORK" : "API";
                    if (part(f).length() > before) tries = 0;
                    synchronized (this) {
                        if (!wanted(path)) {
                            if (!closed) part(f).delete();
                        } else if (code.equals("NETWORK")) {
                            if (++tries > 4) error = "The connection was lost.";
                            else pause(tries * tries * platform.patience());
                        } else if (code.equals("MISSING") || code.equals("GONE")) {
                            todo.remove(path);
                            part(f).delete();
                            gone.add(path);
                            store();
                        } else if (code.equals("API") && ++failures < 5) {
                            failed.add(path);
                            if (failed.containsAll(todo.keySet())) error = e.getMessage();
                        } else {
                            error = String.valueOf(e.getMessage());
                        }
                    }
                }
            }
        }
    }

    private synchronized void pause(long ms) {
        try {
            if (!closed) wait(ms);
        } catch (InterruptedException e) {
            closed = true; // only the closing server interrupts
        }
    }

    /** Downloads what is missing of a file; false if it is no longer wanted. */
    private boolean fetch(JSONObject f, String path) throws Exception {
        File part = part(f);
        long have = part.length();
        HttpURLConnection c = source.get().media(path, "bytes=" + have + "-");
        synchronized (this) { connection = c; }
        try {
            int status = c.getResponseCode();
            if (status == 416 && have > 0) { part.delete(); throw new IOException("start again"); }
            if (status != 200 && status != 206) throw new TeraBox.ApiException("API", "TeraBox answered with HTTP " + status + ".");
            String type = String.valueOf(c.getContentType()), range = c.getHeaderField("Content-Range");
            if (type.startsWith("text/html") || type.startsWith("application/json")) throw new TeraBox.ApiException("API", "TeraBox did not send the file.");
            if (status == 200) have = 0;
            else if (range == null || !range.startsWith("bytes " + have + "-")) throw new TeraBox.ApiException("API", "TeraBox sent the wrong part of the file.");
            long size = status == 200 ? c.getContentLengthLong() : Long.parseLong(range.substring(range.lastIndexOf('/') + 1));
            if (platform.saved().getUsableSpace() < size - have + SPARE) throw new TeraBox.ApiException("SPACE", "The phone is almost full. Free some space first.");
            synchronized (this) { at = have; total = size; }
            byte[] buf = new byte[65536];
            long told = 0;
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part, have > 0)) {
                for (int n; (n = in.read(buf)) > 0; ) {
                    if (!wanted(path)) return false;
                    out.write(buf, 0, n);
                    synchronized (this) {
                        at = have += n;
                        if (System.currentTimeMillis() - told > 1000 && !closed) {
                            told = System.currentTimeMillis();
                            platform.saving(f.optString("name"), todo.size(), percent());
                        }
                    }
                }
            }
            if (size >= 0 && have != size) throw new IOException("cut short");
            return true;
        } finally {
            synchronized (this) { connection = null; }
            c.disconnect();
        }
    }
}
