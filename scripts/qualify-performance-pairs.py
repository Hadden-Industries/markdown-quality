# SPDX-License-Identifier: AGPL-3.0-only
"""Run and replay the shared Windows and hardware-backed Ubuntu paired gate."""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import signal

from paired_performance_gate import (
    EXTENDED_PAIRS, FIRST_PAIRS, MAX_PUBLIC_BYTES, MAX_PUBLIC_MS, WORKLOAD_LIMITS,
    evaluate_completed, pair_order,
)
from performance_corpus import CORPUS_POLICY, verify_corpus_identity, verify_corpus_staging
from performance_host import (
    LANES, REFERENCE_NODE, UBUNTU, WINDOWS, actual_host_facts, lane_for,
    pinned_bytes, ubuntu_provenance,
)
from urllib.parse import urlencode
from wasm_report_identity import validate_recorded_engine

ROOT = Path(__file__).resolve().parent
DRIVER = ROOT / "paired-performance-driver.mjs"
PARITY_DRIVER = ROOT / "paired-parity-driver.mjs"
CLI_WORKER_TRACE = ROOT / "paired-cli-worker-trace.mjs"
SHARED_DEPENDENCIES = 157
SHARED_LOCK_GRAPH_SHA256 = "75bd727b020bab0962c3e1c621ab9a9817cd866322baa6db7a0396234cc08589"
CONSUMER_NPM = '11.21.2'
PACKAGE = Path("node_modules/@hadden-industries/markdown-quality")
NATIVE_COMMIT = "47e65d53dfd373ee5b087130ee2219e2c6797f35"
NATIVE_VERSION = "3.0.4"
# Recorded Windows qualification in docs/performance-paired-qualification.md.
WINDOWS_400_PINS = (
    "6da47fc23adc39787e721953bbb07207cf2f1db2c059c96b25353c7432b9e3dc",
    "af76bdea099db1ddb5f699faa4b35d176121e920",
    "f06b60d24c1b4d309aeabec7ab90136bfd37a8ccb2dcd234af881b2e06dac687",
)
CORE_VERSION = re.compile(
    r"4\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
)
NATIVE_EXECUTABLE = {
    WINDOWS: ("win32-x64", "11f8a035c85a3df479b07338b52b438e9e0160c3c0e7c1f3558bb4579230a9d2"),
    UBUNTU: ("linux-x64", "b8d1975d40fc28314ce0e1191b484960685c66f2dc2bca2f5352e5d7e5f4a429"),
}
STABLE = "One sentence.\nAnother sentence.\n"
DIRTY = "One sentence. Another sentence.\n"
LARGE = "# Large document\n\n" + (
    "Dr. Baum read version 1.2.3. The second sentence contains [a link](#large-document) "
    "and \x60literal text\x60. Åsne wrote a third sentence.\n\n"
) * 1900


def read(path):
    return json.loads(path.read_bytes())


def formatted_json(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def write(path, value):
    with path.open("xb") as out:
        out.write(formatted_json(value))


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path, algorithm="sha256"):
    if not path.is_file() or path.is_symlink():
        raise ValueError(f"Expected a regular benchmark input: {path}")
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, algorithm)


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


def signed_commit(source_repo, commit):
    ensure(re.fullmatch(r"[a-f0-9]{40}", commit) is not None, "Expected an exact signed source commit.")
    subprocess.run(["git", "--no-replace-objects", "-C", str(source_repo), "verify-commit", commit],
                   check=True, timeout=30, capture_output=True)


def archive_preimage(archive, item):
    ensure(archive.is_file() and not archive.is_symlink() and archive.stat().st_size <= 20_000_000,
           f"Expected a bounded regular release archive: {archive}")
    raw = archive.read_bytes()
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode("ascii")
    ensure(sha256(raw) == item["sha256"] and integrity == item["integrity"],
           f"Archive identity differs: {archive.name}")


def verified_wrapper_members(archive, item):
    """Verify the complete archive inventory and the wrapper coordinate in its package metadata."""
    reader = runpy.run_path(str(ROOT / "package-archive.py"))["read_archive_members"]
    archive_preimage(archive, item)
    _, _, members, bodies = reader(archive, expected_sha256=item["sha256"], package_only=True,
                                   core_inventory=item["files"] if item["name"] == "core" else None)
    expected = {"package/" + record["path"]: record["sha256"] for record in item["files"]}
    ensure(len(expected) == len(item["files"]) and members == expected,
           f"Tar membership differs from the frozen wrapper record: {item['name']}")
    ensure(all(len(bodies["package/" + row["path"]]) == row["size"] for row in item["files"]),
           f"Wrapper member size differs for {item['name']}")
    ensure("package/package.json" in bodies, f"Archive lacks wrapper package.json: {item['name']}")
    metadata = json.loads(bodies["package/package.json"])
    ensure(isinstance(metadata, dict) and metadata.get("name") == item["package"]
           and metadata.get("version") == item["version"], f"Archive wrapper metadata differs: {item['name']}")


def wrapper_coordinates(manifest, version, backend):
    expected_roles = ["core"] if backend == "wasm" else ["win32-x64", "linux-x64", "core"]
    ensure([entry["name"] for entry in manifest["archives"]] == expected_roles,
           "Release manifest archive inventory differs.")
    for item in manifest["archives"]:
        name = item["name"]
        suffix = "" if name == "core" else "-" + name
        package_name = "@hadden-industries/markdown-quality" + suffix
        filename = "hadden-industries-markdown-quality" + suffix + "-" + version + ".tgz"
        ensure(item["package"] == package_name and item["version"] == version and item["filename"] == filename,
               "Unexpected release wrapper coordinate.")
    return manifest["archives"]


def installed_wrapper(path, archive):
    ensure(path.is_dir() and not path.is_symlink() and not path.is_junction(), "Linked or missing installed wrapper.")
    actual = {}
    for parent, directories, files in os.walk(path, followlinks=False):
        for name in list(directories):
            child = Path(parent) / name
            ensure(not child.is_junction() and not child.is_symlink(), f"Linked wrapper directory: {child}")
            if Path(parent) == path and name == "node_modules":
                directories.remove(name)
        for name in files:
            child = Path(parent) / name
            ensure(child.is_file() and not child.is_symlink() and not child.is_junction(),
                   f"Linked or nonregular wrapper member: {child}")
            actual[child.relative_to(path).as_posix()] = (child.stat().st_size, file_digest(child).hexdigest())
    expected = {item["path"]: (item["size"], item["sha256"]) for item in archive["files"]}
    ensure(len(expected) == len(archive["files"]) and actual == expected,
           f"Installed wrapper membership or contents differ: {archive['package']}")
    metadata = read(path / "package.json")
    ensure(metadata["name"] == archive["package"] and metadata["version"] == archive["version"],
           f"Installed wrapper metadata differs: {archive['package']}")


def manifest_version(manifest, backend):
    """Select the native control or a canonical v4 coordinate from the admitted manifest."""
    ensure(backend in ("native", "wasm"), "Unsupported historical performance backend.")
    version = manifest.get("version")
    if backend == "native":
        ensure(version == NATIVE_VERSION, "Release manifest differs from the frozen native control version.")
    else:
        match = CORE_VERSION.fullmatch(version) if isinstance(version, str) and len(version) <= 256 else None
        ensure(match is not None and all(int(part) <= 2**53 - 1 for part in match.group(1, 2)),
               "Expected a canonical core-only v4 package version.")
        prerelease = match.group(3)
        ensure(not prerelease or all(not part.isdecimal() or len(part) == 1 or part[0] != "0"
                                     for part in prerelease.split(".")),
               "Expected a canonical core-only v4 package version.")
    return version


