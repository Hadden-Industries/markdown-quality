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
from performance_host import (
    LANES, REFERENCE_NODE, UBUNTU, WINDOWS, actual_host_facts, lane_for,
    pinned_bytes, ubuntu_provenance,
)

ROOT = Path(__file__).resolve().parent
DRIVER = ROOT / "paired-performance-driver.mjs"
PACKAGE = Path("node_modules/@hadden-industries/markdown-quality")
NATIVE_COMMIT = "47e65d53dfd373ee5b087130ee2219e2c6797f35"
NATIVE_EXECUTABLE = {
    WINDOWS: ("win32-x64", "11f8a035c85a3df479b07338b52b438e9e0160c3c0e7c1f3558bb4579230a9d2"),
    UBUNTU: ("linux-x64", "b8d1975d40fc28314ce0e1191b484960685c66f2dc2bca2f5352e5d7e5f4a429"),
}
LEGACY_CONTROLS = set([
    "node_modules/@hadden-industries/markdown-quality-win32-x64",
    "node_modules/@hadden-industries/markdown-quality-linux-x64",
])
STABLE = "One sentence.\nAnother sentence.\n"
DIRTY = "One sentence. Another sentence.\n"
LARGE = "# Large document\n\n" + (
    "Dr. Baum read version 1.2.3. The second sentence contains [a link](#large-document) "
    "and \x60literal text\x60. Åsne wrote a third sentence.\n\n"
) * 1900


def read(path):
    return json.loads(path.read_bytes())


