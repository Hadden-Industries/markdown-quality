# SPDX-License-Identifier: AGPL-3.0-only
"""Qualify an already installed candidate against the pinned generated workloads.

Current qualification generates both workloads in isolated data roots.
Installation and staging precede measurement.
Each observation gets a fresh driver and process tree. Correctness uses one
observation per corpus. Performance qualification measures six and applies the
timing and memory gates.
"""
import argparse
from collections import Counter
from contextlib import contextmanager
import ctypes
import hashlib
from io import BytesIO
import json
import math
import os
import platform
import re
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback


def digest(data):
    return hashlib.sha256(data).hexdigest()


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


# BEGIN GENERATED WINDOWS JOB
# SPDX-License-Identifier: AGPL-3.0-only
"""Build-only source embedded into both standalone observation drivers."""


def windows_abi():
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)

    class Basic(ctypes.Structure):
        _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64),
                    ("flags", wintypes.DWORD), ("working_min", ctypes.c_size_t),
                    ("working_max", ctypes.c_size_t), ("active_limit", wintypes.DWORD),
                    ("affinity", ctypes.c_size_t), ("priority", wintypes.DWORD),
                    ("scheduling", wintypes.DWORD)]

    class Io(ctypes.Structure):
        _fields_ = [(field, ctypes.c_uint64) for field in
                    ("read_ops", "write_ops", "other_ops", "read_bytes", "write_bytes", "other_bytes")]

    class Extended(ctypes.Structure):
        _fields_ = [("basic", Basic), ("io", Io), ("process_limit", ctypes.c_size_t),
                    ("job_limit", ctypes.c_size_t), ("peak_process", ctypes.c_size_t),
                    ("peak_job", ctypes.c_size_t)]

    class Accounting(ctypes.Structure):
        _fields_ = [("user", ctypes.c_int64), ("kernel", ctypes.c_int64),
                    ("period_user", ctypes.c_int64), ("period_kernel", ctypes.c_int64),
                    ("faults", wintypes.DWORD), ("processes", wintypes.DWORD),
                    ("active", wintypes.DWORD), ("terminated", wintypes.DWORD)]

    kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.GetCurrentProcess.argtypes = []
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    kernel.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p]
    kernel.QueryInformationJobObject.restype = wintypes.BOOL
    kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    kernel.SetInformationJobObject.restype = wintypes.BOOL
    kernel.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel.TerminateJobObject.restype = wintypes.BOOL
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    return kernel, Extended, Accounting


def windows_job_raw():
    import ctypes
    kernel, Extended, Accounting = windows_abi()
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    policy = Extended()
    policy.basic.flags = 0x2000  # Kill descendants on driver exit; no resource limits.
    if not kernel.SetInformationJobObject(job, 9, ctypes.byref(policy), ctypes.sizeof(policy)):
        error = ctypes.WinError(ctypes.get_last_error())
        kernel.CloseHandle(job)
        raise error
    if not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        error = ctypes.WinError(ctypes.get_last_error())
        kernel.CloseHandle(job)
        raise error

    def read():
        memory, accounting = Extended(), Accounting()
        for number, record in ((9, memory), (1, accounting)):
            if not kernel.QueryInformationJobObject(job, number, ctypes.byref(record), ctypes.sizeof(record), None):
                raise ctypes.WinError(ctypes.get_last_error())
        return memory, accounting

    def abort():
        if not kernel.TerminateJobObject(job, 2):
            raise ctypes.WinError(ctypes.get_last_error())

    return read, abort
# END GENERATED WINDOWS JOB


def windows_job(measure):
    read, _ = windows_job_raw()

    def observe():
        memory, cpu = read()
        if not measure:
            return {"activeDescendants": cpu.active - 1}
        return {"peakTreeBytes": memory.peak_job, "activeDescendants": cpu.active - 1,
                "processesIncludingDriver": cpu.processes,
                "userCpuMsIncludingDriver": cpu.user / 10000,
                "kernelCpuMsIncludingDriver": cpu.kernel / 10000,
                "memoryMetric": "Windows Job Object peak committed bytes, including fresh Python driver and all descendants; not RSS"}

    return observe


