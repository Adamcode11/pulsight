const http = require('http');
const DOCKER_SOCKET = '/var/run/docker.sock';

function dockerRequest(path) {
  return new Promise((resolve) => {
    const options = { socketPath: DOCKER_SOCKET, path, method: 'GET', timeout: 5000 };
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (_err) {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}

async function isDockerAvailable() {
  const result = await dockerRequest('/version');
  return result !== null;
}

async function listContainers() {
  const containers = await dockerRequest('/containers/json?all=true');
  if (!containers) return [];
  return containers.map((c) => ({
    id: c.Id.substring(0, 12),
    name: (c.Names[0] || '').replace(/^\//, ''),
    image: c.Image,
    status: c.State,
    created: c.Created,
  }));
}

async function getContainerStats(containerId) {
  const stats = await dockerRequest(`/containers/${containerId}/stats?stream=false`);
  if (!stats) return null;

  const cpuDelta = stats.cpu_stats.cpu_usage.total_usage - stats.precpu_stats.cpu_usage.total_usage;
  const systemDelta = stats.cpu_stats.system_cpu_usage - stats.precpu_stats.system_cpu_usage;
  const numCPUs = stats.cpu_stats.online_cpus || 1;
  const cpuPercent = systemDelta > 0 ? Math.round((cpuDelta / systemDelta) * numCPUs * 10000) / 100 : 0;

  const memUsage = stats.memory_stats.usage || 0;
  const memLimit = stats.memory_stats.limit || 0;

  let netRx = 0;
  let netTx = 0;
  if (stats.networks) {
    for (const iface of Object.values(stats.networks)) {
      netRx += iface.rx_bytes || 0;
      netTx += iface.tx_bytes || 0;
    }
  }

  return { cpu: cpuPercent, mem_usage: memUsage, mem_limit: memLimit, net_rx: netRx, net_tx: netTx };
}

async function collectDockerStats() {
  if (!(await isDockerAvailable())) return [];
  const containers = await listContainers();
  const results = [];
  for (const container of containers) {
    if (container.status !== 'running') {
      results.push({ ...container, cpu: 0, mem_usage: 0, mem_limit: 0, net_rx: 0, net_tx: 0 });
      continue;
    }
    const stats = await getContainerStats(container.id);
    results.push({ ...container, ...(stats || { cpu: 0, mem_usage: 0, mem_limit: 0, net_rx: 0, net_tx: 0 }) });
  }
  return results;
}

module.exports = { isDockerAvailable, collectDockerStats };