def write(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as out:
        json.dump(value, out, ensure_ascii=False, indent=2)
        out.write("\n")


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


def validate_install(consumer, manifest_path, manifest_sha256, commit, version, backend, lane):
    native_platform, native_sha256 = NATIVE_EXECUTABLE[lane]
    ensure(file_digest(manifest_path).hexdigest() == manifest_sha256,
           "Release manifest differs from its admitted digest.")
    consumer, manifest_path = consumer.resolve(strict=True), manifest_path.resolve(strict=True)
    manifest = read(manifest_path)
    source = manifest["source"]
    ensure(source["head"] == commit and source["clean"] is True and manifest["version"] == version,
           "Benchmark installation is not bound to the requested clean source.")
    package = consumer / PACKAGE
    observed_source = read(package / "assets/source-identity.json")
    ensure(observed_source == source, "Installed provenance differs from the release manifest.")
    ensure(read(package / "package.json")["version"] == version, "Installed package version differs.")
    expected_members = {"core"} if backend == "wasm" else {"core", native_platform}
    archives = {item["name"]: item for item in manifest["archives"]}
    ensure(len(archives) == len(manifest["archives"]) and expected_members <= archives.keys(),
           "Release manifest archive inventory differs.")
    if backend == "wasm":
        ensure(set(archives) == expected_members, "Candidate is not a single-core release.")
    for name in sorted(expected_members):
        item = archives[name]
        filename = item["filename"]
        ensure(Path(filename).name == filename, "Unsafe release archive filename.")
        archive = manifest_path.parent / filename
        integrity = "sha512-" + base64.b64encode(file_digest(archive, "sha512").digest()).decode("ascii")
        ensure(file_digest(archive).hexdigest() == item["sha256"] and integrity == item["integrity"],
               f"Archive identity differs: {name}")
        installed = package if name == "core" else consumer / ("node_modules/" + item["package"])
        for entry in item["files"]:
            member = Path(entry["path"])
            ensure(not member.is_absolute() and not member.drive and ".." not in member.parts,
                   "Unsafe declared member.")
            observed = installed / member
            ensure(observed.stat().st_size == entry["size"]
                   and file_digest(observed).hexdigest() == entry["sha256"],
                   f"Installed bytes differ from the frozen archive: {entry['path']}")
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
        ensure(tools["engine"]["backend"] == "wasm", "Candidate has the wrong formatter backend.")
    lock_path = consumer / "package-lock.json"
    lock_sha256 = file_digest(lock_path).hexdigest()
    lock = read(lock_path)["packages"]
    for name in ["", PACKAGE.as_posix(), *LEGACY_CONTROLS]:
        lock.pop(name, None)
    return package, lock, {"version": version, "source": source, "archives": manifest["archives"],
                           "manifestSha256": manifest_sha256, "lockSha256": lock_sha256,
                           "tool": tools}


def fixture(root, name, content):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(content)


def materialize(output, corpora, source_repositories):
    """Prepare immutable data and expected exits before observing a sample."""
    oracle = runpy.run_path(str(ROOT / "qualify-performance.py"))
    basic = output / "fixture"
    basic.mkdir()
    stable, dirty, canonical = [], [], {}
    for index in range(32):
        heading = f"# Document {index}\n\n"
        clean_path, dirty_path = f"batch/stable-{index}.md", f"batch/dirty-{index}.md"
        fixture(basic, clean_path, heading + STABLE)
        fixture(basic, dirty_path, heading + DIRTY)
        stable.append(clean_path)
        dirty.append(dirty_path)
        canonical[dirty_path] = sha256((heading + STABLE).encode("utf-8"))
    fixture(basic, "stable.md", "# Heading\n\n" + STABLE)
    ensure(len(LARGE.encode("utf-8")) == 256_518, "Large fixture changed.")
    fixture(basic, "large.md", LARGE)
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
        name: {"root": str(basic), "method": method, "mode": mode, "files": sorted(files),
               "exitCode": code, "dryRun": dry}
        for name, (method, mode, files, code, dry) in work.items()
    }
    specifications["sdk-dirty-preview-32"]["candidateHashes"] = canonical
    staged_corpora = {}
    for name, revision in oracle["CORPORA"].items():
        source = source_repositories.get(name)
        original = oracle["manifest"](corpora / name, revision, source)
        staged = output / (name + "-data")
        staged.mkdir()
        for record in original["files"]:
            member = Path(record["path"])
            destination = staged / member
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(corpora / name / member, destination)
            ensure(file_digest(destination).hexdigest() == record["sha256"],
                   f"Copied corpus input differs: {name}/{member}")
        controls = staged / ".markdown-quality-trusted-inputs"
        controls.mkdir()
        configuration = ".markdown-quality-trusted-inputs/policy.json"
        write(staged / configuration, oracle["translate_policy"](oracle["POLICIES"][name]))
        incumbent = oracle["load_incumbent"](name)
        retained = output / (name + "-incumbent.json")
        write(retained, incumbent)
        specifications[name] = {
            "root": str(staged), "method": "corpus", "mode": "check",
            "files": sorted(incumbent["selection"]["files"]),
            "exitCode": incumbent["exitCode"], "dryRun": False,
            "config": configuration, "configSha256": file_digest(staged / configuration).hexdigest(),
            "oracle": str(retained), "oracleSha256": file_digest(retained).hexdigest(),
            "invocationLimits": oracle["ORACLES"]["invocationLimits"],
        }
        staged_corpora[name] = original
    ensure(set(specifications) == WORKLOAD_LIMITS.keys(), "Qualification workload inventory differs.")
    for spec in specifications.values():
        spec["inputSha256"] = {
            path: file_digest(Path(spec["root"]) / path).hexdigest() for path in spec["files"]
        }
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


def cli_path(package):
    cli = Path(read(Path(package) / "package.json")["bin"]["markdown-quality"])
    ensure(not cli.is_absolute() and not cli.drive and ".." not in cli.parts, "Unsafe installed CLI path.")
    return str(Path(package) / cli)


