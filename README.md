# Pitchmill setup check

Run this on the computer you will use for the build, before you start it. It checks your tools and
downloads the Docker images, so neither uses up your working time. Allow half an hour in case
something needs fixing. This repo holds no part of the build itself.

## What you need

- macOS, Linux, or Windows with WSL2, on a computer with at least 16 GB of memory
- Node 22 (see `.nvmrc`)
- pnpm 10.32.1, which corepack installs for you
- Docker: Docker Desktop, or Docker Engine with the Compose plugin on Linux
- 10 GB of free disk space

## Run it

In this folder:

```bash
corepack enable
```

```bash
pnpm doctor
```

There is nothing to install first. If corepack asks to download pnpm, say yes. If it fails with
`Cannot find matching keyid`, run `npm install -g corepack@latest` and try again. If either command
says permission denied (a system-wide Node), run it with `sudo`.

## What a pass looks like

```text
Pitchmill setup check

  ok    Node           22.23.2
  ok    pnpm           10.32.1
  ok    Memory         16.0 GB in this computer
  ok    Network        local servers answer at 127.0.0.1
  ok    Disk           120.4 GB free
  ok    Docker         engine 29.2.0, Compose 5.0.2
  ok    Docker memory  7.7 GB
  ok    Images         postgres:17-alpine, redis:7-alpine, axllent/mailpit:v1.27

PASS  This computer is ready for the build.
```

Your versions and numbers will differ. What matters is the last line, `PASS`. The first run takes
longer while the images download. If `pnpm doctor` prints nothing at all, run `pnpm run doctor`.

## If it fails

Every `FAIL` line says what is wrong, and the `Fix:` under it says what to do. Fix it and run
`pnpm doctor` again; it is safe to run as often as you like. If you are stuck, reply to your
invitation email and paste the whole output. We sort it out with you before your time starts.

## Windows

Do everything inside your WSL2 Linux terminal (for example Ubuntu), not PowerShell:

1. Install Node 22 inside Linux, not only in Windows.
2. In Docker Desktop, open **Settings → Resources → WSL integration** and turn on your distro.
3. Clone into your Linux home folder (`cd ~`), not under `/mnt/c`, which is much slower.
4. WSL2 needs at least 6 GB of memory. To set the limit, put this in `%UserProfile%\.wslconfig` in
   Windows, run `wsl --shutdown` in PowerShell, and start Docker Desktop again:

```ini
[wsl2]
memory=8GB
```
