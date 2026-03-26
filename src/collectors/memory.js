const { execFileSync } = require('child_process');
const os = require('os');

function getMemoryUsage() {
 const total = os.totalmem();
 
 if (os.platform() === 'darwin') {
 try {
 const output = execFileSync('vm_stat', [], { timeout: 5000, encoding: 'utf-8' });
 const pageSize = 16384; // Apple Silicon default
 const match = (key) => {
 const re = new RegExp(`${key}:\\s+(\\d+)`);
 const m = output.match(re);
 return m ? parseInt(m[1]) * pageSize : 0;
 };
 const free = match('Pages free');
 const inactive = match('Pages inactive');
 const purgeable = match('Pages purgeable');
 const available = free + inactive + purgeable;
 const used = total - available;
 return { total, used, free: available, percent: Math.round((used / total) * 1000) / 10 };
 } catch (e) {}
 }
 
 // Linux / fallback
 const free = os.freemem();
 const used = total - free;
 return { total, used, free, percent: Math.round((used / total) * 1000) / 10 };
}

module.exports = { getMemoryUsage };
