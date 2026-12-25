package app.teraplayer;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Runs the app's server on a computer; signing in just grants the fake cookie. */
final class DevServer {
    /** The sign-in must reach TeraBox's own hosts and nobody else. */
    private static void checkCookies() throws Exception {
        Platform p = (Platform) java.lang.reflect.Proxy.newProxyInstance(DevServer.class.getClassLoader(), new Class<?>[] {Platform.class},
                (proxy, m, a) -> String.valueOf(a[0]).startsWith("https://www.1024terabox.com") ? "lang=en; ndus=me" : null);
        TeraBox box = new TeraBox(p, "https://www.1024terabox.com");
        for (String u : new String[] {"https://d.terabox.com/f", "https://d.1024terabox.com/f", "https://d.terabox.app/f"}) {
            if (!"ndus=me".equals(box.cookiesFor(u))) throw new AssertionError("no sign-in sent to " + u);
        }
        for (String u : new String[] {"http://d.terabox.com/f", "https://evilterabox.com/f", "https://terabox.com.evil.net/f", "https://cdn.example.com/f?terabox.com"}) {
            if (box.cookiesFor(u) != null) throw new AssertionError("sign-in leaked to " + u);
        }
    }

    public static void main(String[] args) throws Exception {
        checkCookies();
        if (!LocalServer.newer("1.10.0", "1.9.9") || LocalServer.newer("1.7.0", "1.7.0") || LocalServer.newer("1.7", "1.7.1")) throw new AssertionError("version order");
        java.net.ServerSocket before = new java.net.ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"));
        new Thread(() -> { try { Thread.sleep(300); before.close(); } catch (Exception e) { e.printStackTrace(); } }).start();
        try (java.net.ServerSocket after = LocalServer.bind(before.getLocalPort())) {
            if (after.getLocalPort() != before.getLocalPort()) throw new AssertionError("did not wait for its port");
        }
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
            @Override public File covers() { File d = new File(args[2], "covers"); d.mkdirs(); return d; }
            @Override public File saved() { File d = new File(args[2], "saved"); d.mkdirs(); return d; }
            @Override public void saving(String name, int left, int percent) { if (left == 0) System.err.println("saving ended"); }
            @Override public long patience() { return 20; }
            @Override public byte[] shrink(byte[] picture, int size) {
                try {
                    java.awt.image.BufferedImage from = javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(picture));
                    double scale = Math.min(1, (double) size / Math.max(from.getWidth(), from.getHeight()));
                    int w = (int) (from.getWidth() * scale), h = (int) (from.getHeight() * scale);
                    java.awt.image.BufferedImage to = new java.awt.image.BufferedImage(w, h, java.awt.image.BufferedImage.TYPE_INT_RGB);
                    to.createGraphics().drawImage(from.getScaledInstance(w, h, java.awt.Image.SCALE_AREA_AVERAGING), 0, 0, null);
                    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                    javax.imageio.ImageIO.write(to, "jpg", out);
                    return out.toByteArray();
                } catch (IOException e) { return null; }
            }
            @Override public void upload(String url) { if (!url.equals(host + "/main?category=all&path=%2FShows")) throw new IllegalStateException("wrong page " + url); }
            @Override public String version() { return "1.10.0"; }
            @Override public String releases() { return host + "/releases"; }
            @Override public void install(InputStream apk) throws IOException { if (!"new app".equals(TeraBox.readText(apk))) throw new IOException("wrong file"); }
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
