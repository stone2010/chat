package io.github.stone2010.chat.keepalive;

import android.annotation.SuppressLint;
import android.app.ActivityManager;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import io.github.stone2010.chat.MainActivity;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "KeepAlive")
public class KeepAlivePlugin extends Plugin {
    private static volatile KeepAlivePlugin instance;

    @Override
    public void load() {
        super.load();
        instance = this;
    }

    public static void emitNotificationTap(String convId) {
        KeepAlivePlugin p = instance;
        if (p != null && convId != null) {
            JSObject data = new JSObject();
            data.put("conversationId", convId);
            p.notifyListeners("notificationTap", data, false);
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void setAutostartConfirmed(PluginCall call) {
        boolean confirmed = Boolean.TRUE.equals(call.getBoolean("confirmed", false));
        prefs(getContext()).edit().putBoolean("autostart_user_confirmed", confirmed).apply();
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void syncAuth(PluginCall call) {
        Context ctx = getContext();
        String url = call.getString("url", "");
        String anonKey = call.getString("anonKey", "");
        String accessToken = call.getString("accessToken", "");
        String refreshToken = call.getString("refreshToken", "");
        String userId = call.getString("userId", "");
        double expiresAt = call.getDouble("expiresAt", 0d);
        prefs(ctx).edit()
            .putString("auth_url", url)
            .putString("auth_anon_key", anonKey)
            .putString("auth_access_token", accessToken)
            .putString("auth_refresh_token", refreshToken)
            .putString("auth_user_id", userId)
            .putLong("auth_expires_at", (long) expiresAt)
            .putLong("auth_updated_at", System.currentTimeMillis())
            .apply();

        if (prefs(ctx).getBoolean(BootReceiver.KEY_ENABLED, true)) {
            try {
                Intent serviceIntent = new Intent(ctx, ChatKeepAliveService.class);
                ContextCompat.startForegroundService(ctx, serviceIntent);
            } catch (Exception ignored) {}
            NativeMessageNotifier.triggerPollNow(ctx);
        }
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void getLatestAuth(PluginCall call) {
        SharedPreferences p = prefs(getContext());
        JSObject obj = new JSObject();
        obj.put("accessToken", p.getString("auth_access_token", ""));
        obj.put("refreshToken", p.getString("auth_refresh_token", ""));
        obj.put("expiresAt", p.getLong("auth_expires_at", 0L));
        obj.put("updatedAt", p.getLong("auth_updated_at", 0L));
        obj.put("userId", p.getString("auth_user_id", ""));
        call.resolve(obj);
    }

    @PluginMethod
    public void clearAuth(PluginCall call) {
        Context ctx = getContext();
        prefs(ctx).edit()
            .remove("auth_access_token")
            .remove("auth_refresh_token")
            .remove("auth_user_id")
            .remove("auth_expires_at")
            .apply();
        NativeMessageNotifier.clearAllNotifications(ctx);
        call.resolve();
    }

    @PluginMethod
    public void setActiveConversation(PluginCall call) {
        String convId = call.getString("conversationId", "");
        NativeMessageNotifier.setActiveViewingConversation(getContext(), convId);
        call.resolve();
    }

    @PluginMethod
    public void sendTestNotification(PluginCall call) {
        Context ctx = getContext();
        ChatKeepAliveService.createNotificationChannels(ctx);
        NativeMessageNotifier.postTestNotification(ctx);
        call.resolve();
    }

    /** 发一条测试通知后退回手机桌面，4.5 秒后再发一条全新 ID 的通知：让用户亲眼在桌面看到弹窗与红点角标变化。 */
    @PluginMethod
    public void testNotificationOnHomeScreen(PluginCall call) {
        Context ctx = getContext();
        ChatKeepAliveService.createNotificationChannels(ctx);
        NativeMessageNotifier.postTestNotification(ctx);
        try {
            if (getActivity() != null) {
                getActivity().moveTaskToBack(true);
            } else {
                Intent home = new Intent(Intent.ACTION_MAIN);
                home.addCategory(Intent.CATEGORY_HOME);
                home.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(home);
            }
        } catch (Throwable ignored) {
        }
        new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(new Runnable() {
            @Override
            public void run() {
                try {
                    NativeMessageNotifier.postTestNotification(getContext().getApplicationContext());
                } catch (Throwable ignored) {
                }
            }
        }, 4500L);
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void requestOverlayPermission(PluginCall call) {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        boolean grantedBefore = FloatingBannerHelper.canDraw(ctx);
        if (!grantedBefore) {
            List<Intent> candidates = new ArrayList<>();
            candidates.add(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + ctx.getPackageName())));
            candidates.add(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION));
            // 华为 / 鸿蒙 4 部分系统版本把悬浮窗放在「手机管家 → 悬浮窗管理」或独立权限页
            if (PlatformUtils.isHuaweiOrHonor()) {
                candidates.add(comp("com.huawei.systemmanager", "com.huawei.systemmanager.addviewmonitor.AddViewMonitorActivity"));
                candidates.add(comp("com.hihonor.systemmanager", "com.huawei.systemmanager.addviewmonitor.AddViewMonitorActivity"));
            }
            candidates.add(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName())));
            for (Intent c : candidates) {
                try {
                    c.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(c);
                    break;
                } catch (Throwable ignored) {
                    // try next candidate
                }
            }
        }
        FloatingBannerHelper.setPopupEnabled(ctx, true);
        ret.put("granted", FloatingBannerHelper.canDraw(ctx));
        ret.put("opened", !grantedBefore);
        ret.put("status", buildStatus());
        call.resolve(ret);
    }

