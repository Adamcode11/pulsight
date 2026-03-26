const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { collectAll } = require('./collectors');
const { db, stmts, runRetentionCleanup, close } = require('./db');
const { createUser, authenticateUser, requireAuth, checkRateLimit } = require('./auth');
const { evaluateAlertRules } = require('./alerts/engine');
const { dispatchNotification } = require('./alerts/notify');
const { checkHeartbeats } = require('./health');
const { startHTTPMonitor } = require('./http-monitor');
const { renderStatusPage } = require('./status-page');

const HOST = '0.0.0.0';
const latestSystemByHost = new Map();
const latestHealthByHost = new Map();
const PORT = Number(process.env.PULSIGHT_PORT) || 9090;
const STATUS_PORT = Number(process.env.PULSIGHT_STATUS_PORT) || 9091;
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SAMPLE_INTERVAL = Number(process.env.PULSIGHT_INTERVAL) || 30000;

function parseJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain' });
  res.end(text);
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  const filePath = path.join(PUBLIC_DIR, pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) return sendText(res, 403, 'Forbidden');
  fs.readFile(filePath, (err, data) => {
    if (err) return sendText(res, 404, 'Not found');
    res.writeHead(200);
    res.end(data);
  });
}

function requireAuthGuard(req, res) {
  const user = requireAuth(req);
  if (!user) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return null;
  }
  return user;
}

function seedDefaultAlertRules() {
  const rules = stmts.getAlertRules.all();
  if (rules.length) return;
  const defaults = [
    { name: 'CPU Critical', metric: 'cpu', operator: 'gt', threshold: 90, duration_seconds: 300, severity: 'critical', channels: '[]' },
    { name: 'Memory Warning', metric: 'mem', operator: 'gt', threshold: 80, duration_seconds: 180, severity: 'warning', channels: '[]' },
    { name: 'Disk Critical', metric: 'disk', operator: 'gt', threshold: 85, duration_seconds: 0, severity: 'critical', channels: '[]' },
    { name: 'Host Offline', metric: 'heartbeat', operator: 'eq', threshold: 0, duration_seconds: 0, severity: 'critical', channels: '[]' },
  ];
  defaults.forEach((rule) => {
    stmts.insertAlertRule.run({
      name: rule.name,
      metric: rule.metric,
      operator: rule.operator,
      threshold: rule.threshold,
      duration_seconds: rule.duration_seconds,
      cooldown_seconds: 600,
      severity: rule.severity,
      enabled: 1,
      channels: rule.channels,
    });
  });
}