WINDOWS_MEMORY = "Windows Job Object peak committed bytes, including fresh Python driver and all descendants; not RSS"
LINUX_POLL_MS = 10
LINUX_MEMORY = ("Sum of Linux process-group and owned descendant VmRSS, including fresh Python driver, "
                f"sampled every {LINUX_POLL_MS} ms; brief peaks/children may be missed; shared pages may be counted more than once")
MEMORY_METRICS = {"win32": WINDOWS_MEMORY, "linux": LINUX_MEMORY}


def linux_processes():
    records = {}
    for path in Path("/proc").iterdir():
        if path.name.isdecimal():
            try:
                fields = (path / "stat").read_text().rsplit(")", 1)[1].split()
                records[int(path.name)] = (fields[0], int(fields[1]), int(fields[2]), int(fields[19]))
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                continue
    return records


def scope_members(records, owner):
    """Include the original group and descendants that started a new session."""
    children, members = {}, {owner}
    for pid, (_, parent, group, _) in records.items():
        children.setdefault(parent, []).append(pid)
        if group == owner:
            members.add(pid)
    todo = list(members)
    while todo:
        for pid in children.get(todo.pop(), ()):
            if pid not in members:
                members.add(pid)
                todo.append(pid)
    return {pid: records[pid][3] for pid in members
            if pid in records and records[pid][0] not in ("Z", "X")}


LINUX_X64_PAGE_BYTES = 4096


def linux_tree():
    owner = os.getpid()
    members = scope_members(linux_processes(), owner)
    contributors = {}
    rss = 0
    for pid in members:
        try:
            for line in (Path("/proc") / str(pid) / "status").read_text().splitlines():
                if line.startswith("VmRSS:"):
                    size = int(line.split()[1]) * 1024
                    ensure(size % LINUX_X64_PAGE_BYTES == 0, "Generated VmRSS must use whole pages.")
                    if size > 0:
                        contributors[pid] = members[pid]
                        rss += size
                    break
        except (FileNotFoundError, ProcessLookupError):
            continue
    ensure(owner in contributors, "Generated Linux poll lacks positive driver RSS.")
    return contributors, rss


def stop_linux_scope(owner):
    """Close over the observer's own group and detached descendants."""
    for pid, started in scope_members(linux_processes(), owner).items():
        if pid == owner:
            continue
        try:
            descriptor = os.pidfd_open(pid)
            try:
                fields = (Path("/proc") / str(pid) / "stat").read_text().rsplit(")", 1)[1].split()
                if int(fields[19]) == started:
                    signal.pidfd_send_signal(descriptor, signal.SIGKILL)
            finally:
                os.close(descriptor)
        except (ProcessLookupError, FileNotFoundError):
            continue
    try:
        # The dedicated session leader is still the run's observer.
        os.killpg(owner, signal.SIGKILL)
    except ProcessLookupError:
        pass


def observe_in_owned_scope(operation, *arguments):
    if sys.platform != "linux":
        return operation(*arguments)
    if os.getpgrp() != os.getpid():
        raise ValueError("Observer requires its own Linux process group")
    # Linux PR_SET_CHILD_SUBREAPER: retain ownership if the supervised CLI
    # detaches and its intermediate process exits before its children.
    if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "Cannot establish Linux observer ownership")

    signal.signal(signal.SIGTERM, interrupted)
    try:
        return operation(*arguments)
    except BaseException:
        traceback.print_exc()
        sys.stderr.flush()
        stop_linux_scope(os.getpid())
        raise


def _drain(pipe, target, limit, status):
    """Keep the bounded prefix and drain excess so the process can exit normally."""
    try:
        with pipe:
            while chunk := pipe.read1(65536):
                if limit:
                    pending = memoryview(chunk)[:limit]
                    while pending:
                        written = target.write(pending)
                        if not written:
                            raise OSError("Generated capture made no progress.")
                        pending = pending[written:]
                    target.flush()
                if len(chunk) > limit:
                    status["truncated"] = True
                limit = max(0, limit - len(chunk))
        status["complete"] = True
    except (OSError, ValueError) as error:
        status["error"] = str(error)


def _start_capture(child, stdout, stderr, readers):
    for name, target in (("stdout", stdout), ("stderr", stderr)):
        status = {}
        reader = threading.Thread(target=_drain, daemon=True,
                                  args=(getattr(child, name), target, OUTPUT_LIMIT, status))
        reader.start()
        readers[name] = reader, status


