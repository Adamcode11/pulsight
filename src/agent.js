const http = require('http');
const https = require('https');
const { URL } = require('url');
const { collectAll } = require('./collectors');

const HUB = process.env.PULSIGHT_HUB;
const TOKEN = process.env.PULSIGHT_TOKEN;
const INTERVAL = Number(process.env.PULSIGHT_INTERVAL) || 30000;

if (!HUB || !TOKEN) {
  console.error('Pulsight agent requires PULSIGHT_HUB and PULSIGHT_TOKEN');
  process.exit(1);
}

console.log(`Pulsight agent started — reporting to ${HUB}`);

function postReport(payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${HUB}/api/agent/report`);
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': TOKEN,
        },
        timeout: 5000,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode || 200);
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.write(JSON.stringify(payload));
    req.end();
  });
}

async function tick() {
  try {
    const payload = await collectAll();
    await postReport(payload);
    console.log('Pulsight agent: report sent');
  } catch (err) {
    console.error('Pulsight agent error:', err.message);
  }
}

setInterval(tick, INTERVAL);
void tick();
