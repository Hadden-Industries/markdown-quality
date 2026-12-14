# SPDX-License-Identifier: AGPL-3.0-only
"""Focused fixtures for the representative consumer rehearsal evidence."""

import base64
import copy
import hashlib
import io
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from unittest.mock import patch


REHEARSAL = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/rehearse-markdown-consumer.py"))
CORE = REHEARSAL["CORE"]
REFERENCE_NODE = json.loads((Path(__file__).resolve().parents[1] / "assets/node-support.json").read_bytes())["reference"]
NATIVE, WASM = "3.0.4", "4.0.0"
BUILD = {"rustVersion": "1.98.1", "rustCommit": "a" * 40, "wasmBindgenVersion": "0.2.126",
         "cargoAuditableVersion": "0.7.7", "cargoLockSha256": "1" * 64, "profile": "release",
         "cargoFeatures": ["wasm"]}
ENGINE = {"backend": "wasm", "target": "wasm32-unknown-unknown", "wasmSha256": "2" * 64,
          "glueSha256": "3" * 64, "sourceCommit": "b" * 40, "patchSha256": "4" * 64, "build": BUILD}
TOOL = {"snapperVersion": "0.11.9", "source": {"commit": ENGINE["sourceCommit"]},
        "engine": {"backend": "wasm", "target": ENGINE["target"], "build": BUILD,
                   "patchSha256": ENGINE["patchSha256"], "wasm": {"sha256": ENGINE["wasmSha256"]},
                   "glue": {"sha256": ENGINE["glueSha256"]}}}


