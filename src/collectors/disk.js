const { execFileSync } = require('child_process');

function parseDf(output) {
  const lines = output.trim().split('\n');
  const results = [];
  for (let i = 1; i < lines.length; i += 1) {
    const parts = lines[i].trim().split(/\s+/);
    if (parts.length < 6) continue;
    const [filesystem, sizeKb, usedKb, availKb, usePercent, mount] = parts;
    results.push({
      filesystem,
      mountPoint: mount,
      sizeBytes: Number(sizeKb) * 1024,
      usedBytes: Number(usedKb) * 1024,
      freeBytes: Number(availKb) * 1024,
      usePercent: Number(String(usePercent).replace('%', '')),
    });
  }
  return results;
}

function getDiskPartitions() {
  try {
    const output = execFileSync('df', ['-P', '-k'], { timeout: 5000 }).toString();
    return parseDf(output);
  } catch (_error) {
    return [];
  }
}

module.exports = { getDiskPartitions };
