const REFRESH_MS = 5000;
const MAX_POINTS = 60;

let token = sessionStorage.getItem('pulsight_token') || '';
let cpuChart = null;
let memoryChart = null;
let hostCpuChart = null;
let hostMemChart = null;
let httpChart = null;
let pollIntervalId = null;

const cpuSeries = [];
const memSeries = [];

function $(id) { return document.getElementById(id); }

function formatPercent(value) {
 const num = Number(value);
 if (!Number.isFinite(num)) return '--';
 return `${num.toFixed(1)}%`;
}

function formatBytes(bytes) {
 if (!Number.isFinite(bytes) || bytes === 0) return '--';
 const units = ['B', 'KB', 'MB', 'GB', 'TB'];
 let value = bytes;
 let index = 0;
 while (value >= 1024 && index < units.length - 1) {
 value /= 1024;
 index += 1;
 }
 return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[index]}`;
}

function formatUptime(seconds) {
 if (!Number.isFinite(seconds)) return '--';
 const days = Math.floor(seconds / 86400);
 const hours = Math.floor((seconds % 86400) / 3600);
 const minutes = Math.floor((seconds % 3600) / 60);
 const parts = [];
 if (days) parts.push(`${days}d`);
 if (hours || days) parts.push(`${hours}h`);
 parts.push(`${minutes}m`);
 return parts.join(' ');
}

function badgeClass(value, warn, crit) {
 if (!Number.isFinite(value)) return 'good';
 if (value >= crit) return 'crit';
 if (value >= warn) return 'warn';
 return 'good';
}

function badgeLabel(value, warn, crit) {
 if (!Number.isFinite(value)) return 'Normal';
 if (value >= crit) return 'Critical';
 if (value >= warn) return 'Warning';
 return 'Normal';
}

function updateBadge(elementId, value, warn, crit) {
 const el = $(elementId);
 if (!el) return;
 const label = badgeLabel(value, warn, crit);
 el.textContent = label;
 el.className = `badge ${badgeClass(value, warn, crit)}`;
}

function createChart(canvasId, color, max = 100) {
 const canvas = $(canvasId);
 if (!canvas) return null;
 return new Chart(canvas, {
 type: 'line',
 data: {
 labels: Array(MAX_POINTS).fill(''),
 datasets: [
 {
 data: [],
 borderColor: color,
 backgroundColor: (context) => {
 const { chart } = context;
 const { ctx, chartArea } = chart;
 if (!chartArea) return `${color}30`;
 const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
 gradient.addColorStop(0, `${color}55`);
 gradient.addColorStop(1, 'rgba(255,255,255,0)');
 return gradient;
 },
 tension: 0.35,
 fill: true,
 pointRadius: 0,
 borderWidth: 2,
 },
 ],
 },
 options: {
 responsive: true,
 maintainAspectRatio: false,
 animation: false,
 plugins: { legend: { display: false } },
 scales: {
 x: { display: false },
 y: { min: 0, max, ticks: { color: '#9fb2cc' }, grid: { color: 'rgba(255,255,255,0.05)' } },
 },
 },
 });
}

function pushSeries(series, value) {
 series.push(value);
 if (series.length > MAX_POINTS) series.shift();
}

function updateCharts() {
 if (cpuChart) {
 cpuChart.data.datasets[0].data = [...cpuSeries];
 cpuChart.update();
 }
 if (memoryChart) {
 memoryChart.data.datasets[0].data = [...memSeries];
 memoryChart.update();
 }
}

async function apiFetch(path, options = {}) {
 const headers = { ...(options.headers || {}) };
 if (token) headers.Authorization = `Bearer ${token}`;
 try {
 const res = await fetch(path, { ...options, headers });
 if (res.status === 401) {
 showLogin();
 throw new Error('Unauthorized');
 }
 return res;
 } catch (err) {
 if (err.message === 'Unauthorized') throw err;
 console.error(`API error: ${path}`, err);
 throw err;
 }
}

async function login() {
 const username = $('loginUser').value;
 const password = $('loginPass').value;
 try {
 const res = await fetch('/api/auth/login', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ username, password }),
 });
 if (!res.ok) {
 $('loginError').textContent = 'Login failed';
 return;
 }
 const data = await res.json();
 token = data.token;
 sessionStorage.setItem('pulsight_token', token);
 hideLogin();
 await loadAll();
 } catch (err) {
 $('loginError').textContent = 'Connection error';
 }
}

function showLogin() {
 const overlay = $('loginOverlay');
 overlay.style.display = 'flex';
 overlay.style.pointerEvents = 'auto';
}

function hideLogin() {
 const overlay = document.getElementById('loginOverlay');
 if (overlay) overlay.remove();
}

/* ───── RENDER FUNCTIONS ───── */

function renderHosts(hosts) {
 const list = $('hostsList');
 if (list) {
 list.innerHTML = hosts.map((h) => `
 <div class="list-item" data-host="${h.id}" style="cursor:pointer">
 <span><strong>${h.hostname || h.id}</strong> <span style="color:var(--muted);font-size:0.85rem">${h.ip || ''} · ${h.os || ''}</span></span>
 <span class="badge ${h.status === 'offline' ? 'crit' : h.status === 'watch' ? 'warn' : 'good'}">${h.status || 'unknown'}</span>
 </div>
 `).join('') || '<div class="list-item">No hosts reporting</div>';
 }
 const inventory = $('hostInventory');
 if (inventory) {
 inventory.innerHTML = hosts.map((h) => `
 <div class="list-item">
 <span>${h.hostname || h.id}</span>
 <span class="badge ${h.status === 'offline' ? 'crit' : h.status === 'watch' ? 'warn' : 'good'}">${h.status || 'unknown'}</span>
 </div>
 `).join('') || '<div class="list-item">No hosts</div>';
 }
}

function renderAlerts(alerts) {
 const alertsList = $('alertsList');
 if (alertsList) {
 alertsList.innerHTML = alerts.map((a) => `
 <div class="list-item">
 <div>
 <span class="badge ${a.severity === 'critical' ? 'crit' : a.severity === 'warning' ? 'warn' : 'good'}" style="margin-right:8px">${a.severity}</span>
 <span>${a.message}</span>
 <span style="color:var(--muted);font-size:0.8rem;margin-left:8px">${a.metric || ''} ${a.host_id ? '· ' + a.host_id : ''}</span>
 </div>
 <button data-ack="${a.id}" style="font-size:0.8rem">Acknowledge</button>
 </div>
 `).join('') || '<div class="list-item" style="color:var(--muted)">No active alerts</div>';
 }

 const alertsPanel = $('alertsPanel');
 if (alertsPanel) {
 alertsPanel.innerHTML = alerts.slice(0, 5).map((a) => `
 <div class="list-item">
 <span>${a.message}</span>
 <span class="badge ${a.severity === 'critical' ? 'crit' : a.severity === 'warning' ? 'warn' : 'good'}">${a.severity}</span>
 </div>
 `).join('') || '<div class="list-item" style="color:var(--muted)">No active alerts</div>';
 }

 const badge = $('alertBadge');
 if (badge) {
 badge.textContent = alerts.length;
 badge.style.display = alerts.length > 0 ? 'inline-flex' : 'none';
 }
}

function renderContainers(containers) {
 const table = $('containersTable');
 const empty = $('containersEmpty');
 if (!Array.isArray(containers) || !containers.length) {
 if (empty) empty.textContent = 'No Docker detected on this host';
 if (table) table.innerHTML = '';
 return;
 }
 if (empty) empty.textContent = '';
 if (table) {
 table.innerHTML = `
 <thead><tr><th>Name</th><th>Image</th><th>Status</th><th>CPU</th><th>Memory</th><th>Network</th></tr></thead>
 <tbody>
 ${containers.map((c) => `
 <tr>
 <td><strong>${c.name || c.container_id || '--'}</strong></td>
 <td style="color:var(--muted);font-size:0.85rem">${c.image || '--'}</td>
 <td><span class="badge ${c.status === 'running' ? 'good' : 'gray'}">${c.status || 'unknown'}</span></td>
 <td>${formatPercent(c.cpu)}</td>
 <td>${formatBytes(c.mem_usage)}${c.mem_limit ? ' / ' + formatBytes(c.mem_limit) : ''}</td>
 <td style="font-size:0.85rem">↓${formatBytes(c.net_rx)} ↑${formatBytes(c.net_tx)}</td>
 </tr>
 `).join('')}
 </tbody>
 `;
 }
}

function renderHttpMonitors(monitors) {
 const list = $('httpMonitors');
 if (!list) return;
 if (!Array.isArray(monitors) || !monitors.length) {
 list.innerHTML = '<div class="list-item" style="color:var(--muted)">No monitors configured</div>';
 return;
 }
 list.innerHTML = monitors.map((m) => {
 const isUp = m.latest_is_up === 1 || m.is_up === 1;
 const responseTime = m.latest_response_time_ms || m.response_time_ms || '--';
 return `
 <div class="list-item" data-monitor="${m.id}" style="cursor:pointer">
 <div>
 <span class="badge ${isUp ? 'good' : 'crit'}" style="margin-right:8px">${isUp ? 'UP' : 'DOWN'}</span>
 <strong>${m.name}</strong>
 <span style="color:var(--muted);font-size:0.85rem;margin-left:8px">${m.url}</span>
 </div>
 <div style="display:flex;align-items:center;gap:12px">
 <span style="font-size:0.85rem;color:var(--muted)">${responseTime}ms</span>
 <button data-delete-monitor="${m.id}" style="font-size:0.8rem">Delete</button>
 </div>
 </div>
 `;
 }).join('');
}

function renderChannels(channels) {
 const list = $('channelsList');
 if (!list) return;
 if (!Array.isArray(channels) || !channels.length) {
 list.innerHTML = '<div class="list-item" style="color:var(--muted)">No notification channels configured</div>';
 return;
 }
 list.innerHTML = channels.map((c) => `
 <div class="list-item">
 <div>
 <span class="badge good" style="margin-right:8px;font-size:0.7rem">${c.type}</span>
 <strong>${c.name}</strong>
 <span style="color:var(--muted);font-size:0.85rem;margin-left:8px">${c.enabled ? 'Active' : 'Disabled'}</span>
 </div>
 <div style="display:flex;gap:8px">
 <button data-test="${c.id}" style="font-size:0.8rem">Test</button>
 <button data-delete-channel="${c.id}" style="font-size:0.8rem">Delete</button>
 </div>
 </div>
 `).join('');
}

function renderRules(rules) {
 const list = $('rulesList');
 if (!list) return;
 if (!Array.isArray(rules) || !rules.length) {
 list.innerHTML = '<div class="list-item" style="color:var(--muted)">No alert rules configured</div>';
 return;
 }
 list.innerHTML = rules.map((r) => {
 const opLabels = { gt: '>', gte: '≥', lt: '<', lte: '≤', eq: '=' };
 const op = opLabels[r.operator] || r.operator || '>';
 return `
 <div class="list-item">
 <div>
 <strong>${r.name || 'Unnamed rule'}</strong>
 <span style="color:var(--muted);font-size:0.85rem;margin-left:10px">
 ${r.metric || '?'} ${op} ${r.threshold != null ? r.threshold : '?'}
 </span>
 <span class="badge ${r.severity === 'critical' ? 'crit' : r.severity === 'warning' ? 'warn' : 'good'}" style="margin-left:8px;font-size:0.7rem">${r.severity || 'info'}</span>
 </div>
 <div style="display:flex;gap:8px">
 <button data-toggle="${r.id}" style="font-size:0.8rem">${r.enabled ? 'Disable' : 'Enable'}</button>
 <button data-delete-rule="${r.id}" style="font-size:0.8rem">Delete</button>
 </div>
 </div>
 `;
 }).join('');
}

/* ───── DATA LOADING ───── */

async function loadAll() {
 try {
 const [hostsRes, alertsRes, containersRes, monitorsRes, channelsRes, rulesRes] = await Promise.all([
 apiFetch('/api/hosts'),
 apiFetch('/api/alerts?acknowledged=false&limit=50'),
 apiFetch('/api/hosts/local/containers').catch(() => ({ json: () => [] })),
 apiFetch('/api/http-monitors'),
 apiFetch('/api/notification-channels'),
 apiFetch('/api/alert-rules'),
 ]);

 const hosts = await hostsRes.json().catch(() => []);
 const alerts = await alertsRes.json().catch(() => []);
 const containers = await containersRes.json().catch(() => []);
 const monitors = await monitorsRes.json().catch(() => []);
 const channels = await channelsRes.json().catch(() => []);
 const rules = await rulesRes.json().catch(() => []);

 renderHosts(Array.isArray(hosts) ? hosts : []);
 renderAlerts(Array.isArray(alerts) ? alerts : []);
 renderContainers(Array.isArray(containers) ? containers : []);
 renderHttpMonitors(Array.isArray(monitors) ? monitors : []);
 renderChannels(Array.isArray(channels) ? channels : []);
 renderRules(Array.isArray(rules) ? rules : []);
 } catch (err) {
 console.error('loadAll error:', err);
 }
}

async function fetchMetrics() {
 try {
 const res = await apiFetch('/api/hosts');
 const hosts = await res.json();
 if (!Array.isArray(hosts) || !hosts.length) return;
 const host = hosts[0];

 const latestRes = await apiFetch(`/api/hosts/${host.id}`);
 const data = await latestRes.json();
 const latest = data.latest || data || {};
 const system = data.system || {};
 const health = data.health || {};

 $('cpuValue').textContent = formatPercent(latest.cpu);
 $('memoryValue').textContent = formatPercent(latest.mem);
 $('diskValue').textContent = formatPercent(latest.disk);
 $('diskMeta').textContent = '';
 $('uptimeValue').textContent = formatUptime(system.uptime_seconds || system.uptime || 0);
 $('platformInfo').textContent = system.platform || host.os || '--';
 $('hostInfo').textContent = `${system.hostname || host.hostname || host.id} · ${system.platform || host.os || 'Unknown OS'}`;

 updateBadge('cpuStatus', latest.cpu, 75, 90);
 updateBadge('memoryStatus', latest.mem, 80, 90);

 const healthStatus = health.status || host.status || '--';
 $('healthStatus').textContent = healthStatus;
 const healthBadge = $('healthBadge');
 if (healthBadge) {
 healthBadge.textContent = healthStatus;
 healthBadge.className = `badge ${healthStatus === 'good' ? 'good' : healthStatus === 'watch' ? 'warn' : healthStatus === 'critical' || healthStatus === 'offline' ? 'crit' : 'good'}`;
 }
 $('healthSummary').textContent = health.summary || '';

 $('heroHost').textContent = `Host: ${system.hostname || host.hostname || host.id}`;
 $('heroStatus').textContent = `Status: ${healthStatus}`;
 $('heroUpdated').textContent = `Last updated: ${new Date().toLocaleTimeString()}`;
 $('lastUpdated').textContent = `Last updated: ${new Date().toLocaleTimeString()}`;

 pushSeries(cpuSeries, Number.isFinite(latest.cpu) ? latest.cpu : 0);
 pushSeries(memSeries, Number.isFinite(latest.mem) ? latest.mem : 0);
 updateCharts();
 } catch (err) {
 console.error('fetchMetrics error:', err);
 }
}

async function loadHostDetail(hostId) {
 try {
 const now = Date.now();
 const dayAgo = now - 24 * 3600 * 1000;
 const [metricsRes, disksRes, procsRes, containersRes, alertsRes] = await Promise.all([
 apiFetch(`/api/hosts/${hostId}/metrics?from=${dayAgo}&to=${now}`),
 apiFetch(`/api/hosts/${hostId}/disks`),
 apiFetch(`/api/hosts/${hostId}/processes`),
 apiFetch(`/api/hosts/${hostId}/containers`).catch(() => ({ json: () => [] })),
 apiFetch(`/api/alerts?limit=10&acknowledged=false`),
 ]);
 const metrics = await metricsRes.json().catch(() => []);
 const disks = await disksRes.json().catch(() => []);
 const procs = await procsRes.json().catch(() => []);
 const containers = await containersRes.json().catch(() => []);
 const alerts = await alertsRes.json().catch(() => []);

 $('hostDetail').style.display = 'block';

 if (!hostCpuChart) hostCpuChart = createChart('hostCpuChart', '#6aa7ff');
 if (!hostMemChart) hostMemChart = createChart('hostMemChart', '#7ef0d0');

 if (Array.isArray(metrics) && metrics.length) {
 hostCpuChart.data.labels = metrics.map((m) => new Date(m.ts * 1000).toLocaleTimeString());
 hostCpuChart.data.datasets[0].data = metrics.map((m) => m.cpu);
 hostMemChart.data.labels = metrics.map((m) => new Date(m.ts * 1000).toLocaleTimeString());
 hostMemChart.data.datasets[0].data = metrics.map((m) => m.mem);
 hostCpuChart.update();
 hostMemChart.update();
 }

 $('hostDiskTable').innerHTML = Array.isArray(disks) && disks.length ? `
 <thead><tr><th>Mount</th><th>Used</th><th>Total</th><th>%</th></tr></thead>
 <tbody>${disks.slice(0, 10).map((d) => `
 <tr><td>${d.mount}</td><td>${formatBytes(d.used_bytes)}</td><td>${formatBytes(d.size_bytes)}</td><td>${d.use_percent}%</td></tr>
 `).join('')}</tbody>
 ` : '<tr><td style="color:var(--muted)">No disk data</td></tr>';

 $('hostProcTable').innerHTML = Array.isArray(procs) && procs.length ? `
 <thead><tr><th>PID</th><th>Name</th><th>CPU</th><th>Mem</th></tr></thead>
 <tbody>${procs.slice(0, 10).map((p) => `
 <tr><td>${p.pid}</td><td>${p.name}</td><td>${formatPercent(p.cpu)}</td><td>${formatPercent(p.mem)}</td></tr>
 `).join('')}</tbody>
 ` : '<tr><td style="color:var(--muted)">No process data</td></tr>';

 $('hostContainerTable').innerHTML = Array.isArray(containers) && containers.length ? `
 <thead><tr><th>Name</th><th>Image</th><th>Status</th><th>CPU</th><th>Mem</th></tr></thead>
 <tbody>${containers.slice(0, 10).map((c) => `
 <tr><td>${c.name}</td><td>${c.image}</td><td>${c.status}</td><td>${formatPercent(c.cpu)}</td><td>${formatBytes(c.mem_usage)}</td></tr>
 `).join('')}</tbody>
 ` : '<tr><td style="color:var(--muted)">No Docker detected</td></tr>';

 $('hostAlerts').innerHTML = Array.isArray(alerts) && alerts.length ? alerts.slice(0, 5).map((a) => `
 <div class="list-item"><span>${a.message}</span><span class="badge ${a.severity === 'critical' ? 'crit' : 'warn'}">${a.severity}</span></div>
 `).join('') : '<div class="list-item" style="color:var(--muted)">No alerts for this host</div>';
 } catch (err) {
 console.error('loadHostDetail error:', err);
 }
}

async function loadHttpChart(monitorId) {
 try {
 const res = await apiFetch(`/api/http-monitors/${monitorId}/results?hours=24`);
 const rows = await res.json();
 if (!httpChart) httpChart = createChart('httpChart', '#6aa7ff', 5000);
 if (Array.isArray(rows) && rows.length) {
 httpChart.data.labels = rows.map((r) => new Date(r.ts * 1000).toLocaleTimeString());
 httpChart.data.datasets[0].data = rows.map((r) => r.response_time_ms);
 httpChart.update();
 }
 } catch (err) {
 console.error('loadHttpChart error:', err);
 }
}

/* ───── EVENT BINDING ───── */

function bindTabs() {
 document.querySelectorAll('.nav button').forEach((btn) => {
 btn.addEventListener('click', () => {
 document.querySelectorAll('.nav button').forEach((b) => b.classList.remove('active'));
 btn.classList.add('active');
 const tab = btn.dataset.tab;
 document.querySelectorAll('.tab').forEach((el) => {
 el.classList.toggle('active', el.id === `tab-${tab}`);
 });
 if (tab === 'settings' || tab === 'alerts') loadAll();
 });
 });
}

function bindActions() {
 $('refreshBtn').addEventListener('click', () => { fetchMetrics(); loadAll(); });
 $('loginBtn').addEventListener('click', login);
 $('loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(); });

 // HTTP monitor add
 $('addHttpBtn').addEventListener('click', async () => {
 const name = $('httpName').value.trim();
 const url = $('httpUrl').value.trim();
 if (!name || !url) return alert('Name and URL are required');
 try {
 await apiFetch('/api/http-monitors', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({
 name,
 url,
 interval_seconds: Number($('httpInterval').value) || 60,
 timeout_ms: 10000,
 expected_status: 200,
 enabled: 1,
 }),
 });
 $('httpName').value = '';
 $('httpUrl').value = '';
 await loadAll();
 } catch (err) {
 console.error('Add HTTP monitor error:', err);
 }
 });

 // Notification channel add
 $('addChannelBtn').addEventListener('click', async () => {
 const name = $('channelName').value.trim();
 const type = $('channelType').value;
 const configRaw = $('channelConfig').value.trim();
 if (!name) return alert('Channel name is required');

 let config;
 try {
 config = configRaw ? JSON.parse(configRaw) : {};
 } catch (e) {
 // If it's a plain URL, wrap it as { url: "..." }
 config = { url: configRaw };
 }

 try {
 await apiFetch('/api/notification-channels', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ name, type, config: JSON.stringify(config), enabled: 1 }),
 });
 $('channelName').value = '';
 $('channelConfig').value = '';
 await loadAll();
 } catch (err) {
 console.error('Add channel error:', err);
 }
 });

 // Alert rule add
 const alertRuleForm = $('alertRuleForm');
 if (alertRuleForm) {
 alertRuleForm.addEventListener('submit', async (e) => {
 e.preventDefault();
 const name = $('ruleName').value.trim();
 const threshold = Number($('ruleThreshold').value);
 if (!name) return alert('Rule name is required');
 if (!Number.isFinite(threshold)) return alert('Threshold must be a number');

 try {
 await apiFetch('/api/alert-rules', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({
 name,
 metric: $('ruleMetric').value,
 operator: $('ruleOperator').value,
 threshold,
 duration_seconds: 0,
 cooldown_seconds: 600,
 severity: 'warning',
 channels: '["webhook"]',
 enabled: 1,
 }),
 });
 alertRuleForm.reset();
 await loadAll();
 } catch (err) {
 console.error('Add rule error:', err);
 }
 });
 }

 // Delegated click handlers for dynamic buttons
 document.body.addEventListener('click', async (e) => {
 const btn = e.target;

 // Acknowledge alert
 const ackId = btn.getAttribute('data-ack');
 if (ackId) {
 await apiFetch(`/api/alerts/${ackId}/acknowledge`, { method: 'PUT' });
 await loadAll();
 return;
 }

 // Test notification channel
 const testId = btn.getAttribute('data-test');
 if (testId) {
 btn.textContent = 'Sending...';
 btn.disabled = true;
 try {
 await apiFetch(`/api/notification-channels/${testId}/test`, { method: 'POST' });
 btn.textContent = 'Sent!';
 setTimeout(() => { btn.textContent = 'Test'; btn.disabled = false; }, 2000);
 } catch (err) {
 btn.textContent = 'Failed';
 setTimeout(() => { btn.textContent = 'Test'; btn.disabled = false; }, 2000);
 }
 return;
 }

 // Toggle alert rule
 const toggleId = btn.getAttribute('data-toggle');
 if (toggleId) {
 await apiFetch(`/api/alert-rules/${toggleId}/toggle`, { method: 'PUT' });
 await loadAll();
 return;
 }

 // Delete alert rule
 const deleteRuleId = btn.getAttribute('data-delete-rule');
 if (deleteRuleId) {
 await apiFetch(`/api/alert-rules/${deleteRuleId}`, { method: 'DELETE' });
 await loadAll();
 return;
 }

 // Delete notification channel
 const deleteChannelId = btn.getAttribute('data-delete-channel');
 if (deleteChannelId) {
 await apiFetch(`/api/notification-channels/${deleteChannelId}`, { method: 'DELETE' });
 await loadAll();
 return;
 }

 // Delete HTTP monitor
 const deleteMonitorId = btn.getAttribute('data-delete-monitor');
 if (deleteMonitorId) {
 await apiFetch(`/api/http-monitors/${deleteMonitorId}`, { method: 'DELETE' });
 await loadAll();
 return;
 }

 // Host detail click
 const hostItem = btn.closest('[data-host]');
 if (hostItem) {
 await loadHostDetail(hostItem.dataset.host);
 return;
 }

 // HTTP monitor chart click
 const monitorItem = btn.closest('[data-monitor]');
 if (monitorItem) {
 await loadHttpChart(monitorItem.dataset.monitor);
 return;
 }
 });
}

/* ───── INIT ───── */

function init() {
 cpuChart = createChart('cpuChart', '#6aa7ff');
 memoryChart = createChart('memoryChart', '#7ef0d0');

 bindTabs();
 bindActions();

 if (!token) {
 showLogin();
 } else {
 loadAll().catch(() => showLogin());
 }

 fetchMetrics();
 pollIntervalId = setInterval(fetchMetrics, REFRESH_MS);
}

init();
