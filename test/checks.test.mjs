import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hostOs, IMAGES, runDoctor } from '../scripts/checks.mjs';

const GIB = 1024 ** 3;

function answer({ status = 0, stdout = '', stderr = '', missing = false, timedOut = false } = {}) {
  return { status, stdout, stderr, missing, timedOut };
}

const LOOPBACK = 'node scripts/loopback.mjs';
const WINDOWS_MEMORY = 'powershell.exe -NoProfile -Command (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory';

function dockerInfo({ memory = 8, ...fields } = {}) {
  const info = { ServerVersion: '29.2.0', MemTotal: memory * GIB, OperatingSystem: 'Docker Desktop', ...fields };
  return { 'docker info --format {{json .}}': answer({ stdout: JSON.stringify(info) }) };
}

/** A healthy 16 GB Mac; each test breaks one thing. */
function doctor({ commands = {}, ...facts } = {}) {
  const lines = [];
  const calls = [];
  const answers = {
    'pnpm --version': answer({ stdout: '10.32.1\n' }),
    ...dockerInfo(),
    'docker compose version --short': answer({ stdout: '5.0.2\n' }),
    [WINDOWS_MEMORY]: answer({ stdout: `${16 * GIB}\r\n` }),
    [LOOPBACK]: answer({ stdout: 'ok\n' }),
    ...commands,
  };
  const system = {
    os: 'macos',
    nodeVersion: '22.23.2',
    wantedPnpm: '10.32.1',
    totalMemory: 16 * GIB,
    folder: '/home/sam/setup-check',
    env: {},
    freeBytes: () => 100 * GIB,
    run: (command, args) => {
      const line = [command, ...args].join(' ');
      calls.push(line);
      return answers[line] ?? answer();
    },
    print: (line) => lines.push(line),
    ...facts,
  };
  const passed = runDoctor(system);
  return { passed, output: lines.join('\n'), calls };
}

const stopped = answer({
  status: 1,
  stdout: JSON.stringify({ ServerVersion: '', MemTotal: 0 }),
  stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n',
});

const pulls = (calls) => calls.filter((call) => call.startsWith('docker pull'));

test('passes on a healthy Mac and downloads nothing it already has', () => {
  const { passed, output, calls } = doctor();
  assert.equal(passed, true);
  assert.match(output, /^PASS {2}This computer is ready/m);
  assert.doesNotMatch(output, /FAIL/);
  assert.deepEqual(pulls(calls), []);
});

test('checks for the same three images the build uses', () => {
  assert.deepEqual(IMAGES, ['postgres:17-alpine', 'redis:7-alpine', 'axllent/mailpit:v1.27']);
});

test('downloads only the missing image', () => {
  const { passed, calls } = doctor({
    commands: { 'docker image inspect redis:7-alpine': answer({ status: 1 }) },
  });
  assert.equal(passed, true);
  assert.deepEqual(pulls(calls), ['docker pull redis:7-alpine']);
});

for (const [stderr, fix] of [
  ['Get "https://registry-1.docker.io/v2/": dial tcp: lookup failed', /internet connection/],
  ['toomanyrequests: You have reached your pull rate limit', /docker login/],
  ['write /var/lib/docker/tmp/1: no space left on device', /docker system df/],
  [
    'error getting credentials - err: exit status 1, out: `A specified logon session does not exist. It may already have been terminated.`',
    /credential store named by\n.*"credsStore" in ~\/\.docker\/config\.json/,
  ],
]) {
  test(`names why a download failed: ${stderr.slice(0, 30)}`, () => {
    const { passed, output } = doctor({
      commands: {
        'docker image inspect postgres:17-alpine': answer({ status: 1 }),
        'docker pull postgres:17-alpine': answer({ status: 1, stderr: `${stderr}\n` }),
      },
    });
    assert.equal(passed, false);
    assert.ok(output.includes(`Could not download postgres:17-alpine: ${stderr}`), output);
    assert.match(output, fix);
  });
}

