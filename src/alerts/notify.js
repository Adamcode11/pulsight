const http = require('http');
const https = require('https');
const nodemailer = require('nodemailer');
const { URL } = require('url');
const { stmts } = require('../db');

function postJson(targetUrl, payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(targetUrl);
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        timeout: 5000,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode || 200);
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.write(JSON.stringify(payload));
    req.end();
  });
}

async function sendWebhook(config, alert) {
  if (!config?.url) return;
  await postJson(config.url, alert);
}

async function sendSlack(config, alert) {
  if (!config?.webhook_url) return;
  const color = alert.severity === 'critical' ? '#ff5c6c' : alert.severity === 'warning' ? '#ffb347' : '#00e68a';
  const payload = {
    attachments: [
      {
        color,
        fields: [
          { title: 'Host', value: alert.host, short: true },
          { title: 'Metric', value: alert.metric, short: true },
          { title: 'Value', value: String(alert.value), short: true },
          { title: 'Threshold', value: String(alert.threshold), short: true },
        ],
        text: alert.message,
      },
    ],
  };
  await postJson(config.webhook_url, payload);
}

async function sendDiscord(config, alert) {
  if (!config?.webhook_url) return;
  const color = alert.severity === 'critical' ? 0xff5c6c : alert.severity === 'warning' ? 0xffb347 : 0x00e68a;
  const payload = {
    embeds: [
      {
        title: `${alert.severity.toUpperCase()} alert`,
        description: alert.message,
        color,
        fields: [
          { name: 'Host', value: alert.host, inline: true },
          { name: 'Metric', value: alert.metric, inline: true },
          { name: 'Value', value: String(alert.value), inline: true },
          { name: 'Threshold', value: String(alert.threshold), inline: true },
        ],
      },
    ],
  };
  await postJson(config.webhook_url, payload);
}

async function sendEmail(config, alert) {
  if (!config?.smtp_host || !config?.to_address) return;
  const transporter = nodemailer.createTransport({
    host: config.smtp_host,
    port: Number(config.smtp_port) || 587,
    secure: false,
    auth: config.smtp_user ? { user: config.smtp_user, pass: config.smtp_pass } : undefined,
  });
  await transporter.sendMail({
    from: config.from_address || config.smtp_user,
    to: config.to_address,
    subject: `[${alert.severity.toUpperCase()}] ${alert.metric} alert`,
    html: `<h3 style="color:${alert.severity === 'critical' ? '#ff5c6c' : alert.severity === 'warning' ? '#ffb347' : '#00e68a'}">${alert.message}</h3>
<p>Host: ${alert.host}</p>
<p>Metric: ${alert.metric}</p>
<p>Value: ${alert.value}</p>
<p>Threshold: ${alert.threshold}</p>`,
  });
}

async function sendTelegram(config, alert) {
  if (!config?.bot_token || !config?.chat_id) return;
  const text = `*${alert.severity.toUpperCase()}* ${alert.message}\nHost: ${alert.host}\nMetric: ${alert.metric}\nValue: ${alert.value} (threshold ${alert.threshold})`;
  await postJson(`https://api.telegram.org/bot${config.bot_token}/sendMessage`, {
    chat_id: config.chat_id,
    text,
    parse_mode: 'Markdown',
  });
}

async function dispatchNotification(alert) {
  const channels = stmts.getNotificationChannels.all();
  for (const channel of channels) {
    if (!channel.enabled) continue;
    try {
      const config = JSON.parse(channel.config || '{}');
      if (channel.type === 'webhook') await sendWebhook(config, alert);
      if (channel.type === 'slack') await sendSlack(config, alert);
      if (channel.type === 'discord') await sendDiscord(config, alert);
      if (channel.type === 'email') await sendEmail(config, alert);
      if (channel.type === 'telegram') await sendTelegram(config, alert);
    } catch (err) {
      console.error('Notification failed', err.message);
    }
  }
}

module.exports = { dispatchNotification };
