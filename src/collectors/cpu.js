const os = require('os');

function sampleCpu() {
  const cpus = os.cpus();
  const totals = cpus.map((cpu) => {
    const times = cpu.times;
    const total = Object.values(times).reduce((sum, v) => sum + v, 0);
    return { idle: times.idle, total };
  });
  return totals;
}

async function getCpuUsage() {
  const first = sampleCpu();
  await new Promise((r) => setTimeout(r, 200));
  const second = sampleCpu();
  const perCore = second.map((curr, idx) => {
    const prev = first[idx];
    const idle = curr.idle - prev.idle;
    const total = curr.total - prev.total;
    const usage = total > 0 ? 100 - (idle / total) * 100 : 0;
    return Number(usage.toFixed(1));
  });
  const overall = perCore.length
    ? Number((perCore.reduce((a, b) => a + b, 0) / perCore.length).toFixed(1))
    : 0;
  return { overall, perCore };
}

module.exports = { getCpuUsage };
