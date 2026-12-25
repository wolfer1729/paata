package app.teraplayer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.IBinder;
import android.os.PowerManager;

/** Keeps the app awake while files are copied to the phone. */
public final class SaveService extends Service {
    private static final String CHANNEL = "saving";
    private static SaveService instance;
    private static String name = "";
    private static int left, percent;

    private int id;
    private PowerManager.WakeLock cpu;
    private WifiManager.WifiLock wifi;

    /** On the main thread. With nothing left, the service ends itself: Android punishes stopping one that is still starting. */
    static void show(Context context, String name, int left, int percent) {
        SaveService.name = name;
        SaveService.left = left;
        SaveService.percent = percent;
        if (instance != null) { instance.refresh(); return; }
        if (left == 0) return;
        try {
            context.startForegroundService(new Intent(context, SaveService.class));
        } catch (IllegalStateException e) {
            // Android refuses this from the background; saving with the app open still works
        }
    }

    @SuppressWarnings("deprecation")
    @Override public void onCreate() {
        super.onCreate();
        getSystemService(NotificationManager.class).createNotificationChannel(
                new NotificationChannel(CHANNEL, "Saving on this phone", NotificationManager.IMPORTANCE_LOW));
        cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Paata:saving");
        cpu.setReferenceCounted(false);
        wifi = ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE))
                .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Paata:saving");
        wifi.setReferenceCounted(false);
    }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        instance = this;
        this.id = id;
        cpu.acquire(6 * 60 * 60 * 1000L);
        wifi.acquire();
        refresh();
        return START_NOT_STICKY;
    }

    private void refresh() {
        startForeground(2, new Notification.Builder(this, CHANNEL)
                .setSmallIcon(getResources().getIdentifier("icon_status", "drawable", getPackageName()))
                .setContentTitle("Saving on this phone")
                .setContentText(left > 1 ? name + " and " + (left - 1) + " more" : name)
                .setProgress(100, percent, false)
                .setContentIntent(PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE))
                .setOnlyAlertOnce(true)
                .setOngoing(true)
                .setShowWhen(false)
                .build());
        if (left == 0) { instance = null; stopSelf(id); }
    }

    @Override public void onDestroy() {
        if (instance == this) instance = null;
        cpu.release();
        wifi.release();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
