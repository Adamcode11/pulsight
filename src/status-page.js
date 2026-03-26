const { stmts } = require('./db');

function buildUptimeBars(results) {
  const days = 90;
  const now = Date.now();
  const buckets = Array.from({ length: days }, () => null);
  results.forEach((row) => {
    const dayIndex = Math.floor((now - row.ts) / 86400000);
    if (dayIndex < 0 || dayIndex >= days) return;
    if (buckets[dayIndex] === null) buckets[dayIndex] = row.is_up ? 1 : 0;
  });
  return buckets.map((val) => {
    if (val === null) return 'gray';
    return val === 1 ? 'green' : 'red';
  });
}

function renderStatusPage() {
  const config = stmts.getStatusConfig.get() || { title: 'Pulsight — Service Status', description: '' };
  const monitors = stmts.getHttpMonitors.all();
  const hosts = stmts.getAllHosts.all();
  const alerts = stmts.getRecentAlerts.all(10);

  const monitorRows = monitors.map((monitor) => {
    const results = stmts.getHttpResults.all(monitor.id, Date.now() - 90 * 86400000);
    const bars = buildUptimeBars(results);
    const latest = results[results.length - 1] || { is_up: 0, response_time_ms: 0 };
    const status = latest.is_up ? 'Operational' : 'Down';
    return `
      <div class="service">
        <div>
          <div class="name">${monitor.name}</div>
          <div class="meta">${monitor.url}</div>
        </div>
        <div class="status ${latest.is_up ? 'good' : 'bad'}">${status}</div>
        <div class="meta">${latest.response_time_ms || 0} ms</div>
        <div class="bars">${bars.map((b) => `<span class="bar ${b}"></span>`).join('')}</div>
      </div>
    `;
  });

  const hostRows = hosts.map((host) => {
    const status = host.status === 'offline' ? 'Offline' : 'Healthy';
    const cls = host.status === 'offline' ? 'bad' : 'good';
    return `
      <div class="service">
        <div class="name">${host.hostname || host.id}</div>
        <div class="status ${cls}">${status}</div>
        <div class="meta">${host.os || ''}</div>
      </div>
    `;
  });

  const alertRows = alerts.map((alert) => `
    <div class="incident">
      <strong>${alert.severity.toUpperCase()}</strong> ${alert.message}
    </div>
  `).join('');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"/><title>${config.title}</title>
<style>
body{font-family:Arial,sans-serif;background:#f7f7f9;color:#111;margin:0;padding:24px}
.container{max-width:900px;margin:0 auto}
.card{background:#fff;border:1px solid #e7e7ea;border-radius:12px;padding:16px;margin:16px 0}
.service{display:grid;grid-template-columns:2fr auto auto 3fr;gap:12px;align-items:center;margin-bottom:10px}
.name{font-weight:600}
.meta{color:#666;font-size:0.9rem}
.status{padding:4px 10px;border-radius:999px;font-size:0.8rem}
.status.good{background:#e6fff2;color:#0a7f4f}
.status.bad{background:#ffecec;color:#b22}
.bars{display:flex;gap:2px}
.bar{width:4px;height:18px;border-radius:2px;background:#ddd}
.bar.green{background:#3bb273}
.bar.red{background:#e55353}
.bar.gray{background:#d0d0d0}
.incident{padding:6px 0;border-bottom:1px dashed #eee}
</style></head><body><div class="container">
<h1>${config.title}</h1>
<p>${config.description || ''}</p>
<div class="card"><h3>Services</h3>${monitorRows.join('')}</div>
<div class="card"><h3>Hosts</h3>${hostRows.join('')}</div>
<div class="card"><h3>Recent incidents</h3>${alertRows || 'No incidents'}</div>
<p style="color:#666">Powered by Pulsight</p>
</div></body></html>`;
}

module.exports = { renderStatusPage };