def _finish_capture(readers, metrics):
    for name, (reader, status) in readers.items():
        # Descendants may still hold inherited pipe handles.
        reader.join(timeout=2)
        if not status.get("complete"):
            metrics.setdefault("captureErrors", {})[name] = status.get("error", "pipe still open")
        if status.get("truncated"):
            metrics.setdefault("truncatedStreams", []).append(name)


def _check_capture(metrics):
    ensure("captureErrors" not in metrics, "Generated stream capture failed.")
    ensure("truncatedStreams" not in metrics, "Generated output exceeded the capture limit.")


def observe_process(command, cwd, environment, stdout_path, stderr_path, timeout_seconds=120, *,
                    measure=True):
    """Run a bounded invocation in an owned process tree with optional measurement."""
    job = windows_job(measure) if sys.platform == "win32" else None
    if job is None and (sys.platform != "linux" or os.getpgrp() != os.getpid()):
        raise ValueError("Unsupported or unowned observation platform")
    peak, seen, samples = 0, set(), 0
    timed_out = False
    with stdout_path.open("xb") as stdout, stderr_path.open("xb") as stderr:
        started = time.perf_counter() if measure else None
        child = subprocess.Popen(command, cwd=cwd, env=environment,
                                 stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE)
        readers = {}
        try:
            _start_capture(child, stdout, stderr, readers)
            if job is not None or not measure:
                try:
                    child.wait(timeout=timeout_seconds)
                except subprocess.TimeoutExpired:
                    timed_out = True
            else:
                while True:
                    members, memory = linux_tree()
                    seen.update(members.items())
                    peak = max(peak, memory)
                    samples += 1
                    if child.poll() is not None:
                        break
                    if time.perf_counter() - started > timeout_seconds:
                        timed_out = True
                        break
                    time.sleep(LINUX_POLL_MS / 1000)
            elapsed = (time.perf_counter() - started) * 1000 if measure else None
            if job is not None:
                metrics = job()
            elif measure:
                import resource
                own = resource.getrusage(resource.RUSAGE_SELF)
                children = resource.getrusage(resource.RUSAGE_CHILDREN)
                metrics = {
                    "peakTreeBytes": peak,
                    "activeDescendants": len(scope_members(linux_processes(), os.getpid())) - 1,
                    "sampledProcessesIncludingDriver": len(seen), "memorySamples": samples,
                    "memoryMetric": LINUX_MEMORY,
                    "userCpuMsIncludingDriver": (own.ru_utime + children.ru_utime) * 1000,
                    "kernelCpuMsIncludingDriver": (own.ru_stime + children.ru_stime) * 1000,
                }
            else:
                metrics = {"activeDescendants": len(scope_members(linux_processes(), os.getpid())) - 1}
            if measure:
                metrics["cpuIncludesUnreapedDescendants"] = job is not None
            if timed_out and child.poll() is None:
                child.kill()
                child.wait()
            _finish_capture(readers, metrics)
            return child.returncode, elapsed, {**metrics, "timedOut": timed_out}
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()


def isolated_environment():
    environment = {key: value for key, value in os.environ.items()
                   if key.upper() in ("SYSTEMROOT", "WINDIR", "TEMP", "TMP")}
    environment.update(HTTP_PROXY="http://127.0.0.1:9", HTTPS_PROXY="http://127.0.0.1:9",
                       ALL_PROXY="http://127.0.0.1:9")
    return environment


def measurement_cli(cli):
    entry = Path(cli).resolve(strict=True)
    ensure(entry.is_file(), "Expected an ordinary performance CLI file.")
    for package in entry.parents:
        if package.name.lower() == "node_modules":
            break
        manifest = package / "package.json"
        if manifest.is_file():
            metadata = json.loads(manifest.read_text(encoding="utf-8"))
            version = metadata["version"]
            ensure(version != "4.0.1", "Live 4.0.1 corpus measurements are retired.")
            ensure(metadata.get("name") == "@hadden-industries/markdown-quality"
                   and isinstance(version, str) and version, "Unexpected performance package identity.")
            return str(entry), (package, version)
    raise ValueError("No package manifest owns the performance CLI.")


