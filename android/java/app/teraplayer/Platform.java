package app.teraplayer;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;

/** What the server needs from its surroundings, so it also runs in desktop tests. */
interface Platform {
    /** Cookie header value for this URL, or null. */
    String cookies(String url);
    void clearCookies();
    InputStream asset(String name) throws IOException;
    String get(String key, String fallback);
    void put(String key, String value);
    /** Opens TeraBox's sign-in page; the UI reloads once it succeeds. */
    void login(String host);
    /** Shows a shared link on TeraBox's page, for a password or a human check. */
    void verify(String url);
    /** Shows a folder of the user's TeraBox on TeraBox's own page, for adding files to it. */
    void upload(String url);
    String userAgent();
    String version();
    /** Address of the page that lists Paata's releases. */
    String releases();
    /** Hands a downloaded app to Android, which checks its signature and asks the user. */
    void install(InputStream apk) throws IOException;
    /** Folder for album covers. */
    File covers();
    /** Folder for songs and videos kept on the phone. */
    File saved();
    /** Tells how saving goes, so that Android keeps the app awake for it; left is 0 when it ends. */
    void saving(String name, int left, int percent);
    /** Milliseconds to wait before trying a lost connection again; later tries wait longer. */
    long patience();
    /** A JPEG of a picture, at most this wide and high, or null if it is not one. */
    byte[] shrink(byte[] picture, int size);
}