def validate_install(consumer, manifest_path, manifest_sha256, commit, backend, lane, expected_lock_sha256,
                     *, admitted_manifest=None):
    native_platform, native_sha256 = NATIVE_EXECUTABLE[lane]
    manifest = admitted_manifest
    if manifest is None:
        manifest = json.loads(pinned_bytes(manifest_path, manifest_sha256))
    version = manifest_version(manifest, backend)
    consumer, manifest_path = consumer.resolve(strict=True), manifest_path.resolve(strict=True)
    source = manifest["source"]
    ensure(source["head"] == commit and source["clean"] is True,
           "Benchmark installation is not bound to the requested clean source.")
    package = consumer / PACKAGE
    module_root = consumer / "node_modules"
    ensure(module_root.is_dir() and not module_root.is_symlink() and not module_root.is_junction(),
           "Dependency directory is missing or linked.")
    entries = wrapper_coordinates(manifest, version, backend)
    lock_path = consumer / "package-lock.json"
    lock_sha256 = file_digest(lock_path).hexdigest()
    ensure(lock_sha256 == expected_lock_sha256, "Consumer lock differs from its admitted digest.")
    parsed_lock = read(lock_path)
    ensure(parsed_lock["lockfileVersion"] == 3, "Unsupported consumer lock format.")
    lock = parsed_lock["packages"]
    wrapper_locations = []
    for item in entries:
        name = item["name"]
        verified_wrapper_members(manifest_path.parent / item["filename"], item)
        installed_path = "node_modules/" + item["package"]
        locked = lock.pop(installed_path, None)
        ensure(locked and locked["version"] == version and locked["integrity"] == item["integrity"],
               f"Wrapper lock identity differs: {name}")
        resolved = locked["resolved"]
        ensure(resolved.startswith("file:"), f"Wrapper was not installed from a local archive: {name}")
        dependency_path = consumer / resolved[5:]
        archive_preimage(dependency_path, item)
        if name == "core" or name == native_platform:
            installed = consumer / installed_path
            ensure(not installed.parent.is_symlink() and not installed.parent.is_junction(),
                   "Linked installed package scope.")
            installed_wrapper(installed, item)
            wrapper_locations.append(installed_path)
    root_record = lock.pop("")
    root_dependencies = read(consumer / "package.json")["dependencies"]
    ensure(root_dependencies == root_record["dependencies"] and list(root_dependencies) == ["@hadden-industries/markdown-quality"],
           "Unexpected consumer wrapper dependency.")
    verify_shared_lock(lock)
    observed_source = read(package / "assets/source-identity.json")
    ensure(observed_source == source, "Installed provenance differs from the release manifest.")
    tools = read(package / "assets/tool-manifest.json")
    if backend == "native":
        tool = tools["platforms"][native_platform]
        executable = consumer / ("node_modules/" + tool["package"]) / tool["executable"]
        ensure(file_digest(executable).hexdigest() == native_sha256,
               "Native arm does not contain the accepted platform executable.")
        if lane == UBUNTU:
            with executable.open("rb") as stream:
                header = stream.read(20)
            ensure(header.startswith(bytes.fromhex("7f454c460201")) and header[18:20] == bytes.fromhex("3e00")
                   and os.access(executable, os.X_OK), "The Linux control is not a runnable AMD64 ELF.")
    else:
        ensure(tools == manifest["wasm"] and tools["engine"]["backend"] == "wasm"
               and file_digest(package / "assets/tool-manifest.json").hexdigest() == manifest["toolManifestSha256"],
               "Candidate engine identity differs from the manifest.")
    return package, lock, {"version": version, "source": source, "archives": manifest["archives"],
                           "manifestSha256": manifest_sha256, "lockSha256": lock_sha256,
                           "tool": tools, "installedWrappers": sorted(wrapper_locations)}


def verify_shared_lock(lock):
    ensure(len(lock) == SHARED_DEPENDENCIES and canonical_digest(lock) == SHARED_LOCK_GRAPH_SHA256,
           "Consumer lock differs from the frozen 157 shared dependency records.")


def retain_package_originals(directory, lane, manifest_path, consumer_path):
    directory.mkdir()
    original_manifest = pinned_bytes(manifest_path, lane["manifestSha256"])
    manifest = json.loads(original_manifest)
    (directory / "release-manifest.json").write_bytes(original_manifest)
    (directory / "package-lock.json").write_bytes(pinned_bytes(consumer_path / "package-lock.json", lane["lockSha256"]))
    for item in manifest["archives"]:
        source = manifest_path.parent / item["filename"]
        destination = directory / item["filename"]
        shutil.copyfile(source, destination)
        archive_preimage(destination, item)


def verify_package_originals(directory, identity, backend, lock_graph):
    manifest = json.loads(pinned_bytes(directory / "release-manifest.json", identity["manifestSha256"]))
    version = manifest_version(manifest, backend)
    ensure(identity["version"] == version and manifest["source"] == identity["source"]
           and manifest["archives"] == identity["archives"],
           "Captured release archives differ from their frozen manifest.")
    lock = json.loads(pinned_bytes(directory / "package-lock.json", identity["lockSha256"]))
    ensure(lock["lockfileVersion"] == 3, "Unsupported comparison consumer lock.")
    packages = lock["packages"]
    for item in wrapper_coordinates(manifest, version, backend):
        verified_wrapper_members(directory / item["filename"], item)
        locked = packages.pop("node_modules/" + item["package"])
        ensure(locked["version"] == version and locked["integrity"] == item["integrity"]
               and locked["resolved"].startswith("file:"), "Frozen wrapper lock identity differs.")
    root = packages.pop("")
    ensure(set(root["dependencies"]) == {"@hadden-industries/markdown-quality"} and packages == lock_graph,
           "Retained consumer lock differs from the paired dependency graph.")
    if backend == "wasm":
        ensure(manifest["wasm"] == identity["tool"], "Captured WASM engine differs from the frozen manifest.")


def fixture(root, name, content):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(content)


def basic_workloads(root):
    stable, dirty, canonical, inputs = [], [], {}, {}
    for index in range(32):
        heading = f"# Document {index}\n\n"
        clean_path, dirty_path = f"batch/stable-{index}.md", f"batch/dirty-{index}.md"
        inputs[clean_path] = heading + STABLE
        inputs[dirty_path] = heading + DIRTY
        stable.append(clean_path)
        dirty.append(dirty_path)
        canonical[dirty_path] = heading + STABLE
    inputs["stable.md"] = "# Heading\n\n" + STABLE
    ensure(len(LARGE.encode("utf-8")) == 256_518, "Large fixture changed.")
    inputs["large.md"] = LARGE
    work = {
        "sdk-clean-32": ("sdk", "check", stable, 0, False),
        "sdk-dirty-check-32": ("sdk", "check", dirty, 1, False),
        "sdk-dirty-preview-32": ("sdk", "format", dirty, 0, True),
        "cold-cli-check-one": ("cli", "check", ["stable.md"], 0, False),
        "cold-sdk-check-one": ("sdk", "check", ["stable.md"], 0, False),
        "large-cli-check": ("cli", "check", ["large.md"], 1, False),
        "large-sdk-check": ("sdk", "check", ["large.md"], 1, False),
        "sdk-idempotent-format": ("sdk", "format", stable, 0, False),
        "direct-format": ("direct", "format", ["large.md"], 0, False),
        "direct-check": ("direct", "check", ["large.md"], 0, False),
    }
    specifications = {
        name: {"root": str(root), "method": method, "mode": mode, "files": sorted(files),
               "exitCode": code, "dryRun": dry}
        for name, (method, mode, files, code, dry) in work.items()
    }
    for name in ("sdk-dirty-check-32", "sdk-dirty-preview-32"):
        specifications[name]["metric"] = "initialized-sdk-call"
    for spec in specifications.values():
        spec["inputSha256"] = {name: sha256(inputs[name].encode("utf-8")) for name in spec["files"]}
        if spec["method"] == "direct":
            continue
        spec["qualityStatus"] = "findings" if spec["exitCode"] else "clean"
        if spec["mode"] == "format":
            spec["candidates"] = {}
            for name in spec["files"]:
                original = inputs[name].encode("utf-8")
                formatted = canonical.get(name, inputs[name]).encode("utf-8")
                spec["candidates"][name] = {
                    "inputSha256": spec["inputSha256"][name], "inputBytes": len(original),
                    "outputSha256": sha256(formatted), "outputBytes": len(formatted),
                    "changed": original != formatted,
                }
    return specifications, inputs


def corpus_workload(output, name, original, observer, retained_bytes):
    """Build the same workload from caller-authenticated capture or replay bytes."""
    staged = output / (name + "-data")
    retained = output / (name + "-incumbent.json")
    policy_bytes = formatted_json(observer["translate_policy"](observer["POLICIES"][name]))
    incumbent = json.loads(retained_bytes)
    file_hashes = {item["path"]: item["sha256"] for item in original["files"]}
    files = sorted(incumbent["selection"]["files"])
    return {
        "root": str(staged), "method": "corpus", "mode": "check", "files": files,
        "exitCode": incumbent["exitCode"], "dryRun": False, "qualityStatus": incumbent["outcome"],
        "config": CORPUS_POLICY, "configSha256": sha256(policy_bytes),
        "oracle": str(retained), "oracleSha256": sha256(retained_bytes),
        "invocationLimits": observer["ORACLES"]["invocationLimits"],
        "inputSha256": {file: file_hashes[file] for file in files},
    }, policy_bytes, incumbent


