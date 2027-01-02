package io.github.stone2010.chat.keepalive;

import android.app.Notification;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;

import java.lang.reflect.Field;
import java.lang.reflect.Method;

/**
 * 桌面图标角标工具：针对澎湃OS / MIUI、鸿蒙4 / EMUI、ColorOS、OriginOS、OneUI 精确适配。
 *
 * 关键点（来自厂商官方文档与 ShortcutBadger 真机协议）：
 * 1. 华为 / 鸿蒙 / 荣耀：官方 ContentProvider content://com.huawei.android.launcher.settings/badge/ -> change_badge
 *    extras: package / class / badgenumber（不是旧广播 badgenumber，靠这个持久化数字角标）。
 * 2. 小米 / 澎湃：桌面角标按通知栏中非媒体、非进度、非常驻通知的 number(messageCount) 值累加。
 *    - MIUI12/澎湃官方推荐 Notification.setNumber()；
 *    - 低版本兼容反射 extraNotification.setMessageCount()；
 *    - 「显示桌面图标角标」开关在小米默认关闭，必须引导用户手动开启（无法代码强开）。
 * 3. OPPO：content://com.android.badge/badge 的 setAppBadgeCount(app_badge_count)，外加 com.oppo.unsettledevent 广播。
 * 4. vivo：content://com.vivo.badge/unread 的 setAppBadgeCount + CHANGE_APPLICATION_NOTIFICATION_NUM 广播。
 * 5. 三星 / 通用：android.intent.action.BADGE_COUNT_UPDATE 广播与三星角标 ContentProvider。
 */
public final class BadgeHelper {
    private static volatile String lastHuaweiBadgeResult = "";
    private BadgeHelper() {}

    public static String getLastHuaweiBadgeResult() {
        return lastHuaweiBadgeResult;
    }

    /** 给单条通知设置「该通知代表的消息条数」（MIUI 角标按通知累加，因此传该会话未读数而非总数）。 */
    public static void applyMessageCount(Notification notification, int count) {
        if (notification == null) return;
        int c = Math.max(0, count);
        try {
            Field field = notification.getClass().getDeclaredField("extraNotification");
            field.setAccessible(true);
            Object extra = field.get(notification);
            if (extra != null) {
                Method m = extra.getClass().getDeclaredMethod("setMessageCount", int.class);
                m.setAccessible(true);
                m.invoke(extra, c);
            }
        } catch (Throwable ignored) {
            // MIUI12+ 非公开 API 限制时，由 Notification.number 承载
        }
    }

