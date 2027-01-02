package io.github.stone2010.chat.keepalive;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Bundle;

/**
 * 桌面图标角标工具：同时适配厂商角标广播（华为/荣耀、小米、三星、OPPO、vivo、索尼等）。
 * Android 8+ 的角标圆点/数字主要由未清除的高优先级消息通知驱动（setNumber + showBadge），
 * 这里额外发送厂商广播，兼容未读数同步与清零。
 */
public final class BadgeHelper {
    private BadgeHelper() {}

    public static void setBadge(Context context, int count) {
        final Context ctx = context.getApplicationContext();
        final int safeCount = Math.max(0, count);
        String pkg = ctx.getPackageName();
        String launcherClass = resolveLauncherClass(ctx, pkg);

        // 1) 华为 / 荣耀、三星 等通用 BADGE_COUNT_UPDATE 广播（ShortcutBadger 标准协议）
        try {
            Intent intent = new Intent("android.intent.action.BADGE_COUNT_UPDATE");
            intent.putExtra("badge_count", safeCount);
            intent.putExtra("badge_count_package_name", pkg);
            if (launcherClass != null) intent.putExtra("badge_count_class_name", launcherClass);
            ctx.sendBroadcast(intent);
        } catch (Exception ignored) {}

        // 2) 华为旧协议（部分 EMUI 版本）
        try {
            Intent intent = new Intent("com.huawei.android.launcher.extra.BADGE");
            Bundle extra = new Bundle();
            extra.putString("package", pkg);
            if (launcherClass != null) extra.putString("class", launcherClass);
            extra.putInt("count", safeCount);
            intent.putExtras(extra);
            ctx.sendBroadcast(intent);
        } catch (Exception ignored) {}

        // 3) 小米 MIUI 角标广播（部分版本支持，其余依赖通知栏可见通知自动显示角标）
        try {
            Intent intent = new Intent("com.miui.intent.action.BADGE_UPDATE");
            intent.putExtra("pkgName", pkg);
            if (launcherClass != null) intent.putExtra("className", launcherClass);
            intent.putExtra("badgeCount", safeCount);
            ctx.sendBroadcast(intent);
        } catch (Exception ignored) {}

        // 4) OPPO 桌面未读数广播
        try {
            Intent intent = new Intent("com.oppo.unreadmsg.NUMBER");
            intent.putExtra("msg_number", String.valueOf(safeCount));
            ctx.sendBroadcast(intent);
        } catch (Exception ignored) {}

        // 5) vivo 桌面角标 ContentProvider 接口（ShortcutBadger 实现协议）
        try {
            Uri uri = Uri.parse("content://com.vivo.badge/unread");
            Bundle extras = new Bundle();
            extras.putInt("app_badge_count", safeCount);
            ctx.getContentResolver().call(uri, "setAppBadgeCount", null, extras);
        } catch (Exception ignored) {}

        // 6) 索尼桌面
        try {
            Intent intent = new Intent("com.sonyericsson.home.action.UPDATE_BADGE");
            intent.putExtra("com.sonyericsson.home.intent.extra.badge.ACTIVITY_NAME", launcherClass);
            intent.putExtra("com.sonyericsson.home.intent.extra.badge.MESSAGE", String.valueOf(safeCount));
            intent.putExtra("com.sonyericsson.home.intent.extra.badge.SHOW_MESSAGE", safeCount > 0);
            ctx.sendBroadcast(intent);
        } catch (Exception ignored) {}
    }

    private static String resolveLauncherClass(Context ctx, String pkg) {
        try {
            PackageManager pm = ctx.getPackageManager();
            Intent intent = new Intent(Intent.ACTION_MAIN);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);
            intent.setPackage(pkg);
            java.util.List<ResolveInfo> infos = pm.queryIntentActivities(intent, 0);
            if (infos != null && !infos.isEmpty()) {
                ComponentName cn = new ComponentName(infos.get(0).activityInfo.packageName, infos.get(0).activityInfo.name);
                return cn.getClassName();
            }
        } catch (Exception ignored) {}
        return pkg + ".MainActivity";
    }
}
