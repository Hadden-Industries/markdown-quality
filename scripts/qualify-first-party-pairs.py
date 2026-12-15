# SPDX-License-Identifier: AGPL-3.0-only
"""Capture and replay the v4.0.1 to v5 first-party paired qualification."""

import argparse
import base64
import json
from pathlib import Path
import re
import runpy
import subprocess
import sys
from urllib.parse import urlencode

from performance_host import LANES, REFERENCE_NODE, UBUNTU, WINDOWS, actual_host_facts, lane_for, pinned_bytes, ubuntu_provenance

ROOT = Path(__file__).resolve().parent
legacy = runpy.run_path(str(ROOT / "qualify-performance-pairs.py"))
archive_reader = runpy.run_path(str(ROOT / "package-archive.py"))["read_archive_members"]
observer = runpy.run_path(str(ROOT / "qualify-performance.py"))
canonical_digest = legacy["canonical_digest"]
ensure = legacy["ensure"]
read = legacy["read"]
write = legacy["write"]
sha256 = legacy["sha256"]
file_digest = legacy["file_digest"]
verify_inputs = legacy["verify_inputs"]
verify_workload_preimages = legacy["verify_workload_preimages"]
CONSUMER_NPM = read(ROOT.parent / "assets/node-support.json")["consumerNpm"]


from paired_performance_gate import (
    EXTENDED_PAIRS, FIRST_PAIRS, POLICY, WORKLOAD_LIMITS, evaluate_completed, pair_order,
)

BASELINE, CANDIDATE = "wasm", "first-party"
BACKENDS = (BASELINE, CANDIDATE)
_ROLE = {"native": BASELINE, "wasm": CANDIDATE}
_INVERSE_ROLE = {value: key for key, value in _ROLE.items()}


def first_party_order(index):
    return [_ROLE[role] for role in pair_order(index)]


def first_party_gate(workload, pairs):
    # The published bootstrap and resource policy works on role labels, so use
    # a temporary projection rather than rewriting the retained backend records.
    for index, pair in enumerate(pairs, 1):
        if pair["index"] != index or [arm["backend"] for arm in pair["arms"]] != first_party_order(index):
            raise ValueError(f"{workload}: invalid or incomplete AB/BA pair {index}")
    role_pairs = [
        {"index": pair["index"], "arms": [
            {**arm, "backend": _INVERSE_ROLE[arm["backend"]]} for arm in pair["arms"]
        ]}
        for pair in pairs
    ]
    decision = evaluate_completed(workload, role_pairs)
    for field in ("MaxMs", "MaxProcessMs", "MaxTreeBytes"):
        decision["candidate" + field] = decision.pop("wasm" + field)
    return decision


VERSIONED_FIELDS = {
    "root", "schemaVersion", "engine", "tools", "defaultConfigurationSha256",
    "policyResolverInputsSha256", "effectiveConfigurationSha256",
}
POLICY_RULE_KEY = {BASELINE: "eslintRules", CANDIDATE: "markdownRules"}
SOURCE_LABELS = {"eslint": "markdown", "snapper": "sentence"}
WASM_MEMORY_DISCLOSURE = "the Snapper WebAssembly memory maximum, "


def normalize_diagnostics(diagnostics, backend):
    return [
        {**item, "source": SOURCE_LABELS.get(item["source"], item["source"])}
        if backend == BASELINE else item
        for item in diagnostics
    ]


def outcome_projection(raw, backend):
    """Compare authored effects after verifying each arm's real producer identity."""
    result = json.loads(json.dumps(raw))
    result["package"].pop("version")
    for field in VERSIONED_FIELDS:
        result.pop(field, None)
    if result.get("policy") is not None:
        rules = result["policy"].pop(POLICY_RULE_KEY[backend])
        if backend == BASELINE:
            # ESLint represented a configured informational rule as a warning.
            # The first-party policy records the actual consumer severity.
            for name, severity in (result.get("configuration") or {}).get("lint", {}).items():
                if severity != "info" or name not in rules:
                    continue
                rule = rules[name]
                if isinstance(rule, list) and rule[0] == "warn":
                    rule[0] = "info"
                elif rule == "warn":
                    rules[name] = "info"
        result["policy"]["markdownRules"] = rules
    resource = result.get("resourcePolicy")
    if resource is not None:
        constraints = resource["externalConstraints"]
        expected = 1 if backend == BASELINE else 0
        ensure(constraints.count(WASM_MEMORY_DISCLOSURE) == expected,
               "Unexpected generation-specific memory disclosure.")
        if backend == BASELINE:
            resource["externalConstraints"] = constraints.replace(WASM_MEMORY_DISCLOSURE, "", 1)
    result["diagnostics"] = normalize_diagnostics(result["diagnostics"], backend)
    return result


def outcome_digest(raw, method, backend):
    if method == "direct":
        ensure(raw["workers"] == 1, "The direct adapter needs its isolated worker.")
        value = raw["outcome"]
        if isinstance(value, list):
            value = normalize_diagnostics(value, backend)
        return canonical_digest(value)
    return canonical_digest(outcome_projection(raw, backend))


def verify_report_identity(report, backend, identity):
    if backend == BASELINE:
        legacy["verify_report_identity"](report, "wasm", identity["tool"], identity["version"])
        return
    version = identity["version"]
    ensure(report["schemaVersion"] == 7
           and report["engine"] == identity["engine"]
           and report["package"] == {"name": CORE_NAME, "version": version}
           and report["tools"] == {"markdownLayout": version, "markdownLint": version,
                                    "sentenceLayout": version},
           "Captured report differs from the admitted first-party engine.")


