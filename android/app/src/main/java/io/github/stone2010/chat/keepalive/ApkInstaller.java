package io.github.stone2010.chat.keepalive;

import android.app.DownloadManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.content.FileProvider;
import java.io.File;

/** APK 预下载、进度跟踪与一键无感安装（下载完自动拉起安装，权限授予返回后自动续装）。 */
public final class ApkInstaller {
    private static final String PREFS = "chat_keepalive_prefs";
    private static final String KEY_DOWNLOAD_ID = "apk_download_id";
    private static final String KEY_TARGET_VERSION = "apk_target_version";
    private static final String KEY_AUTO_INSTALL = "apk_auto_install";
    private static final String KEY_RESUME_INSTALL = "apk_resume_install";
    private static final String APK_NAME = "Chat-update.apk";
    private static final String DONE_CHANNEL = "chat_app_update";
    private static final int INSTALL_NOTIF_ID = 88021;

    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static Runnable watcherRunnable = null;
    private static long lastInstallLaunchAt = 0L;

    private ApkInstaller() {}

    public static boolean canInstallPackages(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        return ctx.getPackageManager().canRequestPackageInstalls();
    }

    public static void openUnknownSourcesSettings(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                intent.setData(Uri.parse("package:" + ctx.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
            } catch (Exception e) {
                openAppDetails(ctx);
            }
        }
    }

