package io.github.stone2010.chat.keepalive;

import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** 静态兜底：即使 App 进程不在，下载完成后也能收到系统回调并自动拉起安装。 */
public class ApkDownloadReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !DownloadManager.ACTION_DOWNLOAD_COMPLETE.equals(intent.getAction())) return;
        long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
        if (id < 0) return;
        ApkInstaller.handleSystemDownloadComplete(context, id);
    }
}
