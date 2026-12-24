package app.teraplayer;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Runs the app's server on a computer; signing in just grants the fake cookie. */
final class DevServer {
    public static void main(String[] args) throws Exception {
        String host = args[0];
        Map<String, String> store = new ConcurrentHashMap<>();
        String[] cookie = {null};
        LocalServer[] server = {null};
        Platform platform = new Platform() {
            @Override public String cookies(String url) { return url.startsWith(host) ? cookie[0] : null; }
            @Override public void clearCookies() { cookie[0] = null; }
            @Override public InputStream asset(String name) throws IOException { return new FileInputStream(new File(args[1], name)); }
            @Override public String get(String key, String fallback) { return store.getOrDefault(key, fallback); }
            @Override public void put(String key, String value) { store.put(key, value); }
            @Override public String userAgent() { return "test"; }
            @Override public void verify(String url) { System.err.println("verify " + url); }
            @Override public void login(String h) {
                cookie[0] = "ndus=ok";
                try { server[0].signedIn(h); } catch (Exception e) { e.printStackTrace(); }
            }
        };
        server[0] = new LocalServer(platform, host, "https://www.1024terabox.com");
        System.out.println(server[0].url());
        Thread.currentThread().join();
    }
}
