# Python sandbox for Redstone chat (`run_python`)

Redstone chat's `run_python` tool runs model-written Python here. The code never runs inside the Redstone web
server (LocalSystem) and never runs as John with access to Windows.

```
chat turn (src/server/agent.ts) ── HTTP 127.0.0.1:3031 + token ──> runner (sandbox/runner.ts, John's user)
   └─ wsl.exe -d redstone-sandbox -u sandbox --exec /usr/local/bin/redstone-run   (script on stdin)
        └─ timeout 10 s · prlimit (1 GB memory, 10 s CPU, 64 processes, 10 MB files, 64 fds)
             └─ bubblewrap: no network, read-only /usr, fresh 64 MB /tmp, seccomp filter · python3 -I -
```

## Pieces

| File | What it is |
|---|---|
| `setup.ps1` | Builds the `redstone-sandbox` distro: a fresh Ubuntu 24.04 on `D:\OLLAMA_HOST\redstone-data\sandbox-distro`, provisioned, then restarted. Run once as John. |
| `provision.sh` | Runs inside the distro as root during setup: installs python3, numpy, sympy, bubblewrap; creates user `sandbox` (uid 47011, no sudo, no login shell); installs the files below. |
| `wsl.conf` | The distro's `/etc/wsl.conf`: no Windows drives, no Windows programs, `sandbox` as the default user. |
| `redstone-run` | `/usr/local/bin/redstone-run` (root-owned): limits, bubblewrap, Python reading the script from stdin. |
| `seccomp.py` | Writes `/usr/local/lib/redstone/seccomp.bpf`, which bubblewrap loads: sockets only for Unix, IPv4, IPv6 and netlink (all empty in the sandbox's network namespace), no io_uring, no 32-bit syscalls. |
| `runner.ts` | The service: `POST /run {code}` with header `x-redstone-runner-key`, at most 2 runs at once (queue of 16), 8 KB per stream, wsl.exe killed at 15 s. Returns `{stdout, stderr, exit_code, timed_out, truncated, ms}`. |
| `start.ps1`, `install-startup.ps1` | Keep the runner running as John (Startup-folder launcher, restart on exit). Log: `~\.redstone\runner\runner.log`. |
| `acceptance.ts` | The acceptance tests, sent to the running service: `node sandbox/acceptance.ts` (`ACCEPT_RESTART=1` also times a distro restart). |

The token is random on every start and lives only in `D:\OLLAMA_HOST\redstone-data\runner.json` (the same
handshake the Code agent host uses with `agent.json`); the Redstone server reads it from there.

## Things found while testing (Dec 5, 2026)

- **AF_VSOCK reaches Windows.** A network namespace doesn't cover vsock, and in WSL2 it connects to the Windows
  host (WSL's own channel). Blocked by the seccomp filter (`Address family not supported`).
- **The nproc limit is per uid across all distros.** Every WSL distro shares one kernel; as uid 1000 the sandbox
  user shared its 64-process budget with John's own user in the other distros and couldn't fork. It's uid 47011.
- **A stopped distro takes 60 s to start again on this PC** (WSL waits for the old instance to exit; the disk is
  in the file-backed D: drive). The runner keeps the distro up with `sleep infinity` as `sandbox` and waits for
  the distro before a run instead of failing it. A first start after a reboot takes about half a second.
- **Both time limits report exit code 9**: `timeout -s KILL` kills itself too, and wsl.exe reports a process
  killed by a signal as the signal number. The runner counts 9 (and 124, 137, 152) after 9 s as a timeout.

## Rebuilding the distro

`wsl --unregister redstone-sandbox` deletes it (ask John first), then run `setup.ps1` again.
