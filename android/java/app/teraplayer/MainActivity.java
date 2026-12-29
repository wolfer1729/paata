package app.teraplayer;

import java.io.OutputStream;
import android.os.Build;
import android.content.pm.PackageManager;
import android.content.pm.PackageInstaller;
import android.content.IntentFilter;
import android.content.Context;
import android.content.BroadcastReceiver;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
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
import android.widget.FrameLayout;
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
    private static final int UPLOAD = 3;
    private static final String INSTALL = "app.teraplayer.INSTALL";
    /** The page is drawn behind the phone's own bars. */
    private static final int BEHIND_BARS = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;

    static LocalServer server; // also used by LoginActivity to confirm the session

    // A new screen can open before the old one is gone, which must then leave these alone.
    private LocalServer mine;
    private PlaybackService.Controls controls;
    private PlayerWebView web;
    private volatile boolean inFront, playAsked;
    private volatile String insets = "0,0"; // room for the phone's bars at the top and bottom, in the page's pixels
    private int bars = BEHIND_BARS;
    private String userAgent;
    private SharedPreferences prefs;
    private View fullScreen;
    private WebChromeClient.CustomViewCallback fullScreenDone;

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("settings", MODE_PRIVATE);
        // not when Android brings back an old screen, which was opened long ago
        if (state == null && (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) onNewIntent(getIntent());
        IntentFilter results = new IntentFilter(INSTALL);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(installing, results, RECEIVER_NOT_EXPORTED);
        else registerReceiver(installing, results, "app.teraplayer.PRIVATE", null);
        web = new PlayerWebView(this);
        web.setBackgroundColor(0xFF121317);
        setContentView(behindBars(web));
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
            /** The page itself cannot tell, because it is kept "visible" to go on playing. */
            @JavascriptInterface public boolean inFront() { return inFront; }
            /** Asks Android to put a widget on the home screen; false when this home screen cannot be asked. */
            @JavascriptInterface public boolean addWidget(String size) {
                Class<?> kind = PaataWidget.kind(size);
                AppWidgetManager m = getSystemService(AppWidgetManager.class);
                return kind != null && m != null && m.isRequestPinAppWidgetSupported()
                        && m.requestPinAppWidget(new ComponentName(MainActivity.this, kind), null, null);
            }
            /** Whether the widget's play button opened the app; true only once. */
            @JavascriptInterface public boolean playAsked() {
                boolean asked = playAsked;
                playAsked = false;
                return asked;
            }
            @JavascriptInterface public String insets() { return insets; }
            /** A light page needs dark signs in the phone's bars. */
            @JavascriptInterface public void lightTheme(boolean on) {
                runOnUiThread(() -> {
                    bars = BEHIND_BARS | (on ? View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
                    if (fullScreen == null) getWindow().getDecorView().setSystemUiVisibility(bars);
                });
            }
            /** Starts the screen and its server afresh, when the server no longer answers. */
            @JavascriptInterface public void restart() { runOnUiThread(MainActivity.this::recreate); }
            @JavascriptInterface public void stopped() {
                runOnUiThread(() -> stopService(new Intent(MainActivity.this, PlaybackService.class)));
            }
        }, "Android");
        controls = js -> web.evaluateJavascript(js + ";0", null);
        PlaybackService.controls = controls;
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return true; }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onShowCustomView(View view, CustomViewCallback done) { enterFullScreen(view, done); }
            @Override public void onHideCustomView() { exitFullScreen(); }
            /** Nothing, instead of Android's grey play sign while a video loads. */
            @Override public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }
        });
        try {
            if (server != null) server.close();
            server = mine = new LocalServer(this, HOSTS);
            web.loadUrl(server.url());
        } catch (IOException e) {
            web.loadData("The player could not start. Close it and try again.", "text/plain", "utf-8");
        }
    }

    /** Lets the page fill the whole screen and tells it how much the bars cover; the keyboard still makes it smaller. */
    @SuppressWarnings("deprecation")
    private View behindBars(View page) {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF121317);
        root.addView(page, new FrameLayout.LayoutParams(-1, -1));
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        getWindow().setStatusBarColor(0);
        getWindow().setNavigationBarColor(0);
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        getWindow().getDecorView().setSystemUiVisibility(bars);
        root.setOnApplyWindowInsetsListener((v, i) -> {
            int bottom = i.getSystemWindowInsetBottom();
            boolean keyboard = bottom > i.getStableInsetBottom();
            v.setPadding(i.getSystemWindowInsetLeft(), 0, i.getSystemWindowInsetRight(), keyboard ? bottom : 0);
            float density = getResources().getDisplayMetrics().density;
            insets = Math.round(i.getSystemWindowInsetTop() / density) + "," + (keyboard ? 0 : Math.round(bottom / density));
            web.evaluateJavascript("window.setInsets && setInsets(" + insets + ")", null);
            return i.consumeSystemWindowInsets();
        });
        return root;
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
        unregisterReceiver(installing);
        if (PlaybackService.controls == controls) {
            PlaybackService.controls = null;
            stopService(new Intent(this, PlaybackService.class));
        }
        if (server == mine && mine != null && isFinishing()) { server.close(); server = null; }
        web.destroy();
        super.onDestroy();
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getBooleanExtra("play", false)) playAsked = true; // the page asks for this when it is shown
    }

    @Override protected void onResume() {
        super.onResume();
        inFront = true;
        web.evaluateJavascript("window.appShown && appShown()", null);
    }

    @Override protected void onPause() {
        inFront = false;
        super.onPause();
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
        if (request == UPLOAD) { web.evaluateJavascript("uploadEnded()", null); return; }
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
        getWindow().getDecorView().setSystemUiVisibility(BEHIND_BARS | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
    }

    @SuppressWarnings("deprecation")
    private void exitFullScreen() {
        if (fullScreen == null) return;
        ((ViewGroup) getWindow().getDecorView()).removeView(fullScreen);
        fullScreen = null;
        getWindow().getDecorView().setSystemUiVisibility(bars);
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
    @Override public String version() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            throw new AssertionError(e);
        }
    }
    @Override public String releases() { return "https://github.com/wolfer1729/paata/releases"; }
    @Override public void install(InputStream apk) throws IOException {
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(getPackageName());
        int id = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            try (OutputStream out = session.openWrite("Paata.apk", 0, -1)) {
                byte[] buf = new byte[65536];
                for (int n; (n = apk.read(buf)) > 0; ) out.write(buf, 0, n);
                session.fsync(out);
            } catch (IOException e) {
                session.abandon();
                throw new IOException("The update could not be downloaded. Try again later.");
            }
            // Android adds the result to this intent, so it has to be changeable.
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            session.commit(PendingIntent.getBroadcast(this, 0, new Intent(INSTALL).setPackage(getPackageName()), flags).getIntentSender());
        }
    }

    /** Android's answer to an update: first a question for the user, then the result. */
    private final BroadcastReceiver installing = new BroadcastReceiver() {
        @SuppressWarnings("deprecation")
        @Override public void onReceive(Context c, Intent i) {
            int status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                startActivity((Intent) i.getParcelableExtra(Intent.EXTRA_INTENT));
            } else if (status != PackageInstaller.STATUS_SUCCESS) {
                String why = status == PackageInstaller.STATUS_FAILURE_ABORTED ? "The update was cancelled."
                        : "Android could not install the update. " + i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                web.evaluateJavascript("updateEnded(" + JSONObject.quote(why) + ")", null);
            }
        }
    };

    @Override public File covers() {
        File dir = new File(getFilesDir(), "covers");
        dir.mkdirs();
        return dir;
    }
    @Override public File saved() {
        File dir = new File(getFilesDir(), "saved");
        dir.mkdirs();
        return dir;
    }
    @Override public void saving(String name, int left, int percent) {
        runOnUiThread(() -> SaveService.show(getApplicationContext(), name, left, percent));
    }
    @Override public long patience() { return 2000; }
    @Override public byte[] shrink(byte[] picture, int size) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(picture, 0, picture.length, o);
        o.inJustDecodeBounds = false;
        o.inSampleSize = 1;
        while (Math.max(o.outWidth, o.outHeight) / o.inSampleSize >= 2 * size) o.inSampleSize *= 2;
        Bitmap b = BitmapFactory.decodeByteArray(picture, 0, picture.length, o);
        if (b == null) return null;
        float scale = Math.min(1, (float) size / Math.max(b.getWidth(), b.getHeight()));
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        Bitmap.createScaledBitmap(b, Math.max(1, Math.round(b.getWidth() * scale)), Math.max(1, Math.round(b.getHeight() * scale)), true)
                .compress(Bitmap.CompressFormat.JPEG, 85, out);
        return out.toByteArray();
    }
    @Override public void verify(String url) {
        runOnUiThread(() -> startActivityForResult(
                new Intent(this, LoginActivity.class).putExtra("url", url), VERIFY));
    }
    @Override public void upload(String url) {
        runOnUiThread(() -> startActivityForResult(
                new Intent(this, LoginActivity.class).putExtra("url", url).putExtra("upload", true), UPLOAD));
    }
    @Override public void login(String host) {
        runOnUiThread(() -> startActivityForResult(
                new Intent(this, LoginActivity.class).putExtra("host", host), LOGIN));
    }
}
