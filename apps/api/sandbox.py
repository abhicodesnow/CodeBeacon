"""Resource-capped, isolated code execution for the /execute endpoint.

Every compile and run step goes through ``sandbox_launcher.py`` and, when it
is available, bubblewrap (``bwrap``), which gives each step:

* no network (fresh network namespace),
* no view of the host filesystem except read-only toolchains and a private
  writable ``/box`` working directory,
* its own PID namespace (killing it reaps every process it forked),
* an empty environment (server secrets such as GROQ_API_KEY never leak),
* an unprivileged uid when the API runs as root, plus CPU / memory /
  output-size / fd / process-count rlimits.

Execution is fully async (``asyncio`` subprocesses), so a running program
never blocks the API's event loop, and concurrency is capped by a semaphore.

If bubblewrap is missing or cannot create namespaces, /execute is refused
with a clear error unless ``SANDBOX_ALLOW_UNISOLATED=1`` is set for trusted
local development.
"""

from __future__ import annotations

import asyncio
import glob
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

MB = 1024 * 1024
LAUNCHER = Path(__file__).with_name("sandbox_launcher.py")
SANDBOX_UID_GID = (65534, 65534)  # nobody:nogroup
BOX = "/box"
OUTPUT_LIMIT_CHARS = 64 * 1024

MAX_CONCURRENT = int(os.getenv("SANDBOX_MAX_CONCURRENT", "4"))
QUEUE_WAIT_S = float(os.getenv("SANDBOX_QUEUE_WAIT_SECONDS", "10"))


