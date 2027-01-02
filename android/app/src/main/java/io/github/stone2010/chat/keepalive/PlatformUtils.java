package io.github.stone2010.chat.keepalive;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Build;
import java.lang.reflect.Method;

public final class PlatformUtils {
    private PlatformUtils() {}

    public static String getSystemProp(String key) {
        try {
            Class<?> sp = Class.forName("android.os.SystemProperties");
            Method get = sp.getMethod("get", String.class);
            Object val = get.invoke(null, key);
            return val == null ? "" : String.valueOf(val);
        } catch (Throwable t) {
            return "";
        }
    }

    public static String manufacturerLower() {
        return ((Build.MANUFACTURER == null ? "" : Build.MANUFACTURER) + " " + (Build.BRAND == null ? "" : Build.BRAND)).toLowerCase();
    }

    public static boolean isXiaomi() {
        String m = manufacturerLower();
        return m.contains("xiaomi") || m.contains("redmi") || m.contains("poco")
            || !getSystemProp("ro.mi.os.version.name").isEmpty()
            || !getSystemProp("ro.miui.ui.version.name").isEmpty();
    }

    public static boolean isHyperOS() {
        return !getSystemProp("ro.mi.os.version.name").isEmpty()
            || (isXiaomi() && Build.VERSION.INCREMENTAL != null && Build.VERSION.INCREMENTAL.toUpperCase().startsWith("OS"));
    }

    public static boolean isHuaweiOrHonor() {
        String m = manufacturerLower();
        return m.contains("huawei") || m.contains("honor")
            || !getSystemProp("ro.build.version.emui").isEmpty();
    }

    public static boolean isHarmonyOS() {
        String emui = getSystemProp("ro.build.version.emui");
        if (emui != null && emui.toLowerCase().contains("harmony")) return true;
        if (!isHuaweiOrHonor()) return false;
        String ver = getSystemProp("ro.build.version.emui");
        // 鸿蒙 2/3/4 的 Android 兼容层 ro.build.version.emui 通常为 Emui-x.x，系统内部 build number 包含 HarmonyOS 或通过 OpenHarmony 标识
        String inc = Build.VERSION.INCREMENTAL == null ? "" : Build.VERSION.INCREMENTAL;
        return inc.toLowerCase().contains("harmony") || !getSystemProp("ro.build.version.harmony").isEmpty();
    }

    public static int focusProtocolVersion(Context ctx) {
        try {
            return android.provider.Settings.System.getInt(ctx.getContentResolver(), "notification_focus_protocol", 0);
        } catch (Throwable t) {
            return 0;
        }
    }

    public static boolean isFocusProtocolSupported(Context ctx) {
        return isXiaomi() || focusProtocolVersion(ctx) > 0 || !getSystemProp("persist.sys.feature.island").isEmpty();
    }

    public static boolean canShowMiFocus(Context ctx) {
        try {
            android.os.Bundle args = new android.os.Bundle();
            args.putString("package", ctx.getPackageName());
            android.os.Bundle out = ctx.getContentResolver().call(
                android.net.Uri.parse("content://miui.statusbar.notification.public"), "canShowFocus", null, args);
            if (out != null) {
                if (out.containsKey("canShow")) return out.getBoolean("canShow");
                if (out.containsKey("result")) return out.getBoolean("result");
                if (out.containsKey("canShowFocus")) return out.getBoolean("canShowFocus");
            }
        } catch (Throwable ignored) {}
        return false;
    }

    public static String resolveLauncherActivityClass(Context ctx) {
        String pkg = ctx.getPackageName();
        try {
            PackageManager pm = ctx.getPackageManager();
            Intent intent = new Intent(Intent.ACTION_MAIN);
            intent.addCategory(Intent.CATEGORY_LAUNCHER);
            intent.setPackage(pkg);
            java.util.List<ResolveInfo> infos = pm.queryIntentActivities(intent, 0);
            if (infos != null && !infos.isEmpty()) {
                return infos.get(0).activityInfo.name;
            }
        } catch (Throwable ignored) {}
        return "io.github.stone2010.chat.MainActivity";
    }
}