def materialize(output, corpora, source_repositories):
    """Prepare immutable data and expected exits before observing a sample."""
    oracle = runpy.run_path(str(ROOT / "qualify-performance.py"))
    incumbents = {}
    for name in oracle["CORPORA"]:
        original_bytes = oracle["load_incumbent_bytes"](name)
        ensure(sha256(original_bytes) == oracle["ORACLES"]["corpora"][name]["incumbentBytesSha256"],
               f"{name} incumbent bytes differ from the pinned original.")
        incumbents[name] = original_bytes
    specifications, files = basic_workloads(output / "fixture")
    for name, body in files.items():
        fixture(output / "fixture", name, body)
    staged_corpora = {}
    for name, revision in oracle["CORPORA"].items():
        source = source_repositories.get(name)
        original = oracle["manifest"](corpora / name, revision, source)
        verify_corpus_identity(name, original, oracle["ORACLES"]["corpora"][name])
        staged = output / (name + "-data")
        staged.mkdir()
        for record in original["files"]:
            member = Path(record["path"])
            destination = staged / member
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(corpora / name / member, destination)
            ensure(file_digest(destination).hexdigest() == record["sha256"],
                   f"Copied corpus input differs: {name}/{member}")
        incumbent_bytes = incumbents[name]
        spec, policy_bytes, _ = corpus_workload(output, name, original, oracle, incumbent_bytes)
        policy = staged / CORPUS_POLICY
        policy.parent.mkdir()
        policy.write_bytes(policy_bytes)
        (output / (name + "-incumbent.json")).write_bytes(incumbent_bytes)
        specifications[name] = spec
        staged_corpora[name] = original
    ensure(set(specifications) == WORKLOAD_LIMITS.keys(), "Qualification workload inventory differs.")
    return specifications, staged_corpora


def verify_inputs(spec):
    if spec.get("oracle"):
        ensure(file_digest(Path(spec["oracle"])).hexdigest() == spec["oracleSha256"],
               "Frozen corpus oracle changed.")
    if spec.get("config"):
        ensure(file_digest(Path(spec["root"]) / spec["config"]).hexdigest() == spec["configSha256"],
               "Frozen corpus policy changed.")
    for name, expected in spec["inputSha256"].items():
        ensure(file_digest(Path(spec["root"]) / name).hexdigest() == expected,
               f"Workload input changed: {name}")


def cli_path(package, metadata=None):
    if metadata is None:
        package = Path(package).resolve(strict=True)
        metadata = read(package / "package.json")
    cli = Path(metadata["bin"]["markdown-quality"])
    ensure(not cli.is_absolute() and not cli.drive and ".." not in cli.parts, "Unsafe installed CLI path.")
    entry = (package / cli).resolve(strict=True)
    ensure(entry.is_file() and entry.is_relative_to(package),
           "CLI entry does not belong to the admitted package.")
    for directory in entry.parents:
        if directory == package:
            break
        ensure(directory.name.lower() != "node_modules" and not (directory / "package.json").exists(),
               "CLI entry does not belong to the admitted package.")
    return str(entry)


def observe_package_metadata(package, backend, expected_version):
    """The observer is directly callable, so a matching caller pin alone cannot select legacy grammar."""
    reject_retired_version(expected_version)
    manifest_version({"version": expected_version}, backend)
    limit = 1024 * 1024
    with (Path(package) / "package.json").open("rb") as stream:
        data = stream.read(limit + 1)
    ensure(len(data) <= limit, "Installed core package manifest exceeds the size limit.")
    metadata = json.loads(data)
    ensure(metadata.get("name") == PACKAGE.as_posix().removeprefix("node_modules/"),
           "Unexpected installed core package name.")
    version = metadata.get("version")
    reject_retired_version(version)
    ensure(version == expected_version, "Installed core package version differs from the admitted version.")
    return metadata


def observe(node, package, backend, expected_version, spec_path, output, observer, instrument_cli=False):
    """Record an arm and admit its public result only for the parent lane's frozen version."""
    package = Path(package).resolve(strict=True)
    metadata = observe_package_metadata(package, backend, expected_version)
    return observe_admitted(node, package, backend, spec_path, output, observer, instrument_cli, metadata)


def observe_admitted(node, package, backend, spec_path, output, observer, instrument_cli, metadata):
    spec = read(spec_path)
    root = Path(spec["root"])
    verify_inputs(spec)
    env = observer["isolated_environment"]()
    stdout_path = output / "stdout.json"
    stderr_path = output / "stderr.txt"
    method = spec["method"]
    worker_path = str(output / "worker-count.json")
    if method == "cli":
        cli = cli_path(package, metadata)
        preload = []
        if instrument_cli:
            trace = output / "cli-worker-events.ndjson"
            with trace.open("xb"):
                pass
            preload = ["--import", CLI_WORKER_TRACE.as_uri() + "?" + urlencode({
                "target": str(Path(cli).with_name("execution-worker.js")),
                "executable": cli, "trace": str(trace),
            })]
        command = [node, *preload, cli, spec["mode"],
                   "--root", str(root), "--json", "--", *spec["files"]]
    elif method == "corpus":
        command = observer["performance_command"](
            node, cli_path(package, metadata), root, spec["config"], backend, worker_path,
            admitted_package=(package, metadata["version"]),
        )
    else:
        command = [node, str(DRIVER), method, package, backend, spec_path, worker_path, "", metadata["version"]]
    ensure(not instrument_cli or method == "cli", "Thread probes only support the actual CLI.")
    code, wall_ms, resource = observer["observe_process"](command, root, env, stdout_path, stderr_path)
    process = {**resource, "processWallMs": wall_ms, "exitCode": code,
               "stdoutSha256": file_digest(stdout_path).hexdigest(),
               "stderrSha256": file_digest(stderr_path).hexdigest()}
    write(output / "process-observation.json", process)
    if instrument_cli:
        write(output / "cli-worker-count.json", cli_worker_counts(trace.read_bytes()))
    ensure(not resource["timedOut"], "Workload exceeded observer deadline.")
    ensure(resource["activeDescendants"] == 0, "Workload left active descendants.")
    ensure(code == (0 if method == "direct" else spec["exitCode"]),
           f"Unexpected benchmark exit: {code}; see {stderr_path}")
    verify_inputs(spec)
    raw = read(stdout_path)
    if method != "direct":
        verify_report_identity(raw, backend, read(package / "assets/tool-manifest.json"), metadata["version"])
        verify_public_workload(raw, spec, code)
        if method == "corpus":
            verify_corpus_outcome(raw, read(Path(spec["oracle"])), observer)
        subprocess.run(
            [node, str(DRIVER), "validate-result", package, backend, spec_path, str(stdout_path), "", metadata["version"]],
            cwd=root, env=env, timeout=30, check=True, capture_output=True,
        )
    worker_data = read(Path(worker_path)) if method in ("sdk", "corpus") else None
    measured = (
        raw["elapsedMs"] if method == "direct"
        else worker_data["sdkCallMs"] if spec.get("metric") == "initialized-sdk-call"
        else wall_ms
    )
    record = {**process, "backend": backend, "wallMs": measured,
              "outcomeSha256": outcome_digest(raw, method, backend),
              "processObservationSha256": file_digest(output / "process-observation.json").hexdigest()}
    if method != "direct":
        record.update(observer["result_telemetry"](raw))
        record["resultFields"] = sorted(raw.keys())
    if worker_data:
        record["workerCount"] = worker_data["workers"]
        if "sdkCallMs" in worker_data:
            record["sdkCallMs"] = worker_data["sdkCallMs"]
        record["workerCountSha256"] = file_digest(Path(worker_path)).hexdigest()
    if method == "direct":
        record["workerCount"] = raw["workers"]
    if instrument_cli:
        record["workerCountSha256"] = file_digest(output / "cli-worker-count.json").hexdigest()
        record["workerEventsSha256"] = file_digest(trace).hexdigest()
    write(output / "observation.json", record)