    public static void setBadge(Context context, int count) {
        final Context ctx = context.getApplicationContext();
        final int safeCount = Math.max(0, count);
        final String pkg = ctx.getPackageName();
        final String cls = PlatformUtils.resolveLauncherActivityClass(ctx);
        final String m = PlatformUtils.manufacturerLower();

        // 1. 华为 / 荣耀 / 鸿蒙：官方 change_badge ContentProvider（EMUI 9+/鸿蒙2/3/4 唯一稳定生效的持久化角标接口）
        if (PlatformUtils.isHuaweiOrHonor() || safeCount == 0) {
            tryHuaweiBadge(ctx, pkg, cls, safeCount);
        }
        // 荣耀新桌面独立包名兜底
        if (m.contains("honor")) {
            try {
                Bundle b = new Bundle();
                b.putString("package", pkg);
                b.putString("class", cls);
                b.putInt("badgenumber", safeCount);
                ctx.getContentResolver().call(Uri.parse("content://com.hihonor.android.launcher.settings/badge/"), "change_badge", null, b);
            } catch (Throwable ignored) {}
        }

        // 2. 小米 / 澎湃：官方 MIUI12+ 用 setNumber；此处补发旧兼容广播（仅作辅助，不依赖）
        if (PlatformUtils.isXiaomi()) {
            try {
                Intent mi = new Intent("android.intent.action.APPLICATION_MESSAGE_UPDATE");
                mi.putExtra("android.intent.extra.update_application_component_name", pkg + "/" + cls);
                mi.putExtra("android.intent.extra.update_application_message_text", safeCount == 0 ? "" : String.valueOf(safeCount));
                mi.setPackage("com.miui.home");
                ctx.sendBroadcast(mi);
            } catch (Throwable ignored) {}
        }

        // 3. OPPO / 一加 / realme：ContentProvider + com.oppo.unsettledevent 广播
        if (m.contains("oppo") || m.contains("oneplus") || m.contains("realme")) {
            try {
                Bundle extras = new Bundle();
                extras.putInt("app_badge_count", safeCount);
                ctx.getContentResolver().call(Uri.parse("content://com.android.badge/badge"), "setAppBadgeCount", null, extras);
            } catch (Throwable ignored) {}
            try {
                Intent i = new Intent("com.oppo.unsettledevent");
                i.putExtra("pakeageName", pkg); // 厂商接口参数名本身即为 pakeageName
                i.putExtra("number", safeCount == 0 ? -1 : safeCount);
                i.putExtra("upgradeNumber", safeCount == 0 ? -1 : safeCount);
                ctx.sendBroadcast(i);
            } catch (Throwable ignored) {}
        }

        // 4. vivo / iQOO：ContentProvider + 广播
        if (m.contains("vivo") || m.contains("iqoo")) {
            try {
                Bundle extras = new Bundle();
                extras.putInt("app_badge_count", safeCount);
                ctx.getContentResolver().call(Uri.parse("content://com.vivo.badge/unread"), "setAppBadgeCount", null, extras);
            } catch (Throwable ignored) {}
            try {
                Intent i = new Intent("launcher.action.CHANGE_APPLICATION_NOTIFICATION_NUM");
                i.putExtra("packageName", pkg);
                i.putExtra("className", cls);
                i.putExtra("notificationNum", safeCount);
                ctx.sendBroadcast(i);
            } catch (Throwable ignored) {}
        }

        // 5. 三星角标数据库（API 26 以下三星走这里）
        if (m.contains("samsung")) {
            trySamsungBadge(ctx, pkg, cls, safeCount);
        }

        // 6. 通用第三方桌面 / AOSP 兼容广播（同时附带 badgenumber 兼容部分华为旧版）
        try {
            Intent intent = new Intent("android.intent.action.BADGE_COUNT_UPDATE");
            intent.putExtra("badge_count", safeCount);
            intent.putExtra("badgenumber", safeCount);
            intent.putExtra("badge_count_package_name", pkg);
            intent.putExtra("badge_count_class_name", cls);
            ctx.sendBroadcast(intent);
        } catch (Throwable ignored) {}
    }

    private static void tryHuaweiBadge(Context ctx, String pkg, String cls, int count) {
        try {
            Bundle bundle = new Bundle();
            bundle.putString("package", pkg);
            bundle.putString("class", cls);
            bundle.putInt("badgenumber", count);
            Bundle out = ctx.getContentResolver().call(
                Uri.parse("content://com.huawei.android.launcher.settings/badge/"),
                "change_badge",
                null,
                bundle
            );
            lastHuaweiBadgeResult = "华为角标接口已写入 badgenumber=" + count + (out != null ? "（桌面返回正常）" : "（接口已受理）");
        } catch (SecurityException e) {
            lastHuaweiBadgeResult = "角标接口权限被拒（请到应用通知页开启「桌面图标角标」）：" + e.getMessage();
        } catch (Throwable t) {
            lastHuaweiBadgeResult = "角标接口异常：" + t.getClass().getSimpleName() + (t.getMessage() != null ? " " + t.getMessage() : "");
        }
    }

    private static void trySamsungBadge(Context ctx, String pkg, String cls, int count) {
        Cursor cursor = null;
        try {
            Uri uri = Uri.parse("content://com.sec.badge/apps");
            cursor = ctx.getContentResolver().query(uri, new String[]{"_id", "package", "class"}, "package=?", new String[]{pkg}, null);
            if (cursor == null) return;
            boolean found = false;
            while (cursor.moveToNext()) {
                int id = cursor.getInt(0);
                String c = cursor.getString(2);
                ContentValues cv = new ContentValues();
                cv.put("badgecount", count);
                if (count > 0) cv.put("isactivelobby", 1);
                ctx.getContentResolver().update(uri, cv, "_id=?", new String[]{String.valueOf(id)});
                if (cls.equals(c)) found = true;
            }
            if (!found) {
                ContentValues cv = new ContentValues();
                cv.put("package", pkg);
                cv.put("class", cls);
                cv.put("badgecount", count);
                ctx.getContentResolver().insert(uri, cv);
            }
        } catch (Throwable ignored) {
        } finally {
            if (cursor != null) cursor.close();
        }
    }
}
