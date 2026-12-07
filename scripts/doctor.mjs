// `pnpm doctor`. Uses only what Node ships, so it runs before anything is installed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { hostOs, runDoctor } from './checks.mjs';

const folder = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function run(command, args, { showProgress = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: folder,
    encoding: 'utf8',
    stdio: ['ignore', showProgress ? 'inherit' : 'pipe', 'pipe'],
    // A download takes as long as it takes; a question that gets no answer should not hang.
    timeout: showProgress ? undefined : 60_000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    missing: result.error?.code === 'ENOENT',
    timedOut: result.error?.code === 'ETIMEDOUT',
  };
}

function freeBytes(path) {
  // `statfsSync` is newer than some Node versions this still has to report on.
  if (!fs.statfsSync || !fs.existsSync(path)) return null;
  const { bavail, bsize } = fs.statfsSync(path);
  return bavail * bsize;
}

const passed = runDoctor({
  os: hostOs(process.platform, os.release()),
  nodeVersion: process.versions.node,
  wantedPnpm: manifest.packageManager.replace('pnpm@', ''),
  totalMemory: os.totalmem(),
  folder,
  env: process.env,
  freeBytes,
  run,
  print: (line) => console.log(line),
});

process.exitCode = passed ? 0 : 1;
