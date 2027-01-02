package io.github.stone2010.chat.keepalive;

import android.app.Notification;
import android.app.PendingIntent;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import androidx.core.app.NotificationCompat;
import io.github.stone2010.chat.R;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 小米澎湃 OS / MIUI 焦点通知 + 超级岛参数构建器。
 * 协议参考小米官方《焦点通知开发指南》《超级岛模板库》：
 *  - 参数写入 notification.extras["miui.focus.param"]
 *  - 图标资源写入 extras Bundle["miui.focus.pics"]（key 必须和 JSON 中 pic 引用一致）
 *  - 按钮 Action 写入 extras Bundle["miui.focus.actions"]
 *  - filterWhenNoPermission=false：未获小米焦点白名单权限时降级为普通横幅通知，绝不丢弃通知
 */
public final class MiuiFocusHelper {
    private static final String PIC_KEY = "miui.focus.pic_msg";
    private static final String ACTION_KEY = "miui.focus.action_open";
    private static Bitmap cachedIcon;

    private MiuiFocusHelper() {}

    public static void apply(Context ctx, Notification notification, String title, String preview, int unreadInConv, PendingIntent pi) {
        if (notification == null || !PlatformUtils.isFocusProtocolSupported(ctx)) return;
        try {
            String safeTitle = trim(title == null || title.isEmpty() ? "新消息" : title, 18);
            String safePreview = trim(preview == null || preview.isEmpty() ? "发来一条新消息" : preview, 36);
            String shortSender = trim(safeTitle, 4);
            String shortPreview = trim(safePreview, 8);
            String ticker = trim(safeTitle + ": " + safePreview, 48);
            String badgeText = unreadInConv > 1 ? (unreadInConv > 99 ? "99+" : unreadInConv + "条") : "刚刚";

            Bundle pv2Island = new Bundle(); // unused, kept simple below via JSONObject

            JSONObject bigLeft = new JSONObject()
                .put("type", 1)
                .put("picInfo", new JSONObject().put("type", 1).put("pic", PIC_KEY))
                .put("textInfo", new JSONObject()
                    .put("title", shortSender)
                    .put("content", shortPreview)
                    .put("showHighlightColor", true)
                    .put("narrowFont", false));

            JSONObject bigArea = new JSONObject()
                .put("imageTextInfoLeft", bigLeft)
                .put("textInfo", new JSONObject()
                    .put("title", badgeText)
                    .put("content", "新消息")
                    .put("showHighlightColor", false)
                    .put("narrowFont", false));

            JSONObject smallArea = new JSONObject()
                .put("picInfo", new JSONObject().put("type", 1).put("pic", PIC_KEY));

            JSONObject paramIsland = new JSONObject()
                .put("islandProperty", 1)
                .put("islandTimeout", 120)
                .put("islandOrder", true)
                .put("highlightColor", "#2E52FF")
                .put("bigIslandArea", bigArea)
                .put("smallIslandArea", smallArea);

            JSONObject baseInfo = new JSONObject()
                .put("type", 1)
                .put("title", safeTitle)
                .put("subTitle", unreadInConv > 1 ? unreadInConv + " 条未读" : "Chat")
                .put("content", safePreview)
                .put("specialTitle", badgeText)
                .put("showDivider", true)
                .put("showContentDivider", true);

            JSONObject root = new JSONObject()
                .put("protocol", 1)
                .put("business", "im_message")
                .put("updatable", true)
                .put("enableFloat", true)
                .put("islandFirstFloat", true)
                .put("filterWhenNoPermission", false)
                .put("ticker", ticker)
                .put("tickerPic", PIC_KEY)
                .put("aodTitle", ticker)
                .put("aodPic", PIC_KEY)
                .put("param_island", paramIsland)
                .put("baseInfo", baseInfo);

            // 可选「打开」按钮（不带 actionIcon 引用，避免 pics 缺 key 导致区域空白）
            try {
                JSONObject actionInfo = new JSONObject()
                    .put("action", ACTION_KEY)
                    .put("actionTitle", "查看")
                    .put("actionIntentType", 0);
                root.put("hintInfo", new JSONObject()
                    .put("type", 2)
                    .put("title", safeTitle)
                    .put("content", "查看消息")
                    .put("actionInfo", actionInfo));
                JSONArray actions = new JSONArray();
                actions.put(new JSONObject()
                    .put("action", ACTION_KEY)
                    .put("type", 0)
                    .put("actionIntentType", 0));
                root.put("actions", actions);
            } catch (Throwable ignored) {}

            JSONObject outer = new JSONObject().put("param_v2", root);
            String json = outer.toString();
            if (json.getBytes(StandardCharsets.UTF_8).length > 3000) {
                // 超限时去掉 hintInfo/actions 再试
                root.remove("hintInfo");
                root.remove("actions");
                json = new JSONObject().put("param_v2", root).toString();
            }

            notification.extras.putString("miui.focus.param", json);

            if (Build.VERSION.SDK_INT >= 23 && pi != null) {
                Icon icon = getAppIcon(ctx);
                Bundle pics = new Bundle();
                pics.putParcelable(PIC_KEY, icon);
                notification.extras.putBundle("miui.focus.pics", pics);

                Notification.Action act = new Notification.Action.Builder(icon, "查看", pi).build();
                Bundle acts = new Bundle();
                acts.putParcelable(ACTION_KEY, act);
                notification.extras.putBundle("miui.focus.actions", acts);
            }

            // MIUI/HyperOS 状态栏经典 ticker 文本
            notification.tickerText = ticker;
        } catch (Throwable ignored) {
            // 任意字段异常都不影响普通通知展示
        }
    }

    private static Icon getAppIcon(Context ctx) {
        if (cachedIcon != null) return Icon.createWithBitmap(cachedIcon);
        // 使用应用启动图标前景（自适应图标）更贴近真实应用形象；失败则画品牌色圆角图标
        try {
            int resId = ctx.getApplicationInfo().icon;
            if (resId != 0) {
                Icon ic = Icon.createWithResource(ctx.getPackageName(), resId);
                cachedIcon = null;
                // 同时缓存一张自绘位图供 Action 小按钮使用
            }
            Bitmap bmp = drawBadgeIcon();
            cachedIcon = bmp;
            return Icon.createWithBitmap(bmp);
        } catch (Throwable t) {
            return Icon.createWithResource(ctx.getPackageName(), R.drawable.ic_notification);
        }
    }

    private static Bitmap drawBadgeIcon() {
        int size = 120;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bmp);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.parseColor("#2E52FF"));
        canvas.drawRoundRect(new RectF(0, 0, size, size), 28, 28, paint);
        paint.setColor(Color.WHITE);
        paint.setTextSize(50);
        paint.setFakeBoldText(true);
        paint.setTextAlign(Paint.Align.CENTER);
        Paint.FontMetrics fm = paint.getFontMetrics();
        float y = size / 2f - (fm.ascent + fm.descent) / 2f;
        canvas.drawText("Chat", size / 2f, y, paint);
        return bmp;
    }

    private static String trim(String s, int max) {
        if (s == null) return "";
        s = s.replace('\n', ' ').replace('\r', ' ').trim();
        return s.length() > max ? s.substring(0, max) : s;
    }
}
