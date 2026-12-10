'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const LOG_DIR = path.join(ROOT, '.tmp');

function log(line) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const msg = `[${new Date().toISOString()}] ${line}\n`;
  fs.appendFileSync(path.join(LOG_DIR, 'run-auto.log'), msg);
  process.stdout.write(msg);
}

function ping(port, urlPath = '/') {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: urlPath, timeout: 2500 }, (res) => {
      res.resume();
      resolve(res.statusCode > 0);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function start(name, command, args, extraEnv) {
  const out = fs.openSync(path.join(LOG_DIR, `${name}.log`), 'a');
  const child = spawn(command, args, {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    detached: true,
    stdio: ['ignore', out, out],
    shell: process.platform === 'win32',
  });
  child.unref();
  log(`started ${name} pid=${child.pid}`);
}

async function ensureServices() {
  const apiUp = await ping(3101, '/');
  if (!apiUp) {
    start('api', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dev:api'], { PORT: '3101' });
  }
  const feUp = await ping(3000, '/');
  if (!feUp) {
    start('frontend', process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dev:frontend'], {
      NEXT_PUBLIC_API_URL: 'http://localhost:3101',
    });
  }
}

async function triggerScanIfStale() {
  const latestPath = path.join(ROOT, 'backtest-results', 'opportunities', 'latest.json');
  let age = Infinity;
  try {
    const latest = JSON.parse(fs.readFileSync(latestPath, 'utf8'));
    if (latest.generatedAt) age = Date.now() - Date.parse(latest.generatedAt);
  } catch (_err) { /* first run */ }
  const interval = Number(process.env.OPPORTUNITY_SCAN_MS) || 60 * 60 * 1000;
  if (age < interval * 0.8) return;
  const apiHasRoute = await ping(3101, '/api/v1/opportunities');
  if (apiHasRoute) {
    await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port: 3101,
        path: '/api/v1/opportunities/run',
        method: 'POST',
        timeout: 8000,
      }, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => resolve());
      req.on('timeout', () => {
        req.destroy();
        resolve();
      });
      req.end();
    });
    log('requested opportunity scan via API');
    return;
  }
  log('API scan route unavailable, running local scan');
  const { runOpportunityScan } = require('../api/src/opportunity-scan');
  await runOpportunityScan({ composer: true });
  log('local opportunity scan finished');
}

async function main() {
  log('auto runner start');
  await ensureServices();
  await triggerScanIfStale();
  setInterval(() => {
    ensureServices().catch((err) => log(`ensure failed ${err.message}`));
  }, 60 * 1000);
  setInterval(() => {
    triggerScanIfStale().catch((err) => log(`scan failed ${err.message}`));
  }, 5 * 60 * 1000);
}

main().catch((err) => {
  log(`fatal ${err.message}`);
  process.exit(1);
});
