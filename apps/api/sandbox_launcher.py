"""Launch one untrusted process inside the CodeBeacon sandbox.

This script is executed by ``sandbox.py`` as a short-lived helper process
(``python3 -I -S sandbox_launcher.py '<json config>'``) instead of using a
``preexec_fn``, which is unsafe in a multi-threaded server. It runs with the
API server's privileges, prepares the sandbox and then ``exec``s into it, so
nothing of the launcher itself remains once user code starts.

Steps, in order:
  1. Open every bind-mount source as an O_PATH file descriptor while we still
     have the server's privileges (so toolchains under e.g. /root/.rustup can
     be mounted even though the sandbox user cannot traverse /root).
  2. Apply POSIX resource limits (CPU, data segment, stack, file size, fds,
     process count, no core dumps).
  3. Drop to an unprivileged uid/gid when running as root.
  4. ``exec`` bubblewrap, which builds fresh user/pid/net/ipc/uts/mount
     namespaces with a minimal read-only filesystem, or, in the explicitly
     allowed unisolated fallback, ``exec`` the program directly.

It deliberately imports only the standard library and must work with ``-S``.
"""

import ctypes
import json
import os
import resource
import sys

CLONE_NEWUSER = 0x10000000
CLONE_NEWNET = 0x40000000


def _unshare(flags: int) -> bool:
    try:
        if hasattr(os, "unshare"):  # Python 3.12+
            os.unshare(flags)
            return True
        libc = ctypes.CDLL(None, use_errno=True)
        return libc.unshare(flags) == 0
    except Exception:
        return False


def _set_limit(kind: int, soft: int, hard: int) -> None:
    try:
        resource.setrlimit(kind, (soft, hard))
    except (ValueError, OSError):
        pass


def main() -> None:
    cfg = json.loads(sys.argv[1])
    limits = cfg["limits"]
    drop_to = cfg.get("drop_to")
    bwrap = cfg.get("bwrap")
    will_drop = bool(drop_to) and os.geteuid() == 0

    bwrap_args = []
    if bwrap:
        for src, dest, mode in cfg["binds"]:
            fd = os.open(src, os.O_PATH)
            os.set_inheritable(fd, True)
            flag = "--bind-fd" if mode == "rw" else "--ro-bind-fd"
            bwrap_args += [flag, str(fd), dest]
        for target, link in cfg.get("symlinks", []):
            bwrap_args += ["--symlink", target, link]

    cpu = int(limits["cpu"])
    _set_limit(resource.RLIMIT_CPU, cpu, cpu + 1)  # SIGXCPU first, SIGKILL 1s later
    _set_limit(resource.RLIMIT_DATA, limits["data"], limits["data"])
    _set_limit(resource.RLIMIT_STACK, limits["stack"], limits["stack"])
    _set_limit(resource.RLIMIT_FSIZE, limits["fsize"], limits["fsize"])
    _set_limit(resource.RLIMIT_NOFILE, limits["nofile"], limits["nofile"])
    _set_limit(resource.RLIMIT_CORE, 0, 0)
    if will_drop:
        # RLIMIT_NPROC is counted per real uid, so it is only meaningful once we
        # run as the dedicated sandbox user (root is exempt from it anyway).
        _set_limit(resource.RLIMIT_NPROC, limits["nproc"], limits["nproc"])

    netns = False
    if not bwrap and cfg.get("try_netns") and will_drop:
        # Best effort for the unisolated fallback: a privileged process can
        # create a network namespace directly...
        netns = _unshare(CLONE_NEWNET)

    if will_drop:
        uid, gid = drop_to
        os.setgroups([])
        os.setresgid(gid, gid, gid)
        os.setresuid(uid, uid, uid)

    env = cfg["env"]
    argv = cfg["argv"]

    if bwrap:
        full = [
            bwrap,
            "--unshare-all",
            "--unshare-user",
            "--disable-userns",
            "--die-with-parent",
            "--new-session",
            "--cap-drop", "ALL",
            "--hostname", "sandbox",
            "--clearenv",
            "--proc", "/proc",
            "--dev", "/dev",
            "--tmpfs", "/tmp",
            *bwrap_args,
            "--chdir", cfg["cwd"],
        ]
        for key, value in env.items():
            full += ["--setenv", key, value]
        full += ["--", *argv]
        os.execv(bwrap, full)

    # Unisolated fallback (only used when SANDBOX_ALLOW_UNISOLATED=1).
    if cfg.get("try_netns") and not netns:
        # ...an unprivileged one needs a user namespace first.
        _unshare(CLONE_NEWUSER | CLONE_NEWNET)
    os.chdir(cfg["cwd"])
    os.execve(argv[0], argv, env)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:  # exec failed or bad config: report and exit 127
        sys.stderr.write(f"[sandbox] failed to start: {exc}\n")
        sys.stderr.flush()
        os._exit(127)