def corpus_additions(name, original, spec, result):
    incumbent = json.loads(pinned_bytes(original, spec["oracleSha256"]))
    ensure(result["selection"]["files"] == incumbent["selection"]["files"]
           and result["exitCode"] == incumbent["exitCode"]
           and observer["outcome"](result) == incumbent["outcome"],
           "Corpus report differs from the accepted selection or outcome.")
    return observer["verify_corpus_diagnostics"](name, incumbent, result)


CORE_NAME = "@hadden-industries/markdown-quality"
CORE_LOCATION = "node_modules/" + CORE_NAME
V5_VERSION = re.compile(r"5\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?")
SHA = re.compile(r"[a-f0-9]{64}")


def approved_core(directory, manifest_sha, backend, source):
    manifest = json.loads(pinned_bytes(directory / "release-manifest.json", manifest_sha))
    version = manifest["version"]
    expected_version = version == POLICY["firstPartyBaseline"]["version"] if backend == BASELINE else bool(V5_VERSION.fullmatch(version))
    ensure(expected_version and manifest["schemaVersion"] == (2 if backend == BASELINE else 3),
           "Wrong baseline or candidate release coordinate.")
    ensure(manifest["source"]["clean"] is True and manifest["source"]["head"] == source,
           "Paired arm must bind its exact approved clean release checkout.")
    [core] = manifest["archives"]
    ensure(core["name"] == "core" and core["package"] == CORE_NAME and core["version"] == version
           and core["filename"] == "hadden-industries-markdown-quality-" + version + ".tgz",
           "Arm must name the exact core archive only.")
    archive = directory / core["filename"]
    legacy["verified_wrapper_members"](archive, core)
    _, _, _, bodies = archive_reader(
        archive, expected_sha256=core["sha256"], package_only=True, core_inventory=core["files"],
    )
    metadata = json.loads(bodies["package/package.json"])
    ensure(json.loads(bodies["package/assets/source-identity.json"]) == manifest["source"],
           "Archive does not reproduce the approved source identity.")
    members = {row["path"]: row["sha256"] for row in core["files"]}
    identity = {
        "version": version, "source": source, "manifestSha256": manifest_sha,
        "coreSha256": core["sha256"], "coreIntegrity": core["integrity"],
    }
    if backend == BASELINE:
        ensure(identity == POLICY["firstPartyBaseline"],
               "Comparison requires the issued baseline source, core digest and registry integrity.")
        original_tool = bodies["package/assets/tool-manifest.json"]
        tool = json.loads(original_tool)
        ensure(tool == manifest["wasm"] and tool["engine"]["backend"] == "wasm"
               and sha256(original_tool) == manifest["toolManifestSha256"],
               "WASM baseline manifest does not describe the actual core.")
        published = observer["ORACLES"]["reviewedDiagnosticAdditions"]["4.0.1"]
        ensure(tool["engine"]["wasm"]["sha256"] == published["wasmSha256"],
               "Paired baseline requires the published 4.0.1 WASM engine.")
        for path, key in [("assets/wasm/snapper_bg.wasm", "wasm"), ("assets/wasm/snapper.js", "glue")]:
            ensure(members[path] == tool["engine"][key]["sha256"], "WASM baseline bytes do not match tool manifest.")
        return core, {**identity, "tool": tool}
    ensure(not {"native", "wasm", "toolManifestSha256", "wasmEvidence"}.intersection(manifest),
           "First-party candidate contains retired producer declarations.")
    ensure(not any(value for name, value in metadata.items() if name in {
        "dependencies", "optionalDependencies", "peerDependencies", "bundledDependencies", "bundleDependencies"
    }), "First-party candidate package declares a runtime dependency.")
    sources = manifest["engineSources"]
    paths = sorted(path for path in members if path.startswith("src/") and path.endswith(".js"))
    ensure(paths and paths == list(sources), "Candidate engine source inventory is incomplete or unordered.")
    for path in paths:
        ensure(re.fullmatch(r"src/[a-z0-9-]+\.js", path) and SHA.fullmatch(sources[path])
               and sources[path] == members[path], f"Candidate engine source differs from its member: {path}")
    ensure(not any("node_modules" in path.split("/") or path.startswith("assets/wasm/")
                   or path.endswith(".wasm") for path in members)
           and "assets/tool-manifest.json" not in members,
           "First-party candidate includes a retired or bundled capability.")
    engine = {"backend": CANDIDATE, "target": "node", "version": version,
              "sourceSha256": canonical_digest(sources)}
    ensure(manifest["engine"] == engine, "Candidate engine does not bind the archive sources.")
    return core, {**identity, "engine": engine}


def approved_lock(path, digest, core, backend):
    raw = pinned_bytes(path, digest)
    document = json.loads(raw)
    ensure(document["lockfileVersion"] == 3, "Unsupported paired consumer lock.")
    graph = dict(document["packages"])
    root = graph.pop("")
    # The consumer project name may differ by host. Keep every installed
    # record, including the core's own dependency edges, in the lane digest.
    # Only the external packages require an independent npm readback.
    installed_graph_sha256 = canonical_digest(graph)
    installed = graph.pop(CORE_LOCATION)
    ensure(root["dependencies"] == {CORE_NAME: installed["resolved"]}
           and installed["integrity"] == core["integrity"] and installed["version"] == core["version"]
           and installed["resolved"] == "file:archives/" + core["filename"],
           "Consumer lock does not bind the approved local core.")
    if backend == CANDIDATE:
        ensure(not graph and not any(installed.get(key) for key in
            ("dependencies", "optionalDependencies", "peerDependencies", "bundledDependencies", "bundleDependencies")),
            "First-party lock includes unexpected runtime dependencies.")
    return installed_graph_sha256, graph


