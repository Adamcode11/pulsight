const fs = require('fs');
const path = require('path');
const { db, stmts } = require('./db');

const jsonPath = path.join(__dirname, '..', 'data', 'monitoring-db.json');
if (!fs.existsSync(jsonPath)) {
  console.log('No monitoring-db.json found, skipping migration.');
  process.exit(0);
}

const raw = fs.readFileSync(jsonPath, 'utf-8');
const payload = JSON.parse(raw);
let hostCount = 0;
let metricCount = 0;
let alertCount = 0;
let partitionCount = 0;
let processCount = 0;

const insertMetric = db.transaction((hostId, samples) => {
  samples.forEach((sample) => {
    stmts.insertMetric.run({
      host_id: hostId,
      ts: sample.ts || sample.collectedAt || Date.now(),
      cpu: sample.cpuUsagePercent ?? sample.cpu ?? null,
      mem: sample.memory?.usagePercent ?? sample.mem ?? null,
      disk: sample.disk?.usagePercent ?? sample.disk ?? null,
      net_rx: sample.networkRxBytes ?? sample.network?.receivedBytesPerSec ?? null,
      net_tx: sample.networkTxBytes ?? sample.network?.sentBytesPerSec ?? null,
      load_1: Array.isArray(sample.loadAverage) ? sample.loadAverage[0] : null,
    });
    metricCount += 1;
  });
});

if (payload.servers && Array.isArray(payload.servers)) {
  payload.servers.forEach((server) => {
    stmts.upsertHost.run({
      id: server.id,
      hostname: server.name || server.host || server.id,
      ip: server.host || '',
      os: '',
      status: server.status || 'unknown',
      last_seen: server.lastSeenAt || Date.now(),
    });
    hostCount += 1;
  });
}

if (payload.historyByServer) {
  Object.entries(payload.historyByServer).forEach(([hostId, samples]) => {
    if (Array.isArray(samples)) insertMetric(hostId, samples);
  });
}

if (payload.recentEventsByServer) {
  Object.entries(payload.recentEventsByServer).forEach(([hostId, events]) => {
    if (!Array.isArray(events)) return;
    events.forEach((event) => {
      stmts.insertAlert.run({
        host_id: hostId,
        ts: event.at || Date.now(),
        severity: event.type || 'alert',
        metric: event.metric || '',
        message: event.message || '',
        value: event.value ?? null,
        threshold: event.threshold ?? null,
        acknowledged: 0,
      });
      alertCount += 1;
    });
  });
}

console.log(`Migrated hosts: ${hostCount}`);
console.log(`Migrated metrics: ${metricCount}`);
console.log(`Migrated alerts: ${alertCount}`);
console.log(`Migrated partitions: ${partitionCount}`);
console.log(`Migrated processes: ${processCount}`);
