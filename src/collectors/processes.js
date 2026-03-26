const { execFileSync } = require('child_process');
const os = require('os');

function getProcesses() {
  try {
    const platform = os.platform();
    const args = platform === 'linux'
      ? ['aux', '--sort=-pcpu']
      : ['aux', '-r'];
    const output = execFileSync('ps', args, { timeout: 5000 }).toString();
    const lines = output.trim().split('\n').slice(1);
    const results = [];
    for (const line of lines) {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 11) continue;
      const pid = Number(parts[1]);
      const cpu = Number(parts[2]);
      const mem = Number(parts[3]);
      const command = parts.slice(10).join(' ');
      results.push({ pid, name: command.split(' ')[0], cpu, mem });
      if (results.length >= 10) break;
    }
    return results;
  } catch (_error) {
    return [];
  }
}

module.exports = { getProcesses };