test('shows the credential line as Docker printed it, wherever it is, and does not blame the network', () => {
  const credentials =
    'Error response from daemon: Get "https://registry-1.docker.io/v2/": error getting credentials - err: exec: "docker-credential-desktop.exe": executable file not found in $PATH, out: ``';
  const { passed, output } = doctor({
    commands: {
      'docker image inspect postgres:17-alpine': answer({ status: 1 }),
      'docker pull postgres:17-alpine': answer({ status: 1, stderr: `Using default tag: latest\n${credentials}\n` }),
    },
  });
  assert.equal(passed, false);
  assert.ok(output.includes(`Could not download postgres:17-alpine: ${credentials}`), output);
  assert.match(output, /remove that "credsStore" line/);
  assert.doesNotMatch(output, /internet connection/);
});

test('fails when Docker is not installed, and skips what needs it', () => {
  const { passed, output, calls } = doctor({
    commands: { 'docker info --format {{json .}}': answer({ status: null, missing: true }) },
  });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Docker +Docker is not installed/);
  assert.match(output, /skip +Docker memory +needs Docker/);
  assert.match(output, /skip +Images +needs Docker/);
  assert.deepEqual(pulls(calls), []);
});

for (const [os, fix] of [
  ['macos', /Open Docker Desktop/],
  ['linux', /sudo systemctl start docker/],
  ['wsl2', /WSL integration/],
]) {
  test(`fails when Docker is stopped, with the ${os} fix`, () => {
    const { passed, output } = doctor({ os, commands: { 'docker info --format {{json .}}': stopped } });
    assert.equal(passed, false);
    assert.match(output, /FAIL +Docker +Docker is not running \(Cannot connect to the Docker daemon/);
    assert.match(output, fix);
  });
}

test('treats a server error with exit code 0 as Docker not running', () => {
  const info = { ServerVersion: '', ServerErrors: ['error during connect: no such host'] };
  const { passed, output } = doctor({
    commands: { 'docker info --format {{json .}}': answer({ stdout: JSON.stringify(info) }) },
  });
  assert.equal(passed, false);
  assert.match(output, /Docker is not running \(error during connect: no such host\)/);
});

test('names DOCKER_HOST when it points somewhere that does not answer', () => {
  const { output } = doctor({
    env: { DOCKER_HOST: 'tcp://127.0.0.1:1' },
    commands: { 'docker info --format {{json .}}': stopped },
  });
  assert.match(output, /DOCKER_HOST is set to tcp:\/\/127\.0\.0\.1:1/);
});

test('fails with the group fix when the user may not use Docker', () => {
  const { passed, output } = doctor({
    os: 'linux',
    commands: {
      'docker info --format {{json .}}': answer({
        status: 1,
        stderr: 'permission denied while trying to connect to the Docker daemon socket\n',
      }),
    },
  });
  assert.equal(passed, false);
  assert.match(output, /not allowed to use Docker/);
  assert.match(output, /sudo usermod -aG docker \$USER/);
});

test('does not send a Mac to usermod when Docker refuses it', () => {
  const { output } = doctor({
    commands: { 'docker info --format {{json .}}': answer({ status: 1, stderr: 'permission denied\n' }) },
  });
  assert.match(output, /not allowed to use Docker/);
  assert.match(output, /docker context ls/);
  assert.doesNotMatch(output, /usermod/);
});

test('is not misled by a permission error from a broken CLI plugin', () => {
  const info = { ServerVersion: '', ClientInfo: { Plugins: [{ Err: 'fork/exec docker-x: permission denied' }] } };
  const { output } = doctor({
    commands: {
      'docker info --format {{json .}}': answer({ status: 1, stdout: JSON.stringify(info), stderr: stopped.stderr }),
    },
  });
  assert.match(output, /Docker is not running/);
});

test('fails when WSL integration is off for the distro', () => {
  const { passed, output } = doctor({
    os: 'wsl2',
    commands: {
      'docker info --format {{json .}}': answer({
        status: 1,
        stdout: "The command 'docker' could not be found in this WSL 2 distro.\n",
      }),
    },
  });
  assert.equal(passed, false);
  assert.match(output, /WSL integration is off/);
  assert.match(output, /Settings → Resources → WSL integration/);
});

for (const [os, fix] of [
  ['macos', /Quit Docker Desktop/],
  ['linux', /sudo systemctl restart docker/],
]) {
  test(`fails when Docker does not answer in time, with the ${os} restart`, () => {
    const { passed, output } = doctor({
      os,
      commands: { 'docker info --format {{json .}}': answer({ status: null, timedOut: true }) },
    });
    assert.equal(passed, false);
    assert.match(output, /Docker did not answer/);
    assert.match(output, fix);
  });
}

test('fails when the Compose plugin is missing', () => {
  const { passed, output } = doctor({
    os: 'linux',
    commands: { 'docker compose version --short': answer({ status: 1 }) },
  });
  assert.equal(passed, false);
  assert.match(output, /Docker Compose is missing/);
  assert.match(output, /docker-compose-plugin/);
  assert.match(output, /docker-compose-v2/);
});

test('fails when Docker has too little memory on a Mac', () => {
  const { passed, output } = doctor({ commands: dockerInfo({ memory: 1.9 }) });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Docker memory +Docker has 1\.9 GB of memory.*about 3 GB/);
  assert.match(output, /Settings → Resources/);
});

test('passes a Mac whose Docker has 3 GB, since the app runs outside Docker', () => {
  assert.equal(doctor({ commands: dockerInfo({ memory: 3.1 }) }).passed, true);
});

test('asks WSL2 for 6 GB, since one limit covers the containers and the app', () => {
  const { passed, output } = doctor({ os: 'wsl2', commands: dockerInfo({ memory: 3.8 }) });
  assert.equal(passed, false);
  assert.match(output, /WSL2 has 3\.8 GB of memory.*about 6 GB/);
  assert.match(output, /\.wslconfig/);
  assert.match(output, /\[wsl2\]\n +memory=8GB/);
  assert.match(output, /wsl --shutdown/);
});

test('passes WSL2 limited to 6 GB, which reports slightly less', () => {
  assert.equal(doctor({ os: 'wsl2', commands: dockerInfo({ memory: 5.8 }) }).passed, true);
});

test('fails on a computer with 8 GB of memory', () => {
  const { passed, output } = doctor({ totalMemory: 8 * GIB });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Memory +This computer has 8\.0 GB of memory.*at least 16 GB/);
});

test('passes a 16 GB Linux computer, which reports slightly less', () => {
  assert.equal(doctor({ os: 'linux', totalMemory: 15.3 * GIB }).passed, true);
});

test('does not judge the computer by what WSL2 can see of it', () => {
  assert.equal(doctor({ os: 'wsl2', totalMemory: 8 * GIB }).passed, true);
});

test('asks Windows how much memory a WSL2 computer has', () => {
  const { passed, output } = doctor({ os: 'wsl2', commands: { [WINDOWS_MEMORY]: answer({ stdout: `${8 * GIB}\r\n` }) } });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Memory +This computer has 8\.0 GB of memory/);
});

test('warns, without failing, when Windows cannot be asked', () => {
  const { passed, output } = doctor({ os: 'wsl2', commands: { [WINDOWS_MEMORY]: answer({ status: null, missing: true }) } });
  assert.equal(passed, true);
  assert.match(output, /warn +Memory +Could not ask Windows.*at least 16 GB/);
});

test("fails on Linux when Docker's own disk is nearly full", () => {
  const { passed, output } = doctor({
    os: 'linux',
    commands: dockerInfo({ OperatingSystem: 'Ubuntu 24.04', DockerRootDir: '/var/lib/docker' }),
    freeBytes: (path) => (path === '/var/lib/docker' ? 3 * GIB : 200 * GIB),
  });
  assert.equal(passed, false);
  assert.match(output, /3\.0 GB free on Docker's disk/);
});

test('fails when the disk is nearly full, and downloads nothing', () => {
  const { passed, output, calls } = doctor({
    freeBytes: () => 4 * GIB,
    commands: { 'docker image inspect redis:7-alpine': answer({ status: 1 }) },
  });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Disk +4\.0 GB free on this disk.*10 GB/);
  assert.match(output, /skip +Images +needs free disk/);
  assert.deepEqual(pulls(calls), []);
});