function toNumber(value, fallback = 0) {
  if (Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getMemPercent(payload) {
  return toNumber(
    payload?.memory?.percent ?? payload?.memoryUsagePercent ?? payload?.mem,
    0
  );
}

function getDiskPercent(payload) {
  return toNumber(
    payload?.disk_overall?.usePercent ??
      payload?.diskUsagePercent ??
      payload?.disk ??
      payload?.disk_partitions?.[0]?.usePercent,
    0
  );
}

function computeHealth(cpu, mem, disk) {
  const issues = [];
  let status = 'GOOD';
  if (cpu >= 90) { status = 'CRITICAL'; issues.push('CPU usage critical'); }
  else if (cpu >= 75) { status = status === 'CRITICAL' ? status : 'WATCH'; issues.push('CPU usage elevated'); }
  if (mem >= 90) { status = 'CRITICAL'; issues.push('Memory usage critical'); }
  else if (mem >= 80) { status = status === 'CRITICAL' ? status : 'WATCH'; issues.push('Memory usage elevated'); }
  if (disk >= 90) { status = 'CRITICAL'; issues.push('Disk usage critical'); }
  else if (disk >= 85) { status = status === 'CRITICAL' ? status : 'WATCH'; issues.push('Disk usage elevated'); }
  return {
    status,
    summary: issues.length ? issues.join(' · ') : 'All systems healthy',
    details: issues,
  };
}

async function handleAgentReport(req, res) {
  const user = requireAuth(req);
  if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
  const payload = await parseJson(req);
  const hostId = payload.host_id || payload.system?.hostname || `host-${Date.now()}`;
  const ts = payload.ts || Date.now();
  const cpu = toNumber(payload.cpu?.overall, 0);
  const mem = getMemPercent(payload);
  const disk = getDiskPercent(payload);
  const net_rx = Math.round(payload.network?.rxRate || 0);
  const net_tx = Math.round(payload.network?.txRate || 0);
  const load_1 = Array.isArray(payload.system?.loadAvg) ? payload.system.loadAvg[0] : null;

  const systemInfo = {
    hostname: payload.system?.hostname || hostId,
    platform: payload.system?.platform || '',
    uptime: payload.system?.uptime || 0,
    cpuCount: payload.system?.cpuCount || 0,
    loadAvg: payload.system?.loadAvg || [],
  };
  latestSystemByHost.set(hostId, systemInfo);
  latestHealthByHost.set(hostId, computeHealth(cpu, mem, disk));

  stmts.upsertHost.run({
    id: hostId,
    hostname: systemInfo.hostname,
    ip: payload.system?.ip || '',
    os: systemInfo.platform,
    status: 'online',
    last_seen: Math.floor(Date.now() / 1000),
  });

  stmts.insertMetric.run({ host_id: hostId, ts, cpu, mem, disk, net_rx, net_tx, load_1 });

  payload.disk_partitions?.forEach((part) => {
    stmts.insertPartition.run({
      host_id: hostId,
      ts,
      mount: part.mountPoint || part.mount || '',
      size_bytes: part.sizeBytes || 0,
      used_bytes: part.usedBytes || 0,
      use_percent: part.usePercent || 0,
    });
  });

  payload.processes?.forEach((proc) => {
    stmts.insertProcess.run({
      host_id: hostId,
      ts,
      pid: proc.pid,
      name: proc.name,
      cpu: proc.cpu,
      mem: proc.mem,
    });
  });

  payload.containers?.forEach((container) => {
    stmts.insertContainer.run({
      host_id: hostId,
      ts,
      container_id: container.id,
      name: container.name,
      image: container.image,
      status: container.status,
      cpu: container.cpu,
      mem_usage: container.mem_usage,
      mem_limit: container.mem_limit,
      net_rx: container.net_rx,
      net_tx: container.net_tx,
    });
  });

  evaluateAlertRules(hostId, { cpu, mem, disk, net_rx, net_tx, load_1 });
  sendJson(res, 200, { ok: true });
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === '/status') {
    const html = renderStatusPage();
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    const ok = checkRateLimit(req.socket.remoteAddress);
    if (!ok) return sendJson(res, 429, { error: 'Too many attempts' });
    const body = await parseJson(req);
    const result = authenticateUser(body.username, body.password);
    if (!result) return sendJson(res, 401, { error: 'Invalid credentials' });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && url.pathname === '/api/auth/setup') {
    const users = stmts.getAllUsers.all();
    if (users.length) return sendJson(res, 400, { error: 'Setup already completed' });
    const body = await parseJson(req);
    const user = createUser(body.username, body.password, 'admin');
    return sendJson(res, 200, { user: { username: user.username, role: user.role } });
  }

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, db: true, time: new Date().toISOString() });
  }

  if (req.method === 'POST' && url.pathname === '/api/agent/report') {
    return handleAgentReport(req, res);
  }

  // Protected routes (allow static UI without auth)
  if (!url.pathname.startsWith('/api/')) {
    return serveStatic(req, res);
  }

  const user = requireAuthGuard(req, res);
  if (!user) return;

  if (req.method === 'GET' && url.pathname === '/api/hosts') {
    return sendJson(res, 200, stmts.getAllHosts.all());
  }

  if (req.method === 'GET' && url.pathname.match(/^\/api\/hosts\/[^/]+$/)) {
    const hostId = url.pathname.split('/').pop();
    const host = stmts.getAllHosts.all().find((h) => h.id === hostId);
    const latest = stmts.getLatestMetric.get(hostId);
    const system = latestSystemByHost.get(hostId) || { hostname: host?.hostname, platform: host?.os, uptime: 0 };
    const fallbackHealth = computeHealth(latest?.cpu ?? 0, latest?.mem ?? 0, latest?.disk ?? 0);
    const health = latestHealthByHost.get(hostId) || fallbackHealth;
    return sendJson(res, 200, { host, latest, system, health });
  }

  if (req.method === 'DELETE' && url.pathname.match(/^\/api\/hosts\/[^/]+$/)) {
    const hostId = url.pathname.split('/').pop();
    db.prepare('DELETE FROM hosts WHERE id = ?').run(hostId);
    db.prepare('DELETE FROM metrics WHERE host_id = ?').run(hostId);
    db.prepare('DELETE FROM disk_partitions WHERE host_id = ?').run(hostId);
    db.prepare('DELETE FROM processes WHERE host_id = ?').run(hostId);
    db.prepare('DELETE FROM containers WHERE host_id = ?').run(hostId);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname.match(/^\/api\/hosts\/[^/]+\/metrics$/)) {
    const hostId = url.pathname.split('/')[3];
    const from = Number(url.searchParams.get('from')) || Date.now() - 3600000;
    const to = Number(url.searchParams.get('to')) || Date.now();
    const rows = stmts.getMetricsRange.all(hostId, from, to);
    return sendJson(res, 200, rows);
  }

  if (req.method === 'GET' && url.pathname.match(/^\/api\/hosts\/[^/]+\/processes$/)) {
    const hostId = url.pathname.split('/')[3];
    return sendJson(res, 200, stmts.getProcesses.all(hostId));
  }

  if (req.method === 'GET' && url.pathname.match(/^\/api\/hosts\/[^/]+\/containers$/)) {
    const hostId = url.pathname.split('/')[3];
    return sendJson(res, 200, stmts.getContainers.all(hostId));
  }

  if (req.method === 'GET' && url.pathname.match(/^\/api\/hosts\/[^/]+\/disks$/)) {
    const hostId = url.pathname.split('/')[3];
    return sendJson(res, 200, stmts.getPartitions.all(hostId));
  }

  if (req.method === 'GET' && url.pathname === '/api/alerts') {
    const limit = Number(url.searchParams.get('limit')) || 50;
    const acknowledged = url.searchParams.get('acknowledged');
    const ackVal = acknowledged === null ? null : acknowledged === 'true' ? 1 : 0;
    return sendJson(res, 200, stmts.getAlerts.all(ackVal, ackVal, limit));
  }

  if (req.method === 'PUT' && url.pathname.match(/^\/api\/alerts\/\d+\/acknowledge$/)) {
    const id = Number(url.pathname.split('/')[3]);
    stmts.acknowledgeAlert.run(id);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/alert-rules') {
    return sendJson(res, 200, stmts.getAlertRules.all());
  }

  if (req.method === 'POST' && url.pathname === '/api/alert-rules') {
    const body = await parseJson(req);
    stmts.insertAlertRule.run({ ...body, enabled: body.enabled ? 1 : 0, channels: JSON.stringify(body.channels || []) });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'PUT' && url.pathname.match(/^\/api\/alert-rules\/\d+$/)) {
    const id = Number(url.pathname.split('/')[3]);
    const body = await parseJson(req);
    stmts.updateAlertRule.run({ ...body, id, enabled: body.enabled ? 1 : 0, channels: JSON.stringify(body.channels || []) });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'DELETE' && url.pathname.match(/^\/api\/alert-rules\/\d+$/)) {
    const id = Number(url.pathname.split('/')[3]);
    stmts.deleteAlertRule.run(id);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'PUT' && url.pathname.match(/^\/api\/alert-rules\/\d+\/toggle$/)) {
    const id = Number(url.pathname.split('/')[3]);
    stmts.toggleAlertRule.run(id);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/notification-channels') {
    return sendJson(res, 200, stmts.getNotificationChannels.all());
  }

  if (req.method === 'POST' && url.pathname === '/api/notification-channels') {
    const body = await parseJson(req);
    const enabled = body.enabled === undefined ? 1 : body.enabled ? 1 : 0;
    stmts.insertNotificationChannel.run({ ...body, enabled, config: JSON.stringify(body.config || {}) });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'PUT' && url.pathname.match(/^\/api\/notification-channels\/\d+$/)) {
    const id = Number(url.pathname.split('/')[3]);
    const body = await parseJson(req);
    stmts.updateNotificationChannel.run({ ...body, id, enabled: body.enabled ? 1 : 0, config: JSON.stringify(body.config || {}) });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'DELETE' && url.pathname.match(/^\/api\/notification-channels\/\d+$/)) {
    const id = Number(url.pathname.split('/')[3]);
    stmts.deleteNotificationChannel.run(id);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname.match(/^\/api\/notification-channels\/\d+\/test$/)) {
    const id = Number(url.pathname.split('/')[3]);
    const channels = stmts.getNotificationChannels.all().filter((c) => c.id === id);
    channels.forEach((channel) => {
      dispatchNotification({
        host: 'test',
        severity: 'warning',
        metric: 'test',
        message: 'Pulsight test alert',
        value: 1,
        threshold: 1,
        timestamp: Date.now(),
      });
    });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname === '/api/http-monitors') {
    const monitors = stmts.getHttpMonitors.all();
    return sendJson(res, 200, monitors);
  }

  if (req.method === 'POST' && url.pathname === '/api/http-monitors') {
    const body = await parseJson(req);
    const enabled = body.enabled === undefined ? 1 : body.enabled ? 1 : 0;
    stmts.insertHttpMonitor.run({ ...body, enabled });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'PUT' && url.pathname.match(/^\/api\/http-monitors\/\d+$/)) {
    const id = Number(url.pathname.split('/')[3]);
    const body = await parseJson(req);
    stmts.updateHttpMonitor.run({ ...body, id, enabled: body.enabled ? 1 : 0 });
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'DELETE' && url.pathname.match(/^\/api\/http-monitors\/\d+$/)) {
    const id = Number(url.pathname.split('/')[3]);
    stmts.deleteHttpMonitor.run(id);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url.pathname.match(/^\/api\/http-monitors\/\d+\/results$/)) {
    const id = Number(url.pathname.split('/')[3]);
    const hours = Number(url.searchParams.get('hours')) || 24;
    const since = Date.now() - hours * 3600000;
    return sendJson(res, 200, stmts.getHttpResults.all(id, since));
  }

  if (req.method === 'GET' && url.pathname === '/api/status-page/config') {
    return sendJson(res, 200, stmts.getStatusConfig.get() || {});
  }

  if (req.method === 'PUT' && url.pathname === '/api/status-page/config') {
    const body = await parseJson(req);
    stmts.upsertStatusConfig.run({ title: body.title || 'Pulsight — Service Status', description: body.description || '' });
    return sendJson(res, 200, { ok: true });
  }

  return serveStatic(req, res);
}

