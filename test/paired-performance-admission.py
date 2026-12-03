# SPDX-License-Identifier: AGPL-3.0-only
"""Windows-runnable tests of qualification receipts as data."""

import copy
import hashlib
import json
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
from performance_host import GITHUB, UBUNTU, VIRTUALBOX, WINDOWS, lane_for, ubuntu_provenance  # noqa: E402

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
        job = {"id": 29, "run_id": 50, "run_url": RUN_URL, "labels": ["ubuntu-26.04"],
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

    def test_virtualbox_requires_active_vtx_and_matching_ssh(self):
        self.facts.update(virtualization="oracle", guestKeySha256="a" * 64, sshConnection="10.0.2.2 5555 10.0.2.15 22")
        ssh = {"endpoint": "127.0.0.1", "strictHostKeyChecking": True,
               "guestKeySha256": "a" * 64, "guestConnection": self.facts["sshConnection"]}
        machine = f'UUID="{VM_UUID}"\nVMState="running"\ncpus=4\nmemory=8192\n'.encode()
        log = b"00:00:00.01 OS Product: Windows 11\n00:00:01.00 HM: Using VT-x implementation 3.0\n"

        def receipt(notes):
            return self.write_receipt(VIRTUALBOX, {"VBox.log": notes, "machine.txt": machine},
                                      vmUuid=VM_UUID, baseImageSha256="b" * 64, linkedClone=True, ssh=ssh)

        pin = receipt(log)
        self.assertEqual(ubuntu_provenance(self.root, pin, self.facts)["acceleration"], "VT-x")
        with self.assertRaisesRegex(ValueError, "authenticated host-local SSH"):
            ubuntu_provenance(self.root, pin, {**self.facts, "guestKeySha256": "c" * 64})
        for log_bytes in (b"OS Product: Windows 11\n", log + b"HM: Attempting fall back to NEM\n", log + b"QEMU TCG\n"):
            with self.subTest(log=log_bytes), self.assertRaisesRegex(ValueError, "active Windows VT-x"):
                ubuntu_provenance(self.root, receipt(log_bytes), self.facts)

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
        }
        windows = {**verified, "lane": WINDOWS}
        ubuntu = {**copy.deepcopy(verified), "lane": UBUNTU}
        receipts = {WINDOWS: self.root / "windows", UBUNTU: self.root / "ubuntu"}
        pins = {WINDOWS: "a" * 64, UBUNTU: "b" * 64}
        candidate = "d" * 40
        manifest = "c" * 64

        def replay(path, pin, commit, manifest_sha256):
            lane = next(lane for lane, candidate_path in receipts.items() if candidate_path == path)
            self.assertEqual(pin, pins[lane])
            self.assertEqual((commit, manifest_sha256), (candidate, manifest))
            return windows if lane == WINDOWS else ubuntu

        with patch.dict(admitted.__globals__, {"signed_commit": lambda *_: None, "replay_gate": replay}):
            self.assertTrue(admitted(receipts, pins, self.root, candidate, manifest)["passed"])
            for key, value in [("passed", False), ("lane", WINDOWS), ("workloadPreimageSha256", "9" * 64),
                               ("candidateCore", {"sha256": "e" * 64})]:
                original = ubuntu[key]
                ubuntu[key] = value
                with self.subTest(key=key), self.assertRaisesRegex(ValueError, "Both performance gates|different"):
                    admitted(receipts, pins, self.root, candidate, manifest)
                ubuntu[key] = original

    def test_public_ledger_accounts_for_the_engine_field_only(self):
        compare = PAIRS["result_field_differences"]
        native = {"backend": "native", "resultSchemaVersion": 5, "resultFields": ["schemaVersion", "diagnostics"]}
        wasm = {"backend": "wasm", "resultSchemaVersion": 6, "resultFields": ["schemaVersion", "diagnostics", "engine"]}
        self.assertEqual(compare([wasm, native], {"method": "sdk"}), {"nativeOnly": [], "wasmOnly": ["engine"]})
        changed = {**wasm, "resultFields": ["schemaVersion", "engine"]}
        with self.assertRaisesRegex(ValueError, "outside the admitted"):
            compare([changed, native], {"method": "sdk"})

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
