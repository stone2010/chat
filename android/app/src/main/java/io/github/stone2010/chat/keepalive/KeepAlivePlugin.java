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
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import io.github.stone2010.chat.MainActivity;
import io.github.stone2010.chat.R;
import java.util.ArrayList;
import java.util.List;

@CapacitorPlugin(name = "KeepAlive")
public class KeepAlivePlugin extends Plugin {

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatus());
    }

    @PluginMethod
    public void openAutoStartSettings(PluginCall call) {
        Context ctx = getContext();
        String pkg = ctx.getPackageName();

        List<Intent> candidates = new ArrayList<>();
        String m = (Build.MANUFACTURER + " " + Build.BRAND).toLowerCase();

        if (m.contains("xiaomi") || m.contains("redmi") || m.contains("poco")) {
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

        // Append generic candidates as extra fallback for cross-ROM installs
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
                ret.put("message", "请在列表中找到「Chat」并开启自启动开关。");
                call.resolve(ret);
                return;
            } catch (Exception ignored) {
                // try next candidate
            }
        }

        // Fallback: application details page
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
            ChatKeepAliveService.createNotificationChannels(getContext());
            String title = call.getString("title", "Chat 新消息");
            String body = call.getString("body", "");
            NotificationManagerCompat.from(getContext()).notify(
                (int) (System.currentTimeMillis() % 100000),
                new NotificationCompat.Builder(getContext(), ChatKeepAliveService.CHANNEL_MESSAGES)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setAutoCancel(true)
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .build()
            );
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

        boolean serviceRunning = ChatKeepAliveService.isRunning || isServiceRunningSystem(ctx);

        String manufacturer = Build.MANUFACTURER != null ? Build.MANUFACTURER : "";
        String brand = Build.BRAND != null ? Build.BRAND : "";
        String lower = (manufacturer + " " + brand).toLowerCase();
        boolean autostartSupported =
            lower.contains("xiaomi") || lower.contains("redmi") || lower.contains("huawei") ||
            lower.contains("honor") || lower.contains("oppo") || lower.contains("oneplus") ||
            lower.contains("realme") || lower.contains("vivo") || lower.contains("iqoo") ||
            lower.contains("meizu") || lower.contains("samsung");

        JSObject obj = new JSObject();
        obj.put("notificationsEnabled", notificationsEnabled);
        obj.put("batteryOptimizationIgnored", ignoringBattery);
        obj.put("serviceRunning", serviceRunning);
        obj.put("keepAliveEnabled", prefs(ctx).getBoolean(BootReceiver.KEY_ENABLED, false));
        obj.put("manufacturer", manufacturer);
        obj.put("brand", brand);
        obj.put("sdkInt", Build.VERSION.SDK_INT);
        obj.put("autostartSupported", autostartSupported);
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
