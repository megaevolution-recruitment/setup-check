import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const skip = process.platform === 'win32' && 'the fake docker is a shell script';
const folders = [];

after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

/** A folder holding a `docker` that behaves as `script` says. */
function fakeDocker(script) {
  const folder = mkdtempSync(join(tmpdir(), 'fake-docker-'));
  folders.push(folder);
  if (script) {
    writeFileSync(join(folder, 'docker'), `#!/bin/sh\n${script}\n`);
    chmodSync(join(folder, 'docker'), 0o755);
  }
  return folder;
}

function run(command, args, path) {
  const result = spawnSync(command, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: path } });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

const doctorWith = (path) => run(process.execPath, ['scripts/doctor.mjs'], path);
const ahead = (folder) => `${folder}${delimiter}${process.env.PATH}`;

const stoppedDocker = 'echo "Cannot connect to the Docker daemon. Is the docker daemon running?" >&2; exit 1';

test('exits 1 and names the reason when Docker is stopped', { skip }, () => {
  const { status, output } = doctorWith(ahead(fakeDocker(stoppedDocker)));
  assert.equal(status, 1);
  assert.match(output, /Docker is not running \(Cannot connect to the Docker daemon/);
});

test('exits 1 and names the reason when memory is short', { skip }, () => {
  const info = JSON.stringify({ ServerVersion: '29.0.0', MemTotal: 1024 ** 3, OperatingSystem: 'Docker Desktop' });
  const { status, output } = doctorWith(
    ahead(fakeDocker(`case "$1" in info) echo '${info}';; compose) echo 2.30.0;; esac`)),
  );
  assert.equal(status, 1);
  assert.match(output, /Docker has 1\.0 GB of memory|WSL2 has 1\.0 GB of memory/);
});

test('exits 1 when there is no docker command at all', { skip }, () => {
  const { status, output } = doctorWith(fakeDocker(null));
  assert.equal(status, 1);
  assert.match(output, /Docker is not installed/);
});

test('the network probe reaches a server on all addresses at 127.0.0.1 on this computer', () => {
  const { status, output } = run(process.execPath, ['scripts/loopback.mjs'], process.env.PATH);
  assert.equal(status, 0);
  assert.equal(output, 'ok\n');
});

// `pnpm doctor` is also a pnpm built-in that prints nothing and exits 0, which would read as a pass.
test('`pnpm doctor` runs this check, not the pnpm built-in', { skip }, () => {
  const { status, output } = run('pnpm', ['doctor'], ahead(fakeDocker(stoppedDocker)));
  assert.equal(status, 1);
  assert.match(output, /Pitchmill setup check/);
  assert.match(output, /Docker is not running/);
});