def performance_driver_command(node, cli, action_input, data, admitted_package, *,
                               config, worker_path=None):
    """Use one admitted package for the timed operation and the untimed SDK validator."""
    package, version = admitted_package
    return [node, str(Path(__file__).with_name("performance-check.mjs")), cli, str(action_input),
            str(data), config, str(worker_path) if worker_path else "", str(package), version]


GENERATED_NAMES = ("large-document", "linked-tree")
OUTPUT_LIMIT = 8 * 1024 * 1024
REPORT_LIMIT = 64 * 1024 * 1024


def _read_original(path, limit=OUTPUT_LIMIT):
    """Bound each reopening of a generated process artifact before decoding."""
    ensure(path.is_file() and not path.is_symlink() and path.stat().st_size <= limit,
           f"Missing or oversized observation artifact: {path.name}")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    ensure(len(data) <= limit, f"Oversized observation artifact: {path.name}")
    return data


def observe(node, cli, corpus, output, configuration, package_root, package_version, workload, *, measure=True):
    from performance_corpus import CORPUS_POLICY
    ensure(package_root and package_version, "Observer admission requires both package root and version.")
    entry, admitted_package = measurement_cli(cli)
    canonical_root, version = admitted_package
    ensure((str(canonical_root), version) == (package_root, package_version),
           "Observer CLI differs from the admitted package.")
    ensure(workload in GENERATED_NAMES and version.startswith("5.") and configuration == CORPUS_POLICY,
           "Invalid generated observer admission.")
    return observe_in_owned_scope(
        observe_owned, node, entry, corpus, Path(output), configuration, measure, admitted_package, workload,
    )


def observe_owned(node, cli, corpus, output, configuration, measure, admitted_package, workload):
    result_path = output.with_suffix(".stdout.json")
    environment = isolated_environment()
    worker_path = output.with_suffix(".workers.json") if measure else None
    stderr_path = output.with_suffix(".stderr.txt")
    command = performance_driver_command(
        node, cli, corpus, json.dumps({"maxDocumentDiagnostics": None}), admitted_package,
        config=configuration, worker_path=worker_path)
    code, elapsed, resources = observe_process(
        command, str(Path(cli).parent), environment, result_path, stderr_path, measure=measure)
    raw = _read_original(result_path)
    process = {**resources, "exitCode": code,
               "resultSha256": digest(raw), "stderrSha256": digest(_read_original(stderr_path))}
    if measure:
        process["elapsedMs"] = elapsed
    output.with_suffix(".process.json").write_text(json.dumps(process, indent=2) + "\n",
                                                  encoding="utf-8", newline="\n")
    if resources["timedOut"]:
        raise TimeoutError("Corpus operation exceeded observer deadline")
    _check_capture(resources)
    result = json.loads(raw)
    if (resources["activeDescendants"] != 0 or code not in (0, 1) or result["exitCode"] != code
            or result["errors"] != []):
        raise ValueError("Observed operation failed or left active descendants")
    report = {**process, **_generated_summary(workload, result, len(raw))}
    if worker_path is not None:
        worker_bytes = _read_original(worker_path)
        report["workerCount"] = json.loads(worker_bytes)["workers"]
        report["workerCountSha256"] = digest(worker_bytes)
    resources_path = output.with_suffix(".resources.json")
    from performance_workloads import canonical
    receipt = canonical(report) + b"\n"
    ensure(len(receipt) <= OUTPUT_LIMIT, "Generated resources exceeded the capture limit.")
    resources_path.write_bytes(receipt)
    # The installed SDK loads its own result.schema.json and checks package
    # identity. Compile/validation overhead is outside the measurement.
    subprocess.run(
        performance_driver_command(node, cli, "--validate-result", result_path, admitted_package,
                                   config=configuration),
        env=environment, check=True, timeout=30,
    )
    sys.stdout.buffer.write(receipt)


def _generated_summary(name, result, size):
    """Keep the original public result on disk, with small receipts per sample."""
    return dict(workload=name, resultBytes=size, resultSchemaVersion=result["schemaVersion"],
                version=result["package"]["version"], engine=result["engine"],
                effectiveConfigurationSha256=result["effectiveConfigurationSha256"],
                operationStatus=result["operationStatus"], qualityStatus=result["qualityStatus"],
                selected=len(result["selection"]["files"]), diagnosticCount=len(result["diagnostics"]),
                diagnosticsByRule=dict(Counter(row["rule"] for row in result["diagnostics"])),
                errors=result["errors"])


