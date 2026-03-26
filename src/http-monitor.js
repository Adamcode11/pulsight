const http = require('http');
const https = require('https');
const { URL } = require('url');
const { stmts } = require('./db');
const { dispatchNotification } = require('./alerts/notify');

const lastCheckById = new Map();
const lastStatusById = new Map();

function checkEndpoint(monitor) {
  return new Promise((resolve) => {
    const start = Date.now();
    const parsed = new URL(monitor.url);
    const client = parsed.protocol === 'https:' ? https : http;

    const req = client.request(parsed, { method: monitor.method || 'GET', timeout: monitor.timeout_ms }, (res) => {
      const elapsed = Date.now() - start;
      let sslExpiry = null;

      if (res.socket?.getPeerCertificate) {
        const cert = res.socket.getPeerCertificate();
        if (cert?.valid_to) {
          sslExpiry = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86400000);
        }
      }

      res.resume();
      resolve({
        status_code: res.statusCode,
        response_time_ms: elapsed,
        is_up: res.statusCode === monitor.expected_status ? 1 : 0,
        error: null,
        ssl_expiry_days: sslExpiry,
      });
    });

    req.on('error', (err) => {
      resolve({ status_code: 0, response_time_ms: Date.now() - start, is_up: 0, error: err.message, ssl_expiry_days: null });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ status_code: 0, response_time_ms: monitor.timeout_ms, is_up: 0, error: 'Timeout', ssl_expiry_days: null });
    });

    req.end();
  });
}

async function runCheck(monitor) {
  const result = await checkEndpoint(monitor);
  const now = Date.now();
  stmts.insertHttpResult.run({
    monitor_id: monitor.id,
    ts: now,
    status_code: result.status_code,
    response_time_ms: result.response_time_ms,
    is_up: result.is_up,
    error: result.error || null,
  });

  const prev = lastStatusById.get(monitor.id);
  if (prev !== undefined && prev !== result.is_up) {
    const message = result.is_up ? 'HTTP monitor recovered' : 'HTTP monitor down';
    stmts.insertAlert.run({
      host_id: monitor.name,
      ts: now,
      severity: result.is_up ? 'warning' : 'critical',
      metric: 'http',
      message,
      value: result.is_up,
      threshold: monitor.expected_status,
      acknowledged: 0,
    });
    dispatchNotification({
      host: monitor.name,
      severity: result.is_up ? 'warning' : 'critical',
      metric: 'http',
      message,
      value: result.is_up,
      threshold: monitor.expected_status,
      timestamp: now,
    });
  }
  lastStatusById.set(monitor.id, result.is_up);
}

function startHTTPMonitor() {
  setInterval(() => {
    const monitors = stmts.getHttpMonitors.all();
    monitors.forEach((monitor) => {
      if (!monitor.enabled) return;
      const last = lastCheckById.get(monitor.id) || 0;
      const intervalMs = (monitor.interval_seconds || 60) * 1000;
      if (Date.now() - last < intervalMs) return;
      lastCheckById.set(monitor.id, Date.now());
      runCheck(monitor).catch(() => {});
    });
  }, 30000);
}

module.exports = { startHTTPMonitor };