    @PluginMethod
    public void setOverlayPopupEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        FloatingBannerHelper.setPopupEnabled(getContext(), enabled);
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void setMiuiSetupConfirmed(PluginCall call) {
        boolean confirmed = Boolean.TRUE.equals(call.getBoolean("confirmed", true));
        prefs(getContext()).edit().putBoolean("miui_notif_setup_confirmed", confirmed).apply();
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void setHuaweiSetupConfirmed(PluginCall call) {
        boolean confirmed = Boolean.TRUE.equals(call.getBoolean("confirmed", true));
        prefs(getContext()).edit().putBoolean("huawei_notif_setup_confirmed", confirmed).apply();
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void openGlobalNotificationSettings(PluginCall call) {
        try {
            Intent intent = new Intent("android.settings.NOTIFICATION_SETTINGS");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            openNotificationSettings(call);
        }
    }

    @PluginMethod
    public void openMiuiPermissionEditor(PluginCall call) {
        Context ctx = getContext();
        String pkg = ctx.getPackageName();
        List<Intent> candidates = new ArrayList<>();
        Intent a1 = new Intent("miui.intent.action.APP_PERM_EDITOR");
        a1.setClassName("com.miui.securitycenter", "com.miui.permcenter.permissions.PermissionsEditorActivity");
        a1.putExtra("extra_pkgname", pkg);
        candidates.add(a1);

        Intent a2 = new Intent();
        a2.setComponent(new ComponentName("com.miui.securitycenter", "com.miui.permcenter.permissions.PermissionsEditorActivity"));
        a2.putExtra("extra_pkgname", pkg);
        candidates.add(a2);

        Intent a3 = new Intent("miui.intent.action.APP_PERM_EDITOR");
        a3.putExtra("extra_pkgname", pkg);
        candidates.add(a3);

        for (Intent it : candidates) {
            try {
                it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(it);
                call.resolve();
                return;
            } catch (Throwable ignored) {
            }
        }
        openAppDetailsSettings(call);
    }

    @PluginMethod
    public void setBadgeCount(PluginCall call) {
        int count = call.getInt("count", 0);
        BadgeHelper.setBadge(getContext(), count);
        call.resolve();
    }

    @PluginMethod
    public void markConversationRead(PluginCall call) {
        String convId = call.getString("conversationId", "");
        int remaining = call.getInt("remainingUnread", 0);
        NativeMessageNotifier.cancelConversationNotification(getContext(), convId, remaining);
        call.resolve();
    }

    @PluginMethod
    public void getLaunchConversation(PluginCall call) {
        String convId = MainActivity.consumePendingConvId();
        JSObject obj = new JSObject();
        obj.put("conversationId", convId != null ? convId : "");
        call.resolve(obj);
    }

    @PluginMethod
    public void openNotificationChannelSettings(PluginCall call) {
        String channelId = call.getString("channelId", ChatKeepAliveService.CHANNEL_MESSAGES);
        Context ctx = getContext();
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
                intent.putExtra(Settings.EXTRA_CHANNEL_ID, channelId);
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            openNotificationSettings(call);
        }
    }

    @PluginMethod
    public void prefetchUpdate(PluginCall call) {
        Context ctx = getContext();
        String url = call.getString("url", "https://stone2010.github.io/chat/Chat.apk");
        String version = call.getString("version", "");
        JSObject ret = new JSObject();
        try {
            ApkInstaller.prefetch(ctx, url, version);
            ret.put("ok", true);
        } catch (Exception e) {
            ret.put("ok", false);
        }
        ret.put("state", buildDownloadState(ctx));
        call.resolve(ret);
    }

    @PluginMethod
    public void startSeamlessUpdate(PluginCall call) {
        Context ctx = getContext();
        String url = call.getString("url", "https://stone2010.github.io/chat/Chat.apk");
        String version = call.getString("version", "");
        try {
            ApkInstaller.startSeamless(ctx, url, version);
            JSObject ret = buildDownloadState(ctx);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("启动无感更新失败: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getUpdateDownloadState(PluginCall call) {
        call.resolve(buildDownloadState(getContext()));
    }

    private JSObject buildDownloadState(Context ctx) {
        String state = ApkInstaller.refreshState(ctx);
        JSObject obj = new JSObject();
        obj.put("state", state);
        obj.put("progress", "ready".equals(state) ? 100 : ApkInstaller.getProgressPercent(ctx));
        obj.put("needPermission", !ApkInstaller.canInstallPackages(ctx));
        obj.put("autoInstall", prefs(ctx).getBoolean("apk_auto_install", false));
        obj.put("version", prefs(ctx).getString("apk_target_version", ""));
        return obj;
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        Context ctx = getContext();
        String url = call.getString("url", "https://stone2010.github.io/chat/Chat.apk");
        JSObject ret = new JSObject();
        if (!ApkInstaller.canInstallPackages(ctx)) {
            ApkInstaller.openUnknownSourcesSettings(ctx);
            ret.put("started", false);
            ret.put("needPermission", true);
            call.resolve(ret);
            return;
        }
        try {
            long id = ApkInstaller.startDownload(ctx, url);
            ret.put("started", true);
            ret.put("needPermission", false);
            ret.put("downloadId", id);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("启动下载失败: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openDownloadInBrowser(PluginCall call) {
        String url = call.getString("url", "https://stone2010.github.io/chat/Chat.apk");
        ApkInstaller.openInBrowser(getContext(), url);
        call.resolve();
    }

    @PluginMethod
    public void openAutoStartSettings(PluginCall call) {
        Context ctx = getContext();
        String pkg = ctx.getPackageName();

        List<Intent> candidates = new ArrayList<>();
        String m = (Build.MANUFACTURER + " " + Build.BRAND).toLowerCase();

        if (m.contains("xiaomi") || m.contains("redmi") || m.contains("poco")) {
            Intent opAuto = new Intent("miui.intent.action.OP_AUTO_START");
            opAuto.setPackage("com.miui.securitycenter");
            opAuto.putExtra("packageName", pkg);
            candidates.add(opAuto);
            candidates.add(comp("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"));
        }
        if (m.contains("huawei") || m.contains("honor")) {
            candidates.add(comp("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
            candidates.add(comp("com.huawei.systemmanager", "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity"));
            candidates.add(comp("com.hihonor.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));
        }
        if (m.contains("oppo") || m.contains("oneplus") || m.contains("realme")) {
            candidates.add(comp("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"));
            candidates.add(comp("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"));
            candidates.add(comp("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"));
        }
        if (m.contains("vivo") || m.contains("iqoo")) {
            candidates.add(comp("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"));
        }
        if (m.contains("samsung")) {
            candidates.add(comp("com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"));
            candidates.add(comp("com.samsung.android.sm_cn", "com.samsung.android.sm.ui.battery.BatteryActivity"));
        }
        if (m.contains("meizu")) {
            candidates.add(comp("com.meizu.safe", "com.meizu.safe.permission.SmartBGActivity"));
        }
        if (m.contains("asus")) {
            candidates.add(comp("com.asus.mobilemanager", "com.asus.mobilemanager.autostart.AutoStartActivity"));
        }
        if (m.contains("letv") || m.contains("leeco")) {
            candidates.add(comp("com.letv.android.letvsafe", "com.letv.android.letvsafe.AutobootManageActivity"));
        }

        candidates.add(comp("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"));
        candidates.add(comp("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"));
        candidates.add(comp("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"));
        candidates.add(comp("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"));

        for (Intent c : candidates) {
            try {
                c.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(c);
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("fallback", false);
                ret.put("message", PlatformUtils.isHuaweiOrHonor()
                    ? "找到 Chat，选「手动管理」，勾选「允许自启动」「允许关联启动」「允许后台活动」3 项"
                    : "请在列表中找到「Chat」并开启自启动开关。");
                call.resolve(ret);
                return;
            } catch (Exception ignored) {
                // try next candidate
            }
        }

        try {
            Intent details = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            details.setData(Uri.parse("package:" + pkg));
            details.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(details);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            ret.put("fallback", true);
            ret.put("message", "已打开应用详情页");
            call.resolve(ret);
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("opened", false);
            ret.put("fallback", true);
            ret.put("message", "无法打开设置页面，请手动前往手机设置 -> 应用管理 -> Chat 开启自启动");
            call.resolve(ret);
        }
    }

    @PluginMethod
    public void openAppDetailsSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开应用详情页: " + e.getMessage());
        }
    }

    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        Context ctx = getContext();
        String pkg = ctx.getPackageName();
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        boolean ignoring = pm != null && pm.isIgnoringBatteryOptimizations(pkg);
        if (!ignoring) {
            try {
                @SuppressLint("BatteryLife")
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + pkg));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } catch (Exception e) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(fallback);
                } catch (Exception ignored) {
                }
            }
        }
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void openBatteryOptimizationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开电池优化设置: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("无法打开通知设置: " + e.getMessage());
        }
    }

    @PluginMethod
    public void startKeepAliveService(PluginCall call) {
        Context ctx = getContext();
        prefs(ctx).edit().putBoolean(BootReceiver.KEY_ENABLED, true).apply();
        try {
            Intent serviceIntent = new Intent(ctx, ChatKeepAliveService.class);
            ContextCompat.startForegroundService(ctx, serviceIntent);
            ChatKeepAliveService.isRunning = true;
            NativeMessageNotifier.triggerPollNow(ctx);
        } catch (Exception e) {
            call.reject("启动后台保活服务失败: " + e.getMessage());
            return;
        }
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void stopKeepAliveService(PluginCall call) {
        Context ctx = getContext();
        prefs(ctx).edit().putBoolean(BootReceiver.KEY_ENABLED, false).apply();
        try {
            Intent serviceIntent = new Intent(ctx, ChatKeepAliveService.class);
            ctx.stopService(serviceIntent);
            ChatKeepAliveService.isRunning = false;
        } catch (Exception ignored) {
        }
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void showMessageNotification(PluginCall call) {
        try {
            String title = call.getString("title", "Chat 新消息");
            String body = call.getString("body", "");
            String conversationId = call.getString("conversationId", "");
            int unreadCount = call.getInt("unreadCount", 1);
            int totalUnread = call.getInt("totalUnread", unreadCount);
            boolean silent = Boolean.TRUE.equals(call.getBoolean("silent", false));

            // 优先用消息真实 created_at 时间戳做前后台去重
            double createdAtNum = call.getDouble("createdAt", 0d);
            long msgMs = (long) createdAtNum;
            String createdIso = call.getString("createdAtIso", "");
            if (msgMs <= 0 && createdIso != null && !createdIso.isEmpty()) {
                msgMs = NativeMessageNotifier.parseIsoMs(createdIso);
            }
            Context ctx = getContext();
            if (conversationId != null && !conversationId.isEmpty() && msgMs > 0) {
                long already = prefs(ctx).getLong("notified_ts_" + conversationId, 0L);
                if (msgMs <= already) {
                    call.resolve();
                    return;
                }
            }

            NativeMessageNotifier.postMessageNotification(ctx, conversationId, title, body, unreadCount, totalUnread, silent);
            if (msgMs > 0) {
                NativeMessageNotifier.markTimestampNotified(ctx, conversationId, msgMs);
            }
            call.resolve();
        } catch (Exception e) {
            call.reject(e.getMessage());
        }
    }

    private JSObject buildStatus() {
        Context ctx = getContext();
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        boolean ignoringBattery = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        boolean notificationsEnabled = nm != null && nm.areNotificationsEnabled();
        int channelImportance = NotificationManager.IMPORTANCE_HIGH;
        boolean badgeChannelEnabled = true;
        if (notificationsEnabled && nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                android.app.NotificationChannel ch = nm.getNotificationChannel(ChatKeepAliveService.CHANNEL_MESSAGES);
                if (ch != null) {
                    channelImportance = ch.getImportance();
                    if (channelImportance == NotificationManager.IMPORTANCE_NONE) notificationsEnabled = false;
                    badgeChannelEnabled = ch.canShowBadge();
                }
            } catch (Throwable ignored) {}
        }
        boolean bannerEnabled = notificationsEnabled && channelImportance >= NotificationManager.IMPORTANCE_HIGH;

        boolean serviceRunning = ChatKeepAliveService.isRunning || isServiceRunningSystem(ctx);

        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER : "";
        String brand = Build.BRAND != null ? Build.BRAND : "";
        String lower = (manufacturer + " " + brand).toLowerCase();
        boolean autostartSupported =
            lower.contains("xiaomi") || lower.contains("redmi") || lower.contains("huawei") ||
            lower.contains("honor") || lower.contains("oppo") || lower.contains("oneplus") ||
            lower.contains("realme") || lower.contains("vivo") || lower.contains("iqoo") ||
            lower.contains("meizu") || lower.contains("samsung") || lower.contains("asus") ||
            lower.contains("lenovo") || lower.contains("motorola") || lower.contains("moto") ||
            lower.contains("nubia") || lower.contains("zte");

        JSObject obj = new JSObject();
        obj.put("notificationsEnabled", notificationsEnabled);
        obj.put("batteryOptimizationIgnored", ignoringBattery);
        obj.put("serviceRunning", serviceRunning);
        obj.put("keepAliveEnabled", prefs(ctx).getBoolean(BootReceiver.KEY_ENABLED, true));
        obj.put("manufacturer", manufacturer);
        obj.put("brand", brand);
        obj.put("sdkInt", Build.VERSION.SDK_INT);
        obj.put("autostartSupported", autostartSupported);
        obj.put("autostartRequired", autostartSupported);
        obj.put("autostartConfirmed", prefs(ctx).getBoolean("autostart_user_confirmed", false));
        obj.put("channelImportance", channelImportance);
        obj.put("bannerEnabled", bannerEnabled);
        obj.put("badgeChannelEnabled", badgeChannelEnabled);
        obj.put("isXiaomi", PlatformUtils.isXiaomi());
        obj.put("isHyperOS", PlatformUtils.isHyperOS());
        obj.put("isHuawei", PlatformUtils.isHuaweiOrHonor());
        obj.put("focusProtocol", PlatformUtils.focusProtocolVersion(ctx));
        obj.put("focusSupported", PlatformUtils.isFocusProtocolSupported(ctx));
        obj.put("focusPermitted", PlatformUtils.canShowMiFocus(ctx));
        obj.put("overlayEnabled", FloatingBannerHelper.canDraw(ctx));
        obj.put("overlayPopupEnabled", FloatingBannerHelper.isPopupEnabled(ctx));
        obj.put("miuiSetupConfirmed", prefs(ctx).getBoolean("miui_notif_setup_confirmed", false));
        obj.put("huaweiSetupConfirmed", prefs(ctx).getBoolean("huawei_notif_setup_confirmed", false));
        obj.put("huaweiBadgeLastResult", BadgeHelper.getLastHuaweiBadgeResult());
        return obj;
    }

    @SuppressWarnings("deprecation")
    private boolean isServiceRunningSystem(Context ctx) {
        try {
            ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            if (am == null) return false;
            for (ActivityManager.RunningServiceInfo info : am.getRunningServices(100)) {
                if (info.service != null && info.service.getClassName().equals(ChatKeepAliveService.class.getName())) {
                    return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
    }

    private static Intent comp(String pkg, String cls) {
        Intent i = new Intent();
        i.setComponent(new ComponentName(pkg, cls));
        return i;
    }

    private SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(BootReceiver.PREFS_NAME, Context.MODE_PRIVATE);
    }
}
