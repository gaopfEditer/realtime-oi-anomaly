'use strict';

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const isWin = process.platform === 'win32';
const npmCmd = isWin ? 'npm.cmd' : 'npm';
const frontendScript = process.argv.includes('--alt') ? 'dev:frontend:alt' : 'dev:frontend';

const children = [];
let exiting = false;

function spawnNpm(name, script) {
  const child = spawn(npmCmd, ['run', script], {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
    shell: isWin,
  });
  child.on('error', (err) => {
    console.error(`[dev] failed to start ${name}:`, err.message);
    shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (exiting) return;
    const n = code == null ? 1 : code;
    if (n !== 0) console.error(`[dev] ${name} exited (code=${code} signal=${signal || ''})`);
    shutdown(n);
  });
  children.push(child);
}

function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  for (const child of children) {
    if (child.exitCode != null || child.killed) continue;
    if (isWin) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', shell: true });
    } else {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('[dev] starting API (3101) + frontend …  Ctrl+C to stop both');
spawnNpm('api', 'dev:api');
setTimeout(() => spawnNpm('web', frontendScript), 800);