def _env_flag(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


class SandboxUnavailable(Exception):
    """Raised when isolation cannot be guaranteed and fallback is not allowed."""


class SandboxBusy(Exception):
    """Raised when all execution slots stay busy for too long."""


@dataclass(frozen=True)
class Limits:
    cpu_s: int
    wall_s: float
    data_bytes: int
    stack_bytes: int
    fsize_bytes: int
    nofile: int = 256
    nproc: int = 256

    def launcher_dict(self) -> dict:
        return {
            "cpu": self.cpu_s,
            "data": self.data_bytes,
            "stack": self.stack_bytes,
            "fsize": self.fsize_bytes,
            "nofile": self.nofile,
            "nproc": self.nproc,
        }


# RLIMIT_DATA (heap + private writable mappings) is used as the memory cap
# instead of RLIMIT_AS: the JVM and V8 reserve gigabytes of *virtual* address
# space at startup, so an address-space cap stops them from booting at all.
# For the JVM/V8 the real heap is capped by -Xmx / --max-old-space-size; the
# larger RLIMIT_DATA only has to fit reserved thread stacks and code caches.
RUN_LIMITS = Limits(cpu_s=3, wall_s=5.0, data_bytes=256 * MB, stack_bytes=128 * MB, fsize_bytes=4 * MB)
RUN_LIMITS_VM = Limits(cpu_s=4, wall_s=6.0, data_bytes=1536 * MB, stack_bytes=16 * MB, fsize_bytes=4 * MB)
COMPILE_LIMITS = Limits(cpu_s=15, wall_s=20.0, data_bytes=2048 * MB, stack_bytes=64 * MB, fsize_bytes=64 * MB)

JVM_RUN_FLAGS = ["-Xmx256m", "-Xss32m", "-XX:MaxDirectMemorySize=64m", "-XX:+UseSerialGC", "-XX:-UsePerfData", "-Xshare:auto"]
JVM_COMPILE_FLAGS = ["-J-Xmx512m", "-J-XX:+UseSerialGC", "-J-XX:TieredStopAtLevel=1", "-J-XX:-UsePerfData"]


@dataclass(frozen=True)
class LanguageSpec:
    source: str
    compile: Optional[list[str]]  # first element is a tool name resolved on the host
    run: list[str]
    run_limits: Limits


LANGUAGES: dict[str, LanguageSpec] = {
    "cpp": LanguageSpec(
        source="main.cpp",
        compile=["g++", "-O2", "-std={cpp_std}", "-pipe", "main.cpp", "-o", "main.out"],
        run=["./main.out"],
        run_limits=RUN_LIMITS,
    ),
    "py": LanguageSpec(source="main.py", compile=None, run=["python3", "-I", "main.py"], run_limits=RUN_LIMITS),
    "js": LanguageSpec(
        source="main.js",
        compile=None,
        run=["node", "--max-old-space-size=256", "main.js"],
        run_limits=RUN_LIMITS_VM,
    ),
    "rs": LanguageSpec(
        source="main.rs",
        compile=["rustc", "-O", "--edition", "2021", "-o", "main.out", "main.rs"],
        run=["./main.out"],
        run_limits=RUN_LIMITS,
    ),
    "java": LanguageSpec(
        source="Main.java",
        compile=["javac", *JVM_COMPILE_FLAGS, "Main.java"],
        run=["java", *JVM_RUN_FLAGS, "-cp", ".", "Main"],
        run_limits=RUN_LIMITS_VM,
    ),
}

CPP_STANDARDS = ("c++17", "c++20", "c++23")
DEFAULT_CPP_STD = "c++20"

# How to ask each toolchain for its version (run on the host, once).
VERSION_COMMANDS = {
    "cpp": ("g++", ["--version"]),
    "py": ("python3", ["--version"]),
    "js": ("node", ["--version"]),
    "rs": ("rustc", ["--version"]),
    "java": ("java", ["--version"]),
}

SYSTEM_RO_DIRS = ["/usr"]
MERGED_USR_LINKS = ["/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"]
ETC_RO_PATHS = [
    "/etc/alternatives",  # e.g. cc -> gcc, used by rustc as linker
    "/etc/ld.so.cache",
    "/etc/ld.so.conf",
    "/etc/ld.so.conf.d",
    "/etc/localtime",
]
ETC_RO_GLOBS = ["/etc/java-*"]  # JVM config (conf/ symlinks point here)
BASE_PATH = "/usr/local/bin:/usr/bin:/bin"


def _world_traversable(path: str) -> bool:
    """True if an unprivileged user can reach ``path`` (every ancestor is o+x)."""
    current = os.path.dirname(os.path.abspath(path))
    while True:
        try:
            if not os.stat(current).st_mode & 0o001:
                return False
        except OSError:
            return False
        parent = os.path.dirname(current)
        if parent == current:
            return True
        current = parent


def _real_tool_path(candidate: str, name: str) -> Optional[str]:
    if name == "rustc":
        # rustup installs a proxy binary; resolve the real compiler in the
        # active toolchain so only that toolchain has to be mounted.
        try:
            sysroot = subprocess.run(
                [candidate, "--print", "sysroot"], capture_output=True, text=True, timeout=10
            ).stdout.strip()
        except Exception:
            sysroot = ""
        real = os.path.join(sysroot, "bin", "rustc") if sysroot else ""
        if real and os.path.exists(real):
            return real
    return os.path.realpath(candidate)


def _resolve_tool(name: str, need_world_access: bool) -> Optional[str]:
    """Real host path of a toolchain binary, or None if it is missing.

    When the sandbox drops to an unprivileged uid, toolchains in private
    directories (e.g. rustup under /root) are unreachable from inside, so
    the first candidate on PATH that the sandbox user can reach is used.
    """
    for directory in os.environ.get("PATH", os.defpath).split(os.pathsep):
        candidate = os.path.join(directory or ".", name)
        if not (os.path.isfile(candidate) and os.access(candidate, os.X_OK)):
            continue
        real = _real_tool_path(candidate, name)
        if real and (not need_world_access or _world_traversable(real)):
            return real
    return None


def _pretty_version(lang: str, line: str) -> str:
    """'x86_64-linux-gnu-g++-13 (Ubuntu 13.3.0-6ubuntu2) 13.3.0' -> 'g++ 13.3.0', etc."""
    numbers = re.findall(r"\d+(?:\.\d+)+", line)
    if lang == "cpp" and numbers:
        return f"g++ {numbers[-1]}"
    if lang == "js":
        return f"Node.js {line.lstrip('v')}"
    if lang == "rs" and numbers:
        return f"rustc {numbers[0]}"
    if lang == "java" and numbers:
        return f"{'OpenJDK' if 'openjdk' in line.lower() else 'Java'} {numbers[0]}"
    return line


def _install_prefix(binary: str) -> str:
    """/opt/node22/bin/node -> /opt/node22 (the directory to mount read-only)."""
    bin_dir = os.path.dirname(binary)
    return os.path.dirname(bin_dir) if os.path.basename(bin_dir) == "bin" else bin_dir


def _is_under(path: str, roots: list[str]) -> bool:
    return any(path == r or path.startswith(r.rstrip("/") + "/") for r in roots)


class _Sandbox:
    def __init__(self) -> None:
        self._tools: dict[str, Optional[str]] = {}
        self._status: Optional[dict] = None
        self._probe_lock = asyncio.Lock()
        self._slots = asyncio.Semaphore(MAX_CONCURRENT)
        self.allow_unisolated = _env_flag("SANDBOX_ALLOW_UNISOLATED")
        self.bwrap = shutil.which(os.getenv("SANDBOX_BWRAP", "bwrap"))
        self.drop_privileges = os.geteuid() == 0 if hasattr(os, "geteuid") else False

    # ----- toolchains ---------------------------------------------------
    def tool(self, name: str) -> Optional[str]:
        if name not in self._tools:
            self._tools[name] = _resolve_tool(name, need_world_access=self.drop_privileges)
        return self._tools[name]

    def versions(self) -> dict[str, Optional[str]]:
        """First line of each toolchain's version output, e.g. 'g++ (Debian 12.2.0-14) 12.2.0'."""
        out: dict[str, Optional[str]] = {}
        for lang, (tool, args) in VERSION_COMMANDS.items():
            path = self.tool(tool)
            line = None
            if path:
                try:
                    proc = subprocess.run(
                        [path, *args], capture_output=True, text=True, timeout=10,
                        env={"PATH": BASE_PATH, "LANG": "C.UTF-8"},
                    )
                    text = (proc.stdout or proc.stderr).strip()
                    line = text.splitlines()[0].strip() if text else None
                except Exception:
                    line = None
            out[lang] = _pretty_version(lang, line) if line else None
        return out

    def toolchains(self) -> dict[str, bool]:
        out = {}
        for lang, spec in LANGUAGES.items():
            needed = [spec.run[0]] if not spec.run[0].startswith("./") else []
            if spec.compile:
                needed.append(spec.compile[0])
            out[lang] = all(self.tool(n) for n in needed)
        return out

    # ----- mounts -------------------------------------------------------
    def _mounts(self, box_dir: str, tool_paths: list[str]) -> tuple[list, list, list[str]]:
        binds: list[list[str]] = []
        symlinks: list[list[str]] = []
        for d in SYSTEM_RO_DIRS:
            if os.path.isdir(d):
                binds.append([d, d, "ro"])
        for d in MERGED_USR_LINKS:
            if os.path.islink(d):
                symlinks.append([os.readlink(d), d])
            elif os.path.isdir(d):
                binds.append([d, d, "ro"])
        etc = [p for p in ETC_RO_PATHS if os.path.exists(p)]
        for pattern in ETC_RO_GLOBS:
            etc += sorted(glob.glob(pattern))
        binds += [[p, p, "ro"] for p in etc]

        extra_bins: list[str] = []
        mounted_roots = SYSTEM_RO_DIRS + MERGED_USR_LINKS
        for tool_path in tool_paths:
            prefix = _install_prefix(tool_path)
            if not _is_under(tool_path, mounted_roots) and not any(b[0] == prefix for b in binds):
                binds.append([prefix, prefix, "ro"])
            extra_bins.append(os.path.dirname(tool_path))
        binds.append([box_dir, BOX, "rw"])
        return binds, symlinks, extra_bins

    # ----- low-level process runner ------------------------------------
    async def _spawn(
        self,
        argv: list[str],
        limits: Limits,
        box_dir: str,
        work_dir: str,
        tool_paths: list[str],
        stdin_data: bytes,
        isolated: bool,
    ) -> dict:
        io_dir = tempfile.mkdtemp(prefix="io_", dir=work_dir)
        in_path, out_path, err_path = (os.path.join(io_dir, n) for n in ("stdin", "stdout", "stderr"))
        with open(in_path, "wb") as f:
            f.write(stdin_data)

        if isolated:
            binds, symlinks, extra_bins = self._mounts(box_dir, tool_paths)
            cwd = BOX
        else:
            binds, symlinks = [], []
            extra_bins = [os.path.dirname(p) for p in tool_paths]
            cwd = box_dir

        path = ":".join(dict.fromkeys(extra_bins + BASE_PATH.split(":")))
        cfg = {
            "argv": argv,
            "env": {"PATH": path, "HOME": cwd, "LANG": "C.UTF-8", "TMPDIR": "/tmp"},
            "cwd": cwd,
            "limits": limits.launcher_dict(),
            "drop_to": list(SANDBOX_UID_GID) if self.drop_privileges else None,
            "bwrap": self.bwrap if isolated else None,
            "binds": binds,
            "symlinks": symlinks,
            "try_netns": not isolated,
        }

        start = time.perf_counter()
        timed_out = False
        with open(in_path, "rb") as fin, open(out_path, "wb") as fout, open(err_path, "wb") as ferr:
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-I", "-S", str(LAUNCHER), json.dumps(cfg),
                stdin=fin, stdout=fout, stderr=ferr,
                env={}, start_new_session=True, close_fds=True,
            )
            try:
                await asyncio.wait_for(proc.wait(), timeout=limits.wall_s)
            except asyncio.TimeoutError:
                timed_out = True
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                await proc.wait()
        elapsed_ms = round((time.perf_counter() - start) * 1000.0, 2)

        def read(p: str) -> tuple[str, bool]:
            with open(p, "rb") as f:
                data = f.read(OUTPUT_LIMIT_CHARS * 4 + 1)
            text = data.decode("utf-8", errors="replace")
            return (text[:OUTPUT_LIMIT_CHARS], True) if len(text) > OUTPUT_LIMIT_CHARS else (text, False)

        largest_output = max(os.path.getsize(out_path), os.path.getsize(err_path))
        stdout, out_trunc = read(out_path)
        stderr, err_trunc = read(err_path)
        if out_trunc:
            stdout += "\n[output truncated]"
        if err_trunc:
            stderr += "\n[output truncated]"
        shutil.rmtree(io_dir, ignore_errors=True)

        code = proc.returncode if proc.returncode is not None else -1
        # bwrap reports a child killed by signal N as exit status 128+N.
        sig = -code if code < 0 else (code - 128 if isolated and 128 < code < 160 else 0)
        return {
            "returncode": code,
            "signal": sig,
            "timed_out": timed_out,
            "stdout": stdout,
            "stderr": stderr,
            "elapsed_ms": elapsed_ms,
            # Some runtimes (CPython) ignore SIGXFSZ and just get EFBIG, so the
            # output limit is also detected from the size actually written.
            "output_limit_hit": largest_output >= limits.fsize_bytes,
        }

    # ----- capability probe --------------------------------------------
    async def status(self) -> dict:
        async with self._probe_lock:
            if self._status is None:
                self._status = await self._probe()
        return self._status

    async def _probe(self) -> dict:
        reason = None
        isolated = False
        if not self.bwrap:
            reason = "bubblewrap (bwrap) is not installed"
        else:
            true_bin = _resolve_tool("true", need_world_access=True) or "/bin/true"
            work = tempfile.mkdtemp(prefix="cb_probe_")
            box = os.path.join(work, "box")
            os.mkdir(box)
            try:
                os.chmod(work, 0o711)
                if self.drop_privileges:
                    os.chown(box, *SANDBOX_UID_GID)
                res = await self._spawn([true_bin], RUN_LIMITS, box, work, [], b"", isolated=True)
                if res["returncode"] == 0:
                    isolated = True
                else:
                    reason = "bubblewrap could not create namespaces: " + (res["stderr"].strip() or f"exit {res['returncode']}")
            finally:
                shutil.rmtree(work, ignore_errors=True)
        return {
            "backend": "bubblewrap" if isolated else "rlimits-only",
            "isolated": isolated,
            "network_isolated": isolated,
            "filesystem_isolated": isolated,
            "privilege_drop": self.drop_privileges,
            "unisolated_allowed": self.allow_unisolated,
            "reason": reason,
            "max_concurrent": MAX_CONCURRENT,
            "toolchains": self.toolchains(),
            "versions": self.versions(),
            "cpp_standards": list(CPP_STANDARDS),
            "default_cpp_standard": DEFAULT_CPP_STD,
        }

    # ----- public API ---------------------------------------------------
    async def execute(self, code: str, language: str, stdin: str, cpp_std: Optional[str] = None) -> dict:
        spec = LANGUAGES[language]
        std = cpp_std if cpp_std in CPP_STANDARDS else DEFAULT_CPP_STD
        status = await self.status()
        if not status["isolated"] and not self.allow_unisolated:
            raise SandboxUnavailable(
                "Code execution is disabled because the sandbox cannot isolate untrusted code "
                f"({status['reason']}). Install bubblewrap on a host that allows user namespaces, "
                "or set SANDBOX_ALLOW_UNISOLATED=1 for trusted local development only."
            )

        try:
            await asyncio.wait_for(self._slots.acquire(), timeout=QUEUE_WAIT_S)
        except asyncio.TimeoutError:
            raise SandboxBusy("All execution slots are busy. Try again in a few seconds.")

        work = tempfile.mkdtemp(prefix="cb_sandbox_")
        try:
            os.chmod(work, 0o711)
            box = os.path.join(work, "box")
            os.mkdir(box)
            src = os.path.join(box, spec.source)
            with open(src, "w", encoding="utf-8") as f:
                f.write(code)
            if self.drop_privileges:
                os.chown(box, *SANDBOX_UID_GID)
                os.chown(src, *SANDBOX_UID_GID)

            isolated = status["isolated"]
            if spec.compile:
                compiler = self.tool(spec.compile[0])
                if not compiler:
                    return _system_error(f"Compiler '{spec.compile[0]}' is not installed on the server.")
                compile_args = [arg.format(cpp_std=std) for arg in spec.compile[1:]]
                res = await self._spawn(
                    [compiler, *compile_args], COMPILE_LIMITS, box, work, [compiler], b"", isolated
                )
                if res["timed_out"] or res["signal"] in (signal.SIGXCPU, signal.SIGKILL):
                    return {
                        "status": "compile_error",
                        "stdout": res["stdout"],
                        "stderr": res["stderr"] + f"\nCompilation exceeded the {COMPILE_LIMITS.wall_s:.0f}s limit.",
                        "exit_code": 124,
                        "exec_time_ms": 0.0,
                    }
                if res["returncode"] != 0:
                    return {
                        "status": "compile_error",
                        "stdout": res["stdout"],
                        "stderr": res["stderr"],
                        "exit_code": res["returncode"],
                        "exec_time_ms": 0.0,
                    }

            run_argv = list(spec.run)
            tool_paths: list[str] = []
            if not run_argv[0].startswith("./"):
                runtime = self.tool(run_argv[0])
                if not runtime:
                    return _system_error(f"Runtime '{run_argv[0]}' is not installed on the server.")
                run_argv[0] = runtime
                tool_paths.append(runtime)
            elif not isolated:
                run_argv[0] = os.path.join(box, run_argv[0][2:])

            res = await self._spawn(
                run_argv, spec.run_limits, box, work, tool_paths, stdin.encode("utf-8"), isolated
            )
            return _classify_run(res, spec.run_limits)
        finally:
            shutil.rmtree(work, ignore_errors=True)
            self._slots.release()


