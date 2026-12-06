# SPDX-License-Identifier: AGPL-3.0-only
"""Verify one private tarball against its authenticated stage and producer receipts."""

import argparse
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import sys
import tempfile

from wasm_build_support import ROOT, run_logged, write_json

sys.dont_write_bytecode = True


def load_script(name):
    """Reuse the owning routines without invoking their command-line entry points."""
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


archive_reader = load_script("package-archive")
producer = load_script("build-wasm")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_bounded(path, limit, expected=None):
    if not path.is_file() or path.is_symlink():
        raise ValueError(f"Expected a regular input: {path.name}")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit or (expected is not None and digest(data) != expected):
        raise ValueError(f"Input identity or size differs: {path.name}")
    return data


def read_json(data):
    return json.loads(data, object_pairs_hook=archive_reader.unique_json_keys,
                      parse_constant=archive_reader.reject_json_constant)


def record(data):
    return {"bytes": len(data), "sha256": digest(data)}


def verify_packed_members(stage, receipt, temporary):
    archive = receipt["archive"]
    identity = receipt["identity"]
    if (archive["id"] != "@hadden-industries/markdown-quality@4.0.0"
            or archive["filename"] != "hadden-industries-markdown-quality-4.0.0.tgz"
            or identity["clean"] is not False):
        raise ValueError("Expected the admitted private core package")
    compressed = read_bounded(stage / archive["filename"], 20_000_000, archive["sha256"])
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(compressed).digest()).decode("ascii")
    if integrity != archive["integrity"] or len(compressed) != archive["size"]:
        raise ValueError("Private core SRI or compressed size differs")

    staging = receipt["stagedMembers"]
    staged = {item["path"]: item for item in staging}
    staged_bytes = json.dumps(staging, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(staged) != len(staging) or digest(staged_bytes) != identity["stagedContentSha256"]:
        raise ValueError("Private staged member evidence has changed")
    source_identity_path = "assets/source-identity.json"
    if source_identity_path in staged:
        raise ValueError("Staging includes an unexpected pre-existing source identity")
    source_bytes = (json.dumps(identity, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    staged[source_identity_path] = record(source_bytes)

    declared = []
    modes = {}
    for item in archive["files"]:
        path = item["path"]
        if path in modes or item["size"] != staged[path]["bytes"]:
            raise ValueError("Private pack result differs from the admitted staged member set")
        modes[path] = item["mode"]
        declared.append({"path": path, "size": item["size"], "sha256": staged[path]["sha256"]})
    if set(modes) != set(staged):
        raise ValueError("Private archive differs from the complete staged member set")
    if len(modes) != archive["entryCount"] or sum(item["size"] for item in declared) != archive["unpackedSize"]:
        raise ValueError("Private archive has inconsistent inventory totals")

    preimage = temporary / "subject.tgz"
    preimage.write_bytes(compressed)
    _, members, _, bodies = archive_reader.read_archive_members(
        preimage, archive["sha256"], package_only=True, core_inventory=declared,
    )
    for member in members:
        if member.mode != modes[member.name.removeprefix("package/")]:
            raise ValueError(f"Private archive mode differs: {member.name}")

    package = read_json(bodies["package/package.json"])
    if (package["name"] + "@" + package["version"] != archive["id"]
            or package.get("optionalDependencies")
            or any("package/" + name not in bodies for name in package["bin"].values())):
        raise ValueError("Private archive is not the expected single core")
    packed_manifest = bodies["package/assets/tool-manifest.json"]
    owned_manifest = (ROOT / "scripts/snapper-wasm-private-manifest.json").read_bytes()
    if packed_manifest != owned_manifest or digest(packed_manifest) != identity["manifestSha256"]:
        raise ValueError("Private archive engine manifest differs from its source")
    return bodies, read_json(packed_manifest)["engine"]


def verify_runtime_files(bodies, engine, original, manifest):
    expected = {"snapper_bg.wasm": engine["wasm"], "snapper.js": engine["glue"],
                **engine["notices"]}
    directory = "package/assets/wasm/"
    if {name.removeprefix(directory) for name in bodies if name.startswith(directory)} != set(expected):
        raise ValueError("Private archive contains unexpected Snapper runtime members")
    for name, identity in expected.items():
        if record(bodies[directory + name]) != identity:
            raise ValueError(f"Packed WASM artifact or notice differs: {name}")
    originals = original["files"]
    if (not original["sbomChainPassed"]
            or original["sourceCommit"] != manifest["source"]["commit"]
            or original["snapperVersion"] != manifest["snapperVersion"]
            or original["target"] != engine["target"]
            or original["cargoLockSha256"] != engine["build"]["cargoLockSha256"]
            or original["producerInputs"]["snapper-wasm.patch"] != engine["patchSha256"]
            or originals["module"] != engine["wasm"]
            or originals["glue"] != engine["glue"]
            or originals["compactRustNotices"] != expected["THIRD_PARTY_RUST_NOTICES.txt"]
            or any(original["module"][key] != engine[key]
                   for key in ("imports", "exports", "memory", "auditableSectionSha256"))):
        raise ValueError("Admitted module or bindings differ from the producer originals")
    return expected



QUALIFIED_OUTPUTS = ("module", "glue", "compactRustNotices", "rustAudit",
                     "syftInventory", "componentRecords")


def require_qualified_producer(stage, build, expected_sha256):
    if stage.get("producerEvidenceSha256") != expected_sha256:
        raise ValueError("Private stage must bind the supplied authenticated producer evidence")
    if build.get("qualifiedArtifacts") is not True or build.get("sbomChainPassed") is not True:
        raise ValueError("Snapper build evidence is not qualified")
    for role in QUALIFIED_OUTPUTS:
        item = build.get("files", {}).get(role)
        if (not isinstance(item, dict) or type(item.get("bytes")) is not int
                or item["bytes"] <= 0 or not isinstance(item.get("sha256"), str)
                or len(item["sha256"]) != 64
                or any(c not in "0123456789abcdef" for c in item["sha256"])):
            raise ValueError(f"Missing or invalid frozen producer output: {role}")

def verify_recipient(args):
    receipt = read_json(read_bounded(args.pack_directory / "private-stage-receipt.json",
                                    8 * 1024 * 1024, args.pack_receipt_sha256))
    original = read_json(read_bounded(args.producer_directory / "build-evidence.json",
                                     8 * 1024 * 1024, args.build_evidence_sha256))
    require_qualified_producer(receipt, original, args.build_evidence_sha256)
    args.output.mkdir()
    with tempfile.TemporaryDirectory(prefix="markdown-quality-recipient-") as directory:
        temporary = Path(directory)
        bodies, engine = verify_packed_members(args.pack_directory, receipt, temporary)
        manifest = read_json(bodies["package/assets/tool-manifest.json"])
        files = verify_runtime_files(bodies, engine, original, manifest)

        def producer_output(role, member):
            expected = original["files"][role]
            data = read_bounded(args.producer_directory / member, expected["bytes"], expected["sha256"])
            if record(data) != expected:
                raise ValueError(f"Producer output size differs: {role}")
            return data

        expected_audit = producer_output("rustAudit", "logs/rust-audit-final.stdout")
        expected_inventory = producer_output("syftInventory", "logs/syft-wasm-inventory.stdout")
        records = read_json(producer_output("componentRecords", "embedded-components.json"))
        if platform.machine().lower() not in ("amd64", "x86_64"):
            raise ValueError("Readback requires the pinned x64 verifier platform")
        host = {"win32": "win32-x64", "linux": "linux-x64"}.get(sys.platform)
        pin = read_json((ROOT / "scripts/snapper-wasm-syft.json").read_bytes())["executables"].get(host)
        if pin is None:
            raise ValueError("Readback requires a pinned verifier for this platform")

        def verifier(source, name, sha256):
            owned = temporary / name
            owned.write_bytes(read_bounded(source, 160_000_000, sha256))
            owned.chmod(0o700)
            return owned

        if host == "win32-x64":
            extractor_file = "rust-audit-info.exe"
            extractor_sha256 = original["tools"]["rustAuditInfo"]
        else:
            extractor_pin = read_json(
                (ROOT / "scripts/snapper-rust-audit-info.json").read_bytes()
            )["executables"][host]
            if extractor_pin["target"] != "x86_64-unknown-linux-musl":
                raise ValueError("Unexpected Linux Rust extractor target")
            extractor_file = extractor_pin["file"]
            if extractor_file != "rust-audit-info":
                raise ValueError("Unexpected Linux Rust extractor filename")
            extractor_sha256 = extractor_pin["sha256"]
        extractor = verifier(args.rust_audit_info, extractor_file,
                             extractor_sha256)
        scanner = verifier(args.syft_wasm, pin["file"], pin["sha256"])
        executable = temporary / "snapper_bg.wasm"
        executable.write_bytes(bodies["package/assets/wasm/snapper_bg.wasm"])
        options = temporary / "syft.yaml"
        options.write_text("check-for-app-update: false\n", encoding="utf-8")
        env = {key: os.environ[key] for key in ("SystemRoot", "WINDIR", "LANG", "LC_ALL") if key in os.environ}
        env.update(TEMP=str(temporary), TMP=str(temporary), TMPDIR=str(temporary),
                   SYFT_CHECK_FOR_APP_UPDATE="false")
        audit = run_logged("rust-audit-recipient", [extractor, executable, "16000000", "8388608"],
                           temporary, env, args.output, timeout=30)
        if read_bounded(audit, len(expected_audit)) != expected_audit:
            raise ValueError("Recipient Rust audit differs from the producer's exact bytes")
        inventory = run_logged("syft-recipient", [scanner, "scan", executable, "--config", options,
                                                 "--override-default-catalogers", producer.AUDIT_CATALOGER,
                                                 "-o", "syft-json"], temporary, env, args.output, timeout=30)
        diff = producer.inventory_difference(read_json(read_bounded(inventory, 8 * 1024 * 1024)),
                                             records, engine["wasm"]["sha256"])
        baseline = producer.inventory_difference(read_json(expected_inventory), records,
                                                 engine["wasm"]["sha256"])
        if diff != baseline or any(diff[key] for key in ("missing", "unexpected", "buildOnlyMisclassified")):
            raise ValueError(f"Recipient Syft inventory differs from the admitted Rust graph: {diff}")

    report = {
        "passed": True, "archiveSha256": receipt["archive"]["sha256"],
        "archiveIntegrity": receipt["archive"]["integrity"], "archiveMembers": len(bodies),
        "stageReceiptSha256": args.pack_receipt_sha256, "buildEvidenceSha256": args.build_evidence_sha256,
        "files": files, "rustAuditInfoSha256": extractor_sha256, "syftExecutableSha256": pin["sha256"],
        "rustAuditSha256": digest(expected_audit), "syftInventory": diff,
    }
    write_json(args.output / "private-recipient-verification.json", report)
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pack-directory", type=Path, required=True)
    parser.add_argument("--pack-receipt-sha256", required=True)
    parser.add_argument("--producer-directory", type=Path, required=True)
    parser.add_argument("--build-evidence-sha256", required=True)
    parser.add_argument("--rust-audit-info", type=Path, required=True)
    parser.add_argument("--syft-wasm", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    print(json.dumps(verify_recipient(parser.parse_args())))