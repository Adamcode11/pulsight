const os = require('os');

function getSystemInfo() {
  return {
    hostname: os.hostname(),
    platform: os.platform(),
    uptime: os.uptime(),
    cpuCount: os.cpus().length,
    loadAvg: os.loadavg(),
  };
}

module.exports = { getSystemInfo };