def verify_installed_arm(consumer, manifest_path, manifest_sha, lock_sha, backend, source):
    core, identity = approved_core(manifest_path.parent, manifest_sha, backend, source)
    lock_path = consumer / "package-lock.json"
    _, graph = approved_lock(lock_path, lock_sha, core, backend)
    ensure(read(consumer / "package.json")["dependencies"] == read(lock_path)["packages"][""]["dependencies"],
           "Consumer package differs from the admitted lock root.")
    legacy["archive_preimage"](consumer / "archives" / core["filename"], core)
    package = consumer / CORE_LOCATION
    legacy["installed_wrapper"](package, core)
    if backend == CANDIDATE:
        ensure(not (package / "node_modules").exists() and not (package / "node_modules").is_symlink(),
               "First-party installed core has nested dependencies.")
        ensure({path.name for path in (consumer / "node_modules").iterdir()} <= {".bin", ".package-lock.json", "@hadden-industries"}
               and {path.name for path in package.parent.iterdir()} == {"markdown-quality"},
               "First-party installed graph contains an extra dependency.")
    return package, graph, core, {**identity, "lockSha256": lock_sha}


def observe(node, package, backend, identity, spec_path, output, instrument_cli=False):
    """Measure one package operation; validate identity and effects outside the clock."""
    spec = read(spec_path)
    root = Path(spec["root"])
    verify_inputs(spec)
    method = spec["method"]
    env = observer["isolated_environment"]()
    stdout = output / "stdout.json"
    stderr = output / "stderr.txt"
    worker_path = output / "worker-count.json"
    if method == "cli":
        cli = legacy["cli_path"](package)
        preload = []
        if instrument_cli:
            trace = output / "cli-worker-events.ndjson"
            with trace.open("xb"):
                pass
            preload = ["--import", legacy["CLI_WORKER_TRACE"].as_uri() + "?" + urlencode({
                "target": str(Path(cli).with_name("execution-worker.js")),
                "executable": cli, "trace": str(trace),
            })]
        command = [node, *preload, cli, spec["mode"], "--root", str(root), "--json", "--", *spec["files"]]
    elif method == "corpus":
        command = observer["performance_command"](node, legacy["cli_path"](package), root,
                                                  spec["config"], backend, str(worker_path))
    else:
        command = [node, str(legacy["DRIVER"]), method, str(package), backend,
                   str(spec_path), str(worker_path)]
    ensure(not instrument_cli or method == "cli", "Thread probes only support the actual CLI.")
    code, wall, resources = observer["observe_process"](command, root, env, stdout, stderr)
    process = {**resources, "processWallMs": wall, "exitCode": code,
               "stdoutSha256": file_digest(stdout).hexdigest(),
               "stderrSha256": file_digest(stderr).hexdigest()}
    write(output / "process-observation.json", process)
    ensure(not resources["timedOut"] and resources["activeDescendants"] == 0,
           "Paired observation exceeded its deadline or left descendants.")
    ensure(code == (0 if method == "direct" else spec["exitCode"]),
           "Observed exit differs from the frozen workload.")
    verify_inputs(spec)
    result = (json.loads(pinned_bytes(stdout, process["stdoutSha256"]))
              if method == "corpus" else read(stdout))
    additions_sha256 = None
    if method != "direct":
        verify_report_identity(result, backend, identity)
        legacy["verify_public_workload"](result, spec, code)
        validation = "validate-result"
        validation_inputs = []
        if method == "corpus":
            additions_sha256 = corpus_additions(spec_path.parent.name, Path(spec["oracle"]), spec, result)
            ensure(additions_sha256 is not None, "Paired corpus requires the reviewed diagnostic additions.")
            validation = "validate-reviewed-corpus-result"
            validation_inputs.append(process["stdoutSha256"])
        subprocess.run(
            [node, str(legacy["DRIVER"]), validation, str(package),
             backend, str(spec_path), str(stdout), *validation_inputs],
            cwd=root, env=env, timeout=30, check=True, capture_output=True,
        )
    worker_data = read(worker_path) if method in ("sdk", "corpus") else None
    measured = (
        result["elapsedMs"] if method == "direct"
        else worker_data["sdkCallMs"] if spec.get("metric") == "initialized-sdk-call"
        else wall
    )
    arm = {
        **process, "backend": backend, "wallMs": measured,
        "outcomeSha256": outcome_digest(result, method, backend),
        "processObservationSha256": file_digest(output / "process-observation.json").hexdigest(),
    }
    if additions_sha256 is not None:
        arm["reviewedDiagnosticAdditionsSha256"] = additions_sha256
    if method == "direct":
        arm["workerCount"] = result["workers"]
    else:
        arm.update(observer["result_telemetry"](result))
        arm["resultFields"] = sorted(result)
    if worker_data is not None:
        arm["workerCount"] = worker_data["workers"]
        arm["workerCountSha256"] = file_digest(worker_path).hexdigest()
        if "sdkCallMs" in worker_data:
            arm["sdkCallMs"] = worker_data["sdkCallMs"]
    if instrument_cli:
        counts = output / "cli-worker-count.json"
        write(counts, legacy["cli_worker_counts"](trace.read_bytes()))
        arm["workerCountSha256"] = file_digest(counts).hexdigest()
        arm["workerEventsSha256"] = file_digest(trace).hexdigest()
    write(output / "observation.json", arm)


