# SPDX-License-Identifier: AGPL-3.0-only
"""Rehearse locked Markdown consumers in plain data snapshots on Windows."""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import zipfile


HERE = Path(__file__).resolve().parent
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


def tool(command, *, cwd, env=None, timeout=180):
    return subprocess.run(command, cwd=cwd, env=env, capture_output=True, timeout=timeout)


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
    require("optionalDependencies" not in metadata or not COMPANIONS.intersection(metadata["optionalDependencies"]),
            "The candidate still requires Markdown Quality companions")
    return release, archive, metadata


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
        limits = config.get("analyzerLimits", {})
        limits.pop("nativeThreads", None)
        for previous, replacement in RENAMED.items():
            if previous in limits:
                require(replacement not in limits, "Conflicting analyzer settings in " + path)
                limits[replacement] = limits.pop(previous)
        write(file, config)
        changed.add(path)
    return changed


def record(output, name, command, root, env, timeout=180):
    ran = tool(command, cwd=root, env=env, timeout=timeout)
    (output / (name + ".stdout")).write_bytes(ran.stdout)
    (output / (name + ".stderr")).write_bytes(ran.stderr)
    return ran


def run_lane(project, root, output, manifest, changed, expected_version, args, git_env, candidate_core=None):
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
    npm = [args.node, args.npm_cli, "--silent", "--ignore-scripts", "--offline", "--no-audit", "--no-fund"]
    lock_sha = digest((root / "package-lock.json").read_bytes())
    recorded = {"lockSha256": lock_sha, "version": expected_version, "commands": {}}

    def run(name, cmd, timeout=180, *, use_index=False):
        selected = env if use_index else {key: value for key, value in env.items()
                                          if not key.upper().startswith("GIT_")}
        result = record(output, name, cmd, root, selected, timeout)
        recorded["commands"][name] = result.returncode
        return result

    try:
        if run("npm-ci", npm + ["ci"], 240).returncode != 0:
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
            require((root / "node_modules" / (CORE + "-win32-x64") / "bin/snapper-fmt.exe").is_file(),
                    "The original lock did not install its Windows companion")
        check, inspect = PROJECTS[project]
        ran = run("check", npm + ["run", check, "--", "--json"])
        if ran.returncode in (0, 1):
            report = json.loads(ran.stdout)
            require(report["package"]["version"] == expected_version and report["exitCode"] == ran.returncode,
                    "Project check report differs from the installed package or its status")
            recorded["check"] = {
                "selected": len(report["selection"]["files"]),
                "findingCount": len(report["diagnostics"]),
                "behaviorSha256": digest(json.dumps(
                    {"selection": report["selection"], "exitCode": report["exitCode"],
                     "diagnostics": report["diagnostics"], "writtenPaths": report["writtenPaths"]},
                    sort_keys=True, ensure_ascii=False,
                ).encode("utf-8")),
            }
            require(not report["writtenPaths"], "Project check attempted a write")
        if inspect:
            run("inspect", npm + ["run", inspect])
        if project == "json-quality":
            run("planning-probe", [args.node, "--test", "tooling/markdown/check-planning-markdown.test.js"])
            run("format-preview", [args.node, str(package_dir / "src/cli.js"), "format",
                                   "--root", str(root), "--dry-run", "--json", "--", "README.md"])
        else:
            if project != "hisew" or args.hisew_store:
                run("test-markdown", npm + ["run", "test:markdown"], use_index=True)
            else:
                recorded["hisewProbe"] = "The original probe requires a selected initialized Store Work"
            if project == "hisew" and run("flowchart-renderer-ci", npm + [
                "ci", "--prefix", "tooling/architecture/flowchart-renderer",
            ]).returncode == 0:
                run("flowchart-index", npm + ["run", "render:source-flowcharts", "--", "--check"])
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


def rehearse(args):
    require(sys.platform == "win32", "This isolated consumer rehearsal is the Windows lane")
    release, archive, metadata = admitted_candidate(args.release_manifest.resolve(), args.manifest_sha256)
    require(subprocess.check_output([args.node, "--version"], timeout=15).strip() == b"v26.14.0",
            "The rehearsal uses the reference Node 26.14.0 runtime")
    source = args.source_repository.resolve(strict=True)
    output = args.output.resolve()
    output.mkdir()
    reader = runpy.run_path(str(HERE / "performance_corpus.py"))["snapshot_manifest"]
    git_env, index_sha = git_environment(source, args.commit, output / "pinned.index", output)
    native_root, wasm_root = output / "native-data", output / "wasm-data"
    source_zip = output / "source.zip"
    manifest = archive_snapshot(source, args.commit, native_root, source_zip, reader)
    wasm_root.mkdir()
    with zipfile.ZipFile(source_zip) as payload:
        payload.extractall(wasm_root)
    require(reader(wasm_root, args.commit, source) == manifest, "The two data snapshots differ")
    write(output / "input-identity.json", manifest)
    [core] = release["archives"]
    changed = migrate_checkout(wasm_root, archive, core, metadata)
    results = {
        "project": args.project, "sourceCommit": args.commit, "sourceTree": manifest["tree"],
        "candidateCommit": release["source"]["head"], "candidateManifestSha256": args.manifest_sha256,
        "candidateArchiveSha256": core["sha256"], "projectedInputs": sorted(changed),
        "native": run_lane(args.project, native_root, output / "native-observations",
                           manifest, set(), "3.0.4", args, git_env),
        "wasm": run_lane(args.project, wasm_root, output / "wasm-observations",
                         manifest, changed, "4.0.0", args, git_env, core),
    }
    require(digest((output / "pinned.index").read_bytes()) == index_sha, "The read-only Git index changed")
    native, wasm = results["native"], results["wasm"]
    results["checkParity"] = bool(native.get("check")) and native.get("check") == wasm.get("check")
    results["passed"] = results["checkParity"] and all(
        lane["status"] == "observed" and not lane.get("unexpectedExits") and not lane.get("hisewProbe")
        for lane in (native, wasm)
    )
    write(output / "rehearsal.json", results)
    print(json.dumps(results))
    return 0 if results["passed"] else 2


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", choices=PROJECTS, required=True)
    for name in ("source-repository", "release-manifest", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    for name in ("node", "npm-cli", "commit", "manifest-sha256"):
        parser.add_argument("--" + name, required=True)
    parser.add_argument("--hisew-store", type=Path)
    sys.exit(rehearse(parser.parse_args()))
