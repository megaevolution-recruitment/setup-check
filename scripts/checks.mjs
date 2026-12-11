export const IMAGES = ['postgres:17-alpine', 'redis:7-alpine', 'axllent/mailpit:v1.27'];

const NODE_MAJOR = 22;
const GIB = 1024 ** 3;
const DISK_GB = 10;

// A "16 GB" computer, or a limit set to "6 GB", reports a little less, so each floor sits under what we ask for.
const COMPUTER_MEMORY = { ask: 16, floor: 14 };
// The three containers. On macOS and Linux the app itself runs outside Docker.
const CONTAINER_MEMORY = { ask: 3, floor: 2.5 };
// On WSL2 one memory limit covers the containers and the app together.
const WSL_MEMORY = { ask: 6, floor: 5.5 };

const ok = (name, detail) => ({ status: 'ok', name, detail });
const warn = (name, detail, fix) => ({ status: 'warn', name, detail, fix });
const fail = (name, detail, fix) => ({ status: 'fail', name, detail, fix });
const skip = (name, detail) => ({ status: 'skip', name, detail });

const gb = (bytes) => `${(bytes / GIB).toFixed(1)} GB`;
const firstLine = (text) => text.trim().split('\n')[0];

export function hostOs(platform, release) {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  if (!/microsoft/i.test(release)) return 'linux';
  return release.endsWith('-Microsoft') ? 'wsl1' : 'wsl2';
}

/** Prints every check and returns whether the computer is ready. */
export function runDoctor(system) {
  const results = [];
  const report = (result) => {
    results.push(result);
    system.print(formatResult(result));
  };
  system.print('Pitchmill setup check\n');

  const unsupported = checkOperatingSystem(system);
  if (unsupported) report(unsupported);
  else runChecks(system, report);

  const problems = results.filter((result) => result.status === 'fail').length;
  system.print(formatSummary(problems));
  return problems === 0;
}

function runChecks(system, report) {
  if (system.os === 'wsl2' && system.folder.startsWith('/mnt/')) report(windowsDriveWarning());
  report(checkNode(system));
  report(checkPnpm(system));
  report(checkComputerMemory(system));
  report(checkLocalNetwork(system));
  const docker = checkDocker(system);
  const disk = checkDisk(system, docker.info);
  report(disk);
  report(docker.result);
  report(checkDockerMemory(system, docker.info));
  report(checkImages(system, docker.info, disk));
}

function formatResult({ status, name, detail, fix }) {
  const label = { ok: 'ok  ', warn: 'warn', fail: 'FAIL', skip: 'skip' }[status];
  const line = `  ${label}  ${name.padEnd(14)} ${detail}`;
  if (!fix) return line;
  return `${line}\n        Fix: ${fix.replaceAll('\n', '\n             ')}`;
}

function formatSummary(problems) {
  if (problems === 0) return '\nPASS  This computer is ready for the build.';
  const count = problems === 1 ? '1 problem' : `${problems} problems`;
  return `\nFAIL  ${count} above. Fix and run \`pnpm doctor\` again.\n      Stuck? Reply to your invitation email and paste this whole output.`;
}

function checkOperatingSystem({ os }) {
  if (os === 'windows') {
    return fail(
      'System',
      'You are running in Windows itself.',
      'Open your WSL2 Linux terminal (for example Ubuntu), clone this repo there and run it again.',
    );
  }
  if (os === 'wsl1') {
    return fail(
      'System',
      'This is WSL 1; Docker needs WSL 2.',
      'In PowerShell: wsl --set-version <your distro> 2',
    );
  }
  return null;
}

function windowsDriveWarning() {
  return warn(
    'Folder',
    'This clone is on a Windows drive, which makes everything several times slower.',
    'Clone into your Linux home folder (cd ~) for the build.',
  );
}

function checkNode({ nodeVersion }) {
  if (Number(nodeVersion.split('.')[0]) === NODE_MAJOR) return ok('Node', nodeVersion);
  return fail(
    'Node',
    `Node ${nodeVersion} found; the build needs Node ${NODE_MAJOR}.`,
    `Install Node ${NODE_MAJOR} (with nvm: nvm install ${NODE_MAJOR} && nvm use ${NODE_MAJOR}), then run: corepack enable`,
  );
}

function checkPnpm({ run, wantedPnpm }) {
  const answer = run('pnpm', ['--version']);
  const found = answer.stdout.trim();
  if (answer.status === 0 && found === wantedPnpm) return ok('pnpm', found);
  const detail = answer.missing
    ? 'pnpm is not installed.'
    : `pnpm ${found || '(unknown version)'} found; the build uses pnpm ${wantedPnpm}.`;
  return fail(
    'pnpm',
    detail,
    'Run: corepack enable (if it says permission denied: sudo corepack enable)\nThen run this again from this folder.',
  );
}

