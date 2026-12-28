# SPDX-License-Identifier: AGPL-3.0-only
"""Observe bundled qualification children; OS-specific metrics remain explicit."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tarfile
import time


def linux_members(group):
    members = []
    for directory in Path("/proc").iterdir():
        if not directory.name.isdecimal():
            continue
        try:
            fields = (directory / "stat").read_text().rsplit(")", 1)[1].split()
            if int(fields[2]) == group and fields[0] != "Z":
                members.append((directory, fields[19]))
        except (FileNotFoundError, ProcessLookupError):
            continue
    return members


def linux_rss(group):
    total = 0
    for directory, birth in linux_members(group):
        try:
            lines = (directory / "smaps_rollup").read_text().splitlines()
            fields = (directory / "stat").read_text().rsplit(")", 1)[1].split()
            if int(fields[2]) != group or fields[19] != birth or fields[0] == "Z":
                continue
            total += int(next(line for line in lines if line.startswith("Rss:")).split()[1]) * 1024
        except (FileNotFoundError, ProcessLookupError):
            continue
    return total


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


def windows_job():
    read, abort = windows_job_raw()

    def observe():
        memory, accounting = read()
        return memory.peak_job, accounting.active - 1

    return observe, abort


def exceeds(value, ceiling):
    """Null is an explicit disabled ceiling, never a default."""
    return ceiling is not None and value > ceiling


def is_redirect(observation):
    return stat.S_ISLNK(observation.st_mode) or bool(
        getattr(observation, "st_file_attributes", 0)
        & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


def object_identity(observation):
    return observation.st_dev, observation.st_ino, getattr(observation, "st_birthtime_ns", None)


def directory_identity(directory):
    observed = directory.lstat()
    if not stat.S_ISDIR(observed.st_mode) or is_redirect(observed):
        raise ValueError("Expected a real evidence directory")
    if os.name == "nt":
        # A short Windows name can resolve to its long spelling without
        # redirecting. Inspect the existing chain for actual reparse points.
        if any(is_redirect(ancestor.lstat()) for ancestor in directory.parents):
            raise ValueError("Evidence directory has a linked parent")
    elif directory.resolve(strict=True) != directory:
        raise ValueError("Evidence directory has a linked parent")
    return object_identity(observed)


def read_evidence(path, parent_identity, bound):
    """Read and identify an evidence member through the same bounded handle."""
    if directory_identity(path.parent) != parent_identity:
        raise ValueError("Evidence directory changed")
    expected = path.lstat()
    if not stat.S_ISREG(expected.st_mode) or expected.st_nlink != 1 or is_redirect(expected):
        raise ValueError("Evidence requires a regular single-link file")
    if exceeds(expected.st_size, bound):
        raise ValueError("Evidence exceeds its bound")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as member:
        before = os.fstat(member.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or object_identity(before) != object_identity(expected):
            raise ValueError("Evidence file changed while being opened")
        if exceeds(before.st_size, bound):
            raise ValueError("Evidence exceeds its bound")
        data = member.read(before.st_size + 1)
        after = os.fstat(member.fileno())
        final = path.lstat()
        if (
            len(data) != before.st_size
            or (after.st_size, after.st_mtime_ns, after.st_ctime_ns) != (before.st_size, before.st_mtime_ns, before.st_ctime_ns)
            or after.st_nlink != 1
            or final.st_nlink != 1
            or is_redirect(final)
            or object_identity(final) != object_identity(before)
            or directory_identity(path.parent) != parent_identity
        ):
            raise ValueError("Evidence changed while being read")
        return data


def create_evidence(path, parent_identity):
    """Keep existing evidence and grant new files only the inherited private authority."""
    if directory_identity(path.parent) != parent_identity:
        raise ValueError("Evidence directory changed")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    return os.fdopen(os.open(path, flags, 0o600), "wb")


def first_party_engine(engine, version):
    return (isinstance(engine, dict)
            and engine.keys() == {"backend", "target", "version", "sourceSha256"}
            and engine["backend"] == "first-party"
            and engine["target"] == "node"
            and engine["version"] == version
            and isinstance(engine["sourceSha256"], str)
            and re.fullmatch("[a-f0-9]{64}", engine["sourceSha256"]))


def matches_trusted_producer(producer, declared):
    fields = {
        "sourceCommitId": "[a-f0-9]{40}", "packageVersion": r"5\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?",
        "coreArchiveSha256": "[a-f0-9]{64}",
        "coreArchiveIntegrity": r"sha512-[A-Za-z0-9+/]{86}==",
        "lockSha256": "[a-f0-9]{64}",
    }
    return (isinstance(producer, dict) and isinstance(declared, dict)
            and declared.keys() == fields.keys() | {"engine"}
            and first_party_engine(declared["engine"], declared["packageVersion"])
            and all(isinstance(declared[key], str) and re.fullmatch(pattern, declared[key])
                    and producer.get(key) == declared[key] for key, pattern in fields.items())
            and producer.get("engine") == declared["engine"]
            and producer.get("package") == {"name": "@hadden-industries/markdown-quality",
                                             "version": declared["packageVersion"]}
            and isinstance(producer.get("source"), dict)
            and producer["source"].get("head") == declared["sourceCommitId"]
            and producer["source"].get("clean") is True
            and all(isinstance(producer["source"].get(key), str)
                    and re.fullmatch(pattern, producer["source"][key])
                    for key, pattern in (("tree", "[a-f0-9]{40}"), ("lockSha256", "[a-f0-9]{64}"))))


def run():
    node, script, request_path, output, *limits = sys.argv[1:]
    request = Path(request_path).absolute()
    output = Path(output).absolute()
    # The launcher supplies an admitted ceiling independently of the request bytes.
    request_bound = json.loads(limits[0]) if limits else 8_388_608
    if len(limits) > 1 or (request_bound is not None and (type(request_bound) is not int or request_bound < 1)):
        raise ValueError("Invalid qualification request bound")
    output_identity = directory_identity(output)
    request = json.loads(read_evidence(request, directory_identity(request.parent), request_bound).decode("utf-8"))
    profile = request["profile"]
    if request.get("schemaVersion") != 4 or profile.get("schemaVersion") != 4:
        raise ValueError("Expected the versioned first-party observation request")
    producer = request["producer"]
    if (not matches_trusted_producer(producer, profile.get("trustedProducer"))
            or not request.get("engine") or any(request["engine"] != observed for observed in
            (producer["engine"], profile["engine"]))):
        raise ValueError("Observation producer identity differs from the trusted profile")
    windows = sys.platform == "win32"
    if not windows and sys.platform != "linux":
        raise RuntimeError("Only Windows/Linux observation is qualified")
    observe, abort = windows_job() if windows else (None, None)
    samples, identities = [], None
    child, failure, cleanup = None, None, "quiescent"
    needs_abort = False
    def interrupted(signum, frame):
        raise InterruptedError("Qualification observer interrupted")
    signal.signal(signal.SIGTERM, interrupted)
    try:
        for index in range(1, profile["requiredConsecutiveSamples"] + 1):
            if directory_identity(output) != output_identity:
                raise ValueError("Observation directory changed")
            sample = output / f"sample-{index}"
            # On Windows 0o700 installs an explicit ACL. Use the parent's
            # current-SID-only inheritance for samples and their children.
            if windows:
                sample.mkdir()
            else:
                sample.mkdir(mode=0o700)
            sample_identity = directory_identity(sample)
            receipt_path = sample / "receipt.json"
            peak, polls = 0, 0
            started = time.monotonic()
            env = {name: os.environ[name] for name in ("SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP") if name in os.environ}
            with create_evidence(sample / "stdout.txt", sample_identity) as stdout, create_evidence(sample / "stderr.txt", sample_identity) as stderr:
                heap = [] if profile["maxNodeOldGenerationMiB"] is None else ["--max-old-space-size=" + str(profile["maxNodeOldGenerationMiB"])]
                child = subprocess.Popen([node, *heap, script, request_path, str(sample / "data"), str(receipt_path), json.dumps(request_bound)], env=env, stdout=stdout, stderr=stderr, start_new_session=not windows)
                while child.poll() is None:
                    peak = max(peak, observe()[0] if windows else linux_rss(child.pid))
                    polls += 1
                    if (profile["sampleTimeoutMs"] is not None and time.monotonic() - started > profile["sampleTimeoutMs"] / 1000) or exceeds(peak, profile["maxObservedMemoryBytes"]):
                        raise RuntimeError("Observation deadline or memory budget exceeded")
                    if any(exceeds(os.fstat(stream.fileno()).st_size, profile["maxOutputBytes"]) for stream in (stdout, stderr)):
                        raise RuntimeError("Observation output bound exceeded")
                    time.sleep(0.05)
                if any(exceeds(os.fstat(stream.fileno()).st_size, profile["maxOutputBytes"]) for stream in (stdout, stderr)):
                    raise RuntimeError("Observation output bound exceeded")
            elapsed = round((time.monotonic() - started) * 1000)
            if windows:
                observed_peak, active = observe()
                peak = max(peak, observed_peak)
            else:
                active = len(linux_members(child.pid))
                if not polls or not peak:
                    raise RuntimeError("No valid process-group memory observation")
            if active:
                raise RuntimeError("Descendants did not quiesce")
            receipt_bytes = read_evidence(receipt_path, sample_identity, profile["maxOutputBytes"])
            receipt = json.loads(receipt_bytes.decode("utf-8"))
            if (receipt.get("schemaVersion") != 4 or receipt.get("producer") != producer
                    or receipt.get("engine") != request["engine"]
                    or receipt.get("result", {}).get("engine") != request["engine"]
                    or receipt.get("result", {}).get("schemaVersion") != 7):
                raise RuntimeError("Observed receipt does not identify the trusted first-party producer")
            identity = {key: value for key, value in receipt.items() if key != "checkerElapsedMs"}
            if identities is not None and identities != identity:
                raise RuntimeError("Frozen inputs or checker result changed")
            identities = identity
            samples.append({"index": index, "receiptSha256": hashlib.sha256(receipt_bytes).hexdigest(), "receiptPath": f"sample-{index}/receipt.json", "checkerElapsedMs": receipt["checkerElapsedMs"], "outerElapsedMsIncludingStaging": elapsed, "peakObservedMemoryBytes": peak, "exitCode": child.returncode, "activeDescendants": active, "observationPollCount": polls})
            if child.returncode not in (0, 1) or receipt["result"]["exitCode"] != child.returncode or receipt["result"]["operationStatus"] != "completed" or receipt["result"]["errors"] or receipt["result"]["writtenPaths"] or receipt["result"]["operation"] != "check" or exceeds(receipt["checkerElapsedMs"], profile["executionTimeoutMs"]) or exceeds(elapsed, profile["sampleTimeoutMs"]) or exceeds(peak, profile["maxObservedMemoryBytes"]):
                raise RuntimeError("Checker admission, latency or memory budget failed")
    except BaseException as error:
        failure = f"{type(error).__name__}: {error}"
        if windows:
            try:
                needs_abort = observe()[1] != 0
                cleanup = "pending-job-abort" if needs_abort else "quiescent"
            except OSError:
                needs_abort, cleanup = True, "unknown-job-state"
        elif child is not None:
            try:
                cleanup_deadline = None if profile["cleanupTimeoutMs"] is None else time.monotonic() + profile["cleanupTimeoutMs"] / 1000
                if child.poll() is None or linux_members(child.pid):
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        # The last descendant can exit between observation and signaling.
                        pass
                child.wait(timeout=None if cleanup_deadline is None else max(0, cleanup_deadline - time.monotonic()))
                # Waiting for the parent does not wait for its orphaned descendants.
                while linux_members(child.pid):
                    remaining = 0.05 if cleanup_deadline is None else cleanup_deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    time.sleep(min(0.05, remaining))
                cleanup = "quiescent" if not linux_members(child.pid) else "not-quiescent"
            except (OSError, subprocess.TimeoutExpired):
                cleanup = "unknown-group-state"
    report = {"schemaVersion": 4, "engine": request["engine"], "producer": producer, "passed": failure is None and child.returncode == 0, "failure": failure, "failureCleanup": cleanup, "requiredConsecutiveSamples": profile["requiredConsecutiveSamples"], "profileSha256": profile["profileSha256"], "enforcedProfile": profile, "samples": samples, "maxObservedCheckDurationMs": max((sample["checkerElapsedMs"] for sample in samples), default=None) if len(samples) == profile["requiredConsecutiveSamples"] else None, "resourceLimitMode": profile["resourceLimitMode"], "memoryMetric": "Windows Job peak committed bytes including Python; cumulative across the window" if windows else "Sampled sum of dedicated process-group smaps_rollup RSS; excludes Python and counts shared pages per process", "observerSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(), "pythonVersionDetails": sys.version, "limitations": "Observed sample window, not statistical tail assurance. Linux scans every 50ms plus overhead; short-lived peaks can be missed. Trusted checker descendants must remain in the owned Job/group. Hosted check/job identity and owner acceptance are separate."}
    encoded = (json.dumps(report, indent=2) + "\n").encode("utf-8")
    if exceeds(len(encoded), profile["maxOutputBytes"]):
        # Complete per-sample receipts remain retained; never emit an oversized
        # successful window. A tiny rejected profile can prevent any receipt.
        raise RuntimeError("Observation window exceeds report bound")
    with create_evidence(output / "window.json", output_identity) as window:
        window.write(encoded)
    if needs_abort:
        abort()
    return 2 if failure is not None else child.returncode


def inspect_core_archive(maximum_bytes, maximum_entries):
    """Fingerprint shipped engine source without extracting or running it."""
    data_names = {
        "package/package.json": "package",
        "package/assets/source-identity.json": "source",
    }
    seen = set()
    result = {}
    engine_sources = {}
    total = 0
    with tarfile.open(fileobj=sys.stdin.buffer, mode="r|gz") as archive:
        for member in archive:
            parts = member.name.split("/")
            if (not parts or parts[0] != "package" or member.name in seen
                    or any(part in ("", ".", "..") or "\\" in part or ":" in part for part in parts)):
                raise ValueError("Invalid core archive member")
            seen.add(member.name)
            total += member.size
            if exceeds(len(seen), maximum_entries) or exceeds(total, maximum_bytes):
                raise ValueError("Core archive exceeds its trusted admission bounds")
            if ("node_modules" in parts or parts[1:3] == ["assets", "wasm"]
                    or member.name.lower().endswith(".wasm")
                    or member.name == "package/assets/tool-manifest.json"):
                raise ValueError("First-party core contains a retired or bundled capability")
            if member.isdir():
                continue
            if not member.isfile():
                raise ValueError("Packaged capabilities require regular files")
            if member.name in data_names:
                with archive.extractfile(member) as original:
                    value = json.loads(original.read().decode("utf-8"))
                name = data_names[member.name]
                result[name] = {key: value[key] for key in ("name", "version")} if name == "package" else value
            elif parts[1:2] == ["src"] and member.name.endswith(".js"):
                path = "/".join(parts[1:])
                if not re.fullmatch(r"src/[a-z0-9-]+\.js", path):
                    raise ValueError("Invalid first-party source path")
                digest = hashlib.sha256()
                with archive.extractfile(member) as original:
                    for chunk in iter(lambda: original.read(1_048_576), b""):
                        digest.update(chunk)
                engine_sources[path] = digest.hexdigest()
    if set(result) != set(data_names.values()) or not engine_sources:
        raise ValueError("Core archive omits an admitted capability file")
    canonical = json.dumps(engine_sources, sort_keys=True, separators=(",", ":")).encode("utf-8")
    result["sourceSha256"] = hashlib.sha256(canonical).hexdigest()
    print(json.dumps(result, separators=(",", ":")))
    return 0

if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--inspect-core":
        sys.exit(inspect_core_archive(*(json.loads(value) for value in sys.argv[2:])))
    try:
        status = run()
    except Exception as error:
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        status = 2
    sys.exit(status)