def observe_subprocess(observation, run_path, spec, backend, node, package, instrument_cli=False):
    observation.mkdir(parents=True)
    command = [sys.executable, "-B", str(Path(__file__).resolve()), "--observe-workers" if instrument_cli else "--observe",
               node, str(package), backend, str(run_path), str(spec), str(observation)]
    with (observation / "observer-stdout.txt").open("xb") as stdout, (observation / "observer-stderr.txt").open("xb") as stderr:
        code = legacy["observer_process"](command, stdout, stderr, observer)
    ensure(code == 0, f"Paired observer failed; see {observation}")
    return read(observation / "observation.json")


def run_pairs(output, run, specs, packages, node):
    run_path = output / "run.json"
    ledger_sha256 = {}
    decisions = {}
    probes = {}
    for name, spec in specs.items():
        workload = output / name
        workload.mkdir()
        spec_path = workload / "spec.json"
        write(spec_path, spec)
        ledger = workload / "pairs.ndjson"
        pairs = []
        with ledger.open("x", encoding="utf-8", newline="\n") as out:
            def observe_pair(index):
                arms = [
                    observe_subprocess(workload / f"{index:02d}-{backend}", run_path,
                                       spec_path, backend, node, packages[backend])
                    for backend in first_party_order(index)
                ]
                pair = {"index": index, "arms": arms}
                out.write(json.dumps(pair, separators=(",", ":")) + "\n")
                out.flush()
                pairs.append(pair)

            for index in range(1, FIRST_PAIRS + 1):
                observe_pair(index)
            initial = first_party_gate(name, pairs)
            write(workload / "first-decision.json", initial)
            if initial["status"] == "extend":
                for index in range(FIRST_PAIRS + 1, EXTENDED_PAIRS + 1):
                    observe_pair(index)
        decisions[name] = first_party_gate(name, pairs)
        write(workload / "decision.json", decisions[name])
        ledger_sha256[name] = file_digest(ledger).hexdigest()
        if spec["method"] == "cli":
            probes[name] = {}
            for backend in BACKENDS:
                dest = output / "cli-workers" / name / backend
                observe_subprocess(dest, run_path, spec_path, backend, node, packages[backend], instrument_cli=True)
                probes[name][backend] = file_digest(dest / "observation.json").hexdigest()
    return decisions, ledger_sha256, probes


def verify_write_pass(raw, spec, name, sizes):
    """Both real passes must account for the complete, originally staged selection."""
    first = name == "first-pass"
    targets = spec["writeExpected"]
    paths = sorted(targets)
    documents = raw["documentResults"]
    ensure(name in ("first-pass", "second-pass") and raw["operation"] == "format"
           and raw["dryRun"] is False and type(raw["exitCode"]) is int and raw["exitCode"] == 0
           and raw["operationStatus"] == "completed" and raw["qualityStatus"] == "clean"
           and raw["qualityBasis"] == "applied" and "document" in raw and raw["document"] is None
           and raw["selection"].get("mode") == "explicit" and raw["selection"]["files"] == paths
           and raw["writtenPaths"] == (paths if first else []), f"Wrong {name} selection or write effect.")
    ensure([doc["path"] for doc in documents] == paths, f"Incomplete {name} document inventory.")
    for doc in documents:
        path = doc["path"]
        candidate = doc["candidate"]
        initial = spec["writeInputs"][path].encode("utf-8")
        expected_input = sha256(initial) if first else targets[path]
        input_size = len(initial) if first else sizes[path]
        ensure(doc["analysisStatus"] == "completed" and doc["writeStatus"] == ("written" if first else "unchanged")
               and isinstance(candidate, dict) and candidate["inputSha256"] == expected_input
               and candidate["outputSha256"] == targets[path] and candidate["changed"] is first
               and type(candidate.get("inputBytes")) is int and candidate["inputBytes"] == input_size
               and type(candidate.get("outputBytes")) is int and candidate["outputBytes"] == sizes[path],
               f"Wrong {name} proposal at {path}.")


