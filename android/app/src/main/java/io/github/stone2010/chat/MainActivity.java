package io.github.stone2010.chat;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import io.github.stone2010.chat.keepalive.ChatKeepAliveService;
import io.github.stone2010.chat.keepalive.KeepAlivePlugin;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KeepAlivePlugin.class);
        super.onCreate(savedInstanceState);
        ChatKeepAliveService.createNotificationChannels(this);
    }
}