def observe(node, package, backend, spec_path, output, observer):
    spec = read(spec_path)
    root = Path(spec["root"])
    verify_inputs(spec)
    env = observer["isolated_environment"]()
    stdout_path = output / "stdout.json"
    stderr_path = output / "stderr.txt"
    method = spec["method"]
    worker_path = str(output / "worker-count.json")
    if method == "cli":
        command = [node, cli_path(package), spec["mode"],
                   "--root", str(root), "--json", "--", *spec["files"]]
    elif method == "corpus":
        command = observer["performance_command"](node, cli_path(package), root, spec["config"], backend, worker_path)
    else:
        command = [node, str(DRIVER), method, package, backend, spec_path, worker_path]
    code, wall_ms, resource = observer["observe_process"](command, root, env, stdout_path, stderr_path)
    ensure(resource["activeDescendants"] == 0, "Workload left active descendants.")
    ensure(code == (0 if method == "direct" else spec["exitCode"]),
           f"Unexpected benchmark exit: {code}; see {stderr_path}")
    verify_inputs(spec)
    raw = read(stdout_path)
    if method != "direct":
        parsed = subprocess.check_output(
            [node, str(DRIVER), "validate-result", package, backend, spec_path, str(stdout_path)],
            cwd=root, env=env, timeout=30,
        )
        result = json.loads(parsed)
        measured = wall_ms
    else:
        result = raw
        measured = result["elapsedMs"]
    record = {**resource, "backend": backend, "wallMs": measured,
              "processWallMs": wall_ms, "outcomeSha256": result["outcomeSha256"],
              "stdoutSha256": file_digest(stdout_path).hexdigest(),
              "stderrSha256": file_digest(stderr_path).hexdigest(), "exitCode": code}
    if method != "direct":
        record.update(observer["result_telemetry"](raw))
        record["resultFields"] = sorted(raw.keys())
    if method in ("sdk", "corpus"):
        record["workerCount"] = read(Path(worker_path))["workers"]
        record["workerCountSha256"] = file_digest(Path(worker_path)).hexdigest()
    if method == "direct":
        record["workerCount"] = result["workers"]
    write(output / "observation.json", record)


