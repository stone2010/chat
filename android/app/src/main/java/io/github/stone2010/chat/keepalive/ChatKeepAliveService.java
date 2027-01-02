package io.github.stone2010.chat.keepalive;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import io.github.stone2010.chat.MainActivity;
import io.github.stone2010.chat.R;

public class ChatKeepAliveService extends Service {
    public static final String CHANNEL_SERVICE = "chat_service";
    /** v3 渠道：避免 v2 在澎湃/鸿蒙上已被降级为无横幅或静音且系统不允许代码升级渠道配置 */
    public static final String CHANNEL_MESSAGES = "chat_messages_v3";
    public static final int NOTIFICATION_ID = 1001;

    public static volatile boolean isRunning = false;
    public static volatile boolean isAppInForeground = false;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    public static void createNotificationChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel serviceChannel = new NotificationChannel(
            CHANNEL_SERVICE,
            "后台连接保活",
            NotificationManager.IMPORTANCE_MIN
        );
        serviceChannel.setDescription("保持后台实时消息在线（静音、不显示角标）");
        serviceChannel.setShowBadge(false);
        serviceChannel.enableLights(false);
        serviceChannel.enableVibration(false);
        nm.createNotificationChannel(serviceChannel);

        NotificationChannel msgChannel = new NotificationChannel(
            CHANNEL_MESSAGES,
            "新消息提醒（横幅·铃声）",
            NotificationManager.IMPORTANCE_HIGH
        );
        msgChannel.setDescription("IM 社交通信新消息：悬浮横幅、提示音、震动、锁屏显示与桌面红点角标");
        msgChannel.enableLights(true);
        msgChannel.setLightColor(Color.parseColor("#2E52FF"));
        msgChannel.enableVibration(true);
        msgChannel.setVibrationPattern(new long[] {0, 220, 120, 220});
        msgChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        msgChannel.setShowBadge(true);
        Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        AudioAttributes audioAttr = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        msgChannel.setSound(soundUri, audioAttr);
        nm.createNotificationChannel(msgChannel);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannels(this);
        acquireLocks();
        startForegroundCompat();
        isRunning = true;
        NativeMessageNotifier.startPoller(this);
    }

    private void acquireLocks() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && (wakeLock == null || !wakeLock.isHeld())) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "chat:keepalive");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire(12 * 60 * 60 * 1000L);
            }
        } catch (Exception ignored) {
        }

        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null && (wifiLock == null || !wifiLock.isHeld())) {
                int mode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                    : WifiManager.WIFI_MODE_FULL;
                wifiLock = wm.createWifiLock(mode, "chat:wifi-lock");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        } catch (Exception ignored) {
        }
    }

    private void startForegroundCompat() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent pi = PendingIntent.getActivity(this, 0, launchIntent, flags);

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_SERVICE)
            .setContentTitle("Chat 后台连接中")
            .setContentText("正在保持实时消息在线，点击返回聊天")
            .setSmallIcon(R.drawable.ic_notification)
            .setContentIntent(pi)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();

        startForeground(NOTIFICATION_ID, notification);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        isRunning = true;
        acquireLocks();
        try {
            startForegroundCompat();
        } catch (Exception ignored) {
        }
        NativeMessageNotifier.startPoller(this);
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        isRunning = false;
        NativeMessageNotifier.stopPoller();
        releaseLocks();
        super.onDestroy();
    }

    private void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {}
        try {
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        } catch (Exception ignored) {}
        wakeLock = null;
        wifiLock = null;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
