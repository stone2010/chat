package io.github.stone2010.chat.keepalive;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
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
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 原生消息轮询与系统通知器（澎湃 OS / MIUI、鸿蒙 4 专项优化版）：
 * 1. 不使用 setGroup / groupSummary 汇总折叠——折叠会导致子通知不弹横幅、不显示消息正文、不上焦点通知。
 * 2. 通知栏同时展示的会话通知最多保留 3 条（厂商文档：超过 3 条未设 groupKey 系统会自动 AutoSummary 折叠）；
 *    超出第 3 条的未读数合并计入第 3 条通知的 number/messageCount，保证桌面角标总和精确等于未读总数。
 * 3. 小米澎湃注入 miui.focus.param（焦点通知 / 超级岛、状态栏 ticker、AOD、filterWhenNoPermission=false 降级保护）。
 * 4. 前后台通过共享 notified_ts_<convId> 去重；当前正在前台查看的会话不弹系统通知。
 */
public final class NativeMessageNotifier {
    public static final String CHANNEL_MESSAGES_V2 = ChatKeepAliveService.CHANNEL_MESSAGES;
    public static final int GROUP_SUMMARY_ID = 2000001; // 不再发汇总通知，仅保留用于清理旧版残留汇总
    private static final String PREFS = "chat_keepalive_prefs";
    private static final long POLL_INTERVAL_SECONDS = 3;
    private static final int MAX_VISIBLE_CONV_NOTIFICATIONS = 3;

    private static ScheduledExecutorService executor;
    private static final long NAME_CACHE_TTL_MS = 60_000L;
    private static final Map<String, String> nameCache = new java.util.concurrent.ConcurrentHashMap<>();
    private static final Map<String, Long> nameCacheAt = new java.util.concurrent.ConcurrentHashMap<>();
    private static final Map<String, String> remarksCache = new java.util.concurrent.ConcurrentHashMap<>();
    private static volatile long remarksLoadedAt = 0L;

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

    private static int unreadOf(Map<String, Integer> map, String key) {
        Integer v = map.get(key);
        return v == null ? 0 : v;
    }

    private static long lastMsOf(Map<String, Long> map, String key) {
        Long v = map.get(key);
        return v == null ? 0L : v;
    }

