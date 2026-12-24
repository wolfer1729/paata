package app.teraplayer;

import android.content.Context;
import android.view.View;
import android.webkit.WebView;

/** A WebView pauses video once it is hidden, so it is not told while something is loaded. */
final class PlayerWebView extends WebView {
    PlayerWebView(Context context) { super(context); }

    @Override protected void onWindowVisibilityChanged(int visibility) {
        if (visibility == VISIBLE || PlaybackService.instance == null) super.onWindowVisibilityChanged(visibility);
    }

    @Override protected void onVisibilityChanged(View changed, int visibility) {
        if (visibility == VISIBLE || PlaybackService.instance == null) super.onVisibilityChanged(changed, visibility);
    }

    /** Leaving full screen makes the WebView look at the real state again; undo that. */
    void stayVisible() {
        super.onWindowVisibilityChanged(VISIBLE);
        super.onVisibilityChanged(this, VISIBLE);
    }
}