def _fresh_observer(command, prefix):
    """Reap one isolated observer, retaining driver output even on interruption."""
    readers, capture = {}, {}
    stdout, stderr = BytesIO(), BytesIO()
    child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             start_new_session=sys.platform == "linux")
    try:
        # The validator inherits these same pipes outside the measured interval.
        _start_capture(child, stdout, stderr, readers)
        child.wait(timeout=150)
    except BaseException:
        if sys.platform == "linux" and child.poll() is None:
            stop_linux_scope(child.pid)
        elif child.poll() is None:
            child.kill()
        child.wait(timeout=10)
        raise
    finally:
        if sys.platform == "linux":
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        _finish_capture(readers, capture)
        stdout, stderr = stdout.getvalue(), stderr.getvalue()
        prefix.with_suffix(".driver.stdout.txt").write_bytes(stdout)
        prefix.with_suffix(".driver.stderr.txt").write_bytes(stderr)
    _check_capture(capture)
    ensure(child.returncode == 0,
           f"{prefix.name} observer exited with status {child.returncode}. {stderr[-4096:].decode(errors='replace')}")
    return json.loads(stdout)


def _verify_process(process, measure):
    """Admit only the platform observer's complete measured or untimed record."""
    fields = {"activeDescendants", "timedOut", "exitCode", "resultSha256", "stderrSha256"}
    ensure(process.get("timedOut") is False, "Generated check timed out.")
    ensure(type(process.get("activeDescendants")) is int and process["activeDescendants"] == 0,
           "Generated check left active descendants.")
    if measure:
        fields.update({"elapsedMs", "peakTreeBytes", "memoryMetric", "cpuIncludesUnreapedDescendants",
                       "userCpuMsIncludingDriver", "kernelCpuMsIncludingDriver"})
        windows = sys.platform == "win32"
        counts = ("processesIncludingDriver",) if windows else ("sampledProcessesIncludingDriver", "memorySamples")
        fields.update(counts)
        ensure(process.get("memoryMetric") == MEMORY_METRICS[sys.platform]
               and process.get("cpuIncludesUnreapedDescendants") is windows, "Incorrect platform observation.")
        for key in (*counts, "peakTreeBytes"):
            ensure(type(process.get(key)) is int and process[key] > 0, f"Invalid {key}.")
        ensure(process[counts[0]] >= 2, "Generated measurement requires a non-driver process.")
        for key in ("elapsedMs", "userCpuMsIncludingDriver", "kernelCpuMsIncludingDriver"):
            value = process.get(key)
            ensure(type(value) in (float, int) and math.isfinite(value) and value >= 0, f"Invalid {key}.")
        ensure(0 < process["elapsedMs"] <= 30000, "Generated observation outside 30000 ms gate.")
        ensure(process["peakTreeBytes"] <= 536870912, "Generated observation exceeds 536870912 bytes.")
        if not windows:
            pages, remainder = divmod(process["peakTreeBytes"], LINUX_X64_PAGE_BYTES)
            ensure(not remainder, "Generated Linux peak must use whole pages.")
            # Only the first poll runs without a preceding sleep.
            ensure((process["memorySamples"] - 1) * LINUX_POLL_MS <= process["elapsedMs"],
                   "Generated Linux polls exceed the elapsed time.")
            # The same driver consumes at least one page in every poll.
            ensure(process["sampledProcessesIncludingDriver"] <= 1 + process["memorySamples"] * (pages - 1),
                   "Generated Linux RSS cannot cover all sampled processes.")
    ensure(process.keys() == fields, "Incomplete or unexpected process evidence.")


