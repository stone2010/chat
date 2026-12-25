#!/usr/bin/env node
/**
 * Configure Supabase Auth for Chat v1.4.0:
 * - 6-digit email OTP codes, Chinese confirmation & recovery templates (code + link), redirect allowlist.
 * - With QQ SMTP credentials: enables custom SMTP (smtp.qq.com:465) and turns mailer_autoconfirm off.
 *
 * Usage (credentials NEVER hardcoded in repo):
 *   SUPABASE_ACCESS_TOKEN=sbp_xxx QQ_SMTP_EMAIL=123456@qq.com QQ_SMTP_CODE=abcdefghijklmnop node scripts/auth-email-config.cjs
 * Or base-only (safe, keeps autoconfirm on until SMTP is ready):
 *   SUPABASE_ACCESS_TOKEN=sbp_xxx node scripts/auth-email-config.cjs
 */
const REF = process.env.SUPABASE_PROJECT_REF || 'bbfxexlojtsnbzlidnvg';
const readline = require('readline');

function ask(prompt, hidden = false) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden && rl._writeToOutput) {
      const orig = rl._writeToOutput.bind(rl);
      rl._writeToOutput = (str) => orig(str === prompt ? prompt : '*');
    }
    rl.question(prompt, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });
}

async function collectInputs() {
  let pat = process.env.SUPABASE_ACCESS_TOKEN || '';
  let qqEmail = process.env.QQ_SMTP_EMAIL || '';
  let qqCode = process.env.QQ_SMTP_CODE || '';
  if (!pat && process.stdin.isTTY) {
    pat = await ask('Supabase Personal Access Token (sbp_...): ', true);
  }
  if (!qqEmail && process.stdin.isTTY) {
    qqEmail = await ask('QQ邮箱地址（直接回车则只更新基础配置、暂不开启SMTP）: ');
  }
  if (qqEmail && !qqCode && process.stdin.isTTY) {
    qqCode = await ask('QQ邮箱 SMTP 授权码（16位）: ', true);
  }
  return { pat, qqEmail, qqCode: qqCode.replace(/\s+/g, '') };
}

function templateHtml(title, intro, btnText) {
  return [
    '<div style="max-width:520px;margin:0 auto;padding:28px 24px;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,PingFang SC,Microsoft YaHei,sans-serif;background:#ffffff;color:#1f1f1f;border-radius:12px;border:1px solid #e6e8eb">',
    `<h2 style="margin:0 0 14px;font-size:20px;font-weight:600;color:#0b57d0">${title}</h2>`,
    `<p style="font-size:15px;line-height:1.7;margin:0 0 16px">${intro}</p>`,
    '<div style="font-size:32px;letter-spacing:8px;font-weight:700;font-family:Consolas,Menlo,monospace;background:#f0f4f9;padding:14px 20px;border-radius:10px;text-align:center;color:#0b57d0;margin:0 0 18px">{{ .Token }}</div>',
    `<p style="font-size:13px;line-height:1.7;color:#5f6368;margin:0 0 18px">也可以直接点击下面的按钮完成操作（有效期 60 分钟）：</p>`,
    `<p style="margin:0 0 22px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#0b57d0;color:#ffffff;text-decoration:none;padding:11px 24px;border-radius:999px;font-size:14px;font-weight:500">${btnText}</a></p>`,
    '<p style="font-size:12px;color:#8a8f99;line-height:1.6;margin:0">如果这不是你本人的操作，请忽略本邮件，你的账号不会受到影响。<br/>Chat · 实时聊天客户端</p>',
    '</div>',
  ].join('');
}

async function main() {
  const { pat: PAT, qqEmail, qqCode } = await collectInputs();
  if (!PAT) {
    console.error('缺少 SUPABASE_ACCESS_TOKEN（可用环境变量传入或在终端中运行交互输入）');
    process.exit(1);
  }
  const url = `https://api.supabase.com/v1/projects/${REF}/config/auth`;
  const getRes = await fetch(url, { headers: { Authorization: `Bearer ${PAT}` } });
  if (!getRes.ok) throw new Error(`GET auth config failed: ${getRes.status} ${await getRes.text()}`);
  const cur = await getRes.json();

  const allow = new Set((cur.uri_allow_list || '').split(',').map((s) => s.trim()).filter(Boolean));
  allow.add('http://127.0.0.1:4173');
  allow.add('http://localhost:4173');
  allow.add('http://localhost:5173');
  allow.add('https://stone2010.github.io/chat/**');

  const payload = {
    mailer_otp_length: 6,
    mailer_otp_exp: 3600,
    uri_allow_list: Array.from(allow).join(','),
  };
  const templatePayload = {
    mailer_subjects_confirmation: '【Chat】你的邮箱验证码（6 位数字）',
    mailer_templates_confirmation_content: templateHtml('欢迎加入 Chat', '请使用以下验证码完成邮箱验证，验证后即可与好友实时聊天：', '确认邮箱'),
    mailer_subjects_recovery: '【Chat】密码重置验证码',
    mailer_templates_recovery_content: templateHtml('重置你的 Chat 登录密码', '你在请求重置 Chat 密码。请使用以下验证码（或点击下方按钮）设置新密码：', '重置密码'),
    mailer_subjects_email_change: '【Chat】确认更换绑定邮箱',
    mailer_templates_email_change_content: templateHtml('确认更换邮箱地址', '请使用以下验证码确认新的邮箱地址：', '确认新邮箱'),
  };

  if (qqEmail && qqCode) {
    if (!/^\d{6,12}@qq\.com$/.test(qqEmail) && !/@qq\.com$/i.test(qqEmail)) {
      throw new Error('QQ_SMTP_EMAIL should be your QQ Mail address, e.g. 123456@qq.com');
    }
    Object.assign(payload, {
      smtp_host: 'smtp.qq.com',
      smtp_port: '465',
      smtp_user: qqEmail,
      smtp_pass: qqCode,
      smtp_admin_email: qqEmail,
      smtp_sender_name: 'Chat 安全验证',
      mailer_autoconfirm: false,
      rate_limit_email_sent: 30,
      ...templatePayload,
    });
  }

  const res = await fetch(url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${PAT}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`PATCH auth config failed: ${res.status} ${await res.text()}`);
  const next = await res.json();
  console.log('Auth config updated:', {
    mailer_autoconfirm: next.mailer_autoconfirm,
    mailer_otp_length: next.mailer_otp_length,
    smtp_host: next.smtp_host,
    smtp_user: next.smtp_user,
    rate_limit_email_sent: next.rate_limit_email_sent,
    uri_allow_list: next.uri_allow_list,
  });
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