def cli_worker_counts(original):
    events = [json.loads(line) for line in original.splitlines()]
    for event in events:
        ensure(type(event["pid"]) is int and event["pid"] > 0, "Invalid CLI worker process identity.")
    cli = [event for event in events if event["kind"] == "cli"]
    supervisor = [event for event in events if event["kind"] == "supervisor"]
    launch = [event for event in events if event["kind"] == "supervisor-launch"]
    ensure(len(cli) == len(supervisor) == len(launch) == 1 and events[0] == cli[0]
           and cli[0]["pid"] == supervisor[0]["parent"] == launch[0]["pid"]
           and supervisor[0]["pid"] == launch[0]["child"] != cli[0]["pid"],
           "CLI worker trace lacks the actual supervised child process.")
    worker_events = [event for event in events if event["kind"] not in ("cli", "supervisor", "supervisor-launch")]
    active, observed, peak = set(), set(), 0
    for event in worker_events:
        identity = event["threadId"]
        ensure(event["pid"] == supervisor[0]["pid"] and type(identity) is int and identity > 0,
               "CLI worker event originated outside its supervised process.")
        if event["kind"] == "worker-start":
            ensure(identity not in observed, "Repeated CLI worker thread identity.")
            observed.add(identity)
            active.add(identity)
            peak = max(peak, len(active))
        else:
            ensure(event["kind"] == "worker-finish" and identity in active, "Unmatched CLI worker exit.")
            active.remove(identity)
    ensure(observed and not active, "The instrumented CLI did not expose completed Node document workers.")
    return {"schemaVersion": 1, "cliPid": cli[0]["pid"], "supervisorPid": supervisor[0]["pid"],
            "observedWorkers": len(observed), "peakWorkers": peak, "threadIds": sorted(observed)}


def canonical_digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8"))


ANALYZER_NAMES = {
    "nativeInvocationTimeoutMs": "sentenceFormatterTimeoutMs",
    "maxNativeOutputBytes": "maxSentenceFormatterOutputBytes",
    "nativeStagingAccessTimeoutMs": "privateDirectoryAccessTimeoutMs",
    "maxNativeStagingCommandOutputBytes": "maxPrivateDirectoryCommandOutputBytes",
}
VERSIONED_FIELDS = {
    "root", "schemaVersion", "engine", "defaultConfigurationSha256",
    "policyResolverInputsSha256", "effectiveConfigurationSha256",
}


def outcome_projection(raw, backend):
    """Retain every public field except explicitly versioned identities and root paths."""
    result = json.loads(json.dumps(raw))
    result["package"].pop("version")
    for field in VERSIONED_FIELDS:
        result.pop(field, None)
    if backend != "native":
        return result

    def legacy_limits(limits, prefix=""):
        for old, new in ANALYZER_NAMES.items():
            prior, current = prefix + old, prefix + new
            if prior in limits:
                ensure(current not in limits, "Duplicated native and WASM policy fields")
                limits[current] = limits.pop(prior)
        limits.pop(prefix + "nativeThreads", None)

    configuration = result.get("configuration")
    if configuration is not None:
        ensure(configuration["schemaVersion"] == 3, "Unexpected native configuration schema.")
        configuration["schemaVersion"] = 4
        legacy_limits(configuration["analyzerLimits"])
    if result.get("policy") is not None:
        legacy_limits(result["policy"]["analyzerLimits"])
    resource = result.get("resourcePolicy")
    if resource is not None:
        legacy_limits(resource["origins"], "analyzerLimits.")
        resource["externalConstraints"] = resource["externalConstraints"].replace(
            "Node/V8 heap and stack defaults, JavaScript string",
            "Node/V8 heap and stack defaults, the Snapper WebAssembly memory maximum, JavaScript string",
        )
    return result


def outcome_digest(raw, method, backend):
    if method == "direct":
        ensure("outcome" in raw and raw.get("workers") == 1, "Missing direct adapter outcome.")
        return canonical_digest(raw["outcome"])
    return canonical_digest(outcome_projection(raw, backend))


def verify_public_workload(raw, spec, code):
    mode, dry_run = spec["mode"], spec["dryRun"]
    status = "previewed" if dry_run else "completed"
    basis = "input" if mode == "check" else ("candidate" if dry_run else "applied")
    candidates = spec.get("candidates", {})
    write_status = "unchanged" if mode == "format" and not dry_run else "not-requested"
    selection = "full" if spec["method"] == "corpus" else "explicit"
    ensure("document" in raw and raw["document"] is None and raw["selection"]["mode"] == selection,
           "Captured result must use the predeclared physical document selection.")
    ensure(raw["operation"] == mode and raw["dryRun"] is dry_run and raw["updateLinks"] is False
           and raw["exitCode"] == code == spec["exitCode"]
           and raw["operationStatus"] == status and raw["qualityStatus"] == spec["qualityStatus"]
           and raw["qualityBasis"] == basis and raw["selection"]["files"] == spec["files"]
           and not raw["writtenPaths"] and not raw["errors"] and not raw["refusals"],
           "Captured public result disagrees with its predeclared workload operation or outcome.")
    expected = [{"path": name, "analysisStatus": "completed", "writeStatus": write_status,
                 "candidate": candidates.get(name)} for name in spec["files"]]
    ensure(raw["documentResults"] == expected,
           "Captured public result has different document results or formatted candidate bytes.")


def reopen_outcome(directory, arm, method):
    raw = json.loads(pinned_bytes(directory / "stdout.json", arm["stdoutSha256"]))
    pinned_bytes(directory / "stderr.txt", arm["stderrSha256"])
    ensure(outcome_digest(raw, method, arm["backend"]) == arm["outcomeSha256"],
           "Outcome digest does not match the retained result original.")
    return raw


def parity_spec():
    originals = runpy.run_path(str(ROOT / "performance_prototype.py"))["prototype_inputs"]()
    return {
        "fixtures": [{"name": name, "sha256": sha256(body),
                      "contentBase64": base64.b64encode(body).decode("ascii")}
                     for name, body in originals.items()],
        "writeInputs": {f"batch/stable-{index}.md": f"# Document {index}\n\n" + DIRTY for index in range(32)},
        "writeExpected": {f"batch/stable-{index}.md": sha256((f"# Document {index}\n\n" + STABLE).encode("utf-8"))
                          for index in range(32)},
    }


def verify_parity(directory, run):
    spec = read(directory / "spec.json")
    ensure(spec == parity_spec(), "Parity inputs differ from the accepted prototype originals.")
    report_hashes, outcomes = {}, {}
    for case in spec["fixtures"]:
        for operation in ("check", "format"):
            filename = case["name"] + "-" + operation + ".json"
            identities = []
            for backend in ("native", "wasm"):
                original = directory / backend / filename
                raw = read(original)
                ensure(raw["operation"] == operation and raw["exitCode"] != 2 and raw["writtenPaths"] == []
                       and raw["document"]["path"] == case["name"] + ".md",
                       f"Wrong logical operation or write behavior for {filename}.")
                document = base64.b64decode(raw["document"]["contentBase64"], validate=True)
                candidate = raw["documentResults"][0]["candidate"]
                if candidate is None:
                    ensure(sha256(document) == case["sha256"], f"Wrong prototype input bytes for {filename}.")
                else:
                    returned = case["sha256"] if raw["operationStatus"] == "refused" else candidate["outputSha256"]
                    ensure(operation == "format" and candidate["inputSha256"] == case["sha256"]
                           and returned == sha256(document), f"Wrong prototype proposal bytes for {filename}.")
                verify_report_identity(raw, backend, run[backend]["tool"], run[backend]["version"])
                identities.append(outcome_digest(raw, "sdk", backend))
                report_hashes[backend + "/" + filename] = file_digest(original).hexdigest()
            ensure(len(set(identities)) == 1, f"Native and WASM fixture outcomes differ: {filename}.")
            outcomes[filename] = identities[0]
    for backend in ("native", "wasm"):
        root = directory / backend
        for name in ("formatter-timeout", "formatter-output", "first-pass", "second-pass"):
            original = root / (name + ".json")
            raw = read(original)
            verify_report_identity(raw, backend, run[backend]["tool"], run[backend]["version"])
            ensure(raw["operation"] == "format" and raw["dryRun"] is False,
                   f"Wrong physical format invocation for {backend}/{name}.")
            if name.startswith("formatter-"):
                limits = raw["policy"]["analyzerLimits"]
                if name == "formatter-timeout":
                    limit = "nativeInvocationTimeoutMs" if backend == "native" else "sentenceFormatterTimeoutMs"
                    expected = limits[limit] == 1 and limits["documentAnalysisTimeoutMs"] is None
                else:
                    limit = "maxNativeOutputBytes" if backend == "native" else "maxSentenceFormatterOutputBytes"
                    expected = limits[limit] == 16
                ensure(expected and raw["exitCode"] == 2 and raw["errors"][0]["code"] == "NATIVE_FAILURE"
                       and raw["writtenPaths"] == [] and raw["operationStatus"] == "failed",
                       f"Missing required {name} behavior.")
            else:
                written = sorted(spec["writeExpected"]) if name == "first-pass" else []
                ensure(raw["exitCode"] == 0 and raw["operationStatus"] == "completed"
                       and raw["qualityStatus"] == "clean" and raw["qualityBasis"] == "applied"
                       and raw["writtenPaths"] == written,
                       f"Unexpected real {name} behavior.")
                candidates = {doc["path"]: doc["candidate"] for doc in raw["documentResults"]}
                ensure(candidates.keys() == spec["writeExpected"].keys(), f"Incomplete {name} selection.")
                for path, target in spec["writeExpected"].items():
                    expected_input = sha256(spec["writeInputs"][path].encode("utf-8")) if written else target
                    candidate = candidates[path]
                    ensure(candidate["inputSha256"] == expected_input and candidate["outputSha256"] == target
                           and candidate["changed"] == bool(written), f"Wrong {name} proposal at {path}.")
            report_hashes[backend + "/" + name + ".json"] = file_digest(original).hexdigest()
        fused = next(record for record in spec["fixtures"] if record["name"] == "fused")
        ensure(file_digest(root / "fault-data/fused.md").hexdigest() == fused["sha256"],
               f"Fault probe changed Markdown bytes: {backend}.")
        for path, digest in spec["writeExpected"].items():
            ensure(file_digest(root / "second-pass-data" / path).hexdigest() == digest,
                   f"Second pass changed first-pass Markdown bytes: {backend}/{path}.")
    return {"fixtures": len(spec["fixtures"]), "reports": report_hashes, "outcomes": outcomes,
            "writeExpected": spec["writeExpected"]}


