package app.teraplayer;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONObject;

public final class MainActivity extends Activity implements Platform {
    // Domains run by TeraBox. Some networks block terabox.com but not the others.
    private static final String[] HOSTS = {
        "https://www.1024terabox.com", "https://www.terabox.app", "https://www.terabox.com",
    };
    private static final int LOGIN = 1;
    private static final int VERIFY = 2;

    static LocalServer server; // also used by LoginActivity to confirm the session

    private PlayerWebView web;
    private String userAgent;
    private SharedPreferences prefs;
    private View fullScreen;
    private WebChromeClient.CustomViewCallback fullScreenDone;

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("settings", MODE_PRIVATE);
        web = new PlayerWebView(this);
        web.setBackgroundColor(0xFF121317);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false); // needed to move on to the next file
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        userAgent = s.getUserAgentString();
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface public void keepScreenOn(boolean on) {
                runOnUiThread(() -> {
                    if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                });
            }
            /** Called whenever the loaded track, its state or its position jumps. */
            @JavascriptInterface public void nowPlaying(String title, boolean playing, double position, double duration, double speed, String album, String cover) {
                PlaybackService.Track t = new PlaybackService.Track();
                t.title = title;
                t.album = album;
                t.cover = cover.matches("[0-9a-f]{40}") ? new File(covers(), cover).getPath() : "";
                t.playing = playing;
                t.position = (long) (position * 1000);
                t.duration = (long) (duration * 1000);
                t.speed = (float) speed;
                runOnUiThread(() -> updatePlayback(t));
            }
            @JavascriptInterface public void stopped() {
                runOnUiThread(() -> stopService(new Intent(MainActivity.this, PlaybackService.class)));
            }
        }, "Android");
        PlaybackService.controls = js -> web.evaluateJavascript(js + ";0", null);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback done) { enterFullScreen(view, done); }
            @Override public void onHideCustomView() { exitFullScreen(); }
        });
        try {
            if (server != null) server.close();
            server = new LocalServer(this, HOSTS);
            web.loadUrl(server.url());
        } catch (IOException e) {
            web.loadData("The player could not start. Close it and try again.", "text/plain", "utf-8");
        }
    }

    private void updatePlayback(PlaybackService.Track t) {
        PlaybackService.track = t;
        if (PlaybackService.instance != null) {
            PlaybackService.instance.refresh();
        } else if (t.playing) {
            try {
                startForegroundService(new Intent(this, PlaybackService.class));
            } catch (IllegalStateException e) {
                // Android refuses this from the background; playing with the app open still works
            }
        }
    }

    @Override protected void onDestroy() {
        PlaybackService.controls = null;
        stopService(new Intent(this, PlaybackService.class));
        if (server != null && isFinishing()) { server.close(); server = null; }
        web.destroy();
        super.onDestroy();
    }

    @Override protected void onStop() {
        super.onStop();
        CookieManager.getInstance().flush();
        if (PlaybackService.instance == null) return;
        boolean playing = PlaybackService.track.playing;
        exitFullScreen(); // the full-screen view cannot be kept playing while hidden
        web.stayVisible();
        web.postDelayed(() -> {
            if (PlaybackService.instance == null || web.hasWindowFocus()) return;
            web.stayVisible();
            if (playing) web.evaluateJavascript("video.play();0", null);
        }, 700);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request == VERIFY) { web.evaluateJavascript("refreshAll()", null); return; }
        if (request != LOGIN) return;
        if (result == RESULT_OK) web.evaluateJavascript("signedIn()", null);
        else web.evaluateJavascript("loginEnded(" + JSONObject.quote(
                data == null ? "" : data.getStringExtra("error")) + ")", null);
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        if (fullScreen != null) { exitFullScreen(); return; }
        web.evaluateJavascript("window.goBack ? goBack() : false", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    // ---------- full screen ----------

    @SuppressWarnings("deprecation")
    private void enterFullScreen(View view, WebChromeClient.CustomViewCallback done) {
        if (fullScreen != null) { done.onCustomViewHidden(); return; }
        fullScreen = view;
        fullScreenDone = done;
        ((ViewGroup) getWindow().getDecorView()).addView(view, new ViewGroup.LayoutParams(-1, -1));
        view.setBackgroundColor(0xFF000000);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
    }

    @SuppressWarnings("deprecation")
    private void exitFullScreen() {
        if (fullScreen == null) return;
        ((ViewGroup) getWindow().getDecorView()).removeView(fullScreen);
        fullScreen = null;
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        fullScreenDone.onCustomViewHidden();
    }

    // ---------- Platform ----------

    @Override public String cookies(String url) { return CookieManager.getInstance().getCookie(url); }
    @Override public void clearCookies() {
        CookieManager.getInstance().removeAllCookies(null);
        CookieManager.getInstance().flush();
    }
    @Override public InputStream asset(String name) throws IOException { return getAssets().open(name); }
    @Override public String get(String key, String fallback) { return prefs.getString(key, fallback); }
    @Override public void put(String key, String value) { prefs.edit().putString(key, value).apply(); }
    @Override public String userAgent() { return userAgent; }
    @Override public File covers() {
        File dir = new File(getFilesDir(), "covers");
        dir.mkdirs();
        return dir;
    }
    @Override public byte[] shrink(byte[] picture) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(picture, 0, picture.length, o);
        o.inJustDecodeBounds = false;
        o.inSampleSize = 1;
        while (Math.max(o.outWidth, o.outHeight) / o.inSampleSize >= 1200) o.inSampleSize *= 2;
        Bitmap b = BitmapFactory.decodeByteArray(picture, 0, picture.length, o);
        if (b == null) return null;
        float scale = Math.min(1, 600f / Math.max(b.getWidth(), b.getHeight()));
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Bitmap.createScaledBitmap(b, Math.max(1, Math.round(b.getWidth() * scale)), Math.max(1, Math.round(b.getHeight() * scale)), true)
                .compress(Bitmap.CompressFormat.JPEG, 85, out);
        return out.toByteArray();
    }
    @Override public void verify(String url) {
        runOnUiThread(() -> startActivityForResult(
                new Intent(this, LoginActivity.class).putExtra("url", url), VERIFY));
    }
    @Override public void login(String host) {
        runOnUiThread(() -> startActivityForResult(
                new Intent(this, LoginActivity.class).putExtra("host", host), LOGIN));
    }
}