function checkComputerMemory(system) {
  const memory = system.os === 'wsl2' ? windowsMemory(system) : system.totalMemory;
  if (memory === null) {
    return warn('Memory', `Could not ask Windows; the build needs a computer with at least ${COMPUTER_MEMORY.ask} GB.`);
  }
  if (memory >= COMPUTER_MEMORY.floor * GIB) return ok('Memory', `${gb(memory)} in this computer`);
  return fail(
    'Memory',
    `This computer has ${gb(memory)} of memory; the build needs at least ${COMPUTER_MEMORY.ask} GB.`,
    'Use a computer with enough memory, or reply to your invitation email before you start.',
  );
}

/** WSL2 only sees its own share of the computer's memory, so this asks Windows for the whole. */
function windowsMemory({ run }) {
  const answer = run('powershell.exe', [
    '-NoProfile',
    '-Command',
    '(Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory',
  ]);
  return answer.status === 0 ? Number(answer.stdout.trim()) || null : null;
}

/** The build's API listens on every address and its tests connect to 127.0.0.1; both must meet. */
function checkLocalNetwork({ os, run }) {
  const answer = run('node', ['scripts/loopback.mjs']);
  const reason = firstLine(answer.stdout) || firstLine(answer.stderr) || 'no answer';
  if (reason === 'ok') return ok('Network', 'local servers answer at 127.0.0.1');
  return fail(
    'Network',
    `A server listening on all addresses cannot be reached at 127.0.0.1 (${reason}), so the build's tests would fail.`,
    os === 'wsl2' ? wslNetworkFix() : 'A firewall, VPN or security tool is blocking local connections. Allow them, then run this again.',
  );
}

function wslNetworkFix() {
  return (
    'WSL has likely fallen back to its limited network mode: `wslinfo --networking-mode` prints consomme,\n' +
    'and starting WSL may have said "falling back to networkingMode Consomme". To fix it, in PowerShell as administrator:\n' +
    'Enable-WindowsOptionalFeature -Online -FeatureName Containers-SDN -All\n' +
    'Then restart Windows and run this again.'
  );
}

function checkDisk({ os, folder, freeBytes }, info) {
  const drives = [{ path: folder, label: 'this disk' }];
  // WSL2's own disk is virtual; it can only grow as far as the Windows drive behind it.
  if (os === 'wsl2') drives.push({ path: '/mnt/c', label: 'the Windows C: drive' });
  // On Linux, images and database files can sit on another partition than the clone.
  if (os === 'linux' && info?.DockerRootDir) drives.push({ path: info.DockerRootDir, label: "Docker's disk" });

  const measured = drives
    .map((drive) => ({ ...drive, free: freeBytes(drive.path) }))
    .filter((drive) => drive.free !== null);
  const [fullest] = measured.sort((a, b) => a.free - b.free);
  if (!fullest) return warn('Disk', `Could not read the free disk space. You need ${DISK_GB} GB.`);

  if (fullest.free >= DISK_GB * GIB) return ok('Disk', `${gb(fullest.free)} free`);
  return fail(
    'Disk',
    `${gb(fullest.free)} free on ${fullest.label}; you need ${DISK_GB} GB.`,
    'Free up some space. `docker system df` shows what Docker holds.',
  );
}

/** `info` is Docker's description of itself, or null when Docker does not answer. */
function checkDocker(system) {
  const answer = system.run('docker', ['info', '--format', '{{json .}}']);
  const info = answer.status === 0 ? parseJson(answer.stdout) : null;
  if (!info?.ServerVersion) return { info: null, result: explainNoDocker(system, answer) };
  return { info, result: checkCompose(system, info) };
}

function checkCompose({ os, run }, info) {
  const compose = run('docker', ['compose', 'version', '--short']);
  if (compose.status === 0) {
    return ok('Docker', `engine ${info.ServerVersion}, Compose ${compose.stdout.trim()}`);
  }
  const fix =
    os === 'linux'
      ? "Run: sudo apt-get install docker-compose-plugin\n(with Ubuntu's own docker.io package: sudo apt-get install docker-compose-v2)"
      : 'Update Docker Desktop, which includes Compose.';
  return fail('Docker', 'Docker Compose is missing (`docker compose` does not work).', fix);
}

