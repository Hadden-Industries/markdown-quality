# SPDX-License-Identifier: AGPL-3.0-only
"""Rehearse locked Markdown consumers in plain data snapshots on Windows."""

import argparse
import base64
import hashlib
import json
import re
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import zipfile

from performance_host import NODE_SUPPORT
from wasm_report_identity import validate_recorded_engine


HERE = Path(__file__).resolve().parent
REFERENCE_NODE = NODE_SUPPORT["reference"]
CORE = "@hadden-industries/markdown-quality"
COMPANIONS = {CORE + "-win32-x64", CORE + "-linux-x64"}
PROJECTS = {
    "json-quality": ("check:markdown", "inspect:markdown"),
    "hisew": ("check:markdown", "inspect:markdown"),
    "owlapi": ("check:markdown", "inspect:markdown"),
    "webvowl": ("check:docs", None),
}
RENAMED = {
    "nativeInvocationTimeoutMs": "sentenceFormatterTimeoutMs",
    "maxNativeOutputBytes": "maxSentenceFormatterOutputBytes",
    "nativeStagingAccessTimeoutMs": "privateDirectoryAccessTimeoutMs",
    "maxNativeStagingCommandOutputBytes": "maxPrivateDirectoryCommandOutputBytes",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def admitted_candidate(path, expected):
    original = path.read_bytes()
    require(digest(original) == expected, "The candidate manifest differs from its admitted digest")
    release = json.loads(original)
    require(release["schemaVersion"] == 2 and release["version"] == "4.0.0" and release["source"]["clean"] is True,
            "The rehearsal requires an exact clean core-only candidate")
    [core] = release["archives"]
    require(core["name"] == "core" and core["package"] == CORE and Path(core["filename"]).name == core["filename"],
            "Unexpected candidate tarball identity")
    archive = (path.parent / core["filename"]).resolve(strict=True)
    artifact = archive.read_bytes()
    sri = "sha512-" + base64.b64encode(hashlib.sha512(artifact).digest()).decode("ascii")
    require(digest(artifact) == core["sha256"] and sri == core["integrity"], "Candidate archive SHA-256 or SRI differs")
    member_reader = runpy.run_path(str(HERE / "package-archive.py"))["read_archive_members"]
    _, _, _, bodies = member_reader(archive, expected_sha256=core["sha256"], package_only=True,
                                    core_inventory=core["files"])
    metadata = json.loads(bodies["package/package.json"])
    tool = bodies["package/assets/tool-manifest.json"]
    require(digest(tool) == release["toolManifestSha256"] and json.loads(tool) == release["wasm"],
            "Packed WASM tool identity differs from the frozen release manifest")
    require("optionalDependencies" not in metadata or not COMPANIONS.intersection(metadata["optionalDependencies"]),
            "The candidate still requires Markdown Quality companions")
    return release, archive, metadata


def admitted_native_archives(directory, records):
    """Match the actual retained registry archive for every wrapper in the Windows control lock."""
    inventory_path = HERE / "legacy-companion-inventory.json"
    frozen = inventory_path.read_bytes()
    inventory = json.loads(frozen)
    require(inventory["schemaVersion"] == 2, "Unsupported retained companion inventory")
    archive_reader = runpy.run_path(str(HERE / "package-archive.py"))["read_archive_members"]
    originals, installed_members = {}, {}
    for package in sorted(COMPANIONS | {CORE}):
        expected = inventory["packages"][package]["versions"]["3.0.4"]
        lock = records["node_modules/" + package]
        require(lock["version"] == "3.0.4" and lock["resolved"] == expected["tarball"]
                and lock["integrity"] == expected["integrity"],
                "The control lock differs from the frozen registry coordinates: " + package)
        filename = package.split("/")[-1] + "-3.0.4.tgz"
        archive = directory / filename
        require(archive.is_file() and not archive.is_symlink() and not archive.is_junction()
                and archive.stat().st_size == expected["size"] and expected["size"] <= 20_000_000,
                "Missing or unexpected archived control bytes: " + package)
        body = archive.read_bytes()
        integrity = "sha512-" + base64.b64encode(hashlib.sha512(body).digest()).decode("ascii")
        require(digest(body) == expected["sha256"] and integrity == expected["integrity"],
                "Registry control SHA-256 or SRI differs: " + package)
        _, _, members, bodies = archive_reader(archive, expected_sha256=expected["sha256"], package_only=True)
        meta = json.loads(bodies["package/package.json"])
        require(meta["name"] == package and meta["version"] == "3.0.4",
                "Archived control package metadata differs: " + package)
        installed_members[package] = {name.removeprefix("package/"): sha256 for name, sha256 in members.items()}
        originals[package] = {key: expected[key] for key in ("tarball", "size", "sha256", "integrity")}
    return {"inventorySha256": digest(frozen), "packages": originals}, installed_members


def verify_native_install(root, installed_members):
    modules = root / "node_modules"
    for package in (CORE, CORE + "-win32-x64"):
        installed = modules / package
        for member, expected in installed_members[package].items():
            file = installed / member
            require(file.is_file() and not file.is_symlink() and digest(file.read_bytes()) == expected,
                    f"Native installation differs from its original archive: {package}/{member}")
    require(not (modules / (CORE + "-linux-x64")).exists(),
            "A Windows control unexpectedly installed its Linux companion")


def archive_snapshot(source, commit, stage, archive, reader):
    subprocess.run(["git", "--no-replace-objects", "-C", str(source), "archive", "--format=zip",
                    "--output", str(archive), commit], check=True, timeout=30, capture_output=True)
    stage.mkdir()
    with zipfile.ZipFile(archive) as view:
        view.extractall(stage)
    return reader(stage, commit, source)


def git_environment(source, commit, index, evidence):
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    env.update(GIT_OPTIONAL_LOCKS="0", GIT_NO_REPLACE_OBJECTS="1", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    prefix = ["git", "--no-replace-objects", "-C", str(source)]
    git_dir = subprocess.check_output(prefix + ["rev-parse", "--absolute-git-dir"], env=env, timeout=15).decode().strip()
    require(index.is_absolute() and not index.exists(), "Use a new private index")
    env.update(GIT_DIR=git_dir, GIT_INDEX_FILE=str(index),
               GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.bare", GIT_CONFIG_VALUE_0="true")
    subprocess.run(["git", "--bare", "read-tree", commit], cwd=index.parent, env=env, check=True, timeout=30)
    tracked = subprocess.check_output(["git", "ls-files", "--stage", "-z"], cwd=index.parent, env=env, timeout=30)
    require(tracked, "The pinned index contains no Git entries")
    (evidence / "git-index-original.bin").write_bytes(tracked)
    return env, digest(index.read_bytes())


def translate_analyzer_limits(limits, prefix=""):
    """Apply the approved v3 analyzer-name migration in place."""
    if limits is False:
        return
    require(isinstance(limits, dict), "Analyzer limits must be an object or false")
    limits.pop(prefix + "nativeThreads", None)
    for previous, replacement in RENAMED.items():
        previous, replacement = prefix + previous, prefix + replacement
        if previous in limits:
            require(replacement not in limits, "Conflicting analyzer settings: " + replacement)
            limits[replacement] = limits.pop(previous)


def migrate_checkout(root, archive, expected_archive, metadata):
    package_path, lock_path = root / "package.json", root / "package-lock.json"
    package, lock = read(package_path), read(lock_path)
    records = lock["packages"]
    install_path = "node_modules/" + CORE
    old = records[install_path]
    require(old["version"] == "3.0.4", "The project is not locked to the original native family")
    require(old.get("dependencies", {}) == metadata.get("dependencies", {}),
            "Candidate requires a different shared dependency graph")
    require(set(old["optionalDependencies"]) == COMPANIONS and set(old["optionalDependencies"].values()) == {"3.0.4"},
            "The original graph has a different Markdown Quality companion set")
    spec = "file:" + archive.as_posix()
    groups = [part for part in ("dependencies", "devDependencies", "optionalDependencies") if CORE in package.get(part, {})]
    require(len(groups) == 1, "The original manifest has an ambiguous Markdown Quality dependency")
    [group] = groups
    require(package[group][CORE] == records[""][group][CORE], "The original lock disagrees with the manifest")
    package[group][CORE] = spec
    records[""][group][CORE] = spec
    old.update(version=metadata["version"], resolved=spec, integrity=expected_archive["integrity"])
    old.pop("optionalDependencies")
    for companion in COMPANIONS:
        records.pop("node_modules/" + companion)
    write(package_path, package)
    write(lock_path, lock)
    changed = {"package.json", "package-lock.json"}
    for path, current, migrated in [
        (".markdown-quality.json", 3, 4), (".markdown-quality-execution.json", 2, 3),
    ]:
        file = root / path
        if not file.exists():
            continue
        config = read(file)
        if "schemaVersion" in config:
            require(config["schemaVersion"] == current, "Unexpected previous schema in " + path)
            config["schemaVersion"] = migrated
        translate_analyzer_limits(config.get("analyzerLimits", {}))
        write(file, config)
        changed.add(path)
    return changed


def observe_command(outcome_path, timeout, command):
    """Launch a command only after the dedicated helper joins its Windows Job."""
    require(sys.platform == "win32", "Representative command observation requires Windows")
    job = runpy.run_path(str(HERE / "windows-job-source.py"))
    resources, terminate = job["windows_job_raw"]()
    child = subprocess.Popen(command)
    try:
        exit_code = child.wait(timeout=timeout)
        timed_out = False
    except subprocess.TimeoutExpired:
        exit_code, timed_out = 124, True
    _, accounting = resources()
    remaining = accounting.active - 1
    write(outcome_path, {"exitCode": exit_code if not remaining or timed_out else 2,
                         "timedOut": timed_out, "activeDescendantsBeforeCleanup": remaining})
    if timed_out or remaining:
        terminate()
    return 0


def record(output, name, command, root, env, timeout=180):
    stdout_path = output / (name + ".stdout")
    stderr_path = output / (name + ".stderr")
    status_path = output / (name + ".windows-job.json")
    observer = [sys.executable, "-B", str(Path(__file__).resolve()), "--observe-command",
                str(status_path), str(timeout), *command]
    with stdout_path.open("xb") as stdout, stderr_path.open("xb") as stderr:
        try:
            subprocess.run(observer, cwd=root, env=env, stdout=stdout, stderr=stderr, timeout=timeout + 10)
        except subprocess.TimeoutExpired:
            # Exiting the helper closes the sole Job handle and terminates owned children.
            if not status_path.exists():
                write(status_path, {"exitCode": 124, "timedOut": True, "activeDescendantsBeforeCleanup": None})
    require(status_path.is_file(), f"The Windows command observer did not report status for {name}.")
    status = read(status_path)
    return subprocess.CompletedProcess(command, status["exitCode"], stdout_path.read_bytes(), stderr_path.read_bytes())


def tool_identities(node, npm, output):
    result = record(output, "node-identity",
                    [node, "-p", "JSON.stringify([process.version, process.platform, process.arch])"], output, None, 15)
    require(result.returncode == 0 and json.loads(result.stdout) == ["v" + REFERENCE_NODE, "win32", "x64"],
            f"The rehearsal uses the reference Windows x64 Node {REFERENCE_NODE} runtime")
    result = record(output, "npm-version", [node, npm, "--version"], output, None, 15)
    npm_version = result.stdout.decode("ascii").strip()
    require(result.returncode == 0 and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", npm_version),
            "The selected npm did not report a release version")
    metadata = read(npm.parent.parent / "package.json")
    require(metadata["name"] == "npm" and metadata["version"] == npm_version,
            "The selected npm version differs from its package metadata")
    return {"node": {"version": REFERENCE_NODE, "platform": "win32", "arch": "x64",
                     "path": str(node), "sha256": digest(node.read_bytes())},
            "npm": {"version": npm_version, "path": str(npm), "sha256": digest(npm.read_bytes())}}


def behavior_sha(value):
    return digest(json.dumps(value, sort_keys=True, ensure_ascii=False).encode("utf-8"))


def observed_report(ran, root, operation, dry_run, version, candidate_tool=None):
    report = json.loads(ran.stdout)
    expected_schema = 5 if version == "3.0.4" else 6
    observed_root = report["root"]
    # Successful JSON check and preview deliberately omit the absolute root.
    same_root = observed_root is None and operation != "inspect" or (
        isinstance(observed_root, str) and Path(observed_root) == root)
    require(report["package"] == {"name": CORE, "version": version} and report["schemaVersion"] == expected_schema
            and report["runtime"]["node"] == REFERENCE_NODE and report["exitCode"] == ran.returncode
            and same_root and report["operation"] == operation and report["dryRun"] is dry_run
            and not report["writtenPaths"] and not report["errors"],
            f"The {operation} report disagrees with the installed package, invocation mode or exit status")
    if version != "3.0.4":
        require(candidate_tool is not None, "A WASM result requires the independently admitted tool manifest")
        require(report["tools"]["snapper"] == candidate_tool["snapperVersion"],
                "Reported formatter version differs from the frozen tool manifest")
        validate_recorded_engine(report.get("engine"), candidate_tool)
    return report


def preview_behavior(report, input_bytes):
    require(report["selection"]["files"] == ["README.md"], "Format preview did not select the original README")
    [result] = report["documentResults"]
    candidate = result["candidate"]
    require(result["path"] == "README.md" and result["analysisStatus"] == "completed" and candidate
            and candidate["inputSha256"] == digest(input_bytes) and candidate["inputBytes"] == len(input_bytes)
            and re.fullmatch(r"[0-9a-f]{64}", candidate["outputSha256"])
            and type(candidate["outputBytes"]) is int and candidate["outputBytes"] >= 0
            and candidate["changed"] == (candidate["outputSha256"] != candidate["inputSha256"])
            and (candidate["changed"] or candidate["outputBytes"] == candidate["inputBytes"]),
            "Format preview candidate does not bind the selected input and output")
    return {key: report[key] for key in ("operation", "dryRun", "exitCode", "operationStatus", "qualityStatus",
                                        "qualityBasis", "selection", "diagnostics", "documentResults",
                                        "proposedChanges", "writtenPaths")}


def inspect_behavior(report, inputs):
    """Compare every inspect field after admitted result, engine, and policy migrations."""
    normalized = json.loads(json.dumps(report))
    native = normalized.pop("schemaVersion") == 5
    normalized["package"].pop("version")
    normalized.pop("root")
    if not native:
        engine = normalized.pop("engine")
        require(engine["backend"] == "wasm", "The installed current inspect must report its WASM engine")
    configuration = normalized["configuration"]
    policy = normalized["policy"]
    resources = normalized["resourcePolicy"]
    config_digest = normalized.pop("configurationBytesSha256")
    execution = resources["executionProfile"]
    execution_digest = execution.pop("bytesSha256")
    require(config_digest == inputs.get(normalized["configurationOrigin"]["path"])
            and execution_digest == inputs.get(execution["path"]),
            "Inspect reports a different input configuration or execution profile")
    for identity in ("defaultConfigurationSha256", "policyResolverInputsSha256", "effectiveConfigurationSha256"):
        normalized.pop(identity)
    if native:
        require(configuration["schemaVersion"] == 3, "Unexpected native effective configuration schema")
        configuration["schemaVersion"] = 4
        translate_analyzer_limits(configuration["analyzerLimits"])
        translate_analyzer_limits(policy["analyzerLimits"])
        translate_analyzer_limits(resources["origins"], "analyzerLimits.")
        resources["externalConstraints"] = resources["externalConstraints"].replace(
            "Node/V8 heap and stack defaults, JavaScript string",
            "Node/V8 heap and stack defaults, the Snapper WebAssembly memory maximum, JavaScript string",
        )
    else:
        require(configuration["schemaVersion"] == 4, "Unexpected WASM effective configuration schema")
    return normalized


def run_lane(project, root, output, manifest, changed, expected_version, args, git_env,
             *, candidate_core=None, candidate_tool=None, native_members=None):
    output.mkdir()
    inputs = {record["path"]: record["sha256"] for record in manifest["files"]}
    for name in changed:
        inputs[name] = digest((root / name).read_bytes())
    env = dict(git_env)
    if project == "hisew" and args.hisew_store:
        store = args.hisew_store.resolve(strict=True)
        layout = read(store / "state/store/store-state.json")
        require(Path(layout["roles"]["work"]["physicalRoot"]).resolve(strict=True) == store / "work",
                "HISEW must use an independently initialized physical Work role")
        env.update(HISEW_TEST_STORE_ROOT=str(store), HISEW_ASSOCIATION_FIXTURE_ROOT=str(store / "work"))
    npm = [args.node, args.npm_cli, "--ignore-scripts", "--offline", "--no-audit", "--no-fund"]
    npm_run = npm + ["--silent", "run"]
    npm_ci = npm + ["--loglevel=info", "ci"]
    lock_sha = digest((root / "package-lock.json").read_bytes())
    recorded = {"lockSha256": lock_sha, "version": expected_version, "commands": {}, "commandEvidence": {}}

    def run(name, cmd, timeout=180, *, use_index=False):
        selected = env if use_index else {key: value for key, value in env.items()
                                          if not key.upper().startswith("GIT_")}
        result = record(output, name, cmd, root, selected, timeout)
        recorded["commands"][name] = result.returncode
        recorded["commandEvidence"][name] = {
            "stdoutSha256": digest(result.stdout), "stderrSha256": digest(result.stderr),
            "windowsJobSha256": digest((output / (name + ".windows-job.json")).read_bytes()),
        }
        return result

    try:
        if run("npm-ci", npm_ci, 240).returncode != 0:
            recorded["status"] = "install-failed"
            return recorded
        package_dir = root / "node_modules" / CORE
        metadata = read(package_dir / "package.json")
        require(metadata["version"] == expected_version, "Installed package differs from the intended version")
        if candidate_core:
            for item in candidate_core["files"]:
                require(digest((package_dir / item["path"]).read_bytes()) == item["sha256"],
                        "Installed member differs from the frozen archive: " + item["path"])
            require(all(not (root / "node_modules" / name).exists() for name in COMPANIONS),
                    "The core-only installation contains a Markdown companion")
        else:
            verify_native_install(root, native_members)
        check, inspect = PROJECTS[project]
        ran = run("check", npm_run + [check, "--", "--json"])
        if ran.returncode in (0, 1):
            report = observed_report(ran, root, "check", False, expected_version, candidate_tool)
            recorded["check"] = {
                "selected": len(report["selection"]["files"]),
                "findingCount": len(report["diagnostics"]),
                "behaviorSha256": behavior_sha({key: report[key] for key in
                                                 ("selection", "exitCode", "diagnostics", "writtenPaths")}),
            }
        if inspect:
            ran = run("inspect", npm_run + [inspect])
            if ran.returncode == 0:
                report = observed_report(ran, root, "inspect", False, expected_version, candidate_tool)
                recorded["inspect"] = {"selected": len(report["selection"]["files"]),
                                       "behaviorSha256": behavior_sha(inspect_behavior(report, inputs))}
        if project == "json-quality":
            run("planning-probe", [args.node, "--test", "tooling/markdown/check-planning-markdown.test.js"])
            ran = run("format-preview", [args.node, str(package_dir / "src/cli.js"), "format",
                                        "--root", str(root), "--dry-run", "--json", "--", "README.md"])
            if ran.returncode in (0, 1):
                report = observed_report(ran, root, "format", True, expected_version, candidate_tool)
                behavior = preview_behavior(report, (root / "README.md").read_bytes())
                recorded["formatPreview"] = {"operation": behavior["operation"], "dryRun": behavior["dryRun"],
                                             "exitCode": behavior["exitCode"], "documents": behavior["documentResults"],
                                             "behaviorSha256": behavior_sha(behavior)}
        else:
            if project != "hisew" or args.hisew_store:
                run("test-markdown", npm_run + ["test:markdown"], use_index=True)
            else:
                recorded["hisewProbe"] = "The original probe requires a selected initialized Store Work"
            if project == "hisew" and run("flowchart-renderer-ci", npm_ci + [
                "--prefix", "tooling/architecture/flowchart-renderer",
            ]).returncode == 0:
                run("flowchart-index", npm_run + ["render:source-flowcharts", "--", "--check"])
        recorded["status"] = "observed"
        recorded["unexpectedExits"] = {
            name: code for name, code in recorded["commands"].items()
            if code not in ((0, 1) if name in ("check", "format-preview") else (0,))
        }
        return recorded
    finally:
        for path, expected in inputs.items():
            require(digest((root / path).read_bytes()) == expected, "Rehearsal changed an input: " + path)
        recorded["unchangedInputs"] = len(inputs)
        write(output / "admission.json", recorded)


def empty_evidence_directory(output, source, tooling):
    require(not output.is_symlink() and not output.is_junction(), "Choose a physical rehearsal evidence directory")
    physical = output.resolve()
    require(not physical.is_relative_to(source) and not physical.is_relative_to(tooling),
            "Choose a rehearsal evidence directory outside both source checkouts")
    if physical.exists():
        require(physical.is_dir() and not any(physical.iterdir()), "The rehearsal evidence directory must be empty")
    else:
        physical.mkdir()
    return physical


def rehearse(args):
    require(sys.platform == "win32", "This isolated consumer rehearsal is the Windows lane")
    release, archive, metadata = admitted_candidate(args.release_manifest.resolve(), args.manifest_sha256)
    node = shutil.which(args.node)
    require(node, "The selected Node executable was not found")
    args.node = Path(node).resolve(strict=True)
    args.npm_cli = Path(args.npm_cli).resolve(strict=True)
    source = args.source_repository.resolve(strict=True)
    output = empty_evidence_directory(args.output, source, HERE.parent)
    tools = tool_identities(args.node, args.npm_cli, output)
    reader = runpy.run_path(str(HERE / "performance_corpus.py"))["snapshot_manifest"]
    git_env, index_sha = git_environment(source, args.commit, output / "pinned.index", output)
    git_env["PATH"] = str(args.node.parent) + os.pathsep + git_env.get("PATH", "")
    native_root, wasm_root = output / "native-data", output / "wasm-data"
    source_zip = output / "source.zip"
    manifest = archive_snapshot(source, args.commit, native_root, source_zip, reader)
    wasm_root.mkdir()
    with zipfile.ZipFile(source_zip) as payload:
        payload.extractall(wasm_root)
    require(reader(wasm_root, args.commit, source) == manifest, "The two data snapshots differ")
    write(output / "input-identity.json", manifest)
    archive_directory = args.native_archive_directory.resolve(strict=True)
    native_archives, native_members = admitted_native_archives(
        archive_directory, read(native_root / "package-lock.json")["packages"])
    [core] = release["archives"]
    changed = migrate_checkout(wasm_root, archive, core, metadata)
    results = {
        "project": args.project, "sourceCommit": args.commit, "sourceTree": manifest["tree"],
        "candidateCommit": release["source"]["head"], "candidateManifestSha256": args.manifest_sha256,
        "candidateArchiveSha256": core["sha256"], "projectedInputs": sorted(changed), "tools": tools,
        "nativeArchives": native_archives,
        "native": run_lane(args.project, native_root, output / "native-observations",
                           manifest, set(), "3.0.4", args, git_env, native_members=native_members),
        "wasm": run_lane(args.project, wasm_root, output / "wasm-observations",
                         manifest, changed, "4.0.0", args, git_env,
                         candidate_core=core, candidate_tool=release["wasm"]),
    }
    require(digest((output / "pinned.index").read_bytes()) == index_sha, "The read-only Git index changed")
    native, wasm = results["native"], results["wasm"]
    required = ["check"]
    if PROJECTS[args.project][1]:
        required.append("inspect")
    if args.project == "json-quality":
        required.append("formatPreview")
    for name in required:
        results[name + "Parity"] = bool(native.get(name)) and native[name] == wasm.get(name)
    results["passed"] = all(results[name + "Parity"] for name in required) and all(
        lane["status"] == "observed" and not lane.get("unexpectedExits") and not lane.get("hisewProbe")
        for lane in (native, wasm)
    )
    write(output / "rehearsal.json", results)
    print(json.dumps(results))
    return 0 if results["passed"] else 2


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--observe-command":
        outcome_file, timeout_seconds, *command = sys.argv[2:]
        sys.exit(observe_command(Path(outcome_file), float(timeout_seconds), command))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", choices=PROJECTS, required=True)
    for name in ("source-repository", "release-manifest", "native-archive-directory", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("node", "npm-cli", "commit", "manifest-sha256"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--hisew-store", type=Path)
    sys.exit(rehearse(parser.parse_args()))
