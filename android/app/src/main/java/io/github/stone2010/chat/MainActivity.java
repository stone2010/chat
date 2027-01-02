package io.github.stone2010.chat;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Bundle;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import io.github.stone2010.chat.keepalive.ApkInstaller;
import io.github.stone2010.chat.keepalive.ChatKeepAliveService;
import io.github.stone2010.chat.keepalive.KeepAlivePlugin;
import io.github.stone2010.chat.keepalive.NativeMessageNotifier;

public class MainActivity extends BridgeActivity {
    private static volatile String pendingConvId = null;

    public static String consumePendingConvId() {
        String v = pendingConvId;
        pendingConvId = null;
        return v;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KeepAlivePlugin.class);
        super.onCreate(savedInstanceState);
        ChatKeepAliveService.createNotificationChannels(this);
        ChatKeepAliveService.isAppInForeground = true;
        handleIntent(getIntent());
        ensureKeepAliveService();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    private void handleIntent(Intent intent) {
        if (intent == null) return;
        String convId = intent.getStringExtra("conv_id");
        if (convId == null || convId.isEmpty()) {
            Object extra = intent.getExtras() != null ? intent.getExtras().get("conversationId") : null;
            if (extra instanceof String) convId = (String) extra;
        }
        if (convId != null && !convId.isEmpty()) {
            pendingConvId = convId;
            KeepAlivePlugin.emitNotificationTap(convId);
        }
    }

    private void ensureKeepAliveService() {
        try {
            SharedPreferences prefs = getSharedPreferences("chat_keepalive_prefs", Context.MODE_PRIVATE);
            if (prefs.getBoolean("keepalive_enabled", true)) {
                prefs.edit().putBoolean("keepalive_enabled", true).apply();
                Intent serviceIntent = new Intent(this, ChatKeepAliveService.class);
                ContextCompat.startForegroundService(this, serviceIntent);
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onResume() {
        super.onResume();
        ChatKeepAliveService.isAppInForeground = true;
        NativeMessageNotifier.triggerPollNow(this);
        ApkInstaller.onAppResume(this);
    }

    @Override
    public void onPause() {
        ChatKeepAliveService.isAppInForeground = false;
        super.onPause();
    }
}
