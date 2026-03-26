const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

let lastTotals = null;
let lastTs = null;

function parseProcNet() {
  const raw = fs.readFileSync('/proc/net/dev', 'utf-8');
  const lines = raw.split('\n').slice(2);
  let rx = 0;
  let tx = 0;
  lines.forEach((line) => {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 10) return;
    rx += Number(parts[1]);
    tx += Number(parts[9]);
  });
  return { rx, tx };
}

function parseNetstat() {
  try {
    const output = execFileSync('netstat', ['-ib'], { timeout: 5000 }).toString();
    const lines = output.trim().split('\n');
    let rx = 0;
    let tx = 0;
    lines.forEach((line) => {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 10) return;
      const ibytes = Number(parts[parts.length - 2]);
      const obytes = Number(parts[parts.length - 1]);
      if (Number.isFinite(ibytes)) rx += ibytes;
      if (Number.isFinite(obytes)) tx += obytes;
    });
    return { rx, tx };
  } catch (_err) {
    return { rx: 0, tx: 0 };
  }
}

function getNetworkTotals() {
  if (os.platform() === 'linux' && fs.existsSync('/proc/net/dev')) return parseProcNet();
  return parseNetstat();
}

function getNetworkStats() {
  const now = Date.now();
  const totals = getNetworkTotals();
  let rxRate = 0;
  let txRate = 0;
  if (lastTotals && lastTs) {
    const dt = (now - lastTs) / 1000;
    if (dt > 0) {
      rxRate = (totals.rx - lastTotals.rx) / dt;
      txRate = (totals.tx - lastTotals.tx) / dt;
    }
  }
  lastTotals = totals;
  lastTs = now;
  return { rxBytes: totals.rx, txBytes: totals.tx, rxRate, txRate };
}

module.exports = { getNetworkStats };
