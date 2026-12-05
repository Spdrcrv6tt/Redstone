#!/bin/sh
# One-time setup of the redstone-sandbox WSL distro. setup.ps1 runs it as root while the distro can still see
# D: (this script installs a wsl.conf that turns that off). After it, nothing in the distro needs the network.
set -eu
HERE=$(dirname "$0")
export DEBIAN_FRONTEND=noninteractive

apt-get update -q
apt-get install -y -q --no-install-recommends python3 python3-numpy python3-sympy bubblewrap
apt-get clean
rm -rf /var/lib/apt/lists/*

# The user model-written code runs as: no password, no sudo, no extra groups, no login shell. Its uid is unique
# across WSL (every distro shares one kernel, and the nproc limit counts per uid: as uid 1000 it would share the
# budget with John's own user in the other distros).
if ! id sandbox >/dev/null 2>&1; then
  groupadd --gid 47011 sandbox
  useradd --uid 47011 --gid 47011 --create-home --shell /usr/sbin/nologin sandbox
fi
passwd -l sandbox >/dev/null
for g in sudo adm admin wheel; do gpasswd -d sandbox "$g" >/dev/null 2>&1 || true; done

# The seccomp filter the run script hands to bubblewrap (sockets beyond the namespaced families, io_uring).
python3 "$HERE/seccomp.py" /usr/local/lib/redstone/seccomp.bpf

# The run script, owned by root and not writable by sandbox. CRs are stripped in case git checked it out with CRLF.
tr -d '\r' < "$HERE/redstone-run" > /usr/local/bin/redstone-run
chown root:root /usr/local/bin/redstone-run
chmod 0755 /usr/local/bin/redstone-run

tr -d '\r' < "$HERE/wsl.conf" > /etc/wsl.conf
chown root:root /etc/wsl.conf
chmod 0644 /etc/wsl.conf

echo "python: $(python3 --version)"
echo "bwrap: $(bwrap --version)"
echo "numpy: $(python3 -c 'import numpy; print(numpy.__version__)')"
echo "sympy: $(python3 -c 'import sympy; print(sympy.__version__)')"
echo "sandbox: $(id sandbox)"
ls -l /usr/local/bin/redstone-run
