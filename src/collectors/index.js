const { getCpuUsage } = require('./cpu');
const { getMemoryUsage } = require('./memory');
const { getDiskPartitions } = require('./disk');
const { getNetworkStats } = require('./network');
const { getProcesses } = require('./processes');
const { getSystemInfo } = require('./system');
const { collectDockerStats } = require('./docker');

async function collectAll() {
  const ts = Date.now();
  const cpu = await getCpuUsage();
  const memory = getMemoryUsage();
  const disk_partitions = getDiskPartitions();
  const disk_overall = disk_partitions[0] || null;
  const network = getNetworkStats();
  const processes = getProcesses();
  const system = getSystemInfo();
  const containers = await collectDockerStats();

  return {
    ts,
    cpu,
    memory,
    disk_partitions,
    disk_overall,
    network,
    processes,
    system,
    containers,
  };
}

module.exports = { collectAll };
