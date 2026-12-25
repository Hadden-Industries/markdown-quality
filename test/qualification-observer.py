# SPDX-License-Identifier: AGPL-3.0-only
"""Replay Linux descendant cleanup scheduling through the real bundled observer."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("observer", ROOT / "assets/qualification/observe.py")
observer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(observer)


class ObserverCleanupTests(unittest.TestCase):
    def test_bounded_reads_and_exclusive_outputs_preserve_owned_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            report = root / "report.json"
            payload = b'{"complete":true}\n'
            identity = observer.directory_identity(root)
            with observer.create_evidence(report, identity) as output:
                output.write(payload)
            self.assertEqual(observer.read_evidence(report, identity, len(payload)), payload)
            with self.assertRaisesRegex(ValueError, "exceeds its bound"):
                observer.read_evidence(report, identity, len(payload) - 1)
            with self.assertRaises(FileExistsError):
                observer.create_evidence(report, identity)
            self.assertEqual(report.read_bytes(), payload)

    def exercise(self, behavior):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            request = root / "request.json"
            output = root / "observation"
            output.mkdir()
            request.write_text(json.dumps(self.request), encoding="utf-8")
            clock = [0.0]
            state = {"kill_requested": False, "observations_after_kill": 0}

            class Child:
                pid = 424242
                returncode = 0

                def __init__(self, *args, **kwargs):
                    self.polls = 0

                def poll(self):
                    self.polls += 1
                    return None if self.polls == 1 else 0

                def wait(self, timeout):
                    return 0

            def members(group):
                self.assertEqual(group, Child.pid)
                if not state["kill_requested"]:
                    return [("descendant", "birth")]
                state["observations_after_kill"] += 1
                if behavior == "vanishes-before-signal":
                    return []
                if behavior == "persistent" or state["observations_after_kill"] < 3:
                    return [("descendant", "birth")]
                return []

            def kill(group, signal_number):
                self.assertEqual(group, Child.pid)
                self.assertEqual(signal_number, 9)
                state["kill_requested"] = True
                if behavior == "vanishes-before-signal":
                    raise ProcessLookupError("Group exited before signaling")

            def sleep(seconds):
                self.assertGreater(seconds, 0)
                self.assertLessEqual(seconds, 0.05)
                clock[0] += seconds

            with patch.object(observer.sys, "argv", ["observe.py", "node", "delayed.mjs", str(request), str(output)]), \
                    patch.object(observer.sys, "platform", "linux"), \
                    patch.object(observer.subprocess, "Popen", Child), \
                    patch.object(observer, "linux_members", members), \
                    patch.object(observer, "linux_rss", return_value=1024), \
                    patch.object(observer.os, "killpg", side_effect=kill, create=True), \
                    patch.object(observer.signal, "SIGKILL", 9, create=True), \
                    patch.object(observer.signal, "signal"), \
                    patch.object(observer.time, "monotonic", side_effect=lambda: clock[0]), \
                    patch.object(observer.time, "sleep", side_effect=sleep):
                status = observer.run()
            report = json.loads((output / "window.json").read_text(encoding="utf-8"))
            self.assertEqual(status, 1)
            self.assertFalse(report["passed"])
            self.assertEqual(report["schemaVersion"], 4)
            self.assertEqual(report["engine"], self.request["engine"])
            self.assertIn("Descendants did not quiesce", report["failure"])
            self.assertEqual(report["samples"], [])
            self.assertTrue(state["kill_requested"])
            self.assertLessEqual(clock[0], 5.05)
            return report, state, clock[0]

    def test_delayed_group_exit_is_observed_before_reporting_cleanup(self):
        report, state, elapsed = self.exercise("delayed")
        self.assertEqual(report["failureCleanup"], "quiescent")
        self.assertGreaterEqual(state["observations_after_kill"], 3)
        self.assertGreater(elapsed, 0.05)

    def test_group_disappearing_before_signal_is_reobserved(self):
        report, _, _ = self.exercise("vanishes-before-signal")
        self.assertEqual(report["failureCleanup"], "quiescent")

    def test_persistent_group_stays_failed_at_the_finite_deadline(self):
        report, _, elapsed = self.exercise("persistent")
        self.assertEqual(report["failureCleanup"], "not-quiescent")
        self.assertGreaterEqual(elapsed, 5)


class ArchiveInspectionTests(unittest.TestCase):
    def inspect(self, additions, maximum_bytes=10_000, maximum_entries=10):
        fixtures = [
            ("package/package.json", b'{"name":"fixture","version":"5.0.0"}'),
            ("package/assets/source-identity.json", b'{"head":"fixture"}'),
            *additions,
        ]
        bytes_io = io.BytesIO()
        with tarfile.open(fileobj=bytes_io, mode="w:gz") as archive:
            for name, content in fixtures:
                member = tarfile.TarInfo(name)
                member.size = len(content)
                archive.addfile(member, io.BytesIO(content))
        bytes_io.seek(0)
        output = io.StringIO()
        with patch.object(observer.sys, "stdin", SimpleNamespace(buffer=bytes_io)), redirect_stdout(output):
            self.assertEqual(observer.inspect_core_archive(maximum_bytes, maximum_entries), 0)
        return json.loads(output.getvalue())

    def test_digest_covers_sorted_raw_source_members(self):
        files = [("package/src/z.js", b"last\r\n"), ("package/src/a.js", b"first\n")]
        inspected = self.inspect(files)
        digests = {
            "src/a.js": hashlib.sha256(b"first\n").hexdigest(),
            "src/z.js": hashlib.sha256(b"last\r\n").hexdigest(),
        }
        expected = hashlib.sha256(json.dumps(digests, separators=(",", ":")).encode()).hexdigest()
        self.assertEqual(inspected, {
            "package": {"name": "fixture", "version": "5.0.0"},
            "source": {"head": "fixture"},
            "sourceSha256": expected,
        })
        changed = self.inspect([(files[0][0], b"last\n"), files[1]])
        self.assertNotEqual(changed["sourceSha256"], expected)

    def test_archive_inspection_enforces_bounds_and_retires_bundled_assets(self):
        source = [("package/src/a.js", b"source\n")]
        with self.assertRaisesRegex(ValueError, "admission bounds"):
            self.inspect(source, maximum_bytes=1)
        with self.assertRaisesRegex(ValueError, "admission bounds"):
            self.inspect(source, maximum_entries=2)
        for path in ("package/assets/wasm/engine.js", "package/assets/tool-manifest.json",
                     "package/node_modules/dependency/index.js", "package/src/different.wasm"):
            with self.subTest(path=path), self.assertRaisesRegex(ValueError, "retired or bundled capability"):
                self.inspect([*source, (path, b"retired")])
        with self.assertRaisesRegex(ValueError, "omits an admitted capability file"):
            self.inspect([])


if __name__ == "__main__":
    ObserverCleanupTests.request = json.loads(sys.argv[1])
    unittest.main(argv=[sys.argv[0]])
