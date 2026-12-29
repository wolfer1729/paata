package app.teraplayer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioManager;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Keeps the app alive while something is loaded, so it plays with the screen
 * off, and provides the lock screen controls. The WebView does the playing.
 */
public final class PlaybackService extends Service {
    interface Controls { void run(String javascript); }

    static final class Track {
        String title = "", album = "", cover = "";
        boolean playing;
        long position, duration;
        float speed = 1;
    }

    static PlaybackService instance;
    static Track track = new Track();
    static Controls controls;

    private static final String CHANNEL = "playback";
    private MediaSession session;
    private String shown = "";
    private Bitmap art; // the cover in shown
    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;

    private final BroadcastReceiver unplugged = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { control("setPlaying(false)"); }
    };

    private static void control(String javascript) {
        if (controls != null) controls.run(javascript);
    }

    @SuppressWarnings("deprecation")
    @Override public void onCreate() {
        super.onCreate();
        instance = this;
        getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL, "Playback", NotificationManager.IMPORTANCE_LOW));
        cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Paata:playback");
        cpu.setReferenceCounted(false);
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE))
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Paata:playback");
        wifi.setReferenceCounted(false);
        session = new MediaSession(this, "Paata");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { control("setPlaying(true)"); }
            @Override public void onPause() { control("setPlaying(false)"); }
            @Override public void onStop() { control("setPlaying(false)"); }
            @Override public void onSkipToNext() { control("step(1)"); }
            @Override public void onSkipToPrevious() { control("step(-1)"); }
            @Override public void onSeekTo(long ms) { control("video.currentTime=" + ms / 1000.0); }
        });
        session.setActive(true);
        registerReceiver(unplugged, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY));
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        String action = intent == null ? null : intent.getAction();
        refresh(); // always, because Android requires the notification promptly
        if ("close".equals(action)) {
            control("setPlaying(false)");
            stopSelf();
        } else if (action != null) {
            control(action);
        }
        return START_NOT_STICKY;
    }

    void refresh() {
        Track t = track;
        if (!t.cover.equals(shown)) {
            shown = t.cover;
            art = shown.isEmpty() ? null : BitmapFactory.decodeFile(shown);
        }
        session.setMetadata(new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, t.title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, t.album) // the line phones show under the title
                .putString(MediaMetadata.METADATA_KEY_ALBUM, t.album)
                .putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, t.duration > 0 ? t.duration : -1).build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_SEEK_TO)
                .setState(t.playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, t.position, t.playing ? t.speed : 0)
                .build());
        if (t.playing) { cpu.acquire(6 * 60 * 60 * 1000L); wifi.acquire(); } else { cpu.release(); wifi.release(); }
        startForeground(1, new Notification.Builder(this, CHANNEL)
                .setSmallIcon(getResources().getIdentifier("icon_status", "drawable", getPackageName()))
                .setContentTitle(t.title)
                .setContentText(t.album)
                .setLargeIcon(art)
                .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE))
                .setDeleteIntent(press("close"))
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(t.playing)
                .setShowWhen(false)
                .addAction(button(android.R.drawable.ic_media_previous, "Previous", "step(-1)"))
                .addAction(t.playing ? button(android.R.drawable.ic_media_pause, "Pause", "setPlaying(false)")
                        : button(android.R.drawable.ic_media_play, "Play", "setPlaying(true)"))
                .addAction(button(android.R.drawable.ic_media_next, "Next", "step(1)"))
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2))
                .build());
        PaataWidget.changed(this);
    }

    @SuppressWarnings("deprecation")
    private Notification.Action button(int icon, String label, String action) {
        return new Notification.Action.Builder(icon, label, press(action)).build();
    }

    private PendingIntent press(String action) {
        return PendingIntent.getService(this, 0, new Intent(this, PlaybackService.class).setAction(action), PendingIntent.FLAG_IMMUTABLE);
    }

    @Override public void onTaskRemoved(Intent root) { stopSelf(); } // swiped away from recent apps

    @Override public void onDestroy() {
        instance = null;
        PaataWidget.changed(this);
        unregisterReceiver(unplugged);
        cpu.release();
        wifi.release();
        session.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