function startServer() {
  const useHttps = process.env.PULSIGHT_CERT && process.env.PULSIGHT_KEY;
  let server;
  if (useHttps) {
    server = https.createServer({
      cert: fs.readFileSync(process.env.PULSIGHT_CERT),
      key: fs.readFileSync(process.env.PULSIGHT_KEY),
    }, handleRequest);
  } else {
    console.warn('Pulsight running without TLS. Set PULSIGHT_CERT/PULSIGHT_KEY for HTTPS.');
    server = http.createServer(handleRequest);
  }

  server.listen(PORT, HOST, () => {
    console.log(`Pulsight hub listening on ${HOST}:${PORT}`);
  });

  const statusServer = http.createServer((req, res) => {
    if (req.url === '/status') {
      const html = renderStatusPage();
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(html);
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  statusServer.listen(STATUS_PORT, HOST, () => {
    console.log(`Pulsight status page on ${HOST}:${STATUS_PORT}/status`);
  });

  return { server, statusServer };
}

async function startLocalCollector() {
  const hostId = process.env.PULSIGHT_LOCAL_HOST || 'local';
  setInterval(async () => {
    const payload = await collectAll();
    const ts = payload.ts || Date.now();
    const systemInfo = {
      hostname: payload.system?.hostname || hostId,
      platform: payload.system?.platform || '',
      uptime: payload.system?.uptime || 0,
      cpuCount: payload.system?.cpuCount || 0,
      loadAvg: payload.system?.loadAvg || [],
    };
    latestSystemByHost.set(hostId, systemInfo);

    const memPercent = getMemPercent(payload);
    const diskPercent = getDiskPercent(payload);
    latestHealthByHost.set(hostId, computeHealth(
      toNumber(payload.cpu?.overall, 0),
      memPercent,
      diskPercent
    ));

    stmts.upsertHost.run({
      id: hostId,
      hostname: systemInfo.hostname,
      ip: '',
      os: systemInfo.platform,
      status: 'online',
      last_seen: Math.floor(Date.now() / 1000),
    });
    stmts.insertMetric.run({
      host_id: hostId,
      ts,
      cpu: toNumber(payload.cpu?.overall, 0),
      mem: memPercent,
      disk: diskPercent,
      net_rx: Math.round(payload.network?.rxRate || 0),
      net_tx: Math.round(payload.network?.txRate || 0),
      load_1: Array.isArray(payload.system?.loadAvg) ? payload.system.loadAvg[0] : null,
    });
    payload.disk_partitions?.forEach((part) => {
      stmts.insertPartition.run({
        host_id: hostId,
        ts,
        mount: part.mountPoint || part.mount || '',
        size_bytes: part.sizeBytes || 0,
        used_bytes: part.usedBytes || 0,
        use_percent: part.usePercent || 0,
      });
    });
    payload.processes?.forEach((proc) => {
      stmts.insertProcess.run({ host_id: hostId, ts, pid: proc.pid, name: proc.name, cpu: proc.cpu, mem: proc.mem });
    });
    payload.containers?.forEach((container) => {
      stmts.insertContainer.run({
        host_id: hostId,
        ts,
        container_id: container.id,
        name: container.name,
        image: container.image,
        status: container.status,
        cpu: container.cpu,
        mem_usage: container.mem_usage,
        mem_limit: container.mem_limit,
        net_rx: container.net_rx,
        net_tx: container.net_tx,
      });
    });
    evaluateAlertRules(hostId, {
      cpu: toNumber(payload.cpu?.overall, 0),
      mem: memPercent,
      disk: diskPercent,
      net_rx: Math.round(payload.network?.rxRate || 0),
      net_tx: Math.round(payload.network?.txRate || 0),
      load_1: Array.isArray(payload.system?.loadAvg) ? payload.system.loadAvg[0] : null,
    });
  }, SAMPLE_INTERVAL);
}

runRetentionCleanup();
setInterval(runRetentionCleanup, 3600000);
seedDefaultAlertRules();
setInterval(checkHeartbeats, 30000);
startHTTPMonitor();
startLocalCollector();
const { server } = startServer();

process.on('SIGTERM', () => {
  server.close();
  close();
  process.exit(0);
});
process.on('uncaughtException', (err) => {
  console.error(err);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  console.error(err);
});
