package app.teraplayer;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.Shader;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;

/**
 * The player on the home screen. The four kinds only differ in the size they
 * start with; what a widget shows follows from the size the user gives it.
 */
public abstract class PaataWidget extends AppWidgetProvider {
    public static final class Small extends PaataWidget { }
    public static final class Bar extends PaataWidget { }
    public static final class Square extends PaataWidget { }
    public static final class Large extends PaataWidget { }

    private static String shown = "";

    static Class<?> kind(String size) {
        switch (size) {
            case "small": return Small.class;
            case "bar": return Bar.class;
            case "square": return Square.class;
            case "large": return Large.class;
            default: return null;
        }
    }

    /** Called often while playing, so it only redraws what the user would notice. */
    static void changed(Context context) {
        PlaybackService.Track t = PlaybackService.track;
        boolean live = PlaybackService.instance != null;
        String now = live + "|" + t.playing + "|" + t.title + "|" + t.album + "|" + t.cover;
        if (now.equals(shown)) return;
        shown = now;
        if (live && !t.title.isEmpty()) { // to show the last song when Paata is closed
            store(context).edit().putString("title", t.title).putString("album", t.album).putString("cover", t.cover).apply();
        }
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        if (manager == null) return;
        for (Class<?> kind : new Class<?>[] {Small.class, Bar.class, Square.class, Large.class}) {
            for (int id : manager.getAppWidgetIds(new ComponentName(context, kind))) draw(context, manager, id);
        }
    }

    private static SharedPreferences store(Context context) { return context.getSharedPreferences("widget", Context.MODE_PRIVATE); }

    @Override public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) draw(context, manager, id);
    }

    @Override public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        draw(context, manager, id);
    }

    @Override public void onReceive(Context context, Intent intent) {
        String action = String.valueOf(intent.getAction()), script;
        switch (action) {
            case "toggle": script = "toggle()"; break;
            case "next": script = "step(1)"; break;
            case "previous": script = "step(-1)"; break;
            default: super.onReceive(context, intent); return;
        }
        if (PlaybackService.instance != null && PlaybackService.controls != null) {
            PlaybackService.controls.run(script);
            return;
        }
        // Android ended Paata without telling the widget, so it still showed the buttons of a playing song.
        shown = "";
        changed(context);
        try {
            context.startActivity(player(context, true));
        } catch (RuntimeException e) {
            // not allowed from here on some phones; the widget's play button now opens Paata itself
        }
    }

    private static Intent player(Context context, boolean play) {
        return new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("play", play);
    }

    private static void draw(Context context, AppWidgetManager manager, int id) {
        Bundle o = manager.getAppWidgetOptions(id);
        boolean wide = context.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        int w = o.getInt(wide ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int h = o.getInt(wide ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        if (w <= 0 || h <= 0) { // the home screen has not said yet
            float dp = context.getResources().getDisplayMetrics().density;
            android.appwidget.AppWidgetProviderInfo info = manager.getAppWidgetInfo(id);
            w = info == null ? 250 : (int) (info.minWidth / dp);
            h = info == null ? 60 : (int) (info.minHeight / dp);
        }
        manager.updateAppWidget(id, views(context, w, h));
    }

    /** What fits in this many dp. */
    static RemoteViews views(Context context, int w, int h) {
        PlaybackService.Track t = PlaybackService.track;
        boolean live = PlaybackService.instance != null && !t.title.isEmpty(), playing = live && t.playing;
        SharedPreferences last = store(context);
        String title = live ? t.title : last.getString("title", "Paata"), album = live ? t.album : last.getString("album", "Your music");
        String cover = live ? t.cover : last.getString("cover", "");

        // One cell only has room for a play button. Every other size shows the song and all the buttons.
        boolean small = w < 110, flat = !small && h < 130, stack = flat && w < 270 && h >= 72, bar = flat && !stack;
        RemoteViews v = new RemoteViews(context.getPackageName(), small ? R.layout.widget_small : stack ? R.layout.widget_stack : bar ? R.layout.widget_bar : R.layout.widget_large);
        if (!stack) {
            Bitmap picture = cover.isEmpty() ? null : picture(cover, bar, small);
            v.setImageViewBitmap(R.id.w_cover, picture);
            v.setViewVisibility(R.id.w_note, picture == null ? View.VISIBLE : View.GONE);
        }
        v.setImageViewResource(R.id.w_play, playing ? R.drawable.w_pause : R.drawable.w_play);
        v.setContentDescription(R.id.w_play, playing ? "Pause" : "Play");
        v.setOnClickPendingIntent(android.R.id.background, PendingIntent.getActivity(context, 2, player(context, false), PendingIntent.FLAG_IMMUTABLE));
        // With Paata closed, every button opens it and plays the last song.
        PendingIntent start = PendingIntent.getActivity(context, 1, player(context, true), PendingIntent.FLAG_IMMUTABLE);
        v.setOnClickPendingIntent(R.id.w_play, live ? press(context, "toggle") : start);
        if (small) return v;
        v.setTextViewText(R.id.w_title, title);
        v.setTextViewText(R.id.w_album, album);
        v.setViewVisibility(R.id.w_album, album.isEmpty() || (stack ? h < 92 : !bar && h < 160) ? View.GONE : View.VISIBLE);
        if (bar) v.setViewVisibility(R.id.w_picture, w >= 270 ? View.VISIBLE : View.GONE);
        v.setOnClickPendingIntent(R.id.w_next, live ? press(context, "next") : start);
        v.setOnClickPendingIntent(R.id.w_prev, live ? press(context, "previous") : start);
        return v;
    }

    private static PendingIntent press(Context context, String action) {
        return PendingIntent.getBroadcast(context, 0, new Intent(context, Bar.class).setAction(action)
                .addFlags(Intent.FLAG_RECEIVER_FOREGROUND), PendingIntent.FLAG_IMMUTABLE);
    }

    /** The cover, or for the bar a small square one with round corners. */
    private static Bitmap picture(String file, boolean bar, boolean small) {
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = bar || small ? 2 : 1;
        Bitmap from = BitmapFactory.decodeFile(file, o);
        if (from == null || !bar) return from;
        int size = 176;
        float scale = (float) size / Math.min(from.getWidth(), from.getHeight());
        Matrix m = new Matrix();
        m.setScale(scale, scale);
        m.postTranslate((size - from.getWidth() * scale) / 2, (size - from.getHeight() * scale) / 2);
        BitmapShader shader = new BitmapShader(from, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP);
        shader.setLocalMatrix(m);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        paint.setShader(shader);
        Bitmap to = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        new Canvas(to).drawRoundRect(0, 0, size, size, 32, 32, paint);
        return to;
    }
}