def canonical_digest(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8"))


def workload_preimage(specifications, corpora):
    return canonical_digest({
        "workloads": {
            name: {key: value for key, value in spec.items() if key not in ("root", "oracle")}
            for name, spec in specifications.items()
        },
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


def run_series(args):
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
    ensure(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", npm_version), "Missing consumer npm version.")
    signed_commit(args.source_repository, NATIVE_COMMIT)
    signed_commit(args.source_repository, args.candidate_commit)
    native, native_lock, native_identity = validate_install(
        args.native_consumer, args.native_manifest, args.native_manifest_sha256,
        NATIVE_COMMIT, "3.0.4", "native", lane)
    wasm, wasm_lock, wasm_identity = validate_install(
        args.wasm_consumer, args.wasm_manifest, args.wasm_manifest_sha256,
        args.candidate_commit, "4.0.0", "wasm", lane)
    ensure(native_lock == wasm_lock, "The installed comparison dependency graphs differ.")
    output = args.output.resolve()
    output.mkdir()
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
    write(output / "run.json", {
        "schemaVersion": 2, "lane": lane, "node": REFERENCE_NODE, "npm": npm_version,
        "host": host, "ubuntuProvenance": provenance,
        "native": native_identity, "wasm": wasm_identity, "corpora": corpora,
        "dependencyGraphSha256": canonical_digest(native_lock), "dependencyCount": len(native_lock),
        "workloadPreimages": specs, "workloadPreimageSha256": workload_preimage(specs, corpora),
        "workloadLimits": WORKLOAD_LIMITS, "firstPairs": FIRST_PAIRS, "extendedPairs": EXTENDED_PAIRS,
        "memoryMetric": observer["MEMORY_METRICS"][host["system"]],
        "nodeExecutableSha256": file_digest(Path(node)).hexdigest(),
        "npmEntrypointSha256": file_digest(npm).hexdigest(),
        "method": "Sequential fresh Node process for every public arm; staged warm filesystem with no cache reset; "
                  "correctness validation after measurement. Each direct adapter warms once in its own worker.",
        "workerMetric": "Worker creation events in SDK and corpus processes; direct adapter has one dedicated worker. "
                        "The unmodified CLI records owned process telemetry.",
    })
    if args.prepare_only:
        print(json.dumps({"prepared": True, "lane": lane, "output": str(output)}))
        return 0
    observer["qualify"](node, cli_path(wasm), args.corpora, output / "six-corpus", git_sources)
    package = {"native": native, "wasm": wasm}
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
                           node, str(package[backend]), backend, str(spec_path), str(observation)]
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
        "sixCorpusSha256": file_digest(output / "six-corpus/qualification.json").hexdigest(),
        "ledgerSha256": {name: file_digest(output / name / "pairs.ndjson").hexdigest()
                         for name in WORKLOAD_LIMITS},
    })
    print(json.dumps({"passed": passed, "lane": lane, "output": str(output),
                      "evidenceSha256": file_digest(output / "evidence.json").hexdigest()}))
    return 0 if passed else 2


def verify_six_corpora(directory, seal, run, observer):
    source = directory / "six-corpus"
    summary = json.loads(pinned_bytes(source / "qualification.json", seal["sixCorpusSha256"]))
    ensure(summary["node"] == REFERENCE_NODE and summary["platform"] == run["host"]["system"]
           and set(summary["corpora"]) == set(run["corpora"]), "Missing six-run reference corpus observations.")
    for name, result in summary["corpora"].items():
        observations = result["observations"]
        incumbent = observer["load_incumbent"](name)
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
            ensure(read(prefix.with_suffix(".resources.json")) == record,
                   f"Full corpus resource original differs: {name} sample {index}.")
            quality = json.loads(raw)
            ensure(quality["selection"]["files"] == incumbent["selection"]["files"]
                   and quality["diagnostics"] == incumbent["diagnostics"]
                   and quality["exitCode"] == incumbent["exitCode"]
                   and observer["outcome"](quality) == incumbent["outcome"],
                   f"Full corpus output differs from the frozen result oracle: {name} sample {index}.")
            ensure(record["activeDescendants"] == 0 and record["memoryMetric"] == run["memoryMetric"]
                   and record["exitCode"] == quality["exitCode"] and record["version"] == run["wasm"]["version"]
                   and record["diagnostics"] == quality["diagnostics"] and not quality["errors"],
                   f"Invalid full corpus result: {name} sample {index}.")
            validate_recorded_engine(quality["engine"], run["wasm"]["tool"])


def validate_recorded_engine(engine, tool):
    expected = tool["engine"]
    ensure(engine["backend"] == "wasm" and engine["target"] == expected["target"]
           and engine["wasmSha256"] == expected["wasm"]["sha256"]
           and engine["glueSha256"] == expected["glue"]["sha256"]
           and engine["sourceCommit"] == tool["source"]["commit"]
           and engine["patchSha256"] == expected["patchSha256"]
           and all(engine["build"].get(key) == expected["build"][key] for key in
                   ("rustVersion", "rustCommit", "wasmBindgenVersion", "cargoAuditableVersion",
                    "cargoLockSha256", "profile", "cargoFeatures")),
           "Recorded result differs from the admitted WASM engine.")


def replay_gate(directory, evidence_sha256, commit, manifest_sha256):
    """Reopen a sealed lane and recompute its policy from the original observations."""
    seal = json.loads(pinned_bytes(directory / "evidence.json", evidence_sha256))
    run = json.loads(pinned_bytes(directory / "run.json", seal["runSha256"]))
    gate = json.loads(pinned_bytes(directory / "gate.json", seal["gateSha256"]))
    candidate = run["wasm"]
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
           and candidate["manifestSha256"] == manifest_sha256 and candidate["version"] == "4.0.0"
           and [item["name"] for item in candidate["archives"]] == ["core"],
           "Gate evidence belongs to a different candidate.")
    native = run["native"]
    key, digest = NATIVE_EXECUTABLE[lane]
    ensure(native["source"]["head"] == NATIVE_COMMIT and native["source"]["clean"] is True
           and native["tool"]["platforms"][key]["sha256"] == digest,
           "Gate evidence belongs to a different native control.")
    observer = runpy.run_path(str(ROOT / "qualify-performance.py"))
    ensure(run["workloadLimits"] == WORKLOAD_LIMITS and run["node"] == REFERENCE_NODE
           and run["firstPairs"] == FIRST_PAIRS and run["extendedPairs"] == EXTENDED_PAIRS
           and run["memoryMetric"] == observer["MEMORY_METRICS"][host["system"]]
           and set(run["workloadPreimages"]) == set(seal["ledgerSha256"]) == set(WORKLOAD_LIMITS),
           "Gate evidence changed the accepted workload policy.")
    ensure(run["workloadPreimageSha256"] == workload_preimage(run["workloadPreimages"], run["corpora"]),
           "Workload preimage identity changed.")
    verify_six_corpora(directory, seal, run, observer)
    decisions, outcomes = {}, {}
    for name in WORKLOAD_LIMITS:
        root = directory / name
        spec = read(root / "spec.json")
        ensure(spec == run["workloadPreimages"][name], "Measured workload differs from its predeclared specification.")
        pairs = [json.loads(line) for line in pinned_bytes(
            root / "pairs.ndjson", seal["ledgerSha256"][name]).decode("utf-8").splitlines()]
        decisions[name] = evaluate_completed(name, pairs)
        outcome_hashes = set()
        for pair in pairs:
            ensure(pair.get("resultFieldDifferences") == result_field_differences(pair["arms"], spec),
                   "Pair ledger does not account for the admitted result-field differences.")
            for arm in pair["arms"]:
                observation = root / f"{pair['index']:02d}-{arm['backend']}"
                ensure(read(observation / "observation.json") == arm, "Pair ledger differs from a captured arm.")
                raw = pinned_bytes(observation / "stdout.json", arm["stdoutSha256"])
                pinned_bytes(observation / "stderr.txt", arm["stderrSha256"])
                ensure(arm["memoryMetric"] == run["memoryMetric"], "Arm resource metrics differ from its own lane.")
                if spec["method"] in ("sdk", "corpus"):
                    workers = json.loads(pinned_bytes(observation / "worker-count.json", arm["workerCountSha256"]))
                    ensure(workers == {"workers": arm["workerCount"]}, "Arm worker telemetry differs.")
                if spec["method"] != "direct":
                    result = json.loads(raw)
                    ensure(sorted(result) == arm["resultFields"]
                           and result["schemaVersion"] == arm["resultSchemaVersion"]
                           and result["exitCode"] == arm["exitCode"] == spec["exitCode"]
                           and not result["errors"] and result["selection"]["files"] == spec["files"],
                           "Captured arm violates its workload contract.")
                    if arm["backend"] == "wasm":
                        validate_recorded_engine(result["engine"], candidate["tool"])
                outcome_hashes.add(arm["outcomeSha256"])
        ensure(len(outcome_hashes) == 1, f"{name}: product outcomes changed across observations.")
        outcomes[name] = outcome_hashes.pop()
    passed = all(result["status"] in ("passed", "recorded") for result in decisions.values())
    ensure(gate == {"schemaVersion": 2, "passed": passed, "workloads": decisions},
           "Recomputed gate differs from the original decision.")
    return {"lane": lane, "passed": passed, "workloads": decisions, "outcomes": outcomes,
            "workloadPreimageSha256": run["workloadPreimageSha256"],
            "dependencyGraphSha256": run["dependencyGraphSha256"],
            "nativeSource": native["source"], "candidateCore": candidate["archives"][0],
            "candidateEngine": candidate["tool"]["engine"]}