def _read_generated_sample(case, prefix, observation, engine, runtime, measure):
    """Reconcile the observer and process receipts with the actual validated SDK bytes."""
    from performance_workloads import canonical

    raw = _read_original(prefix.with_suffix(".stdout.json"))
    result = json.loads(raw)
    ensure(result["engine"] == engine, "Generated result engine differs from the admitted package.")
    ensure(result.get("runtime") == runtime, "Generated result runtime differs from the admitted Node executable.")
    semantic = case.verify_result(result, engine["version"])
    process = json.loads(_read_original(prefix.with_suffix(".process.json")))
    _verify_process(process, measure)
    ensure(process["resultSha256"] == digest(raw) and type(process["exitCode"]) is int
           and process["exitCode"] == result["exitCode"], "Generated process receipt differs from result.")
    ensure(process["stderrSha256"] == digest(_read_original(prefix.with_suffix(".stderr.txt"))),
           "Generated stderr differs from process receipt.")
    expected = {**process, **_generated_summary(case.name, result, len(raw))}
    if measure:
        workers = _read_original(prefix.with_suffix(".workers.json"))
        count = json.loads(workers).get("workers")
        ensure(type(count) is int and count > 0 and workers == canonical({"workers": count}) + b"\n",
               "Invalid generated workers receipt.")
        expected.update(workerCount=count, workerCountSha256=digest(workers))
    resources = json.loads(_read_original(prefix.with_suffix(".resources.json")))
    ensure(canonical(expected) == canonical(resources) == canonical(observation),
           "Generated resources or observer receipt differs from process evidence.")
    return {**expected, "semanticResultSha256": semantic}


def interrupted(signum, frame):
    # CPython selectors and process waits can retry InterruptedError.
    raise KeyboardInterrupt("Qualification interrupted")


@contextmanager
def _owner_signals():
    if sys.platform != "linux":
        yield
        return
    previous = signal.signal(signal.SIGTERM, interrupted)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous)


def _unlink_original(path, original):
    try:
        if os.path.samestat(original, path.lstat()):
            path.unlink()
    except FileNotFoundError:
        pass


