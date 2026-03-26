const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = process.env.PULSIGHT_DB || path.join(__dirname, '..', 'data', 'pulsight.db');
const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');

const schema = `
CREATE TABLE IF NOT EXISTS hosts (
  id TEXT PRIMARY KEY,
  hostname TEXT,
  ip TEXT,
  os TEXT,
  status TEXT,
  last_seen INT
);

CREATE TABLE IF NOT EXISTS metrics (
  host_id TEXT,
  ts INT,
  cpu REAL,
  mem REAL,
  disk REAL,
  net_rx INT,
  net_tx INT,
  load_1 REAL,
  PRIMARY KEY (host_id, ts)
);

CREATE TABLE IF NOT EXISTS disk_partitions (
  host_id TEXT,
  ts INT,
  mount TEXT,
  size_bytes INT,
  used_bytes INT,
  use_percent REAL,
  PRIMARY KEY (host_id, ts, mount)
);

CREATE TABLE IF NOT EXISTS processes (
  host_id TEXT,
  ts INT,
  pid INT,
  name TEXT,
  cpu REAL,
  mem REAL,
  PRIMARY KEY (host_id, ts, pid)
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host_id TEXT,
  ts INT,
  severity TEXT,
  metric TEXT,
  message TEXT,
  value REAL,
  threshold REAL,
  acknowledged INT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS alert_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  metric TEXT,
  operator TEXT,
  threshold REAL,
  duration_seconds INT,
  cooldown_seconds INT DEFAULT 600,
  severity TEXT,
  enabled INT DEFAULT 1,
  channels TEXT
);

CREATE TABLE IF NOT EXISTS notification_channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT,
  name TEXT,
  config TEXT,
  enabled INT DEFAULT 1
);

CREATE TABLE IF NOT EXISTS containers (
  host_id TEXT,
  ts INT,
  container_id TEXT,
  name TEXT,
  image TEXT,
  status TEXT,
  cpu REAL,
  mem_usage INT,
  mem_limit INT,
  net_rx INT,
  net_tx INT,
  PRIMARY KEY (host_id, ts, container_id)
);

CREATE TABLE IF NOT EXISTS http_monitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,
  url TEXT,
  interval_seconds INT DEFAULT 60,
  timeout_ms INT DEFAULT 10000,
  expected_status INT DEFAULT 200,
  enabled INT DEFAULT 1
);

CREATE TABLE IF NOT EXISTS http_results (
  monitor_id INT,
  ts INT,
  status_code INT,
  response_time_ms INT,
  is_up INT,
  error TEXT,
  PRIMARY KEY (monitor_id, ts)
);

CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  password_hash TEXT,
  role TEXT,
  api_key TEXT
);

CREATE TABLE IF NOT EXISTS status_page_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  title TEXT,
  description TEXT
);

CREATE INDEX IF NOT EXISTS idx_metrics_host_ts ON metrics(host_id, ts);
CREATE INDEX IF NOT EXISTS idx_http_results_ts ON http_results(monitor_id, ts);
`;

db.exec(schema);