    private static void pollOnce(Context ctx) {
        SharedPreferences prefs = prefs(ctx);
        String userId = prefs.getString("auth_user_id", "");
        String url = prefs.getString("auth_url", "");
        String anonKey = prefs.getString("auth_anon_key", "");
        String token = prefs.getString("auth_access_token", "");
        if (userId == null || userId.isEmpty() || url == null || url.isEmpty() || token == null || token.isEmpty()) return;
        if (!prefs.getBoolean(BootReceiver.KEY_ENABLED, true)) return;

        long expiresAt = prefs.getLong("auth_expires_at", 0);
        if (expiresAt - System.currentTimeMillis() < 90_000L) {
            token = refreshTokenIfNeeded(ctx);
            if (token == null || token.isEmpty()) return;
        }

        String resp = httpRequest("POST", url + "/rest/v1/rpc/chat_sync_conversations", anonKey, token, "{}");
        if (resp == null || !resp.trim().startsWith("[")) {
            String fresh = refreshTokenIfNeeded(ctx);
            if (fresh != null && !fresh.isEmpty()) {
                resp = httpRequest("POST", url + "/rest/v1/rpc/chat_sync_conversations", anonKey, fresh, "{}");
            }
            if (resp == null || !resp.trim().startsWith("[")) return;
        }

        try {
            JSONArray arr = new JSONArray(resp);
            boolean foreground = ChatKeepAliveService.isAppInForeground;
            String viewingConvId = foreground ? prefs.getString("active_viewing_conv_id", "") : "";
            if (viewingConvId == null) viewingConvId = "";
            String initKey = "poll_initialized_" + userId;
            boolean initialized = prefs.getBoolean(initKey, false);

            int totalUnread = 0;
            Map<String, Integer> convUnreadMap = new HashMap<>();
            Map<String, Boolean> mutedMap = new HashMap<>();
            Map<String, Long> convLastMsMap = new HashMap<>();
            List<JSONObject> pendingNew = new ArrayList<>();

            for (int i = 0; i < arr.length(); i++) {
                JSONObject c = arr.optJSONObject(i);
                if (c == null) continue;
                String convId = c.optString("id", "");
                if (convId.isEmpty()) continue;
                boolean muted = c.optBoolean("muted", false);
                mutedMap.put(convId, muted);
                int unread = Math.max(0, c.optInt("unread_count", 0));
                convUnreadMap.put(convId, unread);
                if (!muted && unread > 0) totalUnread += unread;

                JSONObject last = c.optJSONObject("last_message");
                if (last == null || unread <= 0 || last.optBoolean("recalled", false)) continue;
                String senderId = last.optString("sender_id", "");
                if (senderId.equals(userId)) continue;

                long msgMs = parseIsoMs(last.optString("created_at", ""));
                if (msgMs <= 0) continue;
                convLastMsMap.put(convId, msgMs);
                long lastReadMs = parseIsoMs(c.optString("last_read_at", ""));
                if (msgMs <= lastReadMs) continue;

                long notifiedTs = prefs.getLong("notified_ts_" + convId, 0L);
                if (msgMs <= notifiedTs) continue;

                if (!initialized && msgMs < System.currentTimeMillis() - 30_000L) {
                    prefs.edit().putLong("notified_ts_" + convId, msgMs).apply();
                    continue;
                }

                boolean viewingThis = foreground && convId.equals(viewingConvId);
                if (!muted && !viewingThis) {
                    JSONObject copy = new JSONObject(c.toString());
                    copy.put("_msgMs", msgMs);
                    pendingNew.add(copy);
                }
                // 免打扰或正在查看的会话及时推进时间戳，避免切后台时补弹一堆刚读过的消息
                if (muted || viewingThis) {
                    prefs.edit().putLong("notified_ts_" + convId, msgMs).apply();
                }
            }

            if (!initialized) prefs.edit().putBoolean(initKey, true).apply();

            NotificationManager sysNm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (sysNm != null) sysNm.cancel(GROUP_SUMMARY_ID);

            // 需要保留在通知栏的非静音未读会话（最多 MAX_VISIBLE_CONV_NOTIFICATIONS 条，防止系统自动折叠）
            List<String> unreadConvs = new ArrayList<>();
            for (Map.Entry<String, Integer> e : convUnreadMap.entrySet()) {
                String cid = e.getKey();
                Boolean m = mutedMap.get(cid);
                if (e.getValue() > 0 && (m == null || !m)) unreadConvs.add(cid);
            }
            Collections.sort(unreadConvs, new Comparator<String>() {
                @Override
                public int compare(String a, String b) {
                    return Long.compare(lastMsOf(convLastMsMap, b), lastMsOf(convLastMsMap, a));
                }
            });

            int showCount = Math.min(unreadConvs.size(), MAX_VISIBLE_CONV_NOTIFICATIONS);
            Set<String> keepIds = new HashSet<>();
            for (int i = 0; i < showCount; i++) keepIds.add(unreadConvs.get(i));

            Set<String> storedActive = new HashSet<>(prefs.getStringSet("active_notif_convs", new HashSet<String>()));
            Set<String> remainActive = new HashSet<>();
            for (String cid : storedActive) {
                int u = unreadOf(convUnreadMap, cid);
                if (u > 0 && keepIds.contains(cid)) {
                    remainActive.add(cid);
                } else if (sysNm != null) {
                    sysNm.cancel(notificationIdFor(cid));
                    prefs.edit().remove("badge_contrib_" + cid).apply();
                }
            }

            // 1) 新到消息：弹横幅 + 铃声震动 + 悬浮窗弹窗
            Map<String, String> resolvedNames = resolveDisplayNames(pendingNew, url, anonKey, token);
            Set<String> alertedIds = new HashSet<>();
            for (JSONObject c : pendingNew) {
                String convId = c.optString("id", "");
                if (!keepIds.contains(convId)) continue;
                JSONObject last = c.optJSONObject("last_message");
                if (last == null) continue;
                String preview = previewOf(last);
                String convName = optNonEmpty(c, "name");
                String peerId = optNonEmpty(c, "peer_id");
                String sid = last.optString("sender_id", "");
                String senderName = displayOrFallback(resolvedNames.get(sid));
                String title;
                String text;
                if ("group".equals(c.optString("type", ""))) {
                    title = convName.isEmpty() ? "群聊消息" : convName;
                    text = senderName + ": " + preview;
                } else {
                    String peerName = resolvedNames.get(peerId);
                    title = peerName != null && !peerName.isEmpty() ? peerName : (!convName.isEmpty() ? convName : senderName);
                    text = preview;
                }
                int unread = Math.max(1, c.optInt("unread_count", 1));
                int contrib = computeBadgeContribution(unreadConvs, convUnreadMap, convId);
                long msgMs = c.optLong("_msgMs", System.currentTimeMillis());
                postNotificationInternal(ctx, new NotifyItem(convId, title, text, unread, contrib, false, msgMs));
                rememberTimestampNotified(ctx, convId, msgMs);
                alertedIds.add(convId);
                remainActive.add(convId);
            }

            // 2) 已存在通知栏或需要保留未读提示的会话：仅在角标贡献值变化时静默刷新（setOnlyAlertOnce=true 不重复响铃）
            for (int i = 0; i < showCount; i++) {
                String convId = unreadConvs.get(i);
                if (alertedIds.contains(convId)) continue;
                JSONObject convObj = findConvInArray(arr, convId);
                if (convObj == null) continue;
                int badgeContribution = computeBadgeContribution(unreadConvs, convUnreadMap, convId);
                int prevBadge = prefs.getInt("badge_contrib_" + convId, -1);
                boolean inRemain = remainActive.contains(convId);
                if (prevBadge != badgeContribution || !inRemain) {
                    JSONObject last = convObj.optJSONObject("last_message");
                    String preview = last != null ? previewOf(last) : "你有一条未读消息";
                    String convName = optNonEmpty(convObj, "name");
                    String peerId = optNonEmpty(convObj, "peer_id");
                    List<JSONObject> single = new ArrayList<>();
                    single.add(convObj);
                    Map<String, String> names = resolveDisplayNames(single, url, anonKey, token);
                    String sname = last != null ? displayOrFallback(names.get(last.optString("sender_id", ""))) : "好友";
                    String title;
                    String text;
                    if ("group".equals(convObj.optString("type", ""))) {
                        title = convName.isEmpty() ? "群聊消息" : convName;
                        text = sname + ": " + preview;
                    } else {
                        String peerName = peerId.isEmpty() ? null : names.get(peerId);
                        title = peerName != null && !peerName.isEmpty() ? peerName : (!convName.isEmpty() ? convName : sname);
                        text = preview;
                    }
                    int unread = Math.max(1, convObj.optInt("unread_count", 1));
                    long whenMs = convLastMsMap.containsKey(convId) ? convLastMsMap.get(convId) : System.currentTimeMillis();
                    postNotificationInternal(ctx, new NotifyItem(convId, title, text, unread, badgeContribution, true, whenMs));
                }
                remainActive.add(convId);
            }

            SharedPreferences.Editor ed = prefs.edit();
            for (String cid : unreadConvs) {
                ed.putInt("badge_contrib_" + cid, computeBadgeContribution(unreadConvs, convUnreadMap, cid));
            }
            ed.putStringSet("active_notif_convs", remainActive);
            ed.putInt("last_badge_count", totalUnread);
            ed.apply();

            BadgeHelper.setBadge(ctx, totalUnread);
        } catch (Throwable ignored) {
        }
    }

