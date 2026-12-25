package app.teraplayer;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.IOException;
import org.json.JSONObject;

/**
 * TeraBox's own pages. For sign-in it closes itself once the session can list
 * files; for a shared link or an upload the user goes back when done.
 */
public final class LoginActivity extends Activity {
    private static final String DESKTOP = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private static final int FILES = 1;
    private WebView web;
    private ValueCallback<Uri[]> chosen; // the page waiting for files
    private boolean checking, uploading;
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
            @Override public void onPageCommitVisible(WebView v, String url) { fitUploadPage(); }
            @Override public void onPageFinished(WebView v, String url) { fitUploadPage(); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) fail("Could not open " + r.getUrl().getHost() + ". Try another address.");
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> done, FileChooserParams params) {
                if (chosen != null) chosen.onReceiveValue(null);
                chosen = done;
                startActivityForResult(new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*").putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true), FILES);
                return true;
            }
        });
        String url = getIntent().getStringExtra("url");
        if (getIntent().getBooleanExtra("upload", false)) {
            setTitle("Upload, wait, then go back");
            uploading = true;
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            fullSite();
            web.loadUrl(url);
            return;
        }
        if (url != null) {
            setTitle("Finish on TeraBox, then go back");
            web.loadUrl(url);
            return;
        }
        // Phones are sent to an advert, or to a form without email sign-in, so ask for the full site.
        fullSite();
        String host = getIntent().getStringExtra("host");
        // An expired cookie would otherwise look like a finished sign-in.
        CookieManager.getInstance().removeAllCookies(done -> {
            web.loadUrl(host + "/login");
            handler.postDelayed(this::check, 1500);
        });
    }

    private void fitUploadPage() {
        if (!uploading) return;
        try {
            String css = TeraBox.readText(getAssets().open("upload.css"));
            web.evaluateJavascript("if (!document.getElementById('paata')) { const s = document.createElement('style'); s.id = 'paata'; s.textContent = "
                    + JSONObject.quote(css) + "; document.head.append(s); dispatchEvent(new Event('resize')); }", null);
        } catch (IOException e) {
            throw new AssertionError(e); // it is part of the app
        }
    }

    private void fullSite() {
        web.getSettings().setUserAgentString(DESKTOP);
        web.getSettings().setUseWideViewPort(true);
        web.getSettings().setLoadWithOverviewMode(true);
        web.getSettings().setBuiltInZoomControls(true);
        web.getSettings().setDisplayZoomControls(false);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request != FILES || chosen == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null && data.getClipData() != null) {
            files = new Uri[data.getClipData().getItemCount()];
            for (int i = 0; i < files.length; i++) files[i] = data.getClipData().getItemAt(i).getUri();
        } else if (result == RESULT_OK && data != null && data.getData() != null) {
            files = new Uri[] {data.getData()};
        }
        chosen.onReceiveValue(files);
        chosen = null;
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
        if (uploading) {
            new AlertDialog.Builder(this).setTitle("Leave this page?")
                    .setMessage("Uploads that are not finished will stop.")
                    .setPositiveButton("Leave", (d, w) -> finish()).setNegativeButton("Stay", null).show();
        } else if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        web.destroy();
        super.onDestroy();
    }
}
