package io.github.stone2010.chat.keepalive;

import android.animation.ValueAnimator;
import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import io.github.stone2010.chat.MainActivity;

/**
 * 小米 / 澎湃 OS 顶部悬浮窗兜底弹窗。
 *
 * 背景：非白名单第三方应用在 MIUI / HyperOS 上「浮動通知」开关默认关闭，
 * 且官方不支持代码强开（只能跳设置页由用户手动开启）。
 * 当用户授予一次「悬浮窗（在其他应用上层显示）」权限后，本类可在屏幕顶部直接绘制
 * 一张 QQ 风格的悬浮消息卡片：不抢焦点、点外部照常操作其他 App、点击直达会话、6 秒自动收起。
 */
public final class FloatingBannerHelper {
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static View currentView;
    private static WindowManager currentWm;
    private static Runnable pendingDismiss;
    private static final long AUTO_DISMISS_MS = 6000L;

    private FloatingBannerHelper() {}

    public static boolean canDraw(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
            return Settings.canDrawOverlays(ctx.getApplicationContext());
        } catch (Throwable t) {
            return false;
        }
    }

    public static boolean isPopupEnabled(Context ctx) {
        SharedPreferences p = ctx.getApplicationContext().getSharedPreferences(BootReceiver.PREFS_NAME, Context.MODE_PRIVATE);
        return p.getBoolean("overlay_popup_enabled", true);
    }

    public static void setPopupEnabled(Context ctx, boolean enabled) {
        ctx.getApplicationContext().getSharedPreferences(BootReceiver.PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putBoolean("overlay_popup_enabled", enabled).apply();
        if (!enabled) dismiss(ctx);
    }

    public static void onNewMessage(Context ctx, String convId, String title, String body, boolean silent) {
        if (silent || !isPopupEnabled(ctx) || !canDraw(ctx)) return;
        final Context app = ctx.getApplicationContext();
        final String safeConv = convId == null ? "" : convId;
        final String safeTitle = (title == null || title.trim().isEmpty()) ? "Chat 新消息" : title;
        final String safeBody = (body == null) ? "" : body;
        MAIN.post(new Runnable() {
            @Override
            public void run() {
                try {
                    SharedPreferences sp = app.getSharedPreferences(BootReceiver.PREFS_NAME, Context.MODE_PRIVATE);
                    String viewing = sp.getString("active_viewing_conv_id", "");
                    if (ChatKeepAliveService.isAppInForeground && !safeConv.isEmpty() && safeConv.equals(viewing)) {
                        return;
                    }
                    renderBanner(app, safeConv, safeTitle, safeBody);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    public static void dismiss(Context ctx) {
        final Context app = ctx == null ? null : ctx.getApplicationContext();
        MAIN.post(new Runnable() {
            @Override
            public void run() {
                removeCurrent(false);
            }
        });
    }

    @SuppressLint("ClickableViewAccessibility")
    private static void renderBanner(Context app, String convId, String title, String body) {
        removeCurrent(false);
        WindowManager wm = (WindowManager) app.getSystemService(Context.WINDOW_SERVICE);
        if (wm == null) return;

        float d = app.getResources().getDisplayMetrics().density;
        FrameLayout root = new FrameLayout(app);
        int px8 = (int) (8 * d);
        root.setPadding((int) (12 * d), px8, (int) (12 * d), (int) (10 * d));

        LinearLayout card = new LinearLayout(app);
        card.setOrientation(LinearLayout.HORIZONTAL);
        card.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.WHITE);
        bg.setCornerRadius(22 * d);
        bg.setStroke((int) (1 * d), Color.parseColor("#DCE4F5"));
        card.setBackground(bg);
        card.setElevation(10 * d);
        card.setPadding((int) (14 * d), (int) (12 * d), (int) (10 * d), (int) (12 * d));

        ImageView icon = new ImageView(app);
        try {
            Drawable appIcon = app.getPackageManager().getApplicationIcon(app.getPackageName());
            icon.setImageDrawable(appIcon);
        } catch (Throwable t) {
            GradientDrawable ibg = new GradientDrawable();
            ibg.setColor(Color.parseColor("#2E52FF"));
            ibg.setCornerRadius(12 * d);
            icon.setBackground(ibg);
        }
        LinearLayout.LayoutParams iconLp = new LinearLayout.LayoutParams((int) (42 * d), (int) (42 * d));
        card.addView(icon, iconLp);

        LinearLayout texts = new LinearLayout(app);
        texts.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams textLp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        textLp.setMargins((int) (12 * d), 0, (int) (8 * d), 0);

        TextView tvTitle = new TextView(app);
        tvTitle.setText(title);
        tvTitle.setTextSize(15.5f);
        tvTitle.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        tvTitle.setTextColor(Color.parseColor("#0F172A"));
        tvTitle.setMaxLines(1);
        tvTitle.setEllipsize(TextUtils.TruncateAt.END);
        texts.addView(tvTitle);

        TextView tvBody = new TextView(app);
        tvBody.setText(body);
        tvBody.setTextSize(13.5f);
        tvBody.setTextColor(Color.parseColor("#334155"));
        tvBody.setMaxLines(2);
        tvBody.setEllipsize(TextUtils.TruncateAt.END);
        tvBody.setPadding(0, (int) (3 * d), 0, 0);
        texts.addView(tvBody);

        card.addView(texts, textLp);

        final String convFinal = convId;
        final Context appFinal = app;
        card.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openConversation(appFinal, convFinal);
                removeCurrent(false);
            }
        });

        TextView close = new TextView(app);
        close.setText("×");
        close.setTextSize(20f);
        close.setGravity(Gravity.CENTER);
        close.setTextColor(Color.parseColor("#64748B"));
        int closeSize = (int) (30 * d);
        card.addView(close, new LinearLayout.LayoutParams(closeSize, closeSize));
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                removeCurrent(true);
            }
        });

        root.addView(card, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT));

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams();
        lp.width = WindowManager.LayoutParams.MATCH_PARENT;
        lp.height = WindowManager.LayoutParams.WRAP_CONTENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            lp.type = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
        } else {
            lp.type = WindowManager.LayoutParams.TYPE_PHONE;
        }
        lp.flags = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
            | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED;
        lp.format = PixelFormat.TRANSLUCENT;
        lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
        int statusBarRes = app.getResources().getIdentifier("status_bar_height", "dimen", "android");
        int statusBarH = statusBarRes > 0 ? app.getResources().getDimensionPixelSize(statusBarRes) : (int) (24 * d);
        lp.y = statusBarH + (int) (6 * d);

        root.setAlpha(0f);
        root.setTranslationY(-(30 * d));
        wm.addView(root, lp);
        currentView = root;
        currentWm = wm;

        root.animate().alpha(1f).translationY(0f).setDuration(240).setInterpolator(new DecelerateInterpolator()).start();

        pendingDismiss = new Runnable() {
            @Override
            public void run() {
                removeCurrent(true);
            }
        };
        MAIN.postDelayed(pendingDismiss, AUTO_DISMISS_MS);
    }

    private static void removeCurrent(boolean animate) {
        final View v = currentView;
        final WindowManager wm = currentWm;
        currentView = null;
        currentWm = null;
        if (pendingDismiss != null) {
            MAIN.removeCallbacks(pendingDismiss);
            pendingDismiss = null;
        }
        if (v == null) return;
        if (!animate) {
            try {
                if (wm != null) wm.removeView(v);
            } catch (Throwable ignored) {
            }
            return;
        }
        try {
            v.animate().cancel();
            v.animate().alpha(0f).translationY(-30 * v.getResources().getDisplayMetrics().density).setDuration(200).withEndAction(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (wm != null) wm.removeView(v);
                    } catch (Throwable ignored) {
                    }
                }
            }).start();
        } catch (Throwable t) {
            try {
                if (wm != null) wm.removeView(v);
            } catch (Throwable ignored) {
            }
        }
    }

    private static void openConversation(Context app, String convId) {
        try {
            Intent intent = new Intent(app, MainActivity.class);
            intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            if (convId != null && !convId.isEmpty()) {
                intent.putExtra("conv_id", convId);
            }
            int req = (int) (System.currentTimeMillis() & 0x7fffffff);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
            PendingIntent pi = PendingIntent.getActivity(app, req, intent, flags);
            pi.send();
        } catch (Throwable t) {
            try {
                Intent fallback = new Intent(Intent.ACTION_MAIN);
                fallback.addCategory(Intent.CATEGORY_LAUNCHER);
                fallback.setPackage(app.getPackageName());
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                app.startActivity(fallback);
            } catch (Throwable ignored) {
            }
        }
    }
}