function explainNoDocker({ os, env }, answer) {
  // Only what Docker says went wrong: its JSON also carries unrelated errors, such as a broken CLI plugin's.
  const info = parseJson(answer.stdout);
  const said = [answer.stderr, ...(info ? (info.ServerErrors ?? []) : [answer.stdout])].join('\n');

  if (/could not be found in this WSL ?2 distro/i.test(said)) {
    return fail('Docker', "Docker Desktop's WSL integration is off for this distro.", wslIntegrationFix());
  }
  if (answer.missing) return fail('Docker', 'Docker is not installed (no `docker` command).', installFix(os));
  if (answer.timedOut) {
    return fail('Docker', 'Docker did not answer within a minute.', restartFix(os));
  }
  if (/permission denied/i.test(said)) {
    return fail('Docker', 'Your user is not allowed to use Docker (permission denied).', permissionFix(os));
  }
  const reason = firstLine(answer.stderr || info?.ServerErrors?.[0] || 'no answer');
  const host = env.DOCKER_HOST
    ? `\nDOCKER_HOST is set to ${env.DOCKER_HOST}. Unset it if you did not mean that: unset DOCKER_HOST`
    : '';
  return fail('Docker', `Docker is not running (${reason}).`, `${startFix(os)}${host}`);
}

function wslIntegrationFix() {
  return 'In Windows: Docker Desktop → Settings → Resources → WSL integration, turn on this distro, Apply & restart.';
}

function startFix(os) {
  if (os === 'macos') return 'Open Docker Desktop (or OrbStack, or run `colima start`) and wait until it is running.';
  if (os === 'linux') return 'Run: sudo systemctl start docker (or open Docker Desktop).';
  return `Start Docker Desktop in Windows.\n${wslIntegrationFix()}`;
}

function restartFix(os) {
  if (os === 'linux') return 'Run: sudo systemctl restart docker (or restart Docker Desktop).';
  return 'Quit Docker Desktop (or your Docker app), open it again and wait until it is running.';
}

function permissionFix(os) {
  if (os === 'macos') {
    return 'Open Docker Desktop from your own user account. `docker context ls` shows which Docker you are talking to.';
  }
  return 'Run: sudo usermod -aG docker $USER\nThen log out and back in (WSL2: run `wsl --shutdown` in PowerShell).';
}

function installFix(os) {
  if (os === 'macos') return 'Install Docker Desktop (https://docs.docker.com/desktop/) and open it.';
  if (os === 'linux') return 'Install Docker Engine with the Compose plugin: https://docs.docker.com/engine/install/';
  return `Install Docker Desktop in Windows (https://docs.docker.com/desktop/).\n${wslIntegrationFix()}`;
}

function checkDockerMemory({ os }, info) {
  const name = 'Docker memory';
  if (!info) return skip(name, 'needs Docker');
  const need = os === 'wsl2' ? WSL_MEMORY : CONTAINER_MEMORY;
  if (info.MemTotal >= need.floor * GIB) return ok(name, gb(info.MemTotal));

  if (os === 'wsl2') {
    return fail(
      name,
      `WSL2 has ${gb(info.MemTotal)} of memory; the containers and the app together need about ${need.ask} GB.`,
      'In Windows, put these two lines in %UserProfile%\\.wslconfig (create the file if needed):\n' +
        '[wsl2]\nmemory=8GB\n' +
        'Then run `wsl --shutdown` in PowerShell and start Docker Desktop again.',
    );
  }
  return fail(
    name,
    `Docker has ${gb(info.MemTotal)} of memory; its containers need about ${need.ask} GB.`,
    'Docker Desktop → Settings → Resources → Memory limit: 4 GB or more, then Apply & restart.\n' +
      '(OrbStack: Settings → System. Colima: colima stop && colima start --memory 4)',
  );
}

function checkImages(system, info, disk) {
  if (!info) return skip('Images', 'needs Docker');
  if (disk.status === 'fail') return skip('Images', 'needs free disk space first');

  for (const image of IMAGES) {
    if (system.run('docker', ['image', 'inspect', image]).status === 0) continue;
    system.print(`        downloading ${image} ...`);
    const pull = system.run('docker', ['pull', image], { showProgress: true });
    if (pull.status !== 0) return explainFailedPull(image, pull);
  }
  return ok('Images', IMAGES.join(', '));
}

function explainFailedPull(image, { stderr }) {
  const credentials = stderr.split('\n').find((line) => /credential/i.test(line));
  const reason = credentials?.trim() || firstLine(stderr) || 'docker gave no reason';
  return fail('Images', `Could not download ${image}: ${reason}`, failedPullFix(reason));
}

function failedPullFix(reason) {
  if (/credential/i.test(reason)) {
    return (
      "This is Docker's saved sign-in, not your network: Docker could not use the credential store named by\n" +
      '"credsStore" in ~/.docker/config.json. Run this from a terminal in your own desktop session, not over SSH\n' +
      'or a remote login. If it says a docker-credential program was not found, remove that "credsStore" line.'
    );
  }
  if (/toomanyrequests|rate limit/i.test(reason)) {
    return 'Docker Hub limits anonymous downloads. Run `docker login` with a free account, or wait an hour.';
  }
  if (/no space left/i.test(reason)) return "Docker's own disk is full. `docker system df` shows what it holds.";
  return 'Check your internet connection, and any VPN or proxy, then run this again.';
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