def admit_release_evidence(receipts, pins, source_repository, candidate_commit, candidate_manifest_sha256):
    """Require both separately authenticated, passing lanes for the same exact candidate."""
    ensure(set(receipts) == set(pins) == set(LANES) and all(receipts.get(lane) and pins.get(lane) for lane in LANES),
           "Windows and hardware-backed Ubuntu 26.04 performance evidence are both required.")
    signed_commit(source_repository, candidate_commit)
    results = {lane: replay_gate(receipts[lane], pins[lane], candidate_commit, candidate_manifest_sha256)
               for lane in LANES}
    ensure(all(result["lane"] == lane and result["passed"] is True for lane, result in results.items()),
           "Both performance gates must pass under their own lane.")
    for key in ("workloadPreimageSha256", "dependencyGraphSha256", "nativeSource",
                "candidateCore", "candidateEngine", "outcomes"):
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
        result = replay_gate(args.gate, args.evidence_sha256, args.candidate_commit, args.wasm_manifest_sha256)
        print(json.dumps(result))
        return 0 if result["passed"] else 2
    if len(sys.argv) > 1 and sys.argv[1] == "--observe":
        observer = runpy.run_path(str(ROOT / "qualify-performance.py"))
        observer["observe_in_owned_scope"](observe, *sys.argv[2:6], Path(sys.argv[6]), observer)
        return 0
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("node", "npm-cli", "source-repository", "native-consumer", "native-manifest",
                 "wasm-consumer", "wasm-manifest", "corpora", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("native-manifest-sha256", "wasm-manifest-sha256", "candidate-commit"):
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