def prove_parity(node, packages, output, observer):
    directory = output / "parity"
    directory.mkdir()
    spec = parity_spec()
    spec_path = directory / "spec.json"
    write(spec_path, spec)
    for backend, package in packages.items():
        dest = directory / backend
        dest.mkdir()
        with (dest / "driver.stdout.txt").open("xb") as stdout, (dest / "driver.stderr.txt").open("xb") as stderr:
            done = subprocess.run(
                [node, str(PARITY_DRIVER), str(package), backend, str(spec_path), str(dest)],
                stdout=stdout, stderr=stderr, env=observer["isolated_environment"](), timeout=180,
            )
        ensure(done.returncode == 0, f"Untimed prototype parity or fault probe failed: {dest}")
    return directory


def relative_workloads(specifications):
    return {name: {key: value for key, value in spec.items() if key not in ("root", "oracle")}
            for name, spec in specifications.items()}


def verify_workload_preimages(directory, run, observer):
    """Reconstruct paired workloads from independently pinned archived originals."""
    corpora = run["corpora"]
    pinned = observer["ORACLES"]["corpora"]
    ensure(corpora.keys() == pinned.keys(), "Both frozen corpora are required.")
    expected, inputs = basic_workloads(directory / "fixture")
    incumbents = {}
    for name, original in corpora.items():
        verify_corpus_identity(name, original, pinned[name])
        retained = directory / (name + "-incumbent.json")
        ensure(retained.is_file(follow_symlinks=False) and retained.lstat().st_nlink == 1,
               f"Expected a regular evidence file without links: {retained.name}")
        oracle_bytes = pinned_bytes(retained, pinned[name]["incumbentBytesSha256"], observer["INCUMBENT_BYTE_LIMIT"])
        observer["verify_incumbent_result"](name, oracle_bytes, pinned[name])
        spec, policy_bytes, incumbents[name] = corpus_workload(directory, name, original, observer, oracle_bytes)
        verify_corpus_staging(directory / (name + "-data"), original, policy_bytes)
        expected[name] = spec
    ensure(relative_workloads(expected) == relative_workloads(run["workloadPreimages"])
           and set(expected) == set(WORKLOAD_LIMITS)
           and run["workloadPreimageSha256"] == workload_preimage(expected, corpora),
           "Workload inputs differ from the predeclared originals.")
    for name, body in inputs.items():
        path = directory / "fixture" / name
        ensure(path.is_file() and not path.is_symlink() and path.read_bytes() == body.encode("utf-8"),
               f"Workload fixture changed: {name}.")
    return incumbents


def workload_preimage(specifications, corpora):
    return canonical_digest({
        "workloads": relative_workloads(specifications),
        "corpora": {name: {"revision": record["revision"], "files": record["files"]}
                    for name, record in corpora.items()},
    })


def result_field_differences(arms, spec):
    if spec["method"] == "direct":
        return None
    by_backend = {arm["backend"]: arm for arm in arms}
    native = by_backend["native"]
    wasm = by_backend["wasm"]
    differences = {"nativeOnly": sorted(set(native["resultFields"]) - set(wasm["resultFields"])),
                   "wasmOnly": sorted(set(wasm["resultFields"]) - set(native["resultFields"]))}
    ensure(native["resultSchemaVersion"] == 5 and wasm["resultSchemaVersion"] == 6
           and differences == {"nativeOnly": [], "wasmOnly": ["engine"]},
           "Public result fields differ outside the admitted schema-5 to schema-6 engine addition.")
    return differences


def collect_cli_worker_probes(output, specifications, node, package, identities, observer):
    """Record separate CLI worker probes for the same admitted versions as the measured pairs."""
    directory = output / "cli-workers"
    directory.mkdir()
    observations = {}
    for name, spec in specifications.items():
        if spec["method"] != "cli":
            continue
        observations[name] = {}
        for backend in ("native", "wasm"):
            dest = directory / name / backend
            dest.mkdir(parents=True)
            command = [sys.executable, "-B", str(Path(__file__).resolve()), "--observe-workers",
                       node, str(package[backend]), backend, identities[backend]["version"],
                       str(output / name / "spec.json"), str(dest)]
            with (dest / "observer-stdout.txt").open("xb") as stdout, (dest / "observer-stderr.txt").open("xb") as stderr:
                code = observer_process(command, stdout, stderr, observer)
            ensure(code == 0, f"Separate CLI worker probe failed; see {dest}")
            observations[name][backend] = file_digest(dest / "observation.json").hexdigest()
    return observations


def verify_process_original(directory, arm, run):
    raw = pinned_bytes(directory / "process-observation.json", arm["processObservationSha256"])
    process = json.loads(raw)
    ensure(all(arm[key] == value for key, value in process.items())
           and process["memoryMetric"] == run["memoryMetric"]
           and process["activeDescendants"] == 0 and process["timedOut"] is False
           and process["cpuIncludesUnreapedDescendants"] == (run["lane"] == WINDOWS)
           and process["processWallMs"] > 0 and process["peakTreeBytes"] > 0
           and process["userCpuMsIncludingDriver"] >= 0 and process["kernelCpuMsIncludingDriver"] >= 0,
           "Arm resource metrics differ from the original lane observation.")
    return process


def verify_cli_worker_probes(directory, seal, run, outcomes):
    ledger = seal["cliWorkerObservations"]
    expected = {name for name, spec in run["workloadPreimages"].items() if spec["method"] == "cli"}
    ensure(set(ledger) == expected, "Missing required instrumented CLI worker probes.")
    for name, original in ledger.items():
        ensure(set(original) == {"native", "wasm"}, "Both installed backends must supply actual CLI worker evidence.")
        for backend, digest in original.items():
            dest = directory / "cli-workers" / name / backend
            arm = json.loads(pinned_bytes(dest / "observation.json", digest))
            threads = json.loads(pinned_bytes(dest / "cli-worker-count.json", arm["workerCountSha256"]))
            events = pinned_bytes(dest / "cli-worker-events.ndjson", arm["workerEventsSha256"])
            ensure(cli_worker_counts(events) == threads, "CLI worker metrics differ from the actual event original.")
            verify_process_original(dest, arm, run)
            raw = reopen_outcome(dest, arm, "cli")
            verify_public_workload(raw, run["workloadPreimages"][name], arm["exitCode"])
            ensure(arm["backend"] == backend and arm["outcomeSha256"] == outcomes[name],
                   "Instrumented CLI returned a different product outcome.")
            verify_report_identity(raw, backend, run[backend]["tool"], run[backend]["version"])


def observer_process(command, stdout, stderr, observer):
    child = subprocess.Popen(command, stdout=stdout, stderr=stderr, start_new_session=sys.platform == "linux")
    try:
        return child.wait(timeout=150)
    finally:
        if child.poll() is None:
            if sys.platform == "linux":
                child.send_signal(signal.SIGTERM)
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    observer["stop_linux_scope"](child.pid)
                    child.wait(timeout=5)
            else:
                child.kill()
                child.wait(timeout=5)


def reject_retired_version(version):
    ensure(version != "4.0.1", "The 4.0.1 performance comparison is retired.")