    private static void openAppDetails(Context ctx) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (Exception ignored) {}
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static File apkFile(Context ctx) {
        return new File(ctx.getApplicationContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), APK_NAME);
    }

    public static synchronized long startDownload(Context ctx, String url) throws Exception {
        return startDownloadInternal(ctx, url, "");
    }

    /** 预下载：静默后台下载指定版本安装包（不打断用户，用户点击按钮后可秒装）。 */
    public static synchronized long prefetch(Context ctx, String url, String version) throws Exception {
        SharedPreferences sp = prefs(ctx);
        String currentVer = sp.getString(KEY_TARGET_VERSION, "");
        long existingId = sp.getLong(KEY_DOWNLOAD_ID, -1L);
        if (version != null && version.equals(currentVer) && existingId > 0) {
            String st = refreshState(ctx);
            if ("downloading".equals(st) || "ready".equals(st)) return existingId;
        }
        sp.edit().putBoolean(KEY_AUTO_INSTALL, false).putBoolean(KEY_RESUME_INSTALL, false).apply();
        return startDownloadInternal(ctx, url, version);
    }

    /** 一键无感更新：设置自动安装标志；已预下载完成则立即拉起安装，否则下载完成自动拉起。 */
    public static synchronized long startSeamless(Context ctx, String url, String version) throws Exception {
        SharedPreferences sp = prefs(ctx);
        sp.edit().putBoolean(KEY_AUTO_INSTALL, true).apply();

        String currentVer = sp.getString(KEY_TARGET_VERSION, "");
        long existingId = sp.getLong(KEY_DOWNLOAD_ID, -1L);
        boolean sameVer = version == null || version.equals(currentVer);
        String st = sameVer && existingId > 0 ? refreshState(ctx) : "idle";

        if (sameVer && "ready".equals(st) && apkFile(ctx).exists()) {
            if (!canInstallPackages(ctx)) {
                sp.edit().putBoolean(KEY_RESUME_INSTALL, true).apply();
                openUnknownSourcesSettings(ctx);
                return existingId;
            }
            tryInstallNow(ctx);
            return existingId;
        }

        if (!sameVer || "idle".equals(st) || "error".equals(st)) {
            existingId = startDownloadInternal(ctx, url, version);
        }

        if (!canInstallPackages(ctx)) {
            // 权限未授予：先打开授权页，下载继续后台跑；返回 App 后自动续装
            sp.edit().putBoolean(KEY_RESUME_INSTALL, true).apply();
            openUnknownSourcesSettings(ctx);
        } else if ("ready".equals(refreshState(ctx))) {
            tryInstallNow(ctx);
        }
        startWatcher(ctx.getApplicationContext());
        return existingId;
    }

    private static long startDownloadInternal(Context ctx, String url, String version) throws Exception {
        Context app = ctx.getApplicationContext();
        SharedPreferences sp = prefs(app);
        long oldId = sp.getLong(KEY_DOWNLOAD_ID, -1L);

        DownloadManager dm = (DownloadManager) app.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) throw new Exception("系统下载服务不可用");
        if (oldId > 0) {
            try { dm.remove(oldId); } catch (Exception ignored) {}
        }
        File f = apkFile(app);
        if (f.exists()) f.delete();

        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url + (url.contains("?") ? "&" : "?") + "_t=" + System.currentTimeMillis()));
        req.setTitle("Chat 新版本更新");
        req.setDescription("正在下载最新安装包…");
        req.setMimeType("application/vnd.android.package-archive");
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
        req.setDestinationInExternalFilesDir(app, Environment.DIRECTORY_DOWNLOADS, APK_NAME);
        req.setAllowedOverMetered(true);
        req.setAllowedOverRoaming(true);

        long id = dm.enqueue(req);
        sp.edit()
            .putLong(KEY_DOWNLOAD_ID, id)
            .putString(KEY_TARGET_VERSION, version == null ? "" : version).putString("apk_done_notified_for", "").apply();
        registerDynamicReceiver(app);
        startWatcher(app);
        return id;
    }

    /** 同步查询 DownloadManager 最新状态，并触发该做的自动安装。 */
    public static synchronized String refreshState(Context ctx) {
        Context app = ctx.getApplicationContext();
        SharedPreferences sp = prefs(app);
        long id = sp.getLong(KEY_DOWNLOAD_ID, -1L);
        if (id <= 0) return "idle";

        DownloadManager dm = (DownloadManager) app.getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return "error";
        DownloadManager.Query q = new DownloadManager.Query().setFilterById(id);
        Cursor c = dm.query(q);
        int status = -1;
        int progress = 0;
        try {
            if (c != null && c.moveToFirst()) {
                status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                long soFar = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                long total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                if (total > 0) progress = (int) Math.min(100, (soFar * 100L) / total);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }

        if (status == DownloadManager.STATUS_SUCCESSFUL) {
            if (!isValidDownloadedApk(app)) { File f = apkFile(app); if (f.exists()) f.delete(); return "error"; }
            if (progress < 100) progress = 100;
            if (!"1".equals(sp.getString("apk_done_notified_for", ""))) { sp.edit().putString("apk_done_notified_for", "1").apply(); notifyDoneNotification(app); }
        } else if (status == DownloadManager.STATUS_FAILED) {
            progress = -1;
        } else {
            progress = Math.max(0, progress);
        }
        return status == DownloadManager.STATUS_SUCCESSFUL ? "ready"
            : status == DownloadManager.STATUS_FAILED ? "error"
            : status == -1 ? "idle" : "downloading";
    }

    public static int getProgressPercent(Context ctx) {
        long id = prefs(ctx).getLong(KEY_DOWNLOAD_ID, -1L);
        if (id <= 0) return 0;
        DownloadManager dm = (DownloadManager) ctx.getApplicationContext().getSystemService(Context.DOWNLOAD_SERVICE);
        if (dm == null) return 0;
        Cursor c = dm.query(new DownloadManager.Query().setFilterById(id));
        try {
            if (c != null && c.moveToFirst()) {
                long soFar = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                long total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                if (total > 0) return (int) Math.min(100, (soFar * 100L) / total);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return 0;
    }

    private static boolean isValidDownloadedApk(Context app) {
        try {
            File f = apkFile(app);
            if (!f.exists() || f.length() < 100000) return false;
            PackageInfo arc = app.getPackageManager().getPackageArchiveInfo(f.getAbsolutePath(), 0);
            if (arc == null || arc.packageName == null || !app.getPackageName().equals(arc.packageName)) return false;
            PackageInfo cur = app.getPackageManager().getPackageInfo(app.getPackageName(), 0);
            long arcCode = Build.VERSION.SDK_INT >= 28 ? arc.getLongVersionCode() : arc.versionCode;
            long curCode = cur != null ? (Build.VERSION.SDK_INT >= 28 ? cur.getLongVersionCode() : cur.versionCode) : 0;
            return arcCode > curCode;
        } catch (Throwable t) { return false; }
    }

    private static synchronized void tryInstallNow(Context ctx) {
        Context app = ctx.getApplicationContext();
        long now = System.currentTimeMillis();
        if (now - lastInstallLaunchAt < 8000L) return;
        if (!canInstallPackages(app)) {
            prefs(app).edit().putBoolean(KEY_RESUME_INSTALL, true).apply();
            openUnknownSourcesSettings(app);
            return;
        }
        try {
            installApk(app);
            lastInstallLaunchAt = now;
            prefs(app).edit().putBoolean(KEY_RESUME_INSTALL, false).apply();
        } catch (Exception e) {
            prefs(app).edit().putBoolean(KEY_RESUME_INSTALL, true).apply();
        }
    }

    /** 回到 App 前台时调用：若此前有等待权限或后台完成的无感安装任务，自动弹出安装界面。 */
    public static void onAppResume(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        // 若目标版本已安装成功，清理任务状态
        String targetVer = sp.getString(KEY_TARGET_VERSION, "");
        if (targetVer != null && !targetVer.isEmpty()) {
            try {
                PackageInfo pi = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
                if (pi != null && pi.versionName != null && versionCodeFromName(pi.versionName) >= versionCodeFromName(targetVer)) {
                    sp.edit().putBoolean(KEY_AUTO_INSTALL, false).putBoolean(KEY_RESUME_INSTALL, false).apply();
                    return;
                }
            } catch (Exception ignored) {}
        }

        String st = refreshState(ctx);
        if ("ready".equals(st) && sp.getBoolean(KEY_RESUME_INSTALL, false) && canInstallPackages(ctx)) {
            mainHandler.postDelayed(() -> tryInstallNow(ctx.getApplicationContext()), 350);
        }
    }

    private static long versionCodeFromName(String v) {
        String[] parts = v.replaceAll("[^0-9.]", "").split("\\.");
        long a = parts.length > 0 && !parts[0].isEmpty() ? Long.parseLong(parts[0]) : 0;
        long b = parts.length > 1 ? Long.parseLong(parts[1]) : 0;
        long c = parts.length > 2 ? Long.parseLong(parts[2]) : 0;
        return a * 10000 + b * 100 + c;
    }

    private static void registerDynamicReceiver(final Context app) {
        // 静态 ApkDownloadReceiver 已在 Manifest 注册兜底；动态 watcher 负责进度轮询
    }

    private static void startWatcher(final Context app) {
        if (watcherRunnable != null) mainHandler.removeCallbacks(watcherRunnable);
        watcherRunnable = new Runnable() {
            @Override
            public void run() {
                String st = refreshState(app);
                SharedPreferences sp = prefs(app);
                if ("ready".equals(st)) {
                    if (sp.getBoolean(KEY_AUTO_INSTALL, false) && canInstallPackages(app)) {
                        // App 正在前台且已开启自动安装 -> 立即弹系统安装界面
                        tryInstallNow(app);
                    }
                    return; // 下载结束停止 watcher
                }
                if ("downloading".equals(st)) {
                    mainHandler.postDelayed(this, 1000);
                }
            }
        };
        mainHandler.postDelayed(watcherRunnable, 800);
    }

    /** 系统 DownloadManager 完成广播回调（静态接收器触发，即使 App 进程曾被回收也能执行）。 */
    public static void handleSystemDownloadComplete(Context ctx, long downloadId) {
        SharedPreferences sp = prefs(ctx);
        long expected = sp.getLong(KEY_DOWNLOAD_ID, -1L);
        if (downloadId != expected || idInvalid(expected)) return;
        String st = refreshState(ctx);
        if (!"ready".equals(st)) return;
        if (sp.getBoolean(KEY_AUTO_INSTALL, false) && canInstallPackages(ctx) && ChatKeepAliveService.isAppInForeground) {
            tryInstallNow(ctx);
        } else if (sp.getBoolean(KEY_AUTO_INSTALL, false)) {
            sp.edit().putBoolean(KEY_RESUME_INSTALL, true).apply();
        }
    }

    private static boolean idInvalid(long id) { return id < 0; }

    /** 下载完成时同步发一条高优先级「点击安装」通知，作为系统限制后台拉起 Activity 时的兜底。 */
    public static void notifyDoneNotification(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        if (!sp.getBoolean(KEY_AUTO_INSTALL, false)) return;
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null || !nm.areNotificationsEnabled()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                android.app.NotificationChannel ch = new android.app.NotificationChannel(
                    DONE_CHANNEL, "版本更新安装", NotificationManager.IMPORTANCE_HIGH);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            Intent clickIntent = new Intent(ctx, ApkInstallTapActivity.class);
            clickIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent pi = PendingIntent.getActivity(
                ctx, 1, clickIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
            NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, DONE_CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Chat 更新包已下载完成")
                .setContentText("点击立即完成安装")
                .setAutoCancel(true)
                .setContentIntent(pi)
                .setPriority(NotificationCompat.PRIORITY_HIGH);
            nm.notify(INSTALL_NOTIF_ID, b.build());
        } catch (Exception ignored) {}
    }

    public static void installApk(Context ctx) throws Exception {
        Context app = ctx.getApplicationContext();
        File f = apkFile(app);
        if (!f.exists() || f.length() == 0) {
            throw new Exception("安装包尚未下载完成");
        }
        NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) nm.cancel(INSTALL_NOTIF_ID);
        Uri uri = FileProvider.getUriForFile(app, app.getPackageName() + ".fileprovider", f);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        app.startActivity(intent);
    }

    public static void openInBrowser(Context ctx, String url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
        } catch (Exception ignored) {}
    }
}