class ConsumerRehearsalTest(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name).resolve()

    def test_requires_an_empty_output_outside_both_sources(self):
        corpora = self.root / "consumer"
        tooling = self.root / "tooling"
        for root in (corpora, tooling):
            root.mkdir()
            with self.assertRaisesRegex(ValueError, "outside both"):
                REHEARSAL["empty_evidence_directory"](root / "log", corpora, tooling)
        output = self.root / "evidence"
        self.assertEqual(REHEARSAL["empty_evidence_directory"](output, corpora, tooling), output)
        self.assertEqual(REHEARSAL["empty_evidence_directory"](output, corpora, tooling), output)
        (output / "original.txt").write_text("prior evidence", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "must be empty"):
            REHEARSAL["empty_evidence_directory"](output, corpora, tooling)

    def test_frozen_native_archives_require_all_bytes_and_coordinates(self):
        reader = REHEARSAL["admitted_native_archives"]
        shutil.copyfile(REHEARSAL["HERE"] / "package-archive.py", self.root / "package-archive.py")
        inventory, records = {}, {}
        for package in REHEARSAL["COMPANIONS"] | {CORE}:
            filename = package.split("/")[-1] + "-3.0.4.tgz"
            archive = self.root / filename
            payload = json.dumps({"name": package, "version": NATIVE}).encode()
            with tarfile.open(archive, "w:gz") as tar:
                info = tarfile.TarInfo("package/package.json")
                info.size = len(payload)
                tar.addfile(info, io.BytesIO(payload))
            raw = archive.read_bytes()
            sri = "sha512-" + base64.b64encode(hashlib.sha512(raw).digest()).decode()
            url = "https://registry.npmjs.org/" + package + "/-/" + filename
            records["node_modules/" + package] = {"version": NATIVE, "resolved": url, "integrity": sri}
            inventory[package] = {"versions": {NATIVE: {"integrity": sri, "tarball": url,
                                                         "sha256": hashlib.sha256(raw).hexdigest(),
                                                         "size": len(raw)}}}
        REHEARSAL["write"](self.root / "legacy-companion-inventory.json", {"schemaVersion": 2, "packages": inventory})
        with patch.dict(reader.__globals__, {"HERE": self.root}):
            authenticated, members = reader(self.root, records)
            self.assertEqual(authenticated["packages"].keys(), members.keys())
            linux = "node_modules/" + CORE + "-linux-x64"
            with patch.dict(records[linux], {"resolved": "https://example.invalid/replacement.tgz"}):
                with self.assertRaisesRegex(ValueError, "frozen registry coordinates"):
                    reader(self.root, records)
            archive = self.root / "markdown-quality-linux-x64-3.0.4.tgz"
            original = archive.read_bytes()
            archive.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
            with self.assertRaisesRegex(ValueError, "SHA-256 or SRI differs"):
                reader(self.root, records)

    @unittest.skipUnless(sys.platform == "win32", "Windows Job Object")
    def test_timeout_keeps_partial_streams_and_terminates_nested_command(self):
        marker = self.root / "late.txt"
        program = ("import pathlib,sys,time; time.sleep(6);"
                   "pathlib.Path(sys.argv[1]).write_text('should never appear')")
        launcher = ("import subprocess,sys,time;"
                    "child=subprocess.Popen([sys.executable,'-c',sys.argv[1],sys.argv[2]]);"
                    "print(child.pid,flush=True); print('ready',file=sys.stderr,flush=True); time.sleep(10)")
        result = REHEARSAL["record"](self.root, "timeout",
                                    [sys.executable, "-c", launcher, program, str(marker)], self.root, None, timeout=3)
        self.assertEqual(result.returncode, 124)
        self.assertEqual(result.stderr.strip(), b"ready")
        self.assertTrue(result.stdout.strip().isdigit())
        observed = REHEARSAL["read"](self.root / "timeout.windows-job.json")
        self.assertEqual(observed["exitCode"], 124)
        self.assertIs(observed["timedOut"], True)
        # A Windows virtual environment can add interpreter launcher processes to the Job.
        self.assertGreaterEqual(observed["activeDescendantsBeforeCleanup"], 2)

        import ctypes
        from ctypes import wintypes
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x00100000, False, int(result.stdout))  # SYNCHRONIZE.
        if handle:
            try:
                self.assertEqual(kernel.WaitForSingleObject(handle, 2000), 0)
            finally:
                kernel.CloseHandle(handle)
        self.assertFalse(marker.exists())

    def test_project_migration_preserves_false_analyzer_limits(self):
        depend = {"devDependencies": {CORE: NATIVE}}
        REHEARSAL["write"](self.root / "package.json", depend)
        records = {"": copy.deepcopy(depend),
                   "node_modules/" + CORE: {"version": NATIVE, "optionalDependencies": {
                       name: NATIVE for name in REHEARSAL["COMPANIONS"]}}}
        records.update({"node_modules/" + name: {"version": NATIVE} for name in REHEARSAL["COMPANIONS"]})
        REHEARSAL["write"](self.root / "package-lock.json", {"lockfileVersion": 3, "packages": records})
        config = self.root / ".markdown-quality.json"
        REHEARSAL["write"](config, {"schemaVersion": 3, "analyzerLimits": False})
        REHEARSAL["migrate_checkout"](self.root, self.root / "archive.tgz", {"integrity": "fixture"}, {"version": WASM})
        self.assertEqual(REHEARSAL["read"](config), {"schemaVersion": 4, "analyzerLimits": False})

    def assert_preview(self, raw, status=0):
        ran = subprocess.CompletedProcess(args=[], returncode=status, stdout=json.dumps(raw).encode())
        return REHEARSAL["observed_report"](ran, self.root, "format", True, WASM, TOOL)

    def test_format_checks_real_mode_exit_candidate_hashes_and_sizes(self):
        admitted = b"One sentence. Another sentence."
        proposed = b"One sentence.\\nAnother sentence."
        sha = REHEARSAL["digest"]
        result = {"path": "README.md", "analysisStatus": "completed", "writeStatus": "not-requested",
                  "candidate": {"inputSha256": sha(admitted), "inputBytes": len(admitted),
                                "outputSha256": sha(proposed), "outputBytes": len(proposed), "changed": True}}
        report = {"schemaVersion": 6, "package": {"name": CORE, "version": WASM},
                  "operation": "format", "dryRun": True, "root": str(self.root),
                  "runtime": {"node": REFERENCE_NODE}, "tools": {"snapper": "0.11.9"}, "engine": ENGINE,
                  "exitCode": 0, "operationStatus": "previewed",
                  "qualityStatus": "clean", "qualityBasis": "candidate", "writtenPaths": [],
                  "documentResults": [result], "diagnostics": [], "errors": [], "proposedChanges": [],
                  "selection": {"mode": "explicit", "files": ["README.md"]}}
        shape = REHEARSAL["preview_behavior"]
        compare = REHEARSAL["behavior_sha"]
        observed = compare(shape(self.assert_preview(report), admitted))
        for correction in [{"outputSha256": sha(b"changed")}, {"outputBytes": len(proposed) + 1}]:
            alternative = copy.deepcopy(report)
            alternative["documentResults"][0]["candidate"].update(correction)
            self.assertNotEqual(compare(shape(self.assert_preview(alternative), admitted)), observed)
        with self.assertRaisesRegex(ValueError, "invocation mode or exit status"):
            self.assert_preview(report, 1)
        with self.assertRaisesRegex(ValueError, "invocation mode or exit status"):
            self.assert_preview({**report, "dryRun": False})
        with self.assertRaisesRegex(ValueError, "does not bind"):
            shape(self.assert_preview(report), b"Different file")

    def test_each_public_operation_refuses_another_valid_looking_engine(self):
        for command, dry_run in [("check", False), ("format", True), ("inspect", False)]:
            report = {"schemaVersion": 6, "package": {"name": CORE, "version": WASM},
                      "operation": command, "dryRun": dry_run, "root": str(self.root),
                      "runtime": {"node": REFERENCE_NODE}, "tools": {"snapper": "0.11.9"}, "exitCode": 0,
                      "writtenPaths": [], "errors": [], "engine": ENGINE}
            verify = REHEARSAL["observed_report"]
            def completed(value):
                return subprocess.CompletedProcess(args=[], returncode=0, stdout=json.dumps(value).encode())
            self.assertEqual(verify(completed(report), self.root, command, dry_run, WASM, TOOL), report)
            wrong_node = {**report, "runtime": {"node": "0.0.0"}}
            with self.subTest(command=command), self.assertRaisesRegex(ValueError, "installed package"):
                verify(completed(wrong_node), self.root, command, dry_run, WASM, TOOL)
            substituted = {**report, "engine": {**ENGINE, "wasmSha256": "9" * 64}}
            with self.subTest(command=command), self.assertRaisesRegex(ValueError, "admitted WASM engine"):
                verify(completed(substituted), self.root, command, dry_run, WASM, TOOL)

    def test_inspect_accepts_only_the_declared_migration_and_original_inputs(self):
        project_config, execution = ".markdown-quality.json", ".markdown-quality-execution.json"
        versions = {}
        for package, schema, rename in [(NATIVE, 5, "nativeInvocationTimeoutMs"),
                                        (WASM, 6, "sentenceFormatterTimeoutMs")]:
            sha = {"configuration": str(schema) * 64, "execution": str(schema + 1) * 64}
            record = {"schemaVersion": schema, "package": {"name": CORE, "version": package},
                      "operation": "inspect", "root": package, "selection": {"files": ["README.md"]},
                      "configurationOrigin": {"kind": "file", "path": project_config},
                      "configurationBytesSha256": sha["configuration"],
                      "defaultConfigurationSha256": str(schema) * 64,
                      "policyResolverInputsSha256": str(schema) * 64,
                      "effectiveConfigurationSha256": str(schema) * 64,
                      "configuration": {"schemaVersion": schema - 2, "analyzerLimits": False},
                      "policy": {"analyzerLimits": {rename: 15000}},
                      "resourcePolicy": {"executionProfile": {"kind": "file", "path": execution,
                                                              "bytesSha256": sha["execution"]},
                                         "origins": {"analyzerLimits." + rename: "package-default"},
                                         "externalConstraints": ""}}
            if package == WASM:
                record["engine"] = {"backend": "wasm"}
            versions[package] = record, {project_config: sha["configuration"], execution: sha["execution"]}
        normalize = REHEARSAL["inspect_behavior"]
        native, current = versions[NATIVE], versions[WASM]
        approved = normalize(*native)
        self.assertEqual(approved, normalize(*current))
        current[0]["policy"]["analyzerLimits"]["sentenceFormatterTimeoutMs"] = 100
        self.assertNotEqual(approved, normalize(*current))
        with self.assertRaisesRegex(ValueError, "different input configuration"):
            normalize(current[0], native[1])


if __name__ == "__main__":
    unittest.main()