def run_series(args):
    wasm_manifest = json.loads(pinned_bytes(args.wasm_manifest, args.wasm_manifest_sha256))
    reject_retired_version(wasm_manifest.get("version"))
    host = actual_host_facts()
    lane = lane_for(host["system"], host["architecture"])
    provenance = None
    if lane == UBUNTU:
        provenance = ubuntu_provenance(args.ubuntu_provenance, args.ubuntu_provenance_sha256, host)
    else:
        ensure(args.ubuntu_provenance is None and args.ubuntu_provenance_sha256 is None,
               "Ubuntu provenance can only accompany the matching running guest.")
    observer = runpy.run_path(str(ROOT / "qualify-performance.py"))
    args.corpora = args.corpora.resolve(strict=True)
    node = str(args.node.resolve(strict=True))
    npm = args.npm_cli.resolve(strict=True)
    ensure(subprocess.check_output([node, "--version"], timeout=15).decode().strip() == REFERENCE_NODE,
           "Unexpected reference Node runtime.")
    runtime = json.loads(subprocess.check_output(
        [node, "-p", "JSON.stringify([process.platform,process.arch])"], timeout=15))
    ensure(runtime == [host["system"], "x64"], "Node and the reference host architecture must agree.")
    npm_version = subprocess.check_output([node, str(npm), "--version"], timeout=15).decode().strip()
    ensure(npm_version == CONSUMER_NPM, "Qualification requires the pinned consumer npm 11.21.2.")
    signed_commit(args.source_repository, NATIVE_COMMIT)
    signed_commit(args.source_repository, args.candidate_commit)
    native, native_lock, native_identity = validate_install(
        args.native_consumer, args.native_manifest, args.native_manifest_sha256,
        NATIVE_COMMIT, "native", lane, args.native_lock_sha256)
    wasm, wasm_lock, wasm_identity = validate_install(
        args.wasm_consumer, args.wasm_manifest, args.wasm_manifest_sha256,
        args.candidate_commit, "wasm", lane, args.wasm_lock_sha256, admitted_manifest=wasm_manifest)
    ensure(native_lock == wasm_lock, "The installed comparison dependency graphs differ.")
    output = args.output.resolve()
    output.mkdir()
    retain_package_originals(output / "native-originals", native_identity, args.native_manifest, args.native_consumer)
    retain_package_originals(output / "wasm-originals", wasm_identity, args.wasm_manifest, args.wasm_consumer)
    shared_path = output / "dependency-lock-records.json"
    write(shared_path, native_lock)
    dependency_readback = json.loads(subprocess.check_output([
        node, str(ROOT / "verify-paired-dependencies.mjs"), str(npm),
        str(args.dependency_cache.resolve(strict=True)), str(shared_path),
        str(args.native_consumer.resolve(strict=True)), str(args.wasm_consumer.resolve(strict=True)),
        json.dumps(native_identity["installedWrappers"]), json.dumps(wasm_identity["installedWrappers"]),
    ], timeout=300))
    ensure(set(dependency_readback["records"]) == set(native_lock), "Incomplete installed dependency readback.")
    write(output / "dependency-readback.json", dependency_readback)
    if provenance:
        destination = output / "ubuntu-provenance"
        destination.mkdir()
        original_path = args.ubuntu_provenance
        receipt = pinned_bytes(original_path / "provenance.json", provenance["provenanceSha256"])
        (destination / "provenance.json").write_bytes(receipt)
        for name, digest in json.loads(receipt)["originals"].items():
            (destination / name).write_bytes(pinned_bytes(original_path / name, digest))
    git_sources = {"owlapi": args.owlapi_source, "webvowl": args.webvowl_source}
    specs, corpora = materialize(output, args.corpora, git_sources)
    package = {"native": native, "wasm": wasm}
    identities = {"native": native_identity, "wasm": wasm_identity}
    if not args.prepare_only:
        parity = prove_parity(node, package, output, observer)
        parity_record = verify_parity(parity, identities)
        write(parity / "verification.json", parity_record)
        # The timed second pass uses the actual first-pass bytes retained by the
        # independently verified real second-pass check, not an authored approximation.
        specs["sdk-idempotent-format"]["root"] = str(parity / "native/second-pass-data")
    run = {
        "schemaVersion": 2, "lane": lane, "node": REFERENCE_NODE, "npm": npm_version,
        "host": host, "ubuntuProvenance": provenance,
        **identities, "corpora": corpora,
        "dependencyGraphSha256": canonical_digest(native_lock), "dependencyCount": len(native_lock),
        "dependencyReadbackSha256": file_digest(output / "dependency-readback.json").hexdigest(),
        "workloadPreimages": specs, "workloadPreimageSha256": workload_preimage(specs, corpora),
        "workloadLimits": WORKLOAD_LIMITS, "firstPairs": FIRST_PAIRS, "extendedPairs": EXTENDED_PAIRS,
        "memoryMetric": observer["MEMORY_METRICS"][host["system"]],
        "nodeExecutableSha256": file_digest(Path(node)).hexdigest(),
        "npmEntrypointSha256": file_digest(npm).hexdigest(),
        "method": "Sequential fresh Node process for every public arm; staged warm filesystem with no cache reset; "
                  "correctness validation after measurement. Dirty SDK ratios use only the initialized runQuality call. "
                  "Process wall time remains separately recorded and gates the public ceiling. "
                  "Each direct adapter warms once in its own worker.",
        "workerMetric": "Worker creation events in SDK and corpus processes; direct adapter has one dedicated worker. "
                        "Separate unmeasured CLI probes trace worker starts and exits in the actual supervised child.",
    }
    write(output / "run.json", run)
    if args.prepare_only:
        print(json.dumps({"prepared": True, "lane": lane, "output": str(output)}))
        return 0
    six_corpus = output / "six-corpus"
    observer["qualify"](node, cli_path(wasm), args.corpora, six_corpus, git_sources)
    six_corpus_sha256 = file_digest(six_corpus / "qualification.json").hexdigest()
    # Apply the same frozen lane admission used by guard replay before timing pairs.
    verify_six_corpora(six_corpus, six_corpus_sha256, run, observer)
    decisions = {}
    for name, spec in specs.items():
        workload = output / name
        workload.mkdir()
        spec_path = workload / "spec.json"
        write(spec_path, spec)
        ledger = workload / "pairs.ndjson"
        pairs = []

        def observe_pair(index):
            order = pair_order(index)
            arms = []
            for backend in order:
                observation = workload / f"{index:02d}-{backend}"
                observation.mkdir()
                command = [sys.executable, "-B", str(Path(__file__).resolve()), "--observe",
                           node, str(package[backend]), backend, identities[backend]["version"],
                           str(spec_path), str(observation)]
                with (observation / "observer-stdout.txt").open("xb") as stdout, \
                        (observation / "observer-stderr.txt").open("xb") as stderr:
                    code = observer_process(command, stdout, stderr, observer)
                ensure(code == 0, f"Observer failed; see {observation}")
                arms.append(read(observation / "observation.json"))
            pair = {"index": index, "arms": arms}
            if spec["method"] != "direct":
                pair["resultFieldDifferences"] = result_field_differences(arms, spec)
            with ledger.open("a", encoding="utf-8", newline="\n") as out:
                out.write(json.dumps(pair, separators=(",", ":")) + "\n")
            pairs.append(pair)

        for index in range(1, FIRST_PAIRS + 1):
            observe_pair(index)
        initial = evaluate_completed(name, pairs)
        write(workload / "first-decision.json", initial)
        if initial["status"] == "extend":
            for index in range(FIRST_PAIRS + 1, EXTENDED_PAIRS + 1):
                observe_pair(index)
        decisions[name] = evaluate_completed(name, pairs)
        write(workload / "decision.json", decisions[name])

    cli_worker_observations = collect_cli_worker_probes(output, specs, node, package, identities, observer)
    for name, archived in corpora.items():
        ensure(observer["manifest"](args.corpora / name, archived["revision"], git_sources[name]) == archived,
               f"Original corpus changed during qualification: {name}")
        for record in archived["files"]:
            path = output / (name + "-data") / record["path"]
            ensure(file_digest(path).hexdigest() == record["sha256"],
                   f"Staged corpus data changed: {name}/{record['path']}")
    passed = all(result["status"] in ("passed", "recorded") for result in decisions.values())
    write(output / "gate.json", {"schemaVersion": 2, "passed": passed, "workloads": decisions})
    write(output / "evidence.json", {
        "schemaVersion": 1, "lane": lane,
        "runSha256": file_digest(output / "run.json").hexdigest(),
        "gateSha256": file_digest(output / "gate.json").hexdigest(),
        "sixCorpusSha256": six_corpus_sha256,
        "parityVerificationSha256": file_digest(output / "parity/verification.json").hexdigest(),
        "cliWorkerObservations": cli_worker_observations,
        "ledgerSha256": {name: file_digest(output / name / "pairs.ndjson").hexdigest()
                         for name in WORKLOAD_LIMITS},
    })
    print(json.dumps({"passed": passed, "lane": lane, "output": str(output),
                      "evidenceSha256": file_digest(output / "evidence.json").hexdigest()}))
    return 0 if passed else 2