const stmts = {
  upsertHost: db.prepare(`
    INSERT INTO hosts (id, hostname, ip, os, status, last_seen)
    VALUES (@id, @hostname, @ip, @os, @status, @last_seen)
    ON CONFLICT(id) DO UPDATE SET
      hostname=excluded.hostname,
      ip=excluded.ip,
      os=excluded.os,
      status=excluded.status,
      last_seen=excluded.last_seen
  `),
  insertMetric: db.prepare(`
    INSERT OR REPLACE INTO metrics (host_id, ts, cpu, mem, disk, net_rx, net_tx, load_1)
    VALUES (@host_id, @ts, @cpu, @mem, @disk, @net_rx, @net_tx, @load_1)
  `),
  insertPartition: db.prepare(`
    INSERT OR REPLACE INTO disk_partitions (host_id, ts, mount, size_bytes, used_bytes, use_percent)
    VALUES (@host_id, @ts, @mount, @size_bytes, @used_bytes, @use_percent)
  `),
  insertProcess: db.prepare(`
    INSERT OR REPLACE INTO processes (host_id, ts, pid, name, cpu, mem)
    VALUES (@host_id, @ts, @pid, @name, @cpu, @mem)
  `),
  insertAlert: db.prepare(`
    INSERT INTO alerts (host_id, ts, severity, metric, message, value, threshold, acknowledged)
    VALUES (@host_id, @ts, @severity, @metric, @message, @value, @threshold, @acknowledged)
  `),
  getRecentAlerts: db.prepare(`
    SELECT * FROM alerts ORDER BY ts DESC LIMIT ?
  `),
  getAlerts: db.prepare(`
    SELECT * FROM alerts WHERE (? IS NULL OR acknowledged = ?) ORDER BY ts DESC LIMIT ?
  `),
  acknowledgeAlert: db.prepare(`
    UPDATE alerts SET acknowledged = 1 WHERE id = ?
  `),
  insertContainer: db.prepare(`
    INSERT OR REPLACE INTO containers (host_id, ts, container_id, name, image, status, cpu, mem_usage, mem_limit, net_rx, net_tx)
    VALUES (@host_id, @ts, @container_id, @name, @image, @status, @cpu, @mem_usage, @mem_limit, @net_rx, @net_tx)
  `),
  getContainers: db.prepare(`
    SELECT * FROM containers WHERE host_id = ? ORDER BY ts DESC LIMIT 200
  `),
  getPartitions: db.prepare(`
    SELECT * FROM disk_partitions WHERE host_id = ? ORDER BY ts DESC LIMIT 200
  `),
  getProcesses: db.prepare(`
    SELECT * FROM processes WHERE host_id = ? ORDER BY ts DESC LIMIT 200
  `),
  getLatestMetric: db.prepare(`
    SELECT * FROM metrics WHERE host_id = ? ORDER BY CAST(ts AS INTEGER) DESC LIMIT 1
  `),
  getMetricsRange: db.prepare(`
    SELECT * FROM metrics WHERE host_id = ? AND CAST(ts AS INTEGER) BETWEEN ? AND ? ORDER BY CAST(ts AS INTEGER) ASC
  `),
  getAllHosts: db.prepare(`
    SELECT * FROM hosts ORDER BY last_seen DESC
  `),
  getAlertRules: db.prepare(`
    SELECT * FROM alert_rules
  `),
  insertAlertRule: db.prepare(`
    INSERT INTO alert_rules (name, metric, operator, threshold, duration_seconds, cooldown_seconds, severity, enabled, channels)
    VALUES (@name, @metric, @operator, @threshold, @duration_seconds, @cooldown_seconds, @severity, @enabled, @channels)
  `),
  updateAlertRule: db.prepare(`
    UPDATE alert_rules SET name=@name, metric=@metric, operator=@operator, threshold=@threshold, duration_seconds=@duration_seconds,
      cooldown_seconds=@cooldown_seconds, severity=@severity, enabled=@enabled, channels=@channels WHERE id=@id
  `),
  deleteAlertRule: db.prepare(`
    DELETE FROM alert_rules WHERE id=?
  `),
  toggleAlertRule: db.prepare(`
    UPDATE alert_rules SET enabled = CASE WHEN enabled=1 THEN 0 ELSE 1 END WHERE id=?
  `),
  getNotificationChannels: db.prepare(`
    SELECT * FROM notification_channels
  `),
  insertNotificationChannel: db.prepare(`
    INSERT INTO notification_channels (type, name, config, enabled) VALUES (@type, @name, @config, @enabled)
  `),
  updateNotificationChannel: db.prepare(`
    UPDATE notification_channels SET type=@type, name=@name, config=@config, enabled=@enabled WHERE id=@id
  `),
  deleteNotificationChannel: db.prepare(`
    DELETE FROM notification_channels WHERE id=?
  `),
  getHttpMonitors: db.prepare(`
    SELECT * FROM http_monitors
  `),
  insertHttpMonitor: db.prepare(`
    INSERT INTO http_monitors (name, url, interval_seconds, timeout_ms, expected_status, enabled)
    VALUES (@name, @url, @interval_seconds, @timeout_ms, @expected_status, @enabled)
  `),
  updateHttpMonitor: db.prepare(`
    UPDATE http_monitors SET name=@name, url=@url, interval_seconds=@interval_seconds, timeout_ms=@timeout_ms,
      expected_status=@expected_status, enabled=@enabled WHERE id=@id
  `),
  deleteHttpMonitor: db.prepare(`
    DELETE FROM http_monitors WHERE id=?
  `),
  insertHttpResult: db.prepare(`
    INSERT OR REPLACE INTO http_results (monitor_id, ts, status_code, response_time_ms, is_up, error)
    VALUES (@monitor_id, @ts, @status_code, @response_time_ms, @is_up, @error)
  `),
  getHttpResults: db.prepare(`
    SELECT * FROM http_results WHERE monitor_id = ? AND ts >= ? ORDER BY ts ASC
  `),
  upsertUser: db.prepare(`
    INSERT INTO users (username, password_hash, role, api_key)
    VALUES (@username, @password_hash, @role, @api_key)
    ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash, role=excluded.role, api_key=excluded.api_key
  `),
  getUser: db.prepare(`
    SELECT * FROM users WHERE username = ?
  `),
  getAllUsers: db.prepare(`
    SELECT * FROM users
  `),
  getStatusConfig: db.prepare(`
    SELECT * FROM status_page_config WHERE id = 1
  `),
  upsertStatusConfig: db.prepare(`
    INSERT INTO status_page_config (id, title, description)
    VALUES (1, @title, @description)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, description=excluded.description
  `),
};

function runRetentionCleanup() {
  const now = Date.now();
  const sevenDaysAgo = now - 7 * 24 * 60 * 60 * 1000;
  const oneDayAgo = now - 24 * 60 * 60 * 1000;
  const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;
  const ninetyDaysAgo = now - 90 * 24 * 60 * 60 * 1000;

  db.prepare('DELETE FROM metrics WHERE ts < ?').run(sevenDaysAgo);
  db.prepare('DELETE FROM containers WHERE ts < ?').run(sevenDaysAgo);
  db.prepare('DELETE FROM processes WHERE ts < ?').run(oneDayAgo);
  db.prepare('DELETE FROM http_results WHERE ts < ?').run(thirtyDaysAgo);
  db.prepare('DELETE FROM alerts WHERE ts < ? AND acknowledged = 1').run(ninetyDaysAgo);
}

function close() {
  db.close();
}

module.exports = {
  db,
  stmts,
  runRetentionCleanup,
  close,
};
