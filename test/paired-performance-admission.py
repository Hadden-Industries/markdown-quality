# SPDX-License-Identifier: AGPL-3.0-only
"""Windows-runnable tests of qualification receipts as data."""

import base64
from contextlib import chdir
import copy
from datetime import datetime
import gzip
import hashlib
import io
import json
from pathlib import Path
import runpy
import sys
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import UUID

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
from performance_host import GITHUB, UBUNTU, VIRTUALBOX, WINDOWS, lane_for, ubuntu_provenance  # noqa: E402
from wasm_report_identity import BUILD_FIELDS  # noqa: E402

PAIRS = runpy.run_path(str(SCRIPTS / "qualify-performance-pairs.py"))
OBSERVER = runpy.run_path(str(SCRIPTS / "qualify-performance.py"))
VM_UUID = "a0000000-b000-c000-d000-e00000000000"
RUN_URL = "https://api.github.com/repos/example/markdown-quality/actions/runs/50"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(value):
    return json.dumps(value).encode("utf-8")


class QualificationAdmissionTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.facts = {
            "system": "linux", "architecture": "x86_64", "kernel": "7.0.0-1020-azure",
            "osRelease": 'ID=ubuntu\nVERSION_ID="26.04"\n', "glibc": "glibc 2.43",
            "cpuVendor": "GenuineIntel", "cpuModel": "Intel Xeon", "cpuFlags": ["sse2", "lm"],
            "virtualization": "microsoft", "container": "none",
            "logicalProcessors": 4, "memoryBytes": 8 * 1024**3,
            "runner": {"GITHUB_ACTIONS": "true", "GITHUB_SERVER_URL": "https://github.com",
                       "GITHUB_REPOSITORY": "example/markdown-quality", "GITHUB_RUN_ID": "50",
                       "GITHUB_RUN_ATTEMPT": "3", "GITHUB_SHA": "a" * 40, "RUNNER_NAME": "Hosted Agent",
                       "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_OS": "Linux",
                       "RUNNER_ARCH": "X64", "ImageVersion": "20261129.15.1"},
        }

    def write_receipt(self, provider, originals, **fields):
        for name, data in originals.items():
            (self.root / name).write_bytes(data)
        receipt = {"schemaVersion": 1, "provider": provider,
                   "originals": {name: digest(raw) for name, raw in originals.items()}, **fields}
        raw = encoded(receipt)
        (self.root / "provenance.json").write_bytes(raw)
        return digest(raw)

    def github_receipt(self, **job_fields):
        job = {"id": 29, "run_id": 50, "run_attempt": 3, "run_url": RUN_URL, "labels": ["ubuntu-26.04"],
               "url": "https://api.github.com/repos/example/markdown-quality/actions/jobs/29",
               "runner_name": "Hosted Agent", "head_sha": "a" * 40, **job_fields}
        image = {"tag_name": "ubuntu26/20261129.15", "body": "Image Version: 20261129.15.1\n",
                 "html_url": "https://github.com/actions/runner-images/releases/tag/ubuntu26/20261129.15"}
        return self.write_receipt(GITHUB, {"jobs.json": encoded({"jobs": [job]}), "image.json": encoded(image)},
                                  runAttemptJobsUrl=RUN_URL + "/attempts/3/jobs")

    def test_hardware_hosted_receipt_and_tampered_original(self):
        pin = self.github_receipt()
        report = ubuntu_provenance(self.root, pin, self.facts)
        self.assertEqual(report["provider"], GITHUB)
        self.assertEqual(report["imageVersion"], "20261129.15.1")
        self.assertEqual(report["runAttempt"], 3)
        for attempt in (2, None):
            with self.subTest(attempt=attempt), self.assertRaisesRegex(ValueError, "different GitHub run attempt"):
                ubuntu_provenance(self.root, self.github_receipt(run_attempt=attempt), self.facts)
        pin = self.github_receipt()
        (self.root / "jobs.json").write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "Evidence digest differs: jobs.json"):
            ubuntu_provenance(self.root, pin, self.facts)
        with self.assertRaisesRegex(ValueError, "independently admitted"):
            ubuntu_provenance(self.root, None, self.facts)

    def test_wrong_ubuntu_architecture_or_emulation_refuses(self):
        pin = self.github_receipt()
        for overrides, reason in [
            ({"architecture": "aarch64"}, "AMD64"),
            ({"osRelease": "ID=ubuntu\nVERSION_ID=24.04\n"}, "Ubuntu 26.04"),
            ({"glibc": "glibc 2.38"}, "glibc"),
            ({"container": "docker"}, "VM-backed"),
            ({"virtualization": "qemu"}, "software-emulated"),
            ({"cpuModel": "QEMU Virtual CPU"}, "hardware AMD64"),
        ]:
            with self.subTest(overrides=overrides), self.assertRaisesRegex(ValueError, reason):
                ubuntu_provenance(self.root, pin, {**self.facts, **overrides})
        with self.assertRaisesRegex(ValueError, "originals are required"):
            ubuntu_provenance(None, pin, self.facts)
        bad_context = {**self.facts["runner"], "RUNNER_ENVIRONMENT": "self-hosted"}
        with self.assertRaisesRegex(ValueError, "GitHub-hosted"):
            ubuntu_provenance(self.root, pin, {**self.facts, "runner": bad_context})
        moving_label = self.github_receipt(labels=["ubuntu-latest"])
        with self.assertRaisesRegex(ValueError, "unique dedicated Ubuntu"):
            ubuntu_provenance(self.root, moving_label, self.facts)

    def test_virtualbox_requires_the_vm_launch_and_authenticated_guest_boot(self):
        boot_id = "01234567-bbbb-cccc-dddd-567890abcdef"
        opened = "2026-12-03T08:00:00.000000000Z"
        boot_epoch = int(datetime.fromisoformat(opened).timestamp()) + 15
        self.facts.update(virtualization="oracle", guestKeySha256="a" * 64, bootId=boot_id,
                          bootEpoch=boot_epoch, sshConnection="10.0.2.2 5555 10.0.2.15 22")
        boot = {"id": boot_id, "epoch": boot_epoch, "logOpened": opened}
        ssh = {"endpoint": "127.0.0.1", "strictHostKeyChecking": True,
               "guestKeySha256": "a" * 64, "guestConnection": self.facts["sshConnection"]}
        machine = (f'UUID="{VM_UUID}"\nhardwareuuid="{VM_UUID}"\nVMState="running"\n'
                   'VMStateChangeTime="2026-12-03T08:00:02.500000000Z"\ncpus=4\nmemory=8192\n').encode()
        raw_vm_uuid = UUID(VM_UUID).bytes_le.hex(" ")
        log = (f'00:00:00.000205 Log opened {opened}\n'
               '00:00:00.010000 OS Product: Windows 11\n'
               '00:00:00.110000 [/] (level 0)\n'
               f'00:00:00.110001   UUID <bytes> = "{raw_vm_uuid}" (cb=16)\n'
               '00:00:00.111000 [/Devices/] (level 1)\n'
               '00:00:01.000000 HM: Using VT-x implementation 3.0\n'
               "00:00:02.500000 Console: Machine state changed to 'Running'\n").encode()

        def receipt(original=log, machine_original=machine, guest_boot=boot):
            return self.write_receipt(VIRTUALBOX, {"VBox.log": original, "machine.txt": machine_original},
                                      vmUuid=VM_UUID, baseImageSha256="b" * 64, linkedClone=True, ssh=ssh,
                                      boot=guest_boot)

        pin = receipt()
        result = ubuntu_provenance(self.root, pin, self.facts)
        self.assertEqual(result["acceleration"], "VT-x")
        self.assertEqual(result["bootId"], boot_id)
        with self.assertRaisesRegex(ValueError, "authenticated host-local SSH"):
            ubuntu_provenance(self.root, pin, {**self.facts, "guestKeySha256": "c" * 64})
        with self.assertRaisesRegex(ValueError, "different guest boot"):
            ubuntu_provenance(self.root, pin, {**self.facts, "bootId": VM_UUID})
        with self.assertRaisesRegex(ValueError, "different guest boot"):
            ubuntu_provenance(self.root, receipt(guest_boot={**boot, "epoch": boot_epoch - 1}), self.facts)
        for log_bytes in (b"OS Product: Windows 11\n", log + b"HM: Attempting fall back to NEM\n", log + b"QEMU TCG\n"):
            with self.subTest(log=log_bytes), self.assertRaisesRegex(ValueError, "active Windows VT-x"):
                ubuntu_provenance(self.root, receipt(log_bytes), self.facts)
        with self.assertRaisesRegex(ValueError, "another clone"):
            unrelated = UUID(boot_id).bytes_le.hex(" ").encode()
            ubuntu_provenance(self.root, receipt(log.replace(raw_vm_uuid.encode(), unrelated)), self.facts)
        with self.assertRaisesRegex(ValueError, "different launches"):
            stale = log.replace(b"T08:00:00.", b"T07:59:50.")
            ubuntu_provenance(self.root, receipt(stale), self.facts)
        with self.assertRaisesRegex(ValueError, "original root UUID"):
            only_excerpt = b"00:00:00.01 OS Product: Windows 11\n00:00:01.00 HM: Using VT-x implementation 3.0\n"
            ubuntu_provenance(self.root, receipt(only_excerpt), self.facts)

    def test_release_requires_both_lanes_before_signed_source_or_measurement_reads(self):
        admitted = PAIRS["admit_release_evidence"]
        with patch.dict(admitted.__globals__, {"signed_commit": lambda *_: self.fail("unexpected Git call")}):
            for receipts, pins in [
                ({WINDOWS: self.root}, {WINDOWS: "a" * 64}),
                ({WINDOWS: self.root, UBUNTU: self.root}, {WINDOWS: "a" * 64}),
            ]:
                with self.assertRaisesRegex(ValueError, "both required"):
                    admitted(receipts, pins, self.root, "a" * 40, "b" * 64)

    def test_release_requires_same_authenticated_workload_and_archive(self):
        admitted = PAIRS["admit_release_evidence"]
        verified = {
            "passed": True, "workloads": {"sample": {"status": "passed"}},
            "workloadPreimageSha256": "a" * 64, "dependencyGraphSha256": "b" * 64,
            "nativeSource": {"head": "b" * 40}, "candidateCore": {"sha256": "d" * 64},
            "candidateEngine": {"wasm": "e" * 64}, "outcomes": {"sample": "f" * 64},
            "targetedOutcomes": {"fused-check.json": "1" * 64, "fused-format.json": "2" * 64},
        }
        windows = {**verified, "lane": WINDOWS}
        ubuntu = {**copy.deepcopy(verified), "lane": UBUNTU}
        receipts = {WINDOWS: self.root / "windows", UBUNTU: self.root / "ubuntu"}
        pins = {WINDOWS: "a" * 64, UBUNTU: "b" * 64}
        candidate = "d" * 40
        manifest = "c" * 64

        def replay(path, pin, commit, manifest_sha256, *, for_promotion):
            self.assertTrue(for_promotion)
            lane = next(lane for lane, candidate_path in receipts.items() if candidate_path == path)
            self.assertEqual(pin, pins[lane])
            self.assertEqual((commit, manifest_sha256), (candidate, manifest))
            return windows if lane == WINDOWS else ubuntu

        with patch.dict(admitted.__globals__, {"signed_commit": lambda *_: None, "replay_gate": replay}):
            self.assertTrue(admitted(receipts, pins, self.root, candidate, manifest)["passed"])
            for key, value in [("passed", False), ("lane", WINDOWS), ("workloadPreimageSha256", "9" * 64),
                               ("candidateCore", {"sha256": "e" * 64}),
                               ("targetedOutcomes", {"fused-check.json": "9" * 64, "fused-format.json": "2" * 64})]:
                original = ubuntu[key]
                ubuntu[key] = value
                with self.subTest(key=key), self.assertRaisesRegex(ValueError, "Both performance gates|different"):
                    admitted(receipts, pins, self.root, candidate, manifest)
                ubuntu[key] = original

    def test_retired_receipt_is_refused_before_replaying_observations(self):
        replay = PAIRS["replay_gate"]
        rows = {
            "evidence.json": {"runSha256": "a", "gateSha256": "b"},
            "run.json": {"wasm": {"version": "4.0.1"}},
            "gate.json": {},
        }
        with patch.dict(replay.__globals__, {
            "pinned_bytes": lambda path, _: encoded(rows[path.name]),
        }), self.assertRaisesRegex(ValueError, "4\\.0\\.1 performance comparison is retired"):
            replay(self.root, "seal", "commit", "manifest", for_promotion=True)

    def test_recorded_windows_toolchain_requires_all_external_pins_and_readback_only(self):
        replay = PAIRS["replay_gate"]
        pins = ("6da47fc23adc39787e721953bbb07207cf2f1db2c059c96b25353c7432b9e3dc",
                "af76bdea099db1ddb5f699faa4b35d176121e920",
                "f06b60d24c1b4d309aeabec7ab90136bfd37a8ccb2dcd234af881b2e06dac687")
        key, executable = PAIRS["NATIVE_EXECUTABLE"][WINDOWS]
        limits = PAIRS["WORKLOAD_LIMITS"]
        seal = dict(schemaVersion=1, lane=WINDOWS, runSha256="a", gateSha256="b", ledgerSha256=limits)
        run = dict(schemaVersion=2, lane=WINDOWS, host=dict(system="win32", architecture="AMD64"),
                   ubuntuProvenance=None, workloadLimits=limits, workloadPreimages=limits,
                   firstPairs=PAIRS["FIRST_PAIRS"], extendedPairs=PAIRS["EXTENDED_PAIRS"],
                   memoryMetric=OBSERVER["MEMORY_METRICS"]["win32"],
                   native=dict(source=dict(head=PAIRS["NATIVE_COMMIT"], clean=True),
                               tool=dict(platforms={key: dict(sha256=executable)})))
        rows = {"evidence.json": seal, "run.json": run, "gate.json": {}}

        def check(external, node, *, npm="11.21.2", promotion=False, accepted=False):
            # Even a matching report cannot authorize a different set of external pins.
            run.update(node=node, npm=npm, wasm=dict(version="4.0.0", source=dict(head=external[1], clean=True),
                                                    manifestSha256=external[2], archives=[dict(name="core")]))
            with self.subTest(pins=external, node=node, npm=npm, promotion=promotion):
                if accepted:
                    with self.assertRaisesRegex(FileNotFoundError, "dependency-lock-records"):
                        replay(self.root, *external, for_promotion=promotion)
                else:
                    with self.assertRaisesRegex(ValueError, "accepted workload policy"):
                        replay(self.root, *external, for_promotion=promotion)

        historical, current = "v26.14.0", PAIRS["REFERENCE_NODE"]
        with patch.dict(replay.__globals__, {"pinned_bytes": lambda path, _: encoded(rows[path.name])}):
            check(pins, historical, accepted=True)
            check(pins, historical, npm="11.21.3")
            check(pins, current)
            check(pins, historical, promotion=True)
            check(pins, current, promotion=True, accepted=True)
            for index, pin in enumerate(pins):
                for replacement in (None, "0" * len(pin)):
                    changed = (*pins[:index], replacement, *pins[index + 1:])
                    check(changed, historical)
            check(changed, current, accepted=True)
            check(changed, "v26.16.0")

    def test_producer_checks_pinned_manifest_before_host_or_install(self):
        run = PAIRS["run_series"]
        manifest = self.root / "manifest.json"
        data = encoded({"version": "4.0.1"})
        manifest.write_bytes(data)
        args = SimpleNamespace(wasm_manifest=manifest, wasm_manifest_sha256=digest(data))
        with patch.dict(run.__globals__, {
            "actual_host_facts": lambda: self.fail("Producer reached the host before authenticating its manifest"),
        }):
            with self.assertRaisesRegex(ValueError, "4\\.0\\.1 performance comparison is retired"):
                run(args)
            args.wasm_manifest_sha256 = "0" * 64
            with self.assertRaisesRegex(ValueError, "Evidence digest differs"):
                run(args)

    def test_public_ledger_accounts_for_the_engine_field_only(self):
        compare = PAIRS["result_field_differences"]
        native = {"backend": "native", "resultSchemaVersion": 5, "resultFields": ["schemaVersion", "diagnostics"]}
        wasm = {"backend": "wasm", "resultSchemaVersion": 6, "resultFields": ["schemaVersion", "diagnostics", "engine"]}
        self.assertEqual(compare([wasm, native], {"method": "sdk"}), {"nativeOnly": [], "wasmOnly": ["engine"]})
        changed = {**wasm, "resultFields": ["schemaVersion", "engine"]}
        with self.assertRaisesRegex(ValueError, "outside the admitted"):
            compare([changed, native], {"method": "sdk"})

    def test_empty_or_substituted_corpora_refuse(self):
        pairs = self.root / "six-corpus"
        pairs.mkdir()
        summary = {"node": PAIRS["REFERENCE_NODE"], "platform": "win32", "corpora": {}}
        raw = encoded(summary)
        (pairs / "qualification.json").write_bytes(raw)
        run = {"host": {"system": "win32"}, "corpora": {}}
        with self.assertRaisesRegex(ValueError, "Both six-run"):
            PAIRS["verify_six_corpora"](pairs, digest(raw), run, OBSERVER)
        with self.assertRaisesRegex(ValueError, "Both frozen corpora"):
            PAIRS["verify_workload_preimages"](self.root, run, OBSERVER)
        with self.assertRaisesRegex(ValueError, "substituted immutable corpus"):
            PAIRS["verify_corpus_identity"]("owlapi", {"files": [], "revision": "1" * 40},
                                             OBSERVER["ORACLES"]["corpora"]["owlapi"])

    def historical_preimages(self):
        """Stage small independent originals with the same two historical identities."""
        basic = self.root / "fixture"
        specifications, inputs = PAIRS["basic_workloads"](basic)
        for name, body in inputs.items():
            PAIRS["fixture"](basic, name, body)
        observer = {**OBSERVER, "ORACLES": copy.deepcopy(OBSERVER["ORACLES"]),
                    "load_incumbent_bytes": lambda _: self.fail("Replay opened the live gzip"),
                    "load_incumbent": lambda _: self.fail("Replay loaded a live incumbent")}
        corpora = {}
        canonical = (b'{"exitCode":1,"outcome":"findings","package":{"version":"<candidate>"},'
                     b'"selection":{"files":["a.md"]}}')
        original = canonical.replace(b"<candidate>", b"3.0.4") + b"\n"
        for name, pin in observer["ORACLES"]["corpora"].items():
            staged = self.root / (name + "-data")
            policy = ".markdown-quality-trusted-inputs/policy.json"
            (staged / policy).parent.mkdir(parents=True)
            body = name.encode()
            (staged / "a.md").write_bytes(body)
            files = [{"bytes": len(body), "path": "a.md", "sha256": digest(body)}]
            inventory = digest(encoded(files))
            pin.update(fileCount=1, manifestSha256=inventory, incumbentBytesSha256=digest(original),
                       resultSha256WithoutVersion=digest(canonical))
            corpora[name] = dict(revision=pin["revision"], tree=pin["tree"], files=files,
                                 sha256=inventory, storage="verified-git-tree", objectFormat="sha1")
            translated = observer["translate_policy"](observer["POLICIES"][name])
            policy_bytes = (json.dumps(translated, indent=2, ensure_ascii=False) + "\n").encode()
            (staged / policy).write_bytes(policy_bytes)
            (self.root / (name + "-incumbent.json")).write_bytes(original)
            specifications[name] = dict(method="corpus", mode="check", files=["a.md"], exitCode=1,
                                        dryRun=False, qualityStatus="findings", config=policy,
                                        configSha256=digest(policy_bytes), oracleSha256=digest(original),
                                        inputSha256={"a.md": digest(body)}, invocationLimits={"documentDiagnostics": None})
        run = {"corpora": corpora, "workloadPreimages": specifications,
               "workloadPreimageSha256": PAIRS["workload_preimage"](specifications, corpora)}
        return observer, run

    def test_paired_capture_requires_original_incumbent_bytes_before_staging(self):
        observer, run = self.historical_preimages()
        loader = OBSERVER["load_incumbent_bytes"]
        observer["load_incumbent_bytes"] = loader
        observer["manifest"] = lambda root, revision, source: run["corpora"][root.name]
        for name in run["corpora"]:
            (self.root / name).mkdir()
            (self.root / name / "a.md").write_bytes(name.encode())
            original = (self.root / (name + "-incumbent.json")).read_bytes()
            (self.root / (name + ".json.gz")).write_bytes(gzip.compress(original))
        with patch.dict(loader.__globals__, INCUMBENTS=self.root, ORACLES=observer["ORACLES"]), \
                patch.object(runpy, "run_path", return_value=observer):
            output = self.root / "accepted"
            specs, corpora = PAIRS["materialize"](output, self.root, {})
            captured = dict(corpora=corpora, workloadPreimages=specs,
                            workloadPreimageSha256=PAIRS["workload_preimage"](specs, corpora))
            PAIRS["verify_workload_preimages"](output, captured, observer)
            for name in corpora:
                with self.subTest(name=name):
                    path = self.root / (name + ".json.gz")
                    compressed = path.read_bytes()
                    changed = gzip.decompress(compressed) + b" "
                    path.write_bytes(gzip.compress(changed))
                    self.assertEqual(loader(name), changed)
                    rejected = self.root / ("rejected-" + name)
                    try:
                        with self.assertRaisesRegex(ValueError, f"{name} incumbent bytes"):
                            PAIRS["materialize"](rejected, self.root, {})
                    finally:
                        path.write_bytes(compressed)
                    self.assertFalse(rejected.exists())

    def test_six_runs_use_the_same_archived_incumbents_and_runtime(self):
        observer, run = self.historical_preimages()
        incumbents = PAIRS["verify_workload_preimages"](self.root, run, observer)
        for name in run["corpora"]:
            path = self.root / (name + "-incumbent.json")
            self.assertEqual(incumbents[name], json.loads(path.read_bytes()))
            path.write_bytes(path.read_bytes()[:-1] + b" ")
            with self.assertRaisesRegex(ValueError, "Evidence digest differs"):
                PAIRS["verify_workload_preimages"](self.root, run, observer)
            path.write_bytes(path.read_bytes()[:-1] + b"\n")
        run["host"] = {"system": "win32"}
        summary = dict(platform="win32", corpora={name: dict(observations=[]) for name in run["corpora"]})
        verify = PAIRS["verify_six_corpora"]
        for node in ("v26.14.0", PAIRS["REFERENCE_NODE"]):
            raw = encoded(dict(summary, node=node))
            (self.root / "qualification.json").write_bytes(raw)
            other = PAIRS["REFERENCE_NODE"] if node == "v26.14.0" else "v26.14.0"
            with self.assertRaisesRegex(ValueError, "Both six-run"):
                verify(self.root, digest(raw), run, observer, expected_node=other, incumbents=incumbents)
            with self.assertRaisesRegex(KeyError, "policySource"):
                verify(self.root, digest(raw), run, observer, expected_node=node, incumbents=incumbents)
            if node == "v26.14.0":
                with self.assertRaisesRegex(ValueError, "Both six-run"):
                    verify(self.root, digest(raw), run, observer)

    def test_historical_replay_requires_original_bytes_and_canonical_identity(self):
        observer, run = self.historical_preimages()
        verify = PAIRS["verify_workload_preimages"]
        verify(self.root, run, observer)
        path = self.root / "owlapi-incumbent.json"
        raw = path.read_bytes()
        changed = raw.rstrip()
        self.assertEqual(json.loads(raw), json.loads(changed))
        self.assertNotEqual(digest(raw), digest(changed))
        path.write_bytes(changed)
        specs = run["workloadPreimages"]
        with patch.dict(specs["owlapi"], {"oracleSha256": digest(changed)}):
            forged = {**run, "workloadPreimageSha256": PAIRS["workload_preimage"](specs, run["corpora"])}
            with self.assertRaisesRegex(ValueError, "Evidence digest differs"):
                verify(self.root, forged, observer)
        path.write_bytes(raw)
        with patch.dict(observer, {"INCUMBENT_BYTE_LIMIT": len(raw) - 1}), self.assertRaisesRegex(
                ValueError, "Evidence digest differs"):
            verify(self.root, run, observer)
        pin = observer["ORACLES"]["corpora"]["owlapi"]
        with patch.dict(pin, {"resultSha256WithoutVersion": "0" * 64}), self.assertRaisesRegex(ValueError, "full oracle"):
            verify(self.root, run, observer)
        path.unlink()
        with self.assertRaisesRegex(ValueError, "regular evidence file"):
            verify(self.root, run, observer)
        path.hardlink_to(self.root / "webvowl-incumbent.json")
        with self.assertRaisesRegex(ValueError, "without links"):
            verify(self.root, run, observer)

    def test_historical_replay_requires_original_revision_and_staged_policy(self):
        observer, run = self.historical_preimages()
        verify = PAIRS["verify_workload_preimages"]
        with patch.dict(run["corpora"]["owlapi"], {"revision": "0" * 40}), self.assertRaisesRegex(
                ValueError, "substituted immutable corpus"):
            verify(self.root, run, observer)
        (self.root / "webvowl-data" / PAIRS["CORPUS_POLICY"]).write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "Staged corpus policy differs"):
            verify(self.root, run, observer)

    def test_self_consistent_workload_still_requires_predeclared_inputs(self):
        observer, run = self.historical_preimages()
        specifications, corpora = run["workloadPreimages"], run["corpora"]
        verify = PAIRS["verify_workload_preimages"]
        verify(self.root, run, observer)
        control = specifications["cold-cli-check-one"]
        with patch.dict(control, {"exitCode": 1}), self.assertRaisesRegex(ValueError, "predeclared originals"):
            run["workloadPreimageSha256"] = PAIRS["workload_preimage"](specifications, corpora)
            verify(self.root, run, observer)
        run["workloadPreimageSha256"] = PAIRS["workload_preimage"](specifications, corpora)
        (self.root / "fixture/stable.md").write_bytes(b"Substituted markdown.")
        with self.assertRaisesRegex(ValueError, "fixture changed"):
            verify(self.root, run, observer)

    def test_nested_public_policy_drift_changes_the_outcome(self):
        digest_result = PAIRS["outcome_digest"]
        configuration = {"schemaVersion": 4, "analyzerLimits": {"sentenceFormatterTimeoutMs": 15000}}
        policy = {"analyzerLimits": {"sentenceFormatterTimeoutMs": 15000}}
        resource = {"origins": {"analyzerLimits.sentenceFormatterTimeoutMs": "package-default"},
                    "externalConstraints": ""}
        raw = {"package": {"name": "markdown-quality", "version": "4.0.0"},
               "configuration": configuration, "policy": policy, "resourcePolicy": resource}
        accepted = digest_result(raw, "sdk", "wasm")
        for value, key, altered in [
            (configuration["analyzerLimits"], "sentenceFormatterTimeoutMs", 20000),
            (policy["analyzerLimits"], "sentenceFormatterTimeoutMs", 20000),
            (resource["origins"], "analyzerLimits.sentenceFormatterTimeoutMs", "invocation"),
        ]:
            with patch.dict(value, {key: altered}):
                self.assertNotEqual(digest_result(raw, "sdk", "wasm"), accepted)

    def test_reopened_reports_do_not_trust_a_reported_outcome_digest(self):
        for method, raw, altered in [
            ("direct", {"outcome": "original bytes", "workers": 1}, {"outcome": "changed bytes", "workers": 1}),
            ("sdk", {"package": {"version": "4.0.0"}, "policy": {"wordCount": 1}},
             {"package": {"version": "4.0.0"}, "policy": {"wordCount": 2}}),
        ]:
            with self.subTest(method=method):
                path = self.root / "stdout.json"
                stderr = self.root / "stderr.txt"
                stderr.write_bytes(b"")
                path.write_bytes(encoded(raw))
                arm = {"stdoutSha256": digest(encoded(raw)), "stderrSha256": digest(b""),
                       "backend": "wasm", "outcomeSha256": PAIRS["outcome_digest"](raw, method, "wasm")}
                self.assertEqual(PAIRS["reopen_outcome"](self.root, arm, method), raw)
                path.write_bytes(encoded(altered))
                arm["stdoutSha256"] = digest(encoded(altered))
                with self.assertRaisesRegex(ValueError, "Outcome digest does not match"):
                    PAIRS["reopen_outcome"](self.root, arm, method)

    def test_recompressed_public_result_still_has_to_match_its_workload(self):
        specs, _ = PAIRS["basic_workloads"](self.root)
        def report(spec):
            formatting = spec["mode"] == "format"
            return {"package": {"version": "4.0.0"}, "operation": spec["mode"], "dryRun": spec["dryRun"],
                    "exitCode": spec["exitCode"], "operationStatus": "completed", "qualityStatus": "clean",
                    "qualityBasis": "applied" if formatting else "input", "document": None, "updateLinks": False,
                    "selection": {"files": spec["files"], "mode": "explicit"},
                    "writtenPaths": [], "errors": [], "refusals": [],
                    "documentResults": [
                        {"path": name, "analysisStatus": "completed",
                         "writeStatus": "unchanged" if formatting else "not-requested",
                         "candidate": spec.get("candidates", {}).get(name)}
                        for name in spec["files"]]}
        def read_original(raw):
            (self.root / "stdout.json").write_bytes(encoded(raw))
            (self.root / "stderr.txt").write_bytes(b"")
            arm = {"stdoutSha256": digest(encoded(raw)), "stderrSha256": digest(b""),
                   "backend": "wasm", "outcomeSha256": PAIRS["outcome_digest"](raw, "sdk", "wasm")}
            return PAIRS["reopen_outcome"](self.root, arm, "sdk")
        check, second_pass = specs["sdk-clean-32"], specs["sdk-idempotent-format"]
        validate = PAIRS["verify_public_workload"]
        validate(read_original(report(check)), check, 0)
        validate(read_original(report(second_pass)), second_pass, 0)
        logical = {**report(check), "document": {"path": check["files"][0], "contentBase64": "TWFya2Rvd24="}}
        with self.assertRaisesRegex(ValueError, "physical document selection"):
            validate(read_original(logical), check, 0)
        full = {**report(check), "selection": {"files": check["files"], "mode": "full"}}
        with self.assertRaisesRegex(ValueError, "physical document selection"):
            validate(read_original(full), check, 0)
        with self.assertRaisesRegex(ValueError, "predeclared workload operation"):
            validate(read_original(report(second_pass)), check, 0)
        with self.assertRaisesRegex(ValueError, "predeclared workload operation"):
            validate(read_original(report(check)), second_pass, 0)
        raw = copy.deepcopy(report(second_pass))
        raw["documentResults"][0]["candidate"]["outputSha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "formatted candidate bytes"):
            validate(read_original(raw), second_pass, 0)
        with self.assertRaisesRegex(ValueError, "predeclared workload operation"):
            validate(read_original({**report(check), "writtenPaths": [check["files"][0]]}), check, 0)

    def test_corpus_pair_rejects_reordered_original_findings_even_when_both_arms_agree(self):
        incumbent = OBSERVER["load_incumbent"]("owlapi")
        actual = {"selection": {"files": incumbent["selection"]["files"]}, "operationStatus": "completed",
                  "diagnostics": incumbent["diagnostics"], "exitCode": incumbent["exitCode"]}
        PAIRS["verify_corpus_outcome"](actual, incumbent, OBSERVER)
        reversed_output = {**actual, "diagnostics": list(reversed(actual["diagnostics"]))}
        with self.assertRaisesRegex(ValueError, "ordered result oracle"):
            PAIRS["verify_corpus_outcome"](reversed_output, incumbent, OBSERVER)

    def test_native_physical_evidence_cannot_represent_a_wasm_arm(self):
        record = {"schemaVersion": 5, "package": {"name": "@hadden-industries/markdown-quality", "version": "3.0.4"},
                  "tools": {"snapper": "0.11.9"}}
        tool = {"snapperVersion": "0.11.9"}
        validate = PAIRS["verify_report_identity"]
        validate(record, "native", tool, "3.0.4")
        with self.assertRaisesRegex(ValueError, "admitted package"):
            validate(record, "wasm", tool, "4.0.0")

    def test_retained_candidate_version_is_bound_to_the_manifest_and_wrapper(self):
        verify = PAIRS["verify_package_originals"]
        package = "@hadden-industries/markdown-quality"
        for version, internal_name, internal_version in (
            ("4.1.0", package, "4.0.0"),
            ("4.1.0", package + "-other", "4.1.0"),
            ("4.0.0", package, "4.0.0"),
            ("4.1.0", package, "4.1.0"),
            ("4.1.0-rc.1", package, "4.1.0-rc.1"),
        ):
            with self.subTest(version=version, internal_name=internal_name, internal_version=internal_version):
                filename = f"hadden-industries-markdown-quality-{version}.tgz"
                metadata = encoded({"name": internal_name, "version": internal_version})
                member = tarfile.TarInfo("package/package.json")
                member.size = len(metadata)
                archive_path = self.root / filename
                with tarfile.open(archive_path, "w:gz") as archive:
                    archive.addfile(member, io.BytesIO(metadata))
                archive_bytes = archive_path.read_bytes()
                integrity = "sha512-" + base64.b64encode(hashlib.sha512(archive_bytes).digest()).decode("ascii")
                core = {"name": "core", "package": package, "version": version, "filename": filename,
                        "sha256": digest(archive_bytes), "integrity": integrity,
                        "files": [{"path": "package.json", "size": len(metadata), "sha256": digest(metadata)}]}
                source = {"head": "a" * 40, "clean": True}
                tool = {"engine": {"backend": "wasm"}}
                manifest = encoded({"schemaVersion": 2, "version": version, "source": source,
                                    "archives": [core], "wasm": tool})
                lock = encoded({"lockfileVersion": 3, "packages": {
                    "": {"dependencies": {package: "file:" + filename}},
                    "node_modules/" + package: {"version": version, "integrity": integrity,
                                                "resolved": "file:" + filename},
                }})
                (self.root / "release-manifest.json").write_bytes(manifest)
                (self.root / "package-lock.json").write_bytes(lock)
                identity = {"version": version, "source": source, "archives": [core], "tool": tool,
                            "manifestSha256": digest(manifest), "lockSha256": digest(lock)}
                if (internal_name, internal_version) != (package, version):
                    with self.assertRaisesRegex(ValueError, "Archive wrapper metadata differs"):
                        verify(self.root, identity, "wasm", {})
                    continue
                verify(self.root, identity, "wasm", {})
                with self.assertRaisesRegex(ValueError, "frozen manifest"):
                    verify(self.root, {**identity, "version": "4.2.0"}, "wasm", {})
                with self.assertRaisesRegex(ValueError, "Evidence digest differs"):
                    verify(self.root, {**identity, "manifestSha256": "0" * 64}, "wasm", {})

        wrong_family = {**json.loads(manifest), "version": "5.0.0"}
        (self.root / "release-manifest.json").write_bytes(encoded(wrong_family))
        with self.assertRaisesRegex(ValueError, "core-only v4 package version"):
            verify(self.root, {**identity, "version": "5.0.0", "manifestSha256": digest(encoded(wrong_family))},
                   "wasm", {})

    def test_wasm_result_names_the_exact_admitted_package_version(self):
        validate = PAIRS["verify_report_identity"]
        tool = {"snapperVersion": "0.11.9"}
        report = {"schemaVersion": 6, "tools": {"snapper": "0.11.9"}, "engine": {"backend": "wasm"},
                  "package": {"name": "@hadden-industries/markdown-quality", "version": "4.1.0"}}
        with patch.dict(validate.__globals__, {"validate_recorded_engine": unittest.mock.Mock()}) as patched:
            validate(report, "wasm", tool, "4.1.0")
            with self.assertRaisesRegex(ValueError, "admitted package"):
                validate(report, "wasm", tool, "4.0.0")
            patched["validate_recorded_engine"].assert_called_once_with(report["engine"], tool)

    def test_empty_or_same_size_substituted_dependency_graph_refuses(self):
        for graph in ({}, {f"node_modules/substitute-{key}": {} for key in range(157)}):
            with self.assertRaisesRegex(ValueError, "frozen 157 shared dependency records"):
                PAIRS["verify_shared_lock"](graph)

    def test_cli_threads_are_counted_in_the_supervised_process_only(self):
        events = [
            {"kind": "cli", "pid": 7, "parent": 5},
            {"kind": "supervisor-launch", "pid": 7, "child": 9},
            {"kind": "supervisor", "pid": 9, "parent": 7},
            {"kind": "worker-start", "pid": 9, "threadId": 1},
            {"kind": "worker-start", "pid": 9, "threadId": 2},
            {"kind": "worker-finish", "pid": 9, "threadId": 2},
            {"kind": "worker-finish", "pid": 9, "threadId": 1},
        ]

        def lines(records):
            return b"\n".join(map(encoded, records)) + b"\n"

        counts = PAIRS["cli_worker_counts"]
        actual = counts(lines(events))
        self.assertEqual((actual["threadIds"], actual["peakWorkers"]), ([1, 2], 2))
        with self.assertRaisesRegex(ValueError, "completed Node document workers"):
            counts(lines(events[:3]))
        with patch.dict(events[3], {"pid": 7}), self.assertRaisesRegex(ValueError, "outside its supervised"):
            counts(lines(events))

    def test_public_observer_rejects_a_result_from_the_changed_installation_version(self):
        name = "@hadden-industries/markdown-quality"
        package = self.root / "package"
        (package / "assets").mkdir(parents=True)
        engine = {"backend": "wasm", "target": "wasm32-unknown-unknown", "wasmSha256": "a" * 64,
                  "glueSha256": "b" * 64, "sourceCommit": "c" * 40, "patchSha256": "d" * 64,
                  "build": dict.fromkeys(BUILD_FIELDS, "build fixture")}
        tool = {"snapperVersion": "0.11.9", "source": {"commit": engine["sourceCommit"]}, "engine": {
            "backend": engine["backend"], "target": engine["target"], "patchSha256": engine["patchSha256"],
            "build": engine["build"], "wasm": {"sha256": engine["wasmSha256"]},
            "glue": {"sha256": engine["glueSha256"]},
        }}
        (package / "assets/tool-manifest.json").write_bytes(encoded(tool))
        (package / "cli.js").write_text("export {};\n", encoding="utf-8")
        spec = self.root / "spec.json"
        workload = self.root / "workload"
        workload.mkdir()
        document = b"# Clean\n\nOne sentence.\n"
        (workload / "README.md").write_bytes(document)
        spec.write_bytes(encoded({"root": str(workload), "method": "cli", "mode": "check", "dryRun": False,
                                  "exitCode": 0, "qualityStatus": "clean", "files": ["README.md"],
                                  "inputSha256": {"README.md": digest(document)}}))

        def run(command, root, _env, stdout, stderr):
            self.assertEqual(root, workload)
            self.assertEqual(Path(command[1]), package.resolve() / "cli.js")
            stdout.write_bytes(encoded(raw))
            stderr.write_bytes(b"")
            return 0, 5, {"timedOut": False, "activeDescendants": 0}

        # Substitute process boundaries so the actual acceptance decision runs without a benchmark.
        observer = {"observe_in_owned_scope": lambda operation, *args: operation(*args), "observe_process": run,
                    "isolated_environment": dict, "result_telemetry": OBSERVER["result_telemetry"]}
        main = PAIRS["main"]
        cases = [
            (name, "4.1.0", "4.1.0", None),
            (name, "4.1.0", "4.0.0", "Captured result differs from the admitted package"),
            (name, "4.0.0", "4.0.0", "Installed core package version differs"),
            (name, "4.0.1", "4.0.1", "4.0.1 performance comparison is retired"),
            ("wrong-package", "4.1.0", "4.1.0", "Unexpected installed core package name"),
        ]
        for index, (installed_name, installed_version, observed_version, failure) in enumerate(cases):
            package_data = {"name": name, "version": observed_version}
            (package / "package.json").write_bytes(encoded({
                "name": installed_name, "version": installed_version, "bin": {"markdown-quality": "cli.js"},
            }))
            raw = {"schemaVersion": 6, "package": package_data, "engine": engine, "tools": {"snapper": "0.11.9"},
                   "operation": "check", "dryRun": False, "updateLinks": False, "exitCode": 0,
                   "operationStatus": "completed", "qualityStatus": "clean", "qualityBasis": "input",
                   "document": None, "configuration": None, "selection": {"mode": "explicit", "files": ["README.md"]},
                   "writtenPaths": [], "refusals": [], "errors": [], "documentResults": [{
                       "path": "README.md", "analysisStatus": "completed", "writeStatus": "not-requested",
                       "candidate": None,
                   }]}
            output = self.root / str(index)
            output.mkdir()
            argv = ["qualify-performance-pairs.py", "--observe", "node", package.name, "wasm", "4.1.0",
                    str(spec), str(output)]
            with self.subTest(installed_name=installed_name, installed_version=installed_version,
                              observed_version=observed_version), chdir(self.root), patch.object(sys, "argv", argv), \
                    patch.object(runpy, "run_path", return_value=observer), patch("subprocess.run") as validate_schema:
                if failure is None:
                    self.assertEqual(main(), 0)
                    self.assertEqual(PAIRS["read"](output / "observation.json")["version"], "4.1.0")
                    validate_schema.assert_called_once()
                else:
                    with self.assertRaisesRegex(ValueError, failure):
                        main()
                    self.assertFalse((output / "observation.json").exists())
                    validate_schema.assert_not_called()
                dispatched = installed_name == name and installed_version == "4.1.0"
                self.assertEqual((output / "stdout.json").is_file(), dispatched)
                self.assertEqual((output / "process-observation.json").is_file(), dispatched)

    def test_historical_observation_binds_the_package_family_before_loading_the_observer(self):
        package = self.root / "package"
        package.mkdir()
        spec = self.root / "spec.json"
        spec.write_bytes(encoded({"root": str(self.root), "method": "cli", "inputSha256": {}}))
        for backend, version, reason in [
            ("native", "3.0.4", None),
            ("wasm", "4.0.0", None),
            ("wasm", "4.2.0-rc.1", None),
            ("native", "3.0.5", "frozen native"),
            ("native", "4.0.0", "frozen native"),
            ("wasm", "3.0.4", "canonical core-only"),
            ("wasm", "4.0.1", "retired"),
            ("wasm", "4.00.0", "canonical core-only"),
            ("wasm", "4.1.0-01", "canonical core-only"),
            ("wasm", "5.0.0", "canonical core-only"),
            ("first-party", "5.0.0", "backend"),
            ("other", "4.0.0", "backend"),
        ]:
            (package / "package.json").write_bytes(encoded({
                "name": "@hadden-industries/markdown-quality", "version": version,
            }))
            for action in ("--observe", "--observe-workers"):
                argv = ["pairs", action, "node", str(package), backend, version, str(spec), str(self.root)]
                with self.subTest(action=action, backend=backend, version=version), patch.object(sys, "argv", argv), \
                        patch.object(runpy, "run_path") as load:
                    if reason is None:
                        self.assertEqual(PAIRS["main"](), 0)
                        load.return_value["observe_in_owned_scope"].assert_called_once()
                    else:
                        with self.assertRaisesRegex(ValueError, reason):
                            PAIRS["main"]()
                        load.assert_not_called()
                        with self.assertRaisesRegex(ValueError, reason):
                            PAIRS["observe"]("node", package, backend, version, spec, self.root, {})

    def test_paired_cli_and_corpus_refuse_entries_owned_by_a_nested_package(self):
        package = self.root / "package"
        nested = package / "plugins" / "other"
        nested.mkdir(parents=True)
        name = "@hadden-industries/markdown-quality"
        metadata = {"name": name, "version": "4.1.0"}
        (package / "package.json").write_bytes(encoded({
            **metadata, "bin": {"markdown-quality": "plugins/other/cli.js"},
        }))
        (nested / "package.json").write_bytes(encoded(metadata))
        (nested / "cli.js").write_text("process.stdout.write('wrong CLI reached');", encoding="utf-8")
        spec = self.root / "spec.json"
        output = self.root / "output"
        output.mkdir()

        def unexpected(*_args):
            self.fail("Nested CLI reached operational dispatch")

        observer = {"observe_in_owned_scope": lambda operation, *args: operation(*args),
                    "observe_process": unexpected, "performance_command": unexpected, "isolated_environment": dict}
        for action, method in (("--observe", "cli"), ("--observe-workers", "cli"), ("--observe", "corpus")):
            spec.write_bytes(encoded({"root": str(self.root), "method": method, "mode": "check",
                                      "files": [], "config": "", "inputSha256": {}}))
            argv = ["pairs", action, "node", str(package), "wasm", "4.1.0", str(spec), str(output)]
            with self.subTest(action=action, method=method), patch.object(sys, "argv", argv), \
                    patch.object(runpy, "run_path", return_value=observer), \
                    self.assertRaisesRegex(ValueError, "CLI entry does not belong to the admitted package"):
                PAIRS["main"]()
        self.assertEqual(list(output.iterdir()), [])

    def test_unexpected_exit_and_timeout_preserve_process_resources(self):
        observe = PAIRS["observe"]
        (self.root / "package.json").write_bytes(encoded({
            "name": "@hadden-industries/markdown-quality", "version": "4.1.0",
        }))
        spec = self.root / "spec.json"
        spec.write_bytes(encoded({"root": str(self.root), "method": "direct", "exitCode": 0,
                                  "inputSha256": {}}))

        for status, timed_out in [(2, False), (None, True)]:
            resource = {"peakTreeBytes": 1234, "activeDescendants": int(timed_out),
                        "userCpuMsIncludingDriver": 2, "kernelCpuMsIncludingDriver": 1,
                        "timedOut": timed_out}
            output = self.root / str(status)
            output.mkdir()

            def run(command, _root, _env, stdout, stderr):
                self.assertEqual(Path(command[3]), self.root.resolve())
                stdout.write_bytes(b"partial output")
                stderr.write_bytes(b"observed error")
                return status, 5, resource

            observer = {"observe_process": run, "isolated_environment": lambda: {}}
            with self.subTest(status=status), chdir(self.root.parent), \
                    self.assertRaisesRegex(ValueError, "Unexpected benchmark exit|deadline"):
                observe("node", self.root.name, "wasm", "4.1.0", spec, output, observer)
            self.assertEqual(PAIRS["read"](output / "process-observation.json"), {
                **resource, "processWallMs": 5, "exitCode": status,
                "stdoutSha256": digest(b"partial output"), "stderrSha256": digest(b"observed error"),
            })
            self.assertFalse((output / "observation.json").exists())

    def test_owned_process_scope_admits_detached_child_and_excludes_peer(self):
        # Linux process statistics as data. This never launches or emulates Linux.
        active = {
            10: ("R", 9, 10, 301), 20: ("S", 10, 10, 315),
            21: ("S", 20, 21, 316), 22: ("S", 21, 21, 317),
            23: ("Z", 20, 10, 318), 25: ("S", 10, 25, 319),
            30: ("R", 9, 30, 320), 31: ("S", 30, 30, 321),
        }
        self.assertEqual(lane_for("win32", "AMD64"), WINDOWS)
        self.assertEqual(OBSERVER["scope_members"](active, 10), {10: 301, 20: 315, 21: 316, 22: 317, 25: 319})


if __name__ == "__main__":
    unittest.main()
