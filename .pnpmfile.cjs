// `pnpm doctor` is also a pnpm built-in, which prints nothing and exits 0: it would read as a pass.
// A script cannot override it, but pnpm loads this file before running any command.
const command = process.argv.slice(2).find((arg) => !arg.startsWith('-'));

if (command === 'doctor') {
  const { spawnSync } = require('node:child_process');
  const { join } = require('node:path');
  // The `node` on PATH, which is the one the build will use, not whatever runs pnpm.
  const result = spawnSync('node', [join(__dirname, 'scripts', 'doctor.mjs')], { stdio: 'inherit' });
  if (result.error) console.error('Node 22 is not installed. Install it, then run `pnpm doctor` again.');
  process.exit(result.status ?? 1);
}
