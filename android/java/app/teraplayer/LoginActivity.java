package app.teraplayer;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * TeraBox's own pages. For sign-in it closes itself once the session can list
 * files; for a shared link the user goes back when done.
 */
public final class LoginActivity extends Activity {
    private static final String DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView web;
    private boolean checking;
    private String rejected = ""; // cookie already tried, so a bad one is not retried forever

    @SuppressLint("SetJavaScriptEnabled")
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setTitle("Sign in to TeraBox");
        web = new WebView(this);
        setContentView(web);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true); // sign-in spans several domains
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return !"https".equals(r.getUrl().getScheme()); // ignore "open in our app" links
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) fail("Could not open " + r.getUrl().getHost() + ". Try another address.");
            }
        });
        String url = getIntent().getStringExtra("url");
        if (url != null) {
            setTitle("Finish on TeraBox, then go back");
            web.loadUrl(url);
            return;
        }
        // Phones are sent to an advert, or to a form without email sign-in, so ask for the full site.
        web.getSettings().setUserAgentString(DESKTOP);
        web.getSettings().setUseWideViewPort(true);
        web.getSettings().setLoadWithOverviewMode(true);
        web.getSettings().setBuiltInZoomControls(true);
        web.getSettings().setDisplayZoomControls(false);
        String host = getIntent().getStringExtra("host");
        // An expired cookie would otherwise look like a finished sign-in.
        CookieManager.getInstance().removeAllCookies(done -> {
            web.loadUrl(host + "/login");
            handler.postDelayed(this::check, 1500);
        });
    }

    /** The page signs in without navigating, so watch for the session cookie. */
    private void check() {
        handler.postDelayed(this::check, 1500);
        if (checking || web.getUrl() == null) return;
        Uri page = Uri.parse(web.getUrl());
        String host = page.getScheme() + "://" + page.getHost();
        String cookies = CookieManager.getInstance().getCookie(host);
        LocalServer server = MainActivity.server;
        if (server == null || cookies == null || !cookies.contains("ndus=") || cookies.equals(rejected)) return;
        checking = true;
        new Thread(() -> {
            boolean ok;
            try {
                server.signedIn(host);
                ok = true;
            } catch (Exception e) {
                ok = false;
            }
            boolean success = ok;
            handler.post(() -> {
                checking = false;
                rejected = cookies;
                if (success && !isFinishing()) { setResult(RESULT_OK); finish(); }
            });
        }).start();
    }

    private void fail(String message) {
        setResult(RESULT_CANCELED, new Intent().putExtra("error", message));
        finish();
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        web.destroy();
        super.onDestroy();
    }
}
