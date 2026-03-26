const { stmts } = require('./db');
const { dispatchNotification } = require('./alerts/notify');

function checkHeartbeats() {
  const now = Date.now();
  const hosts = stmts.getAllHosts.all();
  hosts.forEach((host) => {
    const lastSeen = Number(host.last_seen || 0);
    const offline = now / 1000 - lastSeen > 60;
    if (offline && host.status !== 'offline') {
      stmts.upsertHost.run({
        id: host.id,
        hostname: host.hostname,
        ip: host.ip,
        os: host.os,
        status: 'offline',
        last_seen: host.last_seen,
      });
      dispatchNotification({
        host: host.id,
        severity: 'critical',
        metric: 'heartbeat',
        message: 'Host Offline',
        value: 0,
        threshold: 0,
        timestamp: now,
      });
    }
  });
}

module.exports = { checkHeartbeats };