test('fails on WSL2 when the Windows drive is nearly full', () => {
  const { passed, output } = doctor({ os: 'wsl2', freeBytes: (path) => (path === '/mnt/c' ? 2 * GIB : 500 * GIB) });
  assert.equal(passed, false);
  assert.match(output, /2\.0 GB free on the Windows C: drive/);
});

test('warns, without failing, about a WSL2 clone on a Windows drive', () => {
  const { passed, output } = doctor({ os: 'wsl2', folder: '/mnt/c/Users/sam/setup-check' });
  assert.equal(passed, true);
  assert.match(output, /warn +Folder.*Windows drive/);
});

test("fails with WSL's network fix when a server on all addresses cannot be reached at 127.0.0.1", () => {
  const { passed, output } = doctor({ os: 'wsl2', commands: { [LOOPBACK]: answer({ stdout: 'ECONNREFUSED\n' }) } });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Network +A server listening on all addresses cannot be reached at 127\.0\.0\.1 \(ECONNREFUSED\)/);
  assert.match(output, /wslinfo --networking-mode/);
  assert.match(output, /Enable-WindowsOptionalFeature -Online -FeatureName Containers-SDN -All/);
});

test('sends a Mac whose local connections are blocked to its firewall, not to WSL', () => {
  const { passed, output } = doctor({ commands: { [LOOPBACK]: answer({ stdout: 'no answer within 3 s\n' }) } });
  assert.equal(passed, false);
  assert.match(output, /cannot be reached at 127\.0\.0\.1 \(no answer within 3 s\)/);
  assert.match(output, /firewall, VPN or security tool/);
  assert.doesNotMatch(output, /Containers-SDN/);
});

test('fails the network check when its probe says nothing', () => {
  const { passed, output } = doctor({ commands: { [LOOPBACK]: answer({ status: null, missing: true }) } });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Network .*\(no answer\)/);
});

test('fails on the wrong Node version', () => {
  const { passed, output } = doctor({ nodeVersion: '20.19.0' });
  assert.equal(passed, false);
  assert.match(output, /FAIL +Node +Node 20\.19\.0 found; the build needs Node 22/);
  assert.match(output, /nvm install 22/);
});

test('fails on the wrong pnpm version', () => {
  const { passed, output } = doctor({ commands: { 'pnpm --version': answer({ stdout: '9.1.0\n' }) } });
  assert.equal(passed, false);
  assert.match(output, /pnpm 9\.1\.0 found; the build uses pnpm 10\.32\.1/);
  assert.match(output, /corepack enable/);
  assert.match(output, /sudo corepack enable/);
});

test('fails when pnpm is not installed', () => {
  const { passed, output } = doctor({ commands: { 'pnpm --version': answer({ status: null, missing: true }) } });
  assert.equal(passed, false);
  assert.match(output, /pnpm is not installed/);
});

for (const [os, reason] of [
  ['windows', /running in Windows itself/],
  ['wsl1', /This is WSL 1/],
]) {
  test(`stops at once on ${os}`, () => {
    const { passed, output, calls } = doctor({ os });
    assert.equal(passed, false);
    assert.match(output, reason);
    assert.deepEqual(calls, []);
  });
}

test('tells the operating systems apart', () => {
  assert.equal(hostOs('darwin', '25.4.0'), 'macos');
  assert.equal(hostOs('linux', '6.8.0-45-generic'), 'linux');
  assert.equal(hostOs('linux', '5.15.153.1-microsoft-standard-WSL2'), 'wsl2');
  assert.equal(hostOs('linux', '4.4.0-19041-Microsoft'), 'wsl1');
  assert.equal(hostOs('win32', '10.0.22631'), 'windows');
});