def _system_error(message: str) -> dict:
    return {"status": "system_error", "stdout": "", "stderr": message, "exit_code": 127, "exec_time_ms": 0.0}


def _classify_run(res: dict, limits: Limits) -> dict:
    sig = res["signal"]
    base = {"stdout": res["stdout"], "stderr": res["stderr"], "exit_code": res["returncode"], "exec_time_ms": res["elapsed_ms"]}
    if res["timed_out"] or sig == signal.SIGXCPU or (sig == signal.SIGKILL and res["elapsed_ms"] >= limits.cpu_s * 1000):
        return {
            **base,
            "status": "tle",
            "stderr": (res["stderr"] + "\n" if res["stderr"] else "")
            + f"Time Limit Exceeded ({limits.cpu_s}s CPU / {limits.wall_s:.0f}s wall clock).",
            "exit_code": 124,
        }
    if sig == signal.SIGXFSZ or res.get("output_limit_hit"):
        return {
            **base,
            "status": "ole",
            "stderr": (res["stderr"] + "\n" if res["stderr"] else "")
            + f"Output Limit Exceeded ({limits.fsize_bytes // MB} MB).",
        }
    if res["returncode"] == 0:
        return {**base, "status": "success"}
    if sig:
        try:
            name = signal.Signals(sig).name
        except ValueError:
            name = f"signal {sig}"
        hint = " (likely out of memory)" if sig in (signal.SIGABRT, signal.SIGKILL, signal.SIGSEGV) else ""
        base["stderr"] = (res["stderr"] + "\n" if res["stderr"] else "") + f"Process terminated by {name}{hint}."
    return {**base, "status": "runtime_error"}


sandbox = _Sandbox()


async def get_status() -> dict:
    return await sandbox.status()


async def execute(code: str, language: str, stdin: str, cpp_std: Optional[str] = None) -> dict:
    return await sandbox.execute(code, language, stdin, cpp_std)

