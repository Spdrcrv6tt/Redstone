#!/usr/bin/env python3
"""Writes the seccomp filter redstone-run hands to bubblewrap (--seccomp), as a raw classic-BPF program.

Why: a network namespace doesn't cover every socket family. In WSL2, AF_VSOCK reaches the Windows host (it's how
WSL itself talks to Windows), and from inside bubblewrap a script could connect to it (Dec 5, 2026 acceptance
test). So sockets are limited to the families the empty network namespace already contains (Unix, IPv4, IPv6,
netlink); anything else gets EAFNOSUPPORT. io_uring is refused too, since it can open sockets without the socket
syscall. Other architectures' syscall tables (32-bit, x32) end the process.

Usage, as root inside the distro: python3 seccomp.py [/usr/local/lib/redstone/seccomp.bpf]
"""
import os
import struct
import sys

LD_W_ABS = 0x20  # BPF_LD | BPF_W | BPF_ABS
JEQ = 0x15  # BPF_JMP | BPF_JEQ | BPF_K
JGE = 0x35  # BPF_JMP | BPF_JGE | BPF_K
RET = 0x06  # BPF_RET | BPF_K

ALLOW = 0x7FFF0000
KILL_PROCESS = 0x80000000
ERRNO = 0x00050000
EAFNOSUPPORT = 97
ENOSYS = 38

AUDIT_ARCH_X86_64 = 0xC000003E
X32_BIT = 0x40000000
NR_SOCKET = 41
NR_IO_URING = (425, 426, 427)  # setup, enter, register
FAMILIES = (1, 2, 10, 16)  # AF_UNIX, AF_INET, AF_INET6, AF_NETLINK

# struct seccomp_data: int nr (0), u32 arch (4), u64 ip (8), u64 args[6] (16, 24, ...); args[0]'s low word is at 16.
prog = [
    (LD_W_ABS, 0, 0, 4),  # 0  arch
    (JEQ, 1, 0, AUDIT_ARCH_X86_64),  # 1  x86-64? skip the kill
    (RET, 0, 0, KILL_PROCESS),  # 2
    (LD_W_ABS, 0, 0, 0),  # 3  syscall number
    (JGE, 0, 1, X32_BIT),  # 4  x32 ABI? kill
    (RET, 0, 0, KILL_PROCESS),  # 5
    (JEQ, 0, 7, NR_SOCKET),  # 6  socket(): check the family, else go to 14
    (LD_W_ABS, 0, 0, 16),  # 7  family
    (JEQ, 4, 0, FAMILIES[0]),  # 8  -> 13 allow
    (JEQ, 3, 0, FAMILIES[1]),  # 9  -> 13
    (JEQ, 2, 0, FAMILIES[2]),  # 10 -> 13
    (JEQ, 1, 0, FAMILIES[3]),  # 11 -> 13
    (RET, 0, 0, ERRNO | EAFNOSUPPORT),  # 12 any other family
    (RET, 0, 0, ALLOW),  # 13
    (JEQ, 3, 0, NR_IO_URING[0]),  # 14 -> 18
    (JEQ, 2, 0, NR_IO_URING[1]),  # 15 -> 18
    (JEQ, 1, 0, NR_IO_URING[2]),  # 16 -> 18
    (RET, 0, 0, ALLOW),  # 17 everything else
    (RET, 0, 0, ERRNO | ENOSYS),  # 18 io_uring
]

out = sys.argv[1] if len(sys.argv) > 1 else "/usr/local/lib/redstone/seccomp.bpf"
os.makedirs(os.path.dirname(out), exist_ok=True)
with open(out, "wb") as fh:
    for code, jt, jf, k in prog:
        fh.write(struct.pack("<HBBI", code, jt, jf, k))
os.chmod(out, 0o644)
print(f"wrote {out}: {len(prog)} instructions")