def verify_parity(directory, run):
    spec = read(directory / "spec.json")
    ensure(spec == legacy["parity_spec"](), "Parity inputs differ from the approved originals.")
    report_hashes = {}
    outcomes = {}
    for case in spec["fixtures"]:
        for operation in ("check", "format"):
            filename = case["name"] + "-" + operation + ".json"
            identities = []
            for backend in BACKENDS:
                original = directory / backend / filename
                raw = read(original)
                verify_report_identity(raw, backend, run[backend])
                ensure(raw["operation"] == operation and raw["exitCode"] != 2 and raw["writtenPaths"] == []
                       and raw["document"]["path"] == case["name"] + ".md",
                       f"Wrong logical operation or write behavior for {filename}.")
                content = base64.b64decode(raw["document"]["contentBase64"], validate=True)
                candidate = raw["documentResults"][0]["candidate"]
                if candidate is None:
                    ensure(sha256(content) == case["sha256"], f"Wrong prototype input bytes: {filename}.")
                else:
                    expected = case["sha256"] if raw["operationStatus"] == "refused" else candidate["outputSha256"]
                    ensure(operation == "format" and candidate["inputSha256"] == case["sha256"]
                           and sha256(content) == expected, f"Wrong proposal bytes: {filename}.")
                identities.append(outcome_digest(raw, "sdk", backend))
                report_hashes[f"{backend}/{filename}"] = file_digest(original).hexdigest()
            ensure(len(set(identities)) == 1, f"Baseline and candidate public effects differ: {filename}.")
            outcomes[filename] = identities[0]

    for backend in BACKENDS:
        root = directory / backend
        for name, limit, value in (
            ("formatter-timeout", "sentenceFormatterTimeoutMs", 1),
            ("formatter-output", "maxSentenceFormatterOutputBytes", 16),
        ):
            original = root / (name + ".json")
            raw = read(original)
            verify_report_identity(raw, backend, run[backend])
            ensure(raw["operation"] == "format" and raw["dryRun"] is False
                   and raw["exitCode"] == 2 and raw["errors"][0]["code"] == "NATIVE_FAILURE"
                   and raw["policy"]["analyzerLimits"][limit] == value and raw["writtenPaths"] == []
                   and raw["operationStatus"] == "failed", f"Missing required {name} behavior.")
            report_hashes[f"{backend}/{name}.json"] = file_digest(original).hexdigest()
        fused = next(item for item in spec["fixtures"] if item["name"] == "fused")
        ensure(file_digest(root / "fault-data/fused.md").hexdigest() == fused["sha256"], "Fault changed input bytes.")
        # Use the same hash-verified converged bytes on both passes.
        sizes = {path: len(pinned_bytes(root / "second-pass-data" / path, digest))
                 for path, digest in spec["writeExpected"].items()}
        for name in ("first-pass", "second-pass"):
            original = root / (name + ".json")
            raw = read(original)
            verify_report_identity(raw, backend, run[backend])
            verify_write_pass(raw, spec, name, sizes)
            report_hashes[f"{backend}/{name}.json"] = file_digest(original).hexdigest()
    return {"reports": report_hashes, "outcomes": outcomes}


def observe_parity(output, run, node, packages):
    directory = output / "parity"
    directory.mkdir()
    spec = directory / "spec.json"
    write(spec, legacy["parity_spec"]())
    for backend in BACKENDS:
        destination = directory / backend
        destination.mkdir()
        with (destination / "driver.stdout.txt").open("xb") as stdout, (destination / "driver.stderr.txt").open("xb") as stderr:
            done = subprocess.run(
                [node, str(legacy["PARITY_DRIVER"]), str(packages[backend]), backend, str(spec), str(destination)],
                stdout=stdout, stderr=stderr, env=observer["isolated_environment"](), timeout=180,
            )
        ensure(done.returncode == 0, f"Untimed parity or fault probe failed: {destination}.")
    verified = directory / "verification.json"
    write(verified, verify_parity(directory, run))
    return file_digest(verified).hexdigest()


def verify_cli_probes(directory, seal, run, expected_outcomes):
    probes = seal["cliWorkerObservations"]
    expected = {name for name, spec in run["workloadPreimages"].items() if spec["method"] == "cli"}
    ensure(set(probes) == expected, "Missing separately instrumented CLI scopes.")
    verified = {}
    for name in sorted(expected):
        ensure(set(probes[name]) == set(BACKENDS), "Both arms require separate CLI worker originals.")
        outcomes = set()
        for backend in BACKENDS:
            source = directory / "cli-workers" / name / backend
            arm = json.loads(pinned_bytes(source / "observation.json", probes[name][backend]))
            ensure(arm["backend"] == backend, "Worker probe has substituted backend identity.")
            verify_arm(source, arm, run["workloadPreimages"][name], run)
            events = pinned_bytes(source / "cli-worker-events.ndjson", arm["workerEventsSha256"])
            counts = json.loads(pinned_bytes(source / "cli-worker-count.json", arm["workerCountSha256"]))
            ensure(counts == legacy["cli_worker_counts"](events), "CLI worker counts differ from the original events.")
            outcomes.add(arm["outcomeSha256"])
        ensure(outcomes == {expected_outcomes[name]}, "Instrumented worker observations drift from measured public outcomes.")
        verified[name] = next(iter(outcomes))
    return verified


def retain_with_identity(path, data, expected, message):
    ensure(sha256(data) == expected, message)
    with path.open("xb") as file:
        file.write(data)


def retain_arm(destination, manifest_path, consumer, core, identity):
    destination.mkdir()
    retain_with_identity(
        destination / "release-manifest.json",
        pinned_bytes(manifest_path, identity["manifestSha256"]),
        identity["manifestSha256"], "Copied release manifest changed.",
    )
    retain_with_identity(
        destination / "package-lock.json",
        pinned_bytes(consumer / "package-lock.json", identity["lockSha256"]),
        identity["lockSha256"], "Copied lock changed.",
    )
    retain_with_identity(
        destination / core["filename"],
        pinned_bytes(manifest_path.parent / core["filename"], core["sha256"], 20_000_000),
        core["sha256"], "Copied core changed.",
    )


def baseline_dependencies(output, node, npm, cache, consumer, graph):
    projection = output / "baseline-lock-records.json"
    write(projection, graph)
    result = subprocess.check_output([
        node, str(ROOT / "verify-paired-dependencies.mjs"), "--baseline-only",
        str(npm), str(cache), str(projection), str(consumer), json.dumps([CORE_LOCATION]),
    ], env=observer["isolated_environment"](), timeout=300)
    path = output / "baseline-npm-readback.json"
    retain_with_identity(path, result, sha256(result), "Copied npm evidence changed.")
    validate_dependencies_original(path, graph, sha256(result))
    return sha256(result)


