package io.github.stone2010.chat.keepalive;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.core.content.ContextCompat;

public class BootReceiver extends BroadcastReceiver {
    public static final String PREFS_NAME = "chat_keepalive_prefs";
    public static final String KEY_ENABLED = "keepalive_enabled";

    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent != null ? intent.getAction() : null;
        if (action == null) return;
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
            || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
            || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            if (!prefs.getBoolean(KEY_ENABLED, false)) return;
            try {
                Intent serviceIntent = new Intent(context, ChatKeepAliveService.class);
                ContextCompat.startForegroundService(context, serviceIntent);
            } catch (Exception ignored) {
                // Some ROMs block FGS start from receivers; MainActivity will start it on next open
            }
        }
    }
}