def verify_corpus_outcome(quality, incumbent, observer):
    ensure(quality["selection"]["files"] == incumbent["selection"]["files"]
           and quality["diagnostics"] == incumbent["diagnostics"]
           and quality["exitCode"] == incumbent["exitCode"]
           and observer["outcome"](quality) == incumbent["outcome"],
           "Corpus output differs from the frozen ordered result oracle.")


def verify_six_corpora(source, summary_sha256, run, observer, *, expected_node=REFERENCE_NODE, incumbents=None):
    """Admit the six-run corpus originals against the frozen lane and expected summary digest."""
    summary = json.loads(pinned_bytes(source / "qualification.json", summary_sha256))
    ensure(summary["node"] == expected_node and summary["platform"] == run["host"]["system"]
           and set(summary["corpora"]) == set(run["corpora"]) == set(observer["CORPORA"]),
           "Both six-run reference corpus observations are required.")
    for name, result in summary["corpora"].items():
        observations = result["observations"]
        incumbent = observer["load_incumbent"](name) if incumbents is None else incumbents[name]
        original = run["corpora"][name]
        verify_corpus_identity(name, original, observer["ORACLES"]["corpora"][name])
        policy = (json.dumps(observer["translate_policy"](observer["POLICIES"][name]), indent=2) + "\n").encode("utf-8")
        verify_corpus_staging(source / (name + "-data"), original, policy)
        ensure(result["policySource"] == observer["ORACLES"]["policySource"]
               and result["invocationLimits"] == observer["ORACLES"]["invocationLimits"]
               and result["trustedFixturePolicySha256"] == sha256(policy),
               f"Full corpus report has the wrong predeclared controls: {name}.")
        ensure(result["incumbentResultSha256WithoutVersion"] ==
               observer["ORACLES"]["corpora"][name]["resultSha256WithoutVersion"],
               f"Full corpus report has the wrong retained oracle: {name}")
        ensure(len(observations) == 6 and result["manifest"] == run["corpora"][name]
               and result["retainedIncumbentFullResultOracleVerified"] is True
               and result["completeDiagnosticAndSelectedSourceParity"] is True,
               f"Incomplete admitted full-corpus evidence: {name}")
        ensure(result["observedP95Ms"] == max(item["elapsedMs"] for item in observations) <= MAX_PUBLIC_MS
               and max(item["peakTreeBytes"] for item in observations) == result["peakTreeBytes"] <= MAX_PUBLIC_BYTES,
               f"Full corpus exceeded its published resource limits: {name}")
        for index, record in enumerate(observations, 1):
            prefix = source / f"{name}-{index}"
            raw = pinned_bytes(prefix.with_suffix(".stdout.json"), record["resultSha256"])
            pinned_bytes(prefix.with_suffix(".stderr.txt"), record["stderrSha256"])
            workers = json.loads(pinned_bytes(prefix.with_suffix(".workers.json"), record["workerCountSha256"]))
            ensure(workers == {"workers": record["workerCount"]}, "Corpus worker telemetry differs.")
            captured = read(prefix.with_suffix(".process.json"))
            ensure(read(prefix.with_suffix(".resources.json")) == record
                   and all(record[key] == value for key, value in captured.items())
                   and captured["timedOut"] is False,
                   f"Full corpus resource original differs: {name} sample {index}.")
            quality = json.loads(raw)
            verify_public_workload(quality, run["workloadPreimages"][name], record["exitCode"])
            verify_corpus_outcome(quality, incumbent, observer)
            ensure(record["activeDescendants"] == 0 and record["memoryMetric"] == run["memoryMetric"]
                   and record["exitCode"] == quality["exitCode"] and record["version"] == run["wasm"]["version"]
                   and record["diagnostics"] == quality["diagnostics"] and not quality["errors"],
                   f"Invalid full corpus result: {name} sample {index}.")
            verify_report_identity(quality, "wasm", run["wasm"]["tool"], run["wasm"]["version"])


def verify_report_identity(report, backend, tool, version):
    schema = 5 if backend == "native" else 6
    ensure(report["schemaVersion"] == schema
           and report["package"] == {"name": "@hadden-industries/markdown-quality", "version": version}
           and report["tools"]["snapper"] == tool["snapperVersion"],
           "Captured result differs from the admitted package, formatter version or schema.")
    if backend == "wasm":
        validate_recorded_engine(report["engine"], tool)
    else:
        ensure("engine" not in report, "A native result reported a different backend.")


