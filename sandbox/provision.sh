#!/bin/sh
# Setup of the redstone-sandbox WSL distro, run as root. setup.ps1 runs it once while the distro can still see D:
# (this script installs a wsl.conf that turns that off); update.ps1 runs it again later from a copy piped in over
# stdin. After it, nothing in the distro needs the network.
set -eu
HERE=$(dirname "$0")
export DEBIAN_FRONTEND=noninteractive

# Python with numpy and sympy for checking work; matplotlib, shapely, ezdxf, cairosvg, Pillow and graphviz for
# drawings, charts and diagrams (the files a script saves come back to the chat).
apt-get update -q
apt-get install -y -q --no-install-recommends python3 python3-numpy python3-sympy bubblewrap \
  python3-matplotlib python3-shapely python3-ezdxf python3-cairosvg python3-pil python3-graphviz graphviz \
  fonts-dejavu-core fontconfig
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

# Root-owned files the sandbox user can't change. CRs are stripped in case git checked them out with CRLF.
install_file() { tr -d '\r' < "$1" > "$2"; chown root:root "$2"; chmod "$3" "$2"; }
mkdir -p /usr/local/lib/redstone
install_file "$HERE/redstone-run" /usr/local/bin/redstone-run 0755
install_file "$HERE/launch.py" /usr/local/lib/redstone/launch.py 0644
# The drawing kit, importable as `rsdraw` by every script.
SITE=$(python3 -c 'import sys; print(f"/usr/local/lib/python3.{sys.version_info.minor}/dist-packages")')
mkdir -p "$SITE"
install_file "$HERE/rsdraw.py" "$SITE/rsdraw.py" 0644
install_file "$HERE/wsl.conf" /etc/wsl.conf 0644

# Font caches, built once here and copied into each run (building them takes seconds, and /tmp starts empty).
fc-cache -f >/dev/null
rm -rf /usr/local/lib/redstone/cache
mkdir -p /usr/local/lib/redstone/cache/matplotlib /usr/local/lib/redstone/cache/xdg
MPLCONFIGDIR=/usr/local/lib/redstone/cache/matplotlib XDG_CACHE_HOME=/usr/local/lib/redstone/cache/xdg MPLBACKEND=Agg HOME=/tmp \
  python3 -c 'import matplotlib.pyplot as plt; plt.figure(); plt.text(0, 0, "x"); plt.savefig("/dev/null", format="png"); import ezdxf; from ezdxf.fonts import fonts; fonts.font_manager' 2>&1 | tail -3 || true
chmod -R a+rX /usr/local/lib/redstone

echo "python: $(python3 --version)"
echo "bwrap: $(bwrap --version)"
python3 -c 'import numpy, sympy, matplotlib, shapely, ezdxf, cairosvg, PIL, graphviz; print("numpy", numpy.__version__, "| sympy", sympy.__version__, "| matplotlib", matplotlib.__version__, "| shapely", shapely.__version__, "| ezdxf", ezdxf.__version__, "| cairosvg", cairosvg.__version__, "| Pillow", PIL.__version__, "| graphviz", graphviz.__version__)'
echo "dot: $(dot -V 2>&1)"
echo "sandbox: $(id sandbox)"
ls -l /usr/local/bin/redstone-run /usr/local/lib/redstone "$SITE/rsdraw.py"