def run_series(args):
    host = actual_host_facts()
    lane = lane_for(host["system"], host["architecture"])
    provenance = None
    if lane == UBUNTU:
        provenance = ubuntu_provenance(args.ubuntu_provenance, args.ubuntu_provenance_sha256, host)
    else:
        ensure(args.ubuntu_provenance is None and args.ubuntu_provenance_sha256 is None,
               "Ubuntu provenance is invalid on the Windows lane.")
    node = str(args.node.resolve(strict=True))
    npm = args.npm_cli.resolve(strict=True)
    env = observer["isolated_environment"]()
    ensure(subprocess.check_output([node, "--version"], env=env, timeout=15).decode().strip() == REFERENCE_NODE,
           "Unsupported reference Node release.")
    runtime = json.loads(subprocess.check_output(
        [node, "-p", "JSON.stringify([process.platform,process.arch])"], env=env, timeout=15))
    ensure(runtime == [host["system"], "x64"], "Node and the qualifying host disagree.")
    ensure(subprocess.check_output([node, str(npm), "--version"], env=env, timeout=15).decode().strip() == CONSUMER_NPM,
           "Unsupported reference npm release.")

    output = args.output.resolve()
    packages, identities, graphs, cores = {}, {}, {}, {}
    admitted = {
        BASELINE: (args.baseline_consumer, args.baseline_manifest,
                   args.baseline_manifest_sha256, args.baseline_lock_sha256, args.baseline_commit),
        CANDIDATE: (args.candidate_consumer, args.candidate_manifest,
                    args.candidate_manifest_sha256, args.candidate_lock_sha256, args.candidate_commit),
    }
    for backend, (consumer, manifest_path, manifest_sha, lock_sha, commit) in admitted.items():
        legacy["signed_commit"](args.source_repository, commit)
        packages[backend], graphs[backend], cores[backend], identities[backend] = verify_installed_arm(
            consumer.resolve(strict=True), manifest_path.resolve(strict=True),
            manifest_sha, lock_sha, backend, commit,
        )
    output.mkdir()
    for backend, (consumer, manifest_path, *_unused) in admitted.items():
        retain_arm(output / (backend + "-originals"), manifest_path, consumer, cores[backend], identities[backend])
    dependencies_sha = baseline_dependencies(
        output, node, npm, args.dependency_cache.resolve(strict=True),
        args.baseline_consumer.resolve(strict=True), graphs[BASELINE],
    )
    if provenance:
        destination = output / "ubuntu-provenance"
        destination.mkdir()
        original_path = args.ubuntu_provenance
        receipt = pinned_bytes(original_path / "provenance.json", provenance["provenanceSha256"])
        (destination / "provenance.json").write_bytes(receipt)
        for name, digest in json.loads(receipt)["originals"].items():
            (destination / name).write_bytes(pinned_bytes(original_path / name, digest))

    git_sources = {"owlapi": args.owlapi_source, "webvowl": args.webvowl_source}
    specs, corpora = legacy["materialize"](output, args.corpora.resolve(strict=True), git_sources)
    run = {
        "schemaVersion": 2, "kind": "paired-first-party-lane", "lane": lane,
        "host": host, "ubuntuProvenance": provenance, "node": REFERENCE_NODE, "npm": CONSUMER_NPM,
        "nodeExecutableSha256": file_digest(Path(node)).hexdigest(), "npmEntrypointSha256": file_digest(npm).hexdigest(),
        "baselineDependenciesSha256": dependencies_sha, **identities,
        "corpora": corpora, "workloadPreimages": specs,
        "workloadPreimageSha256": legacy["workload_preimage"](specs, corpora),
        "memoryMetric": observer["MEMORY_METRICS"][host["system"]],
    }
    if args.prepare_only:
        write(output / "run.json", run)
        print(json.dumps({"prepared": True, "lane": lane, "output": str(output)}))
        return 0

    # Run untimed parity/fault/write proof and retain originals before taking measurements.
    parity_sha = observe_parity(output, run, node, packages)
    specs["sdk-idempotent-format"]["root"] = str(output / "parity" / BASELINE / "second-pass-data")
    write(output / "run.json", run)
    decisions, ledger_sha256, probes = run_pairs(output, run, specs, packages, node)
    verify_workload_preimages(output, run, observer)
    passed = all(row["status"] in ("passed", "recorded") for row in decisions.values())
    write(output / "gate.json", {"schemaVersion": 2, "passed": passed, "workloads": decisions})
    write(output / "evidence.json", {
        "schemaVersion": 2, "kind": "paired-first-party-lane", "lane": lane,
        "runSha256": file_digest(output / "run.json").hexdigest(),
        "gateSha256": file_digest(output / "gate.json").hexdigest(),
        "paritySha256": parity_sha, "cliWorkerObservations": probes, "ledgerSha256": ledger_sha256,
    })
    print(json.dumps({"passed": passed, "lane": lane, "output": str(output),
                      "evidenceSha256": file_digest(output / "evidence.json").hexdigest()}))
    return 0 if passed else 2


def validate_dependencies_original(path, baseline_lock_graph, approved_sha):
    evidence = json.loads(pinned_bytes(path, approved_sha))
    records = evidence["records"]
    ensure(set(records) == set(baseline_lock_graph), "The baseline npm readback omits locked libraries.")
    for name, locked in baseline_lock_graph.items():
        recorded = records[name]
        ensure(recorded["version"] == locked["version"] and recorded["integrity"] == locked["integrity"]
               and type(recorded["files"]) is int and recorded["files"] > 0
               and SHA.fullmatch(recorded["inventorySha256"]), f"Invalid baseline npm original: {name}")