@contextmanager
def _generated_attempt(output, report):
    from performance_workloads import canonical

    attempt = {}
    published = output / "qualification.json"
    original = None
    try:
        yield attempt
        attempt["phase"] = "finalization"
        data = canonical(report) + b"\n"
        ensure(len(data) <= REPORT_LIMIT, "Generated original exceeds the evidence reader limit.")
        with tempfile.NamedTemporaryFile(dir=output, suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            original = os.fstat(stream.fileno())
            stream.write(data)
        # Atomically expose only a closed original, without replacing existing evidence.
        os.link(temporary, published)
        _unlink_original(temporary, original)
    except BaseException as error:
        # The first unlink may itself be interrupted, even when publication failed.
        if original is not None:
            for path in (published, temporary):
                for retry in (True, False):
                    try:
                        _unlink_original(path, original)
                        break
                    except (KeyboardInterrupt, OSError) as cleanup:
                        if not retry:
                            error.add_note(f"Could not remove {path}: {cleanup}")
        bindings = {key: value for key, value in report.items() if key != "corpora"}
        failure = dict(**bindings, **attempt, error=f"{type(error).__name__}: {error}"[:8192])
        with (output / "failure.json").open("xb") as stream:
            stream.write(canonical(failure) + b"\n")
        raise


@_owner_signals()
def _qualify_generated(node, package_root, output, *, engine, source, correctness_only=False):
    """Qualify the admitted root installation against the two repository-owned workloads."""
    from performance_corpus import CORPUS_POLICY
    from performance_workloads import prepare_workload

    package_root = Path(package_root).resolve(strict=True)
    cli, (owner, version) = measurement_cli(package_root / "src/cli.js")
    ensure(package_root.parts[-3:] == ("node_modules", "@hadden-industries", "markdown-quality")
           and str(package_root) == str(owner) and version.startswith("5.")
           and engine == dict(backend="first-party", target="node", version=version,
                              sourceSha256=engine["sourceSha256"])
           and re.fullmatch("[a-f0-9]{64}", engine["sourceSha256"]), "Invalid admitted generated package engine.")
    ensure(source["clean"] is True and re.fullmatch("[a-f0-9]{64}", source["lockSha256"])
           and all(re.fullmatch("[a-f0-9]{40}", source[key]) for key in ("head", "tree")),
           "Invalid admitted generated source.")
    repository = Path(__file__).resolve().parents[1]
    minimum = tuple(map(int, (repository / ".python-version").read_text().strip().split(".")))
    ensure(sys.version_info >= minimum and sys.version_info.releaselevel == "final", "Unsupported Python version.")
    node = str(Path(node).resolve(strict=True))
    # Probe the exact observer executable independently of the installed SDK and its results.
    probe = ("const {node, icu, unicode} = process.versions; "
             "JSON.stringify({node, icu: icu ?? null, unicode: unicode ?? null})")
    runtime = json.loads(subprocess.check_output([node, "--print", probe], env=isolated_environment(), timeout=30))
    matrix = json.loads((repository / "assets/node-support.json").read_bytes())
    ensure(isinstance(runtime, dict) and runtime.keys() == {"node", "icu", "unicode"}
           and runtime["node"] == matrix["reference"]
           and all(value is None or isinstance(value, str) for value in runtime.values()),
           "Unsupported generated runtime.")
    ensure(sys.platform in MEMORY_METRICS
           and platform.machine().lower() in ("amd64", "x86_64"), "Unsupported generated observation host.")
    output = Path(output).resolve()
    output.mkdir(parents=True, exist_ok=False)
    report = dict(schemaVersion=2, mode="correctness" if correctness_only else "measured",
                  platform=sys.platform, node="v" + runtime["node"], runtime=runtime, python=platform.python_version(),
                  layout="root", package=dict(name="@hadden-industries/markdown-quality", version=version),
                  engine=engine, source=source, corpora={})
    observer, count = ("--observe-correctness", 1) if correctness_only else ("--observe", 6)
    with _generated_attempt(output, report) as attempt:
        for name in GENERATED_NAMES:
            attempt.clear()
            attempt.update(workload=name, observation=0, phase="construction", lastCompleteObservation=0)
            # Keep staging outside the retained originals even on failure.
            with tempfile.TemporaryDirectory(prefix="mq-workload-") as directory:
                timings = {}
                case = prepare_workload(name, Path(directory) / name, timings=timings, attempt=attempt)
                samples = []
                for index in range(1, count + 1):
                    prefix = output / f"{name}-{index}"
                    command = [sys.executable, str(Path(__file__).resolve()), observer, node, cli,
                               str(case.root), str(prefix), CORPUS_POLICY, str(owner), version, name]
                    attempt.update(observation=index, phase="observer")
                    try:
                        observation = _fresh_observer(command, prefix)
                    finally:
                        started = time.perf_counter()
                        try:
                            case.verify_staging()
                        except BaseException:
                            attempt["phase"] = "staging"
                            raise
                        timings["verificationMs"].append((time.perf_counter() - started) * 1000)
                    attempt["phase"] = "verification"
                    sample = _read_generated_sample(case, prefix, observation, engine, runtime, not correctness_only)
                    ensure(not samples or samples[0]["resultSha256"] == sample["resultSha256"],
                           f"{name} results differ between observations.")
                    samples.append(sample)
                    attempt["lastCompleteObservation"] = index
                attempt["phase"] = "summary"
                corpus = dict(manifest=case.manifest, definition=case.definition, observations=samples,
                              completeResultVerified=True, **timings)
                if not correctness_only:
                    corpus.update(observedP95Ms=max(item["elapsedMs"] for item in samples),
                                  peakTreeBytes=max(item["peakTreeBytes"] for item in samples))
                report["corpora"][name] = corpus
    return report


if __name__ == "__main__":
    # Driver status is authored evidence captured as bytes by the parent observer.
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    if sys.platform == "linux":
        signal.signal(signal.SIGTERM, interrupted)
    if len(sys.argv) > 1 and sys.argv[1] in ("--observe", "--observe-correctness"):
        observe(*sys.argv[2:], measure=sys.argv[1] == "--observe")
    else:
        parser = argparse.ArgumentParser()
        parser.add_argument("--node", required=True)
        parser.add_argument("--package-root", required=True, type=Path)
        parser.add_argument("--engine", required=True, type=json.loads)
        parser.add_argument("--source", required=True, type=json.loads)
        parser.add_argument("--output", required=True, type=Path)
        parser.add_argument("--correctness-only", action="store_true", help="Run one untimed check per workload")
        arguments = parser.parse_args()
        _qualify_generated(arguments.node, arguments.package_root, arguments.output,
                           engine=arguments.engine, source=arguments.source,
                           correctness_only=arguments.correctness_only)