def replay_gate(directory, evidence_sha256, commit, manifest_sha256, *, for_promotion=False):
    """Reopen a sealed lane and recompute its policy from the original observations."""
    seal = json.loads(pinned_bytes(directory / "evidence.json", evidence_sha256))
    run = json.loads(pinned_bytes(directory / "run.json", seal["runSha256"]))
    gate = json.loads(pinned_bytes(directory / "gate.json", seal["gateSha256"]))
    candidate = run["wasm"]
    if for_promotion:
        reject_retired_version(candidate["version"])
    lane = run["lane"]
    host = run["host"]
    ensure(seal["schemaVersion"] == 1 and run["schemaVersion"] == 2 and seal["lane"] == lane
           and lane == lane_for(host["system"], host["architecture"]), "Invalid qualification lane receipt.")
    if lane == UBUNTU:
        expected = run["ubuntuProvenance"]
        ensure(expected, "Missing authenticated Ubuntu acceleration evidence.")
        observed = ubuntu_provenance(directory / "ubuntu-provenance", expected["provenanceSha256"], host)
        ensure(observed == expected, "Ubuntu receipt differs from the original hardware evidence.")
    else:
        ensure(run["ubuntuProvenance"] is None, "Ubuntu provenance cannot qualify a Windows observation.")
    ensure(candidate["source"]["head"] == commit and candidate["source"]["clean"] is True
           and candidate["manifestSha256"] == manifest_sha256
           and [item["name"] for item in candidate["archives"]] == ["core"],
           "Gate evidence belongs to a different candidate.")
    native = run["native"]
    key, digest = NATIVE_EXECUTABLE[lane]
    ensure(native["source"]["head"] == NATIVE_COMMIT and native["source"]["clean"] is True
           and native["tool"]["platforms"][key]["sha256"] == digest,
           "Gate evidence belongs to a different native control.")
    observer = runpy.run_path(str(ROOT / "qualify-performance.py"))
    expected_node, expected_npm = REFERENCE_NODE, CONSUMER_NPM
    if not for_promotion and (evidence_sha256, commit, manifest_sha256) == WINDOWS_400_PINS:
        ensure(lane == WINDOWS and candidate["version"] == "4.0.0", "Invalid historical Windows receipt.")
        expected_node, expected_npm = "v26.14.0", "11.21.2"
    ensure(run["workloadLimits"] == WORKLOAD_LIMITS and run["node"] == expected_node and run["npm"] == expected_npm
           and run["firstPairs"] == FIRST_PAIRS and run["extendedPairs"] == EXTENDED_PAIRS
           and run["memoryMetric"] == observer["MEMORY_METRICS"][host["system"]]
           and set(run["workloadPreimages"]) == set(seal["ledgerSha256"]) == set(WORKLOAD_LIMITS),
           "Gate evidence changed the accepted workload policy.")
    locked_dependencies = read(directory / "dependency-lock-records.json")
    verify_shared_lock(locked_dependencies)
    verify_package_originals(directory / "native-originals", native, "native", locked_dependencies)
    verify_package_originals(directory / "wasm-originals", candidate, "wasm", locked_dependencies)
    shared = json.loads(pinned_bytes(directory / "dependency-readback.json", run["dependencyReadbackSha256"]))["records"]
    ensure(len(shared) == len(locked_dependencies) == run["dependencyCount"] == SHARED_DEPENDENCIES
           and shared.keys() == locked_dependencies.keys()
           and canonical_digest(locked_dependencies) == run["dependencyGraphSha256"],
           "Sealed shared dependency inventory differs.")
    for name, actual in shared.items():
        locked = locked_dependencies[name]
        ensure(actual["version"] == locked["version"] and actual["integrity"] == locked["integrity"]
               and type(actual["files"]) is int and actual["files"] > 0
               and re.fullmatch(r"[a-f0-9]{64}", actual["inventorySha256"]),
               f"Installed dependency receipt differs: {name}")
    incumbents = verify_workload_preimages(directory, run, observer)
    verify_six_corpora(directory / "six-corpus", seal["sixCorpusSha256"], run, observer,
                       expected_node=expected_node, incumbents=incumbents)
    observed_parity = verify_parity(directory / "parity", run)
    archived_parity = json.loads(pinned_bytes(directory / "parity/verification.json", seal["parityVerificationSha256"]))
    ensure(observed_parity == archived_parity, "The original prototype, fault and write evidence changed.")
    decisions, outcomes = {}, {}
    for name in WORKLOAD_LIMITS:
        root = directory / name
        spec = read(root / "spec.json")
        ensure(spec == run["workloadPreimages"][name], "Measured workload differs from its predeclared specification.")
        pairs = [json.loads(line) for line in pinned_bytes(
            root / "pairs.ndjson", seal["ledgerSha256"][name]).decode("utf-8").splitlines()]
        decisions[name] = evaluate_completed(name, pairs)
        incumbent = incumbents[name] if spec["method"] == "corpus" else None
        outcome_hashes = set()
        for pair in pairs:
            ensure(pair.get("resultFieldDifferences") == result_field_differences(pair["arms"], spec),
                   "Pair ledger does not account for the admitted result-field differences.")
            for arm in pair["arms"]:
                observation = root / f"{pair['index']:02d}-{arm['backend']}"
                ensure(read(observation / "observation.json") == arm, "Pair ledger differs from a captured arm.")
                result = reopen_outcome(observation, arm, spec["method"])
                verify_process_original(observation, arm, run)
                if spec["method"] in ("sdk", "corpus"):
                    workers = json.loads(pinned_bytes(observation / "worker-count.json", arm["workerCountSha256"]))
                    ensure(workers["workers"] == arm["workerCount"], "Arm worker telemetry differs.")
                    if spec["method"] == "sdk":
                        ensure(arm["sdkCallMs"] == workers["sdkCallMs"], "SDK call measurement differs.")
                if spec.get("metric") == "initialized-sdk-call":
                    ensure(arm["wallMs"] == arm["sdkCallMs"], "Wrong measurement selected for the initialized SDK claim.")
                elif spec["method"] == "direct":
                    ensure(arm["wallMs"] == result["elapsedMs"] and arm["workerCount"] == result["workers"],
                           "Wrong measurement selected for direct adapter.")
                else:
                    ensure(arm["wallMs"] == arm["processWallMs"], "Wrong process measurement selected.")
                if spec["method"] != "direct":
                    verify_public_workload(result, spec, arm["exitCode"])
                    ensure(sorted(result) == arm["resultFields"]
                           and result["schemaVersion"] == arm["resultSchemaVersion"],
                           "Captured arm violates its result schema contract.")
                    identity = run[arm["backend"]]
                    verify_report_identity(result, arm["backend"], identity["tool"], identity["version"])
                    if incumbent is not None:
                        verify_corpus_outcome(result, incumbent, observer)
                outcome_hashes.add(arm["outcomeSha256"])
        ensure(len(outcome_hashes) == 1, f"{name}: product outcomes changed across observations.")
        outcomes[name] = outcome_hashes.pop()
    verify_cli_worker_probes(directory, seal, run, outcomes)
    passed = all(result["status"] in ("passed", "recorded") for result in decisions.values())
    ensure(gate == {"schemaVersion": 2, "passed": passed, "workloads": decisions},
           "Recomputed gate differs from the original decision.")
    return {"lane": lane, "passed": passed, "workloads": decisions, "outcomes": outcomes,
            "targetedOutcomes": observed_parity["outcomes"],
            "workloadPreimageSha256": run["workloadPreimageSha256"],
            "dependencyGraphSha256": run["dependencyGraphSha256"],
            "nativeSource": native["source"], "candidateCore": candidate["archives"][0],
            "candidateEngine": candidate["tool"]["engine"]}


def admit_release_evidence(receipts, pins, source_repository, candidate_commit, candidate_manifest_sha256):
    """Require both separately authenticated, passing lanes for the same exact candidate."""
    ensure(set(receipts) == set(pins) == set(LANES) and all(receipts.get(lane) and pins.get(lane) for lane in LANES),
           "Windows and hardware-backed Ubuntu 26.04 performance evidence are both required.")
    signed_commit(source_repository, candidate_commit)
    results = {lane: replay_gate(receipts[lane], pins[lane], candidate_commit, candidate_manifest_sha256, for_promotion=True)
               for lane in LANES}
    ensure(all(result["lane"] == lane and result["passed"] is True for lane, result in results.items()),
           "Both performance gates must pass under their own lane.")
    for key in ("workloadPreimageSha256", "dependencyGraphSha256", "nativeSource",
                "candidateCore", "candidateEngine", "outcomes", "targetedOutcomes"):
        ensure(results[WINDOWS][key] == results[UBUNTU][key],
               f"Promotion lane evidence has different {key}.")
    return {"schemaVersion": 1, "passed": True, "candidateCommit": candidate_commit,
            "candidateManifestSha256": candidate_manifest_sha256,
            "laneEvidenceSha256": {lane: pins[lane] for lane in LANES},
            "workloads": {lane: result["workloads"] for lane, result in results.items()}}


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "--admit-release":
        parser = argparse.ArgumentParser(description=admit_release_evidence.__doc__)
        parser.add_argument("--admit-release", action="store_true", required=True)
        parser.add_argument("--windows", type=Path, required=True)
        parser.add_argument("--ubuntu", type=Path, required=True)
        parser.add_argument("--windows-evidence-sha256", required=True)
        parser.add_argument("--ubuntu-evidence-sha256", required=True)
        parser.add_argument("--source-repository", type=Path, required=True)
        parser.add_argument("--candidate-commit", required=True)
        parser.add_argument("--wasm-manifest-sha256", required=True)
        args = parser.parse_args()
        print(json.dumps(admit_release_evidence(
            {WINDOWS: args.windows, UBUNTU: args.ubuntu},
            {WINDOWS: args.windows_evidence_sha256, UBUNTU: args.ubuntu_evidence_sha256},
            args.source_repository, args.candidate_commit, args.wasm_manifest_sha256)))
        return 0
    if len(sys.argv) > 1 and sys.argv[1] == "--gate":
        parser = argparse.ArgumentParser(description=replay_gate.__doc__)
        parser.add_argument("--gate", type=Path, required=True)
        parser.add_argument("--evidence-sha256", required=True)
        parser.add_argument("--source-repository", type=Path, required=True)
        parser.add_argument("--candidate-commit", required=True)
        parser.add_argument("--wasm-manifest-sha256", required=True)
        args = parser.parse_args()
        signed_commit(args.source_repository, args.candidate_commit)
        result = replay_gate(args.gate, args.evidence_sha256, args.candidate_commit, args.wasm_manifest_sha256, for_promotion=True)
        print(json.dumps(result))
        return 0 if result["passed"] else 2
    if len(sys.argv) > 1 and sys.argv[1] in ("--observe", "--observe-workers"):
        node, package, backend, expected_version, spec_path, output = sys.argv[2:]
        package = Path(package).resolve(strict=True)
        metadata = observe_package_metadata(package, backend, expected_version)
        observer = runpy.run_path(str(ROOT / "qualify-performance.py"))
        observer["observe_in_owned_scope"](
            observe_admitted, node, package, backend, Path(spec_path), Path(output), observer,
            sys.argv[1] == "--observe-workers", metadata,
        )
        return 0
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("node", "npm-cli", "source-repository", "native-consumer", "native-manifest",
                 "wasm-consumer", "wasm-manifest", "corpora", "output", "dependency-cache"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("native-manifest-sha256", "wasm-manifest-sha256", "candidate-commit",
                 "native-lock-sha256", "wasm-lock-sha256"):
        parser.add_argument("--" + name, required=True)
    for name in ("owlapi-source", "webvowl-source", "ubuntu-provenance"):
        parser.add_argument("--" + name, type=Path)
    parser.add_argument("--ubuntu-provenance-sha256")
    parser.add_argument("--prepare-only", action="store_true",
                        help="Authenticate inputs and record work specifications without measuring any arms")
    return run_series(parser.parse_args())


if __name__ == "__main__":
    if sys.platform == "linux":
        def interrupted(signum, frame):
            raise InterruptedError("Paired qualification interrupted")
        signal.signal(signal.SIGTERM, interrupted)
    sys.exit(main())