def verify_arm(root, record, spec, run, corpus=None):
    backend = record["backend"]
    ensure(read(root / "observation.json") == record, "Pair ledger differs from a retained arm.")
    raw = json.loads(pinned_bytes(root / "stdout.json", record["stdoutSha256"]))
    pinned_bytes(root / "stderr.txt", record["stderrSha256"])
    legacy["verify_process_original"](root, record, run)
    method = spec["method"]
    additions_sha256 = None
    if method == "direct":
        ensure(record["exitCode"] == 0 and record["wallMs"] == raw["elapsedMs"] and record["workerCount"] == 1,
               "Direct-adapter process or measurement original differs.")
    else:
        verify_report_identity(raw, backend, run[backend])
        legacy["verify_public_workload"](raw, spec, record["exitCode"])
        if method == "corpus":
            name, original = corpus
            additions_sha256 = corpus_additions(name, original, spec, raw)
            ensure(additions_sha256 is not None, "Paired corpus requires the reviewed diagnostic additions.")
        ensure(record["resultFields"] == sorted(raw.keys())
               and all(record[key] == value for key, value in observer["result_telemetry"](raw).items()),
               "Public result schema or field inventory differs.")
        if method in ("sdk", "corpus"):
            workers = json.loads(pinned_bytes(root / "worker-count.json", record["workerCountSha256"]))
            ensure(workers["workers"] == record["workerCount"], "Worker-count original differs.")
            if method == "sdk":
                ensure(workers["sdkCallMs"] == record["sdkCallMs"], "SDK call measurement differs.")
        if spec.get("metric") == "initialized-sdk-call":
            ensure(record["wallMs"] == record["sdkCallMs"], "Wrong measurement selected for SDK claim.")
        else:
            ensure(record["wallMs"] == record["processWallMs"], "Wrong process measurement selected.")
    field = "reviewedDiagnosticAdditionsSha256"
    ensure((field in record) == (additions_sha256 is not None) and record.get(field) == additions_sha256,
           "Reviewed corpus additions differ from the original result.")
    ensure(outcome_digest(raw, method, backend) == record["outcomeSha256"],
           "Outcome digest differs from the original result.")


def verify_measured_spec(directory, spec):
    """Bind the file consumed by the observers to the exact producer serialization."""
    pinned_bytes(directory / "spec.json", sha256(legacy["formatted_json"](spec)))


def verify_memory_metric(run):
    ensure(run["memoryMetric"] == observer["MEMORY_METRICS"][run["host"]["system"]],
           "Memory metric differs from the declared reference platform.")


def replay_lane(root, evidence_sha256, baseline_source, baseline_manifest, candidate_source, candidate_manifest):
    seal = json.loads(pinned_bytes(root / "evidence.json", evidence_sha256))
    run = json.loads(pinned_bytes(root / "run.json", seal["runSha256"]))
    aggregate = json.loads(pinned_bytes(root / "gate.json", seal["gateSha256"]))
    lane = run["lane"]
    ensure(seal["schemaVersion"] == run["schemaVersion"] == 2 and seal["kind"] == run["kind"] == "paired-first-party-lane"
           and seal["lane"] == lane and lane == lane_for(run["host"]["system"], run["host"]["architecture"]),
           "Wrong first-party lane evidence format or host.")
    verify_memory_metric(run)
    ensure(run["node"] == REFERENCE_NODE and run["npm"] == CONSUMER_NPM,
           "Lane uses a different locked Node or npm toolchain.")
    if lane == UBUNTU:
        expected = run["ubuntuProvenance"]
        ensure(expected and ubuntu_provenance(root / "ubuntu-provenance", expected["provenanceSha256"], run["host"]) == expected,
               "Ubuntu evidence is not bound to admitted original hardware provenance.")
    else:
        ensure(run["ubuntuProvenance"] is None, "Ubuntu provenance cannot bind this lane.")
    for backend, source, pin in [(BASELINE, baseline_source, baseline_manifest),
                                 (CANDIDATE, candidate_source, candidate_manifest)]:
        originals = root / (backend + "-originals")
        core, identity = approved_core(originals, pin, backend, source)
        lock_sha = run[backend]["lockSha256"]
        installed_graph_sha256, graph = approved_lock(originals / "package-lock.json", lock_sha, core, backend)
        ensure(run[backend] == {**identity, "lockSha256": lock_sha}, "Arm is bound to another package or lock.")
        if backend == BASELINE:
            validate_dependencies_original(root / "baseline-npm-readback.json", graph, run["baselineDependenciesSha256"])
            dependency_graph_sha256 = installed_graph_sha256
    verify_workload_preimages(root, run, observer)
    verified_parity = json.loads(pinned_bytes(root / "parity/verification.json", seal["paritySha256"]))
    ensure(verified_parity == verify_parity(root / "parity", run), "Prototype, fault or convergence originals changed.")
    outcomes = {}
    ensure(set(seal["ledgerSha256"]) == set(WORKLOAD_LIMITS), "Wrong admitted workload inventory.")
    decisions = {}
    for workload, policy_limit in WORKLOAD_LIMITS.items():
        spec = run["workloadPreimages"][workload]
        directory = root / workload
        verify_measured_spec(directory, spec)
        ledger = pinned_bytes(directory / "pairs.ndjson", seal["ledgerSha256"][workload])
        pairs = [json.loads(row) for row in ledger.splitlines()]
        observed_outcomes = set()
        corpus = (workload, root / (workload + "-incumbent.json")) if spec["method"] == "corpus" else None
        for pair in pairs:
            ensure(type(pair["index"]) is int and 1 <= pair["index"] <= EXTENDED_PAIRS, "Invalid captured pair index.")
            for record in pair["arms"]:
                ensure(record["backend"] in BACKENDS, "Unknown captured pair arm.")
                original = directory / f"{pair['index']:02d}-{record['backend']}"
                ensure(read(original / "observation.json") == record, "Pair ledger differs from an original arm.")
                verify_arm(original, record, spec, run, corpus)
                observed_outcomes.add(record["outcomeSha256"])
        ensure(len(observed_outcomes) == 1, "Paired workload outcomes drift between repetitions.")
        outcomes[workload] = next(iter(observed_outcomes))
        decisions[workload] = first_party_gate(workload, pairs)
    cli_worker_outcomes = verify_cli_probes(root, seal, run, outcomes)
    passed = all(row["status"] in ("passed", "recorded") for row in decisions.values())
    ensure(aggregate == {"schemaVersion": 2, "passed": passed, "workloads": decisions},
           "First-party gate differs from replayed originals.")
    return {"lane": lane, "passed": passed, "workloads": decisions,
            "baseline": owner_identity(run[BASELINE]), "candidate": owner_identity(run[CANDIDATE]),
            "workloadPreimageSha256": run["workloadPreimageSha256"], "dependencyGraphSha256": dependency_graph_sha256,
            "outcomes": outcomes, "targetedOutcomes": verified_parity["outcomes"],
            "cliWorkerOutcomes": cli_worker_outcomes}


