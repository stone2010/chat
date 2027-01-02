package io.github.stone2010.chat.keepalive;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import io.github.stone2010.chat.MainActivity;
import io.github.stone2010.chat.R;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 原生消息轮询与系统通知器：
 * - 由前台服务持有独立线程定时调用 Supabase RPC chat_sync_conversations；
 * - 不依赖 WebView 是否存活或 JS 是否被节流，锁屏/切后台/Activity 销毁后依然可弹系统通知；
 * - 与前端通过 SharedPreferences 共享「已通知消息指纹」，杜绝前后台重复提醒；
 * - 自动维护桌面角标与应用内未读数联动。
 */
public final class NativeMessageNotifier {
    public static final String CHANNEL_MESSAGES_V2 = "chat_messages_v2";
    public static final int GROUP_SUMMARY_ID = 2000001;
    private static final String GROUP_KEY = "chat_messages_group";
    private static final String PREFS = "chat_keepalive_prefs";
    private static final long POLL_INTERVAL_SECONDS = 3;

    private static ScheduledExecutorService executor;
    private static final Map<String, String> nameCache = new HashMap<>();

    private NativeMessageNotifier() {}

    public static synchronized void startPoller(final Context context) {
        if (executor != null && !executor.isShutdown()) return;
        final Context app = context.getApplicationContext();
        executor = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "chat-native-poller");
            t.setDaemon(true);
            return t;
        });
        executor.scheduleWithFixedDelay(() -> {
            try {
                pollOnce(app);
            } catch (Throwable ignored) {
                // 永不中断定时任务
            }
        }, 2, POLL_INTERVAL_SECONDS, TimeUnit.SECONDS);
    }

    public static synchronized void stopPoller() {
        if (executor != null) {
            executor.shutdownNow();
            executor = null;
        }
    }

    public static void triggerPollNow(final Context context) {
        final Context app = context.getApplicationContext();
        startPoller(app);
        final ScheduledExecutorService ex = executor;
        if (ex != null && !ex.isShutdown()) {
            try {
                ex.execute(() -> {
                    try { pollOnce(app); } catch (Throwable ignored) {}
                });
            } catch (Throwable ignored) {}
        }
    }

    private static void pollOnce(Context ctx) {
        SharedPreferences prefs = prefs(ctx);
        String userId = prefs.getString("auth_user_id", "");
        String url = prefs.getString("auth_url", "");
        String anonKey = prefs.getString("auth_anon_key", "");
        String token = prefs.getString("auth_access_token", "");
        if (userId == null || userId.isEmpty() || url == null || url.isEmpty() || token == null || token.isEmpty()) return;
        if (!prefs.getBoolean(BootReceiver.KEY_ENABLED, true)) return;

        // Token 临近过期自动刷新（单线程串行，无并发刷新冲突）
        long expiresAt = prefs.getLong("auth_expires_at", 0);
        if (expiresAt - System.currentTimeMillis() < 90_000L) {
            token = refreshTokenIfNeeded(ctx);
            if (token == null || token.isEmpty()) return;
        }

        String resp = httpRequest("POST", url + "/rest/v1/rpc/chat_sync_conversations", anonKey, token, "{}");
        if (resp == null || resp.trim().isEmpty() || resp.charAt(0) != '[') {
            // 401 或 token 失效时尝试刷新一次后重试
            if (resp != null && resp.contains("JWT")) {
                String fresh = refreshTokenIfNeeded(ctx);
                if (fresh != null && !fresh.isEmpty()) {
                    resp = httpRequest("POST", url + "/rest/v1/rpc/chat_sync_conversations", anonKey, fresh, "{}");
                }
            }
            if (resp == null || resp.trim().isEmpty() || resp.charAt(0) != '[') return;
        }

        try {
            JSONArray arr = new JSONArray(resp);
            boolean foreground = ChatKeepAliveService.isAppInForeground;
            String initKey = "poll_initialized_" + userId;
            boolean initialized = prefs.getBoolean(initKey, false);

            int totalUnread = 0;
            List<JSONObject> toNotify = new ArrayList<>();
            Map<String, Integer> convUnreadMap = new HashMap<>();
            long maxSeenMs = 0;

            for (int i = 0; i < arr.length(); i++) {
                JSONObject c = arr.optJSONObject(i);
                if (c == null) continue;
                String convId = c.optString("id", "");
                if (convId.isEmpty()) continue;
                boolean muted = c.optBoolean("muted", false);
                int unread = c.optInt("unread_count", 0);
                convUnreadMap.put(convId, unread);
                if (!muted && unread > 0) totalUnread += unread;

                JSONObject last = c.optJSONObject("last_message");
                if (last == null || unread <= 0) continue;
                if (last.optBoolean("recalled", false)) continue;
                String senderId = last.optString("sender_id", "");
                if (senderId.equals(userId)) continue;

                long msgMs = parseIsoMs(last.optString("created_at", ""));
                if (msgMs <= 0) continue;
                if (msgMs > maxSeenMs) maxSeenMs = msgMs;
                long lastReadMs = parseIsoMs(c.optString("last_read_at", ""));
                if (msgMs <= lastReadMs) continue;

                long notifiedTs = prefs.getLong("notified_ts_" + convId, 0L);
                if (msgMs <= notifiedTs) continue;

                // 首次初始化只跳过 30 秒以前的历史未读，避免首次登录轰炸；最近 30 秒内新消息仍可提醒
                if (!initialized && msgMs < System.currentTimeMillis() - 30_000L) {
                    prefs.edit().putLong("notified_ts_" + convId, msgMs).apply();
                    continue;
                }

                if (!muted && !foreground) {
                    JSONObject copy = new JSONObject(c.toString());
                    copy.put("_msgMs", msgMs);
                    toNotify.add(copy);
                    prefs.edit().putLong("notified_ts_" + convId, msgMs).apply();
                }
            }

            if (!initialized) {
                prefs.edit().putBoolean(initKey, true).apply();
            }

            // 查询缺失的发送者昵称
            Map<String, String> senderNames = resolveSenderNames(ctx, toNotify, url, anonKey, token);

            NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
            for (JSONObject c : toNotify) {
                String convId = c.optString("id", "");
                String type = c.optString("type", "");
                String convName = c.optString("name", "");
                JSONObject last = c.optJSONObject("last_message");
                if (last == null) continue;
                String senderId = last.optString("sender_id", "");
                String senderName = senderNames.get(senderId);
                if (senderName == null || senderName.isEmpty()) senderName = "好友";

                String title;
                String text;
                if ("group".equals(type)) {
                    title = (convName != null && !convName.isEmpty()) ? convName : "群聊";
                    text = senderName + ": " + previewOf(last);
                } else {
                    title = senderName;
                    text = previewOf(last);
                }
                int unread = c.optInt("unread_count", 1);
                postMessageNotification(ctx, convId, title, text, Math.max(1, unread), totalUnread, false);
            }

            // 清理已读会话残留通知（基于持久化维护的活动通知会话集合，兼容 API 22+）
            NotificationManager sysNm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (sysNm != null) {
                java.util.Set<String> stored = prefs.getStringSet("active_notif_convs", new java.util.HashSet<String>());
                java.util.Set<String> remain = new java.util.HashSet<>();
                boolean changed = false;
                for (String cid : stored) {
                    Integer stillUnread = convUnreadMap.get(cid);
                    if (stillUnread != null && stillUnread == 0) {
                        sysNm.cancel(cid.hashCode() & 0x7fffffff);
                        changed = true;
                    } else {
                        remain.add(cid);
                    }
                }
                if (changed) prefs.edit().putStringSet("active_notif_convs", remain).apply();
            }

            // 同步桌面角标（原生独立计算的非免打扰未读总数）
            BadgeHelper.setBadge(ctx, totalUnread);
            if (totalUnread == 0 && sysNm != null) {
                sysNm.cancel(GROUP_SUMMARY_ID);
            } else if (totalUnread > 0 && !toNotify.isEmpty()) {
                updateGroupSummary(ctx, totalUnread);
            }
        } catch (Throwable ignored) {
            // 解析失败忽略本轮
        }
    }

    private static String refreshTokenIfNeeded(Context ctx) {
        SharedPreferences prefs = prefs(ctx);
        String url = prefs.getString("auth_url", "");
        String anonKey = prefs.getString("auth_anon_key", "");
        String rt = prefs.getString("auth_refresh_token", "");
        if (url == null || url.isEmpty() || rt == null || rt.isEmpty()) return null;
        try {
            JSONObject body = new JSONObject();
            body.put("refresh_token", rt);
            String resp = httpRequest("POST", url + "/auth/v1/token?grant_type=refresh_token", anonKey, null, body.toString());
            if (resp == null || resp.isEmpty()) return null;
            JSONObject obj = new JSONObject(resp);
            String at = obj.optString("access_token", "");
            String newRt = obj.optString("refresh_token", rt);
            long expiresInSec = obj.optLong("expires_in", 3600);
            if (at.isEmpty()) return null;
            long newExp = System.currentTimeMillis() + expiresInSec * 1000L;
            prefs.edit()
                .putString("auth_access_token", at)
                .putString("auth_refresh_token", newRt)
                .putLong("auth_expires_at", newExp)
                .putLong("auth_updated_at", System.currentTimeMillis())
                .apply();
            return at;
        } catch (Exception e) {
            return null;
        }
    }

    private static Map<String, String> resolveSenderNames(Context ctx, List<JSONObject> toNotify, String url, String anonKey, String token) {
        Map<String, String> result = new HashMap<>();
        List<String> missing = new ArrayList<>();
        for (JSONObject c : toNotify) {
            JSONObject last = c.optJSONObject("last_message");
            if (last == null) continue;
            String sid = last.optString("sender_id", "");
            if (sid.isEmpty()) continue;
            String cached = nameCache.get(sid);
            if (cached != null) result.put(sid, cached);
            else if (!missing.contains(sid)) missing.add(sid);
        }
        if (!missing.isEmpty()) {
            try {
                StringBuilder in = new StringBuilder();
                for (int i = 0; i < missing.size(); i++) {
                    if (i > 0) in.append(',');
                    in.append(missing.get(i));
                }
                String resp = httpRequest("GET", url + "/rest/v1/chat_profiles?select=id,username&id=in.(" + in + ")", anonKey, token, null);
                if (resp != null && resp.startsWith("[")) {
                    JSONArray arr = new JSONArray(resp);
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject p = arr.optJSONObject(i);
                        if (p == null) continue;
                        String id = p.optString("id", "");
                        String uname = p.optString("username", "");
                        if (!id.isEmpty() && !uname.isEmpty()) {
                            nameCache.put(id, uname);
                            result.put(id, uname);
                        }
                    }
                }
            } catch (Exception ignored) {}
        }
        return result;
    }

    private static String httpRequest(String method, String urlStr, String anonKey, String bearer, String body) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(8000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Accept", "application/json");
            if (anonKey != null && !anonKey.isEmpty()) conn.setRequestProperty("apikey", anonKey);
            if (bearer != null && !bearer.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + bearer);
            if (body != null) {
                conn.setDoOutput(true);
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                OutputStream os = conn.getOutputStream();
                os.write(bytes);
                os.flush();
                os.close();
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            if (is == null) return null;
            BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
            br.close();
            if (code >= 200 && code < 300) return sb.toString();
            return sb.toString();
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static void postMessageNotification(Context ctx, String conversationId, String title, String body, int unreadInConv, int totalUnread, boolean silent) {
        Context app = ctx.getApplicationContext();
        ChatKeepAliveService.createNotificationChannels(app);
        NotificationManagerCompat nm = NotificationManagerCompat.from(app);
        if (!nm.areNotificationsEnabled()) return;

        Intent intent = new Intent(app, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (conversationId != null && !conversationId.isEmpty()) {
            intent.putExtra("conv_id", conversationId);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        int notifId = conversationId != null && !conversationId.isEmpty()
            ? (conversationId.hashCode() & 0x7fffffff)
            : (int) (System.currentTimeMillis() % 2000000000L);
        PendingIntent pi = PendingIntent.getActivity(app, notifId, intent, flags);

        String preview = body == null ? "" : body.replace('\n', ' ').trim();
        if (preview.length() > 120) preview = preview.substring(0, 120);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(app, CHANNEL_MESSAGES_V2)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(preview)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(preview))
            .setContentIntent(pi)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setShowWhen(true)
            .setNumber(Math.max(1, totalUnread > 0 ? totalUnread : unreadInConv))
            .setGroup(GROUP_KEY)
            .setColor(Color.parseColor("#2E52FF"))
            .setChannelId(CHANNEL_MESSAGES_V2);
        if (Build.VERSION.SDK_INT >= 26) {
            builder.setChannelId(CHANNEL_MESSAGES_V2);
        }
        if (unreadInConv > 1) {
            builder.setSubText(unreadInConv + " 条未读");
        }
        if (silent) {
            builder.setSilent(true);
        }

        try {
            nm.notify(notifId, builder.build());
            if (conversationId != null && !conversationId.isEmpty()) {
                SharedPreferences sp = prefs(app);
                java.util.Set<String> set = new java.util.HashSet<>(sp.getStringSet("active_notif_convs", new java.util.HashSet<String>()));
                set.add(conversationId);
                sp.edit().putStringSet("active_notif_convs", set).apply();
            }
            updateGroupSummary(app, totalUnread > 0 ? totalUnread : unreadInConv);
        } catch (Throwable ignored) {}
    }

    private static void updateGroupSummary(Context ctx, int totalUnread) {
        NotificationManagerCompat nm = NotificationManagerCompat.from(ctx);
        try {
            Intent intent = new Intent(ctx, MainActivity.class);
            intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent pi = PendingIntent.getActivity(ctx, GROUP_SUMMARY_ID, intent, flags);
            NotificationCompat.Builder summary = new NotificationCompat.Builder(ctx, CHANNEL_MESSAGES_V2)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Chat")
                .setContentText(totalUnread > 0 ? "你有 " + totalUnread + " 条未读消息" : "新消息提醒")
                .setGroup(GROUP_KEY)
                .setGroupSummary(true)
                .setAutoCancel(true)
                .setNumber(Math.max(0, totalUnread))
                .setContentIntent(pi);
            nm.notify(GROUP_SUMMARY_ID, summary.build());
        } catch (Throwable ignored) {}
    }

    public static void cancelConversationNotification(Context ctx, String conversationId, int remainingUnread) {
        Context app = ctx.getApplicationContext();
        try {
            NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && conversationId != null) {
                nm.cancel(conversationId.hashCode() & 0x7fffffff);
                SharedPreferences sp = prefs(app);
                java.util.Set<String> set = new java.util.HashSet<>(sp.getStringSet("active_notif_convs", new java.util.HashSet<String>()));
                set.remove(conversationId);
                sp.edit().putStringSet("active_notif_convs", set).apply();
            }
            BadgeHelper.setBadge(app, Math.max(0, remainingUnread));
            if (remainingUnread <= 0 && nm != null) {
                nm.cancel(GROUP_SUMMARY_ID);
            } else if (remainingUnread > 0) {
                updateGroupSummary(app, remainingUnread);
            }
        } catch (Throwable ignored) {}
    }

    public static void clearAllNotifications(Context ctx) {
        try {
            NotificationManagerCompat.from(ctx.getApplicationContext()).cancelAll();
        } catch (Throwable ignored) {}
        BadgeHelper.setBadge(ctx.getApplicationContext(), 0);
    }

    public static void markTimestampNotified(Context ctx, String conversationId, long msgTimeMs) {
        if (conversationId == null || conversationId.isEmpty() || msgTimeMs <= 0) return;
        SharedPreferences p = prefs(ctx);
        long prev = p.getLong("notified_ts_" + conversationId, 0L);
        if (msgTimeMs > prev) {
            p.edit().putLong("notified_ts_" + conversationId, msgTimeMs).apply();
        }
    }

    private static String previewOf(JSONObject last) {
        if (last.optBoolean("recalled", false)) return "撤回了一条消息";
        String type = last.optString("msg_type", "text");
        String content = last.optString("content", "");
        if ("image".equals(type)) return "[图片]";
        if ("audio".equals(type)) return content != null && !content.isEmpty() ? "[语音] " + content : "[语音]";
        if ("file".equals(type)) {
            String name = last.optString("attachment_name", "");
            return "[文件] " + (name.isEmpty() ? "" : name);
        }
        if (content == null || content.trim().isEmpty()) return "[消息]";
        String oneLine = content.replace('\n', ' ').trim();
        return oneLine.length() > 80 ? oneLine.substring(0, 80) + "…" : oneLine;
    }

    /** 兼容 minSdk 22 的 ISO-8601 时间解析（支持毫秒/微秒与 Z/+08:00 时区）。 */
    public static long parseIsoMs(String iso) {
        if (iso == null || iso.length() < 19) return 0;
        try {
            String base = iso.substring(0, 19);
            SimpleDateFormat sdf = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US);
            sdf.setTimeZone(TimeZone.getTimeZone("UTC"));
            long baseMs = sdf.parse(base).getTime();

            long fracMs = 0;
            String rest = iso.substring(19);
            if (rest.startsWith(".")) {
                int end = 1;
                while (end < rest.length() && Character.isDigit(rest.charAt(end))) end++;
                String digits = rest.substring(1, end);
                if (digits.length() > 3) digits = digits.substring(0, 3);
                while (digits.length() < 3) digits = digits + "0";
                fracMs = Long.parseLong(digits);
                rest = rest.substring(end);
            }
            long offsetMs = 0;
            if (rest.startsWith("+") || rest.startsWith("-")) {
                int sign = rest.charAt(0) == '-' ? -1 : 1;
                String tz = rest.substring(1).replace(":", "");
                if (tz.length() >= 4) {
                    int hours = Integer.parseInt(tz.substring(0, 2));
                    int mins = Integer.parseInt(tz.substring(2, 4));
                    offsetMs = sign * (hours * 3600L + mins * 60L) * 1000L;
                }
            }
            return baseMs + fracMs - offsetMs;
        } catch (Exception e) {
            return 0;
        }
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
