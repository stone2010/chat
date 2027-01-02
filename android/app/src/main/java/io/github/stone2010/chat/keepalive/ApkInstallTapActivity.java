package io.github.stone2010.chat.keepalive;

import android.app.Activity;
import android.os.Bundle;

/** 从「更新包已下载完成」通知点击进入，立即拉起系统安装器后关闭自身。 */
public class ApkInstallTapActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            ApkInstaller.installApk(this);
        } catch (Exception ignored) {}
        finish();
    }
}