def owner_identity(value):
    return {key: value[key] for key in ("version", "source", "manifestSha256", "coreSha256", "coreIntegrity")}


def admit_release(receipts, pins, baseline_source, baseline_manifest, candidate_source, candidate_manifest):
    ensure(set(receipts) == set(pins) == set(LANES) and len(set(pins.values())) == len(LANES),
           "Every independent reference lane needs an approved unique evidence digest.")
    lanes = {lane: replay_lane(receipts[lane], pins[lane], baseline_source, baseline_manifest, candidate_source, candidate_manifest)
             for lane in LANES}
    first = lanes[LANES[0]]
    for lane, result in lanes.items():
        ensure(result["lane"] == lane and result["passed"] is True, "Both lanes must independently pass.")
        for field in ("baseline", "candidate", "workloadPreimageSha256", "dependencyGraphSha256",
                      "outcomes", "targetedOutcomes", "cliWorkerOutcomes"):
            ensure(result[field] == first[field], f"Qualification lanes disagree on {field}.")
    return {"schemaVersion": 2, "kind": "paired-first-party-comparison", "passed": True,
            "baseline": first["baseline"], "candidate": first["candidate"],
            "laneEvidenceSha256": {lane: pins[lane] for lane in LANES},
            "workloads": {lane: result["workloads"] for lane, result in lanes.items()}}


def main():
    if len(sys.argv) > 1 and sys.argv[1] in ("--observe", "--observe-workers"):
        action, node, package, backend, run, spec, output = sys.argv[1:]
        ensure(backend in BACKENDS, "Unrecognized paired observation backend.")
        observer["observe_in_owned_scope"](
            observe, node, Path(package), backend, read(Path(run))[backend],
            Path(spec), Path(output), action == "--observe-workers",
        )
        return 0
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--admit-release", action="store_true")
    parser.add_argument("--prepare-only", action="store_true")
    for option in ("baseline-commit", "candidate-commit", "baseline-manifest-sha256", "candidate-manifest-sha256"):
        parser.add_argument("--" + option, required=True)
    for option in ("windows", "ubuntu", "node", "npm-cli", "baseline-consumer", "baseline-manifest",
                   "candidate-consumer", "candidate-manifest", "dependency-cache", "corpora",
                   "owlapi-source", "webvowl-source", "source-repository", "ubuntu-provenance", "output"):
        parser.add_argument("--" + option, type=Path)
    for option in ("windows-evidence-sha256", "ubuntu-evidence-sha256", "baseline-lock-sha256",
                   "candidate-lock-sha256", "ubuntu-provenance-sha256"):
        parser.add_argument("--" + option)
    args = parser.parse_args()
    if args.admit_release:
        ensure(not args.prepare_only and args.source_repository and args.windows and args.ubuntu
               and args.windows_evidence_sha256 and args.ubuntu_evidence_sha256,
               "Admission requires two authenticated original lane directories and a trusted source repository.")
        for commit in (args.baseline_commit, args.candidate_commit):
            legacy["signed_commit"](args.source_repository, commit)
        admitted = admit_release(
            {WINDOWS: args.windows, UBUNTU: args.ubuntu},
            {WINDOWS: args.windows_evidence_sha256, UBUNTU: args.ubuntu_evidence_sha256},
            args.baseline_commit, args.baseline_manifest_sha256,
            args.candidate_commit, args.candidate_manifest_sha256,
        )
        print(json.dumps(admitted, separators=(",", ":")))
        return 0
    for field in ("node", "npm_cli", "baseline_consumer", "baseline_manifest", "baseline_lock_sha256",
                  "candidate_consumer", "candidate_manifest", "candidate_lock_sha256", "dependency_cache",
                  "corpora", "source_repository", "output"):
        ensure(getattr(args, field), f"Missing required paired input: {field}.")
    return run_series(args)


if __name__ == "__main__":
    sys.exit(main())
