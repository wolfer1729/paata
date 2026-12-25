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
    /** A small JPEG of a picture, or null if it is not one. */
    byte[] shrink(byte[] picture);
}