    private static int computeBadgeContribution(List<String> sortedConvs, Map<String, Integer> unreadMap, String convId) {
        int idx = sortedConvs.indexOf(convId);
        if (idx < 0) return 1;
        if (idx < MAX_VISIBLE_CONV_NOTIFICATIONS - 1 || sortedConvs.size() <= MAX_VISIBLE_CONV_NOTIFICATIONS) {
            return Math.max(1, unreadOf(unreadMap, convId));
        }
        int sum = 0;
        for (int i = MAX_VISIBLE_CONV_NOTIFICATIONS - 1; i < sortedConvs.size(); i++) {
            sum += unreadOf(unreadMap, sortedConvs.get(i));
        }
        return Math.max(1, sum);
    }

    private static JSONObject findConvInArray(JSONArray arr, String id) {
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o != null && id.equals(o.optString("id", ""))) return o;
        }
        return null;
    }

    private static String optNonEmpty(JSONObject obj, String key) {
        Object v = obj.opt(key);
        if (v == null || JSONObject.NULL.equals(v)) return "";
        String s = String.valueOf(v).trim();
        return "null".equalsIgnoreCase(s) ? "" : s;
    }

    private static String displayOrFallback(String name) {
        return name == null || name.trim().isEmpty() ? "好友" : name.trim();
    }

    /** 拉取当前用户的好友备注（RLS 自动限定 owner_id = auth.uid()），60 秒过期，改备注无需重启进程。 */
    private static void loadRemarksIfNeeded(String url, String anonKey, String token) {
        long now = System.currentTimeMillis();
        if (now - remarksLoadedAt < NAME_CACHE_TTL_MS) return;
        try {
            String resp = httpRequest("GET", url + "/rest/v1/chat_contact_remarks?select=peer_id,remark", anonKey, token, null);
            if (resp != null && resp.trim().startsWith("[")) {
                JSONArray arr = new JSONArray(resp);
                remarksCache.clear();
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject r = arr.optJSONObject(i);
                    if (r == null) continue;
                    String peerId = optNonEmpty(r, "peer_id");
                    String remark = optNonEmpty(r, "remark");
                    if (!peerId.isEmpty() && !remark.isEmpty()) remarksCache.put(peerId, remark);
                }
                remarksLoadedAt = now;
            }
        } catch (Throwable ignored) {}
    }

    private static String getCachedUsername(String sid) {
        Long at = nameCacheAt.get(sid);
        if (at == null || System.currentTimeMillis() - at > NAME_CACHE_TTL_MS) return null;
        return nameCache.get(sid);
    }

    private static void putCachedUsername(String sid, String username) {
        if (sid == null || sid.isEmpty() || username == null || username.trim().isEmpty()) return;
        nameCache.put(sid, username.trim());
        nameCacheAt.put(sid, System.currentTimeMillis());
    }

    /** 一次性解析一批会话涉及的所有用户显示名（备注优先、username 兜底）：私聊取 peer_id，群聊发送者取 sender_id。 */
    private static Map<String, String> resolveDisplayNames(List<JSONObject> convs, String url, String anonKey, String token) {
        loadRemarksIfNeeded(url, anonKey, token);
        Map<String, String> result = new HashMap<>();
        List<String> missing = new ArrayList<>();
        for (JSONObject c : convs) {
            List<String> ids = new ArrayList<>();
            String peerId = optNonEmpty(c, "peer_id");
            if (!peerId.isEmpty()) ids.add(peerId);
            JSONObject last = c.optJSONObject("last_message");
            if (last != null) {
                String sid = optNonEmpty(last, "sender_id");
                if (!sid.isEmpty() && !ids.contains(sid)) ids.add(sid);
            }
            for (String uid : ids) {
                String remark = remarksCache.get(uid);
                if (remark != null && !remark.isEmpty()) {
                    result.put(uid, remark);
                    continue;
                }
                String cached = getCachedUsername(uid);
                if (cached != null) result.put(uid, cached);
                else if (!missing.contains(uid)) missing.add(uid);
            }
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
                        String uname = optNonEmpty(p, "username");
                        if (!id.isEmpty() && !uname.isEmpty()) {
                            putCachedUsername(id, uname);
                            if (!result.containsKey(id)) result.put(id, uname);
                        }
                    }
                }
            } catch (Exception ignored) {}
        }
        return result;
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
            return sb.toString();
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static final class NotifyItem {
        final String convId;
        final String title;
        final String body;
        final int unreadInConv;
        final int badgeContribution;
        final boolean silent;
        final long whenMs;

        NotifyItem(String convId, String title, String body, int unreadInConv, int badgeContribution, boolean silent, long whenMs) {
            this.convId = convId;
            this.title = title;
            this.body = body;
            this.unreadInConv = unreadInConv;
            this.badgeContribution = badgeContribution;
            this.silent = silent;
            this.whenMs = whenMs;
        }
    }

    /** 前端主动调用或测试入口。不写入 active_notif_convs，避免被后台轮询当作已读会话立刻清除。 */
    public static void postMessageNotification(Context ctx, String conversationId, String title, String body, int unreadInConv, int totalUnread, boolean silent) {
        int contrib = Math.max(1, unreadInConv > 0 ? unreadInConv : 1);
        postNotificationInternal(ctx, new NotifyItem(conversationId, title, body, Math.max(1, unreadInConv), contrib, silent, System.currentTimeMillis()));
        int badge = totalUnread > 0 ? totalUnread : contrib;
        BadgeHelper.setBadge(ctx, badge);
    }

    /** 测试通知：每次使用全新通知 ID（小米官方规则：点击图标后角标需新 ID 或新 messageCount 才重新出现），且不被轮询清理。 */
    public static void postTestNotification(Context ctx) {
        Context app = ctx.getApplicationContext();
        SharedPreferences sp = prefs(app);
        String prevConv = sp.getString("last_test_conv_id", "");
        if (prevConv != null && !prevConv.isEmpty()) {
            try {
                NotificationManager sysNm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
                if (sysNm != null) sysNm.cancel(notificationIdFor(prevConv));
            } catch (Throwable ignored) {
            }
        }
        String newConv = "test_preview_" + System.currentTimeMillis();
        sp.edit().putString("last_test_conv_id", newConv).apply();
        postNotificationInternal(app, new NotifyItem(newConv, "测试好友", "这是新消息弹出与红点测试：点击卡片可直接进入会话", 3, 3, false, System.currentTimeMillis()));
        BadgeHelper.setBadge(app, 3);
    }

    private static void postNotificationInternal(Context ctx, NotifyItem item) {
        Context app = ctx.getApplicationContext();
        ChatKeepAliveService.createNotificationChannels(app);

        // 悬浮窗兜底弹窗：不受 MIUI「浮動通知」默认关闭影响；即使系统通知被关，悬浮窗仍可见
        FloatingBannerHelper.onNewMessage(app, item.convId, item.title, item.body, item.silent);

        NotificationManagerCompat nm = NotificationManagerCompat.from(app);
        if (!nm.areNotificationsEnabled()) return;

        Intent intent = new Intent(app, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (item.convId != null && !item.convId.isEmpty()) {
            intent.putExtra("conv_id", item.convId);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        int notifId = notificationIdFor(item.convId);
        PendingIntent pi = PendingIntent.getActivity(app, notifId, intent, flags);

        String preview = item.body == null ? "" : item.body.replace('\n', ' ').trim();
        if (preview.length() > 120) preview = preview.substring(0, 120);
        int badgeNum = Math.max(1, item.badgeContribution);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(app, CHANNEL_MESSAGES_V2)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(item.title)
            .setContentText(preview)
            .setTicker((item.title == null ? "" : item.title) + ": " + preview)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(preview).setBigContentTitle(item.title))
            .setContentIntent(pi)
            .setAutoCancel(true)
            .setOnlyAlertOnce(item.silent)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setShowWhen(true)
            .setWhen(item.whenMs)
            .setNumber(badgeNum)
            .setColor(Color.parseColor("#2E52FF"))
            .setChannelId(CHANNEL_MESSAGES_V2);
        if (!item.silent) {
            builder.setDefaults(NotificationCompat.DEFAULT_SOUND | NotificationCompat.DEFAULT_VIBRATE | NotificationCompat.DEFAULT_LIGHTS);
        }
        if (item.unreadInConv > 1) {
            builder.setSubText(item.unreadInConv + " 条未读");
        }

        Notification built = builder.build();
        BadgeHelper.applyMessageCount(built, badgeNum);
        // 仅在系统确认本应用具备焦点通知权限时才注入 miui.focus.param，避免非白名单设备解析异常影响普通横幅
        if (PlatformUtils.canShowMiFocus(app)) {
            MiuiFocusHelper.apply(app, built, item.title, preview, item.unreadInConv, pi);
        }

        try {
            nm.notify(notifId, built);
            SharedPreferences sp = prefs(app);
            sp.edit().putInt("badge_contrib_" + item.convId, badgeNum).apply();
        } catch (Throwable ignored) {}
    }

    private static int notificationIdFor(String convId) {
        return convId == null || convId.isEmpty() ? 190000001 : (convId.hashCode() & 0x7fffffff);
    }

    public static void cancelConversationNotification(Context ctx, String conversationId, int remainingUnread) {
        Context app = ctx.getApplicationContext();
        try {
            NotificationManager nm = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && conversationId != null && !conversationId.isEmpty()) {
                nm.cancel(notificationIdFor(conversationId));
                SharedPreferences sp = prefs(app);
                Set<String> set = new HashSet<>(sp.getStringSet("active_notif_convs", new HashSet<String>()));
                set.remove(conversationId);
                sp.edit().putStringSet("active_notif_convs", set).remove("badge_contrib_" + conversationId).apply();
            }
            BadgeHelper.setBadge(app, Math.max(0, remainingUnread));
            triggerPollNow(app);
        } catch (Throwable ignored) {}
    }

    public static void clearAllNotifications(Context ctx) {
        try {
            NotificationManagerCompat.from(ctx.getApplicationContext()).cancelAll();
        } catch (Throwable ignored) {}
        BadgeHelper.setBadge(ctx.getApplicationContext(), 0);
    }

    public static void setActiveViewingConversation(Context ctx, String convId) {
        prefs(ctx).edit().putString("active_viewing_conv_id", convId == null ? "" : convId).apply();
    }

    public static void markTimestampNotified(Context ctx, String conversationId, long msgTimeMs) {
        rememberTimestampNotified(ctx, conversationId, msgTimeMs);
    }

    private static void rememberTimestampNotified(Context ctx, String conversationId, long msgTimeMs) {
        if (conversationId == null || conversationId.isEmpty() || msgTimeMs <= 0) return;
        SharedPreferences p = prefs(ctx);
        long prev = p.getLong("notified_ts_" + conversationId, 0L);
        if (msgTimeMs > prev) p.edit().putLong("notified_ts_" + conversationId, msgTimeMs).apply();
    }

    private static String previewOf(JSONObject last) {
        if (last.optBoolean("recalled", false)) return "撤回了一条消息";
        String type = last.optString("msg_type", "text");
        String content = last.optString("content", "");
        if ("image".equals(type)) return "[图片]";
        if ("audio".equals(type)) return "[语音]";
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
