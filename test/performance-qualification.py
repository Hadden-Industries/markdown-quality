# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the qualifier's oracle admission, correctness and measurement."""
import gzip
from io import BytesIO
import importlib.util
import inspect
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import performance_workloads as workloads
spec = importlib.util.spec_from_file_location("qualifier", ROOT / "scripts/qualify-performance.py")
qualifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qualifier)
POLICY_PATH = ".markdown-quality-trusted-inputs/policy.json"
PACKAGE_NAME = "@hadden-industries/markdown-quality"


class GeneratedTests(unittest.TestCase):
    """Replay small complete physical originals at the observer process boundary."""

    def exercise(self, *, correctness=False, change=None):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            package = root / "node_modules" / PACKAGE_NAME
            (package / "src").mkdir(parents=True)
            (package / "src/cli.js").write_text("throw Error('not a CLI check')")
            identity = dict(name=PACKAGE_NAME, version="5.0.0")
            (package / "package.json").write_text(json.dumps(identity))
            engine = dict(backend="first-party", target="node", version="5.0.0", sourceSha256="a" * 64)
            source = dict(head="b" * 40, tree="c" * 40, clean=True, lockSha256="d" * 64)
            runtime = dict(node="26.15.0", icu="78.2", unicode="17.0")
            config = dict(analyzerLimits={"maxDocumentDiagnostics": None})
            effective = qualifier.digest(b"markdown-quality:effective-configuration:3\n" + workloads.canonical(config))
            policy = b'{"preset":"authored-gfm@2"}\n'
            staged = {}
            self.attempts = []
            original_prepare = workloads.prepare_workload
            definitions = json.loads(workloads.DEFINITIONS.read_bytes())
            definitions["large-document"]["policy"]["layout"]["tabWidth"] = 4
            altered = root / "definitions.json"
            altered.write_bytes(workloads.canonical(definitions))

            def prepare(name, directory, *, timings, attempt):
                if change == "construction":
                    with patch.object(workloads, "DEFINITIONS", altered):
                        return original_prepare(name, directory, timings=timings, attempt=attempt)
                self.assertNotIn(name, staged)
                self.assertFalse(directory.is_relative_to(root / "output"))
                answer = dict(schemaVersion=7, selection=dict(files=["a.md"]), errors=[],
                              diagnostics=[dict(rule="layout", line=1), dict(rule="local-target", line=3)],
                              operationStatus="completed", qualityStatus="findings", exitCode=1)
                invocation = dict(mode="check", config=POLICY_PATH, analyzerLimits=config["analyzerLimits"])
                definition = dict(revision=1, policy=json.loads(policy), invocation=invocation,
                                  effectiveConfigurationSha256=effective, largestBytes=4, selectedBytes=4,
                                  selected=1, fileCount=1, diagnosticCount=2, exitCode=1,
                                  operationStatus="completed", qualityStatus="findings",
                                  diagnosticsByRule={"layout": 1, "local-target": 1},
                                  policySha256=qualifier.digest(policy),
                                  invocationSha256=qualifier.digest(workloads.canonical(invocation)),
                                  expectedResultSha256=qualifier.digest(workloads.canonical(answer)))
                manifest = workloads.generated_manifest(directory, name, 1, "", [("a.md", "# A\n")], policy)
                definition["manifestSha256"] = manifest["sha256"]
                manifest["definitionSha256"] = qualifier.digest(workloads.canonical(definition))
                attempt["definitionSha256"] = manifest["definitionSha256"]
                case = workloads.Workload(name, directory, definition, manifest, policy, answer)
                case.verify_staging()
                staged[name] = case
                timings.update(constructionMs=1, verificationMs=[1])
                return case

            fresh = qualifier._fresh_observer
            def launch(command, prefix, *, generated):
                self.assertTrue(generated)
                name = command[-1]
                case = staged[name]
                self.assertEqual(command[-4:], [POLICY_PATH, str(package), "5.0.0", name])
                self.assertEqual(command[5], str(case.root))
                self.assertEqual(command[2], "--observe-correctness" if correctness else "--observe")
                self.attempts.append(prefix)
                if change == "signal":
                    script = """
import importlib.util, os, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location('observer', sys.argv[2])
observer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(observer)
Path(sys.argv[1]).write_text(str(os.getpid()))
print("ready", flush=True)
prefix = Path(sys.argv[3])
child = '''
import os, signal, sys, time
print("ready", file=sys.stderr, flush=True)
time.sleep(0.5)
if os.getppid() == int(sys.argv[1]):
    os.kill(int(sys.argv[2]), signal.SIGTERM)
time.sleep(10)
'''
observer.observe_process([sys.executable, "-B", "-c", child, str(os.getpid()), str(os.getppid())],
                         prefix.parent, os.environ, prefix.with_suffix(".stdout.json"),
                         prefix.with_suffix(".stderr.txt"), generated=True)
"""
                    return fresh([sys.executable, "-B", "-c", script, str(root / "ready"),
                                  qualifier.__file__, str(prefix)], prefix, generated=True)
                if change == "term":
                    handler = signal.getsignal(signal.SIGTERM)
                    self.assertTrue(callable(handler))
                    handler(signal.SIGTERM, None)
                result = dict(json.loads(json.dumps(case.expected)), package=identity, engine=dict(engine),
                              runtime=dict(runtime), preset="authored-gfm@2", configuration=config,
                              configurationOrigin=dict(kind="file", path=POLICY_PATH, source=None),
                              configurationBytesSha256=qualifier.digest(policy),
                              effectiveConfigurationSha256=effective,
                              resourcePolicy=dict(resourceLimitMode="configured",
                                                  origins={"analyzerLimits.maxDocumentDiagnostics": "invocation"}))
                if change == "icu":
                    result["runtime"]["icu"] = "78.3"
                if change == "unicode":
                    result["runtime"]["unicode"] = "17.1"
                if change == "order":
                    result["diagnostics"].reverse()
                if change == "engine":
                    result["engine"]["sourceSha256"] = "e" * 64
                if change == "staging":
                    (case.root / "extra").mkdir()
                if change == "killed":
                    raise subprocess.TimeoutExpired(command, 150)
                raw = json.dumps(result).encode()
                if change == "repeat" and len(self.attempts) == 2:
                    raw += b" "
                prefix.with_suffix(".stdout.json").write_bytes(raw)
                prefix.with_suffix(".stderr.txt").write_bytes(b"bad" if change == "stderr" else b"")
                process = dict(exitCode=1, activeDescendants=int(change == "live"), timedOut=False,
                               resultSha256=qualifier.digest(raw), stderrSha256=qualifier.digest(b""))
                receipt = dict(workload=name, version="5.0.0", resultBytes=len(raw), engine=result["engine"],
                               effectiveConfigurationSha256=effective, resultSchemaVersion=7,
                               operationStatus="completed", qualityStatus="findings", selected=1,
                               diagnosticCount=2, diagnosticsByRule={"layout": 1, "local-target": 1}, errors=[])
                if not correctness:
                    process.update(elapsedMs=30000 + int(change == "slow" and len(self.attempts) == 3),
                                   peakTreeBytes=536870912 + int(change == "memory"),
                                   userCpuMsIncludingDriver=20, kernelCpuMsIncludingDriver=10,
                                   cpuIncludesUnreapedDescendants=sys.platform == "win32",
                                   memoryMetric=qualifier.MEMORY_METRICS[sys.platform])
                    contributors = 1 if change == "driver" else 2
                    if sys.platform == "win32":
                        process.update(processesIncludingDriver=contributors)
                    else:
                        process.update(sampledProcessesIncludingDriver=contributors, memorySamples=3)
                    workers = b'{"workers":1}\n'
                    prefix.with_suffix(".workers.json").write_bytes(b"{}" if change == "workers" else workers)
                    receipt.update(workerCount=1, workerCountSha256=qualifier.digest(workers))
                receipt.update(process)
                if change == "process":
                    process["exitCode"] = 0
                prefix.with_suffix(".process.json").write_text(json.dumps(process))
                if change != "missing":
                    prefix.with_suffix(".resources.json").write_text(json.dumps(receipt))
                return receipt

            canonical = workloads.canonical
            def serialize(value):
                if change == "serialization" and isinstance(value, dict) and "corpora" in value:
                    raise KeyboardInterrupt("report interrupted")
                return canonical(value)

            def probe(command, *, env, timeout):
                self.assertEqual(command[0], str(Path(sys.executable).resolve()))
                self.assertEqual(env, qualifier.isolated_environment())
                self.assertEqual(command[1], "--print")
                return canonical(runtime)

            with (patch.object(workloads, "canonical", side_effect=serialize),
                  patch.object(workloads, "prepare_workload", side_effect=prepare),
                  patch.object(qualifier, "_fresh_observer", side_effect=launch, create=True),
                  patch.object(subprocess, "check_output", side_effect=probe)):
                try:
                    qualifier._qualify_generated(sys.executable, package, root / "output",
                                                 engine=engine, source=source, correctness_only=correctness)
                finally:
                    self.assertTrue(all(not case.root.exists() for case in staged.values()))
                    if change:
                        self.assertFalse((root / "output/qualification.json").exists())
                        failure = json.loads((root / "output/failure.json").read_bytes())
                        self.assertEqual(failure["source"], source)
                        self.assertEqual(failure["engine"], engine)
                        self.assertEqual(failure["package"], identity)
                        self.assertEqual(failure["platform"], qualifier.sys.platform)
                        final = change in ("serialization", "publication", "cleanup", "write")
                        name = "linked-tree" if final else "large-document"
                        self.assertEqual(failure["workload"], name)
                        definition = definitions[name] if change == "construction" else staged[name].definition
                        self.assertEqual(failure["definitionSha256"], qualifier.digest(canonical(definition)))
                        index = (1 if correctness else 6) if final else len(self.attempts)
                        self.assertEqual(failure["observation"], index)
                        self.assertEqual(failure["lastCompleteObservation"], index if final else max(0, index - 1))
                        phase = ("finalization" if final else "construction" if change == "construction" else
                                 "observer" if change in ("killed", "term", "signal") else
                                 "staging" if change == "staging" else "verification")
                        self.assertEqual(failure["phase"], phase)
                        self.assertTrue(failure["error"])
                        if change == "cleanup":
                            self.assertEqual(failure["error"], self.expected_failure)
                        if final:
                            self.assertFalse(list((root / "output").glob("*.tmp")))
                        if change == "signal":
                            pid = int((root / "ready").read_text())
                            with self.assertRaises(ChildProcessError):
                                os.waitpid(pid, os.WNOHANG)
                            self.assertFalse(Path(f"/proc/{pid}").exists())
                            self.assertEqual(self.attempts[0].with_suffix(".driver.stdout.txt").read_bytes(), b"ready\n")
                            self.assertEqual(self.attempts[0].with_suffix(".stderr.txt").read_bytes(), b"ready\n")
            self.assertFalse((root / "output/failure.json").exists())
            report = json.loads((root / "output/qualification.json").read_bytes())
            self.assertEqual((root / "output/qualification.json").read_bytes(), canonical(report) + b"\n")
            self.assertEqual(report["schemaVersion"], 2)
            self.assertEqual(report["runtime"], runtime)
            self.assertEqual(report["source"], source)
            self.assertEqual(report["mode"], "correctness" if correctness else "measured")
            self.assertEqual(set(report["corpora"]), {"large-document", "linked-tree"})
            count = 1 if correctness else 6
            self.assertEqual(len(set(self.attempts)), 2 * count)
            for name, corpus in report["corpora"].items():
                self.assertEqual(corpus["manifest"], staged[name].manifest)
                self.assertEqual(corpus["definition"], staged[name].definition)
                self.assertTrue(corpus["completeResultVerified"])
                self.assertEqual(len(corpus["verificationMs"]), count + 1)
                self.assertEqual(len(corpus["observations"]), count)
                for sample in corpus["observations"]:
                    self.assertEqual(sample["semanticResultSha256"], corpus["definition"]["expectedResultSha256"])
                    self.assertEqual("elapsedMs" in sample, not correctness)
                if correctness:
                    self.assertNotIn("observedP95Ms", corpus)
                    self.assertNotIn("peakTreeBytes", corpus)
                else:
                    self.assertEqual(corpus["observedP95Ms"], 30000)
                    self.assertEqual(corpus["peakTreeBytes"], 536870912)

    def test_generated_series(self):
        self.exercise()
        self.exercise(correctness=True)

    def test_reject_runtime_drift_with_renewed_process_receipts(self):
        for correctness in (True, False):
            for change in ("icu", "unicode"):
                with self.subTest(correctness=correctness, change=change), self.assertRaisesRegex(ValueError, "runtime"):
                    self.exercise(correctness=correctness, change=change)

    def test_callable_owner_restores_handler(self):
        previous = signal.getsignal(signal.SIGTERM)
        linux = SimpleNamespace(platform="linux", version_info=sys.version_info, executable=sys.executable)
        with patch.object(qualifier, "sys", linux):
            self.exercise(correctness=True)
            self.assertEqual(signal.getsignal(signal.SIGTERM), previous)
            with self.assertRaises(KeyboardInterrupt):
                self.exercise(change="term")
            self.assertEqual(signal.getsignal(signal.SIGTERM), previous)

    @unittest.skipUnless(sys.platform == "linux", "Requires Linux sessions and SIGTERM")
    def test_imported_owner_cancels_a_live_observer(self):
        previous = signal.getsignal(signal.SIGTERM)
        with self.assertRaises(KeyboardInterrupt):
            self.exercise(change="signal", correctness=True)
        self.assertEqual(len(self.attempts), 1)
        self.assertEqual(signal.getsignal(signal.SIGTERM), previous)

    def test_construction_and_finalization_failures(self):
        with self.assertRaisesRegex(ValueError, "policySha256"):
            self.exercise(change="construction", correctness=True)
        self.assertEqual(self.attempts, [])
        with self.assertRaises(KeyboardInterrupt):
            self.exercise(change="serialization", correctness=True)
        with patch.object(os, "link", side_effect=OSError("cannot publish")), self.assertRaisesRegex(OSError, "publish"):
            self.exercise(change="publication")

    def test_interrupted_report_write(self):
        create = tempfile.NamedTemporaryFile
        def partial(**options):
            stream = create(**options)
            write = stream.write
            def interrupt(data):
                write(data[:5])
                raise KeyboardInterrupt("write interrupted")
            stream.write = interrupt
            return stream

        with (patch.object(tempfile, "NamedTemporaryFile", partial),
              self.assertRaisesRegex(KeyboardInterrupt, "write interrupted")):
            self.exercise(change="write", correctness=True)

    def test_interrupted_first_unlink_before_and_after_publication(self):
        # Audit events occur before the actual OS removal, including tempfile cleanup.
        pending = []
        def interrupt(event, args):
            if pending and event == "os.remove" and Path(args[0]) == Path(pending[-1]):
                pending.pop()
                raise KeyboardInterrupt("cleanup interrupted")

        sys.addaudithook(interrupt)
        try:
            for linked in (True, False):
                self.expected_failure = ("KeyboardInterrupt: cleanup interrupted" if linked
                                         else "OSError: publication failed")
                def link(source, destination, publish=os.link):
                    if linked:
                        publish(source, destination)
                    pending.append(source)
                    if not linked:
                        raise OSError("publication failed")

                with (self.subTest(linked=linked), patch.object(os, "link", link),
                      self.assertRaisesRegex(KeyboardInterrupt if linked else OSError,
                                             "cleanup interrupted" if linked else "publication failed")):
                    self.exercise(change="cleanup", correctness=True)
                self.assertFalse(pending)
        finally:
            pending.clear()

    def test_rollback_preserves_unrelated_paths(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            published = root / "qualification.json"
            published.write_bytes(b"existing")

            def replace(source, destination):
                Path(source).rename(root / "moved")
                Path(source).write_bytes(b"replacement")
                raise FileExistsError(destination)

            with (patch.object(os, "link", replace), self.assertRaises(FileExistsError),
                  qualifier._generated_attempt(root, {}) as attempt):
                attempt["lastCompleteObservation"] = 6
            self.assertEqual(published.read_bytes(), b"existing")
            self.assertEqual([path.read_bytes() for path in root.glob("*.tmp")], [b"replacement"])
            self.assertEqual(json.loads((root / "failure.json").read_bytes())["lastCompleteObservation"], 6)

    def test_generated_capture_visible_while_child_is_alive(self):
        script = """
import sys, time
from pathlib import Path
sys.stderr.buffer.write(b"ready\\n")
sys.stderr.buffer.flush()
deadline = time.monotonic() + 2
while Path(sys.argv[1]).read_bytes() != b'ready\\n':
    if time.monotonic() >= deadline:
        sys.exit(1)
    time.sleep(0.01)
"""
        with (tempfile.TemporaryDirectory() as temporary,
              patch.object(qualifier, "sys", SimpleNamespace(platform="win32")),
              patch.object(qualifier, "windows_job", return_value=lambda: dict(activeDescendants=0))):
            root = Path(temporary)
            stderr = root / "child.stderr.txt"
            command = [sys.executable, "-B", "-c", script, str(stderr)]
            code, _, _ = qualifier.observe_process(command, root, os.environ, root / "child.stdout.json",
                                                   stderr, generated=True)
            self.assertEqual(code, 0)

    def test_short_writes_preserve_the_bounded_prefix(self):
        class ShortWriter(BytesIO):
            def write(self, data):
                return super().write(data[:2])

        target, status = ShortWriter(), {}
        qualifier._drain(BytesIO(b"abcdef"), target, 5, status)
        self.assertEqual(target.getvalue(), b"abcde")
        self.assertEqual(status, dict(truncated=True, complete=True))

    def test_only_positive_rss_contributes_to_sample(self):
        members = {os.getpid(): 1, 21: 2, 22: 3, 23: 4}
        with (patch.object(qualifier, "linux_processes", return_value={}),
              patch.object(qualifier, "scope_members", return_value=members),
              patch.object(Path, "read_text", side_effect=["VmRSS: 4 kB", FileNotFoundError(),
                                                         "VmRSS: 0 kB", "VmRSS: 8 kB"])):
            self.assertEqual(qualifier.linux_tree(contributors_only=True), ({os.getpid(): 1, 23: 4}, 12288))

    def test_generated_linux_poll_requires_driver_and_whole_pages_per_contributor(self):
        members = {os.getpid(): 1, 23: 4}
        for driver, child in [(FileNotFoundError(), 4), ("VmRSS: 0 kB", 4), ("VmRSS: 5 kB", 3)]:
            with (self.subTest(driver=driver),
                  patch.object(qualifier, "linux_processes", return_value={}),
                  patch.object(qualifier, "scope_members", return_value=members),
                  patch.object(Path, "read_text", side_effect=[driver, f"VmRSS: {child} kB"]),
                  self.assertRaises(ValueError)):
                qualifier.linux_tree(contributors_only=True)

    def test_generated_linux_process_page_capacity_and_poll_duration(self):
        process = dict(exitCode=1, activeDescendants=0, timedOut=False, resultSha256="a" * 64,
                       stderrSha256=qualifier.digest(b""), elapsedMs=50, peakTreeBytes=8192,
                       userCpuMsIncludingDriver=20, kernelCpuMsIncludingDriver=10,
                       cpuIncludesUnreapedDescendants=False, memoryMetric=qualifier.LINUX_MEMORY,
                       sampledProcessesIncludingDriver=3, memorySamples=2)
        with patch.object(qualifier, "sys", SimpleNamespace(platform="linux")):
            qualifier._verify_process(process, True)
            for polls, peak, contributors in [(1, 4096, 2), (2, 4096, 3), (1, 9216, 2), (2, 8192, 4)]:
                with self.subTest(polls=polls, peak=peak, contributors=contributors), self.assertRaises(ValueError):
                    qualifier._verify_process(dict(process, memorySamples=polls, peakTreeBytes=peak,
                                                   sampledProcessesIncludingDriver=contributors), True)
            # The first poll is immediate. Each later poll needs another 10 ms.
            pair = dict(process, sampledProcessesIncludingDriver=2)
            qualifier._verify_process(dict(pair, memorySamples=6, elapsedMs=50), True)
            qualifier._verify_process(dict(pair, memorySamples=7, elapsedMs=60), True)
            with self.assertRaisesRegex(ValueError, "poll"):
                qualifier._verify_process(dict(pair, memorySamples=7, elapsedMs=50), True)

    def test_bounded_generated_process_retains_failed_receipt(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for out, err in ((1, 0), (0, 1), (1, 1), (0, 0)):
                prefix = root / f"capture-{out}-{err}"
                limit = qualifier.OUTPUT_LIMIT
                command = [sys.executable, "-B", "-c",
                           f"import sys; sys.stdout.buffer.write(b'x'*{limit + out}); "
                           f"sys.stderr.buffer.write(b'y'*{limit + err}); sys.exit(3)"]
                with (self.subTest(out=out, err=err),
                      patch.object(qualifier, "performance_driver_command", return_value=command),
                      patch.object(qualifier, "sys", SimpleNamespace(platform="win32")),
                      patch.object(qualifier, "windows_job", return_value=lambda: dict(activeDescendants=0,
                                                                                      peakTreeBytes=1234)),
                      patch.object(qualifier, "_generated_summary") as summary):
                    with self.assertRaisesRegex(ValueError, "exceeded" if out or err else "Expecting value"):
                        qualifier.observe_owned("node", root / "cli", root, prefix, POLICY_PATH,
                                                True, (root, "5.0.0"), "large-document")
                    summary.assert_not_called()
                    receipt = json.loads(prefix.with_suffix(".process.json").read_bytes())
                    self.assertEqual(receipt["exitCode"], 3)
                    self.assertEqual(receipt["peakTreeBytes"], 1234)
                    self.assertFalse(receipt["timedOut"])
                    self.assertEqual(receipt["activeDescendants"], 0)
                    self.assertGreater(receipt["elapsedMs"], 0)
                    self.assertEqual(receipt.get("truncatedStreams", []),
                                     [key for key, extra in (("stdout", out), ("stderr", err)) if extra])
                    for suffix, key, byte in ((".stdout.json", "resultSha256", b"x"),
                                              (".stderr.txt", "stderrSha256", b"y")):
                        data = prefix.with_suffix(suffix).read_bytes()
                        self.assertEqual(len(data), limit)
                        self.assertEqual(receipt[key], qualifier.digest(byte * limit))

    def test_generated_validator_inherits_bounded_driver_streams(self):
        script = """
import importlib.util, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).parent))
spec = importlib.util.spec_from_file_location('observer', sys.argv[1])
observer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(observer)
prefix = Path(sys.argv[2])
def measure(*args, **kwargs):
    result = dict(schemaVersion=7, package=dict(version='5.0.0'), engine={}, effectiveConfigurationSha256='',
                  operationStatus='completed', qualityStatus='clean', selection=dict(files=[]),
                  diagnostics=[], errors=[], exitCode=0)
    prefix.with_suffix('.stdout.json').write_text(json.dumps(result))
    prefix.with_suffix('.stderr.txt').write_bytes(b'')
    return 0, None, dict(activeDescendants=0, timedOut=False)
def command(node, cli, action, *args, **kwargs):
    if action == '--validate-result':
        return [sys.executable, '-B', '-c', "import sys; sys.stderr.buffer.write(b'x'*8388609)"]
    return []
observer.observe_process = measure
observer.performance_driver_command = command
observer.observe_owned('node', prefix, prefix.parent, prefix, 'policy', False, (prefix.parent, '5.0.0'), 'large-document')
"""
        with tempfile.TemporaryDirectory() as temporary:
            prefix = Path(temporary) / "validator"
            command = [sys.executable, "-B", "-c", script, qualifier.__file__, str(prefix)]
            with self.assertRaisesRegex(ValueError, "exceeded"):
                qualifier._fresh_observer(command, prefix, generated=True)
            self.assertEqual(prefix.with_suffix(".driver.stderr.txt").read_bytes(), b"x" * qualifier.OUTPUT_LIMIT)
            process = json.loads(prefix.with_suffix(".process.json").read_bytes())
            self.assertEqual(process["resultSha256"], qualifier.digest(prefix.with_suffix(".stdout.json").read_bytes()))
            self.assertEqual(qualifier._fresh_observer(command, prefix)["exitCode"], 0)
            self.assertEqual(prefix.with_suffix(".driver.stderr.txt").stat().st_size, qualifier.OUTPUT_LIMIT + 1)

    def test_rejects_deep_errors_before_formatting_resources(self):
        errors = [0] * 20000
        for _ in range(250):
            errors = [errors]
        result = dict(schemaVersion=7, package=dict(version="5.0.0"), engine={}, effectiveConfigurationSha256="",
                      operationStatus="failed", qualityStatus="unknown", selection=dict(files=[]),
                      diagnostics=[], errors=errors, exitCode=1)
        with tempfile.TemporaryDirectory() as temporary:
            prefix = Path(temporary) / "invalid"
            raw = workloads.canonical(result)
            prefix.with_suffix(".stdout.json").write_bytes(raw)
            prefix.with_suffix(".stderr.txt").write_bytes(b"")
            with (patch.object(qualifier, "observe_process", return_value=(1, None, dict(activeDescendants=0, timedOut=False))),
                  self.assertRaisesRegex(ValueError, "failed")):
                qualifier.observe_owned("node", prefix, prefix.parent, prefix, POLICY_PATH,
                                        False, (prefix.parent, "5.0.0"), "large-document")
            self.assertFalse(prefix.with_suffix(".resources.json").exists())
            process = json.loads(prefix.with_suffix(".process.json").read_bytes())
            self.assertEqual(process["resultSha256"], qualifier.digest(raw))

    def test_interrupted_driver_is_reaped_without_losing_partial_output(self):
        processes = []
        class ShortDeadline(subprocess.Popen):
            def communicate(self, *args, **kwargs):
                if not processes:
                    processes.append(self)
                    kwargs["timeout"] = 1
                return super().communicate(*args, **kwargs)

        with tempfile.TemporaryDirectory() as temporary, patch.object(subprocess, "Popen", ShortDeadline):
            prefix = Path(temporary) / "aborted"
            command = [sys.executable, "-B", "-c",
                       "import time; print('started', flush=True); time.sleep(60)"]
            with self.assertRaises(subprocess.TimeoutExpired):
                qualifier._fresh_observer(command, prefix)
            self.assertEqual(len(processes), 1)
            self.assertIsNotNone(processes[0].returncode)
            self.assertEqual(prefix.with_suffix(".driver.stdout.txt").read_bytes().strip(), b"started")
            self.assertEqual(prefix.with_suffix(".driver.stderr.txt").read_bytes(), b"")

    def test_generated_wait_interruption_reaps_the_started_driver(self):
        processes = []
        class InterruptWait(subprocess.Popen):
            def wait(self, timeout=None):
                if timeout == 150:
                    processes.append(self)
                    deadline = time.monotonic() + 5
                    while not marker.exists() and time.monotonic() < deadline:
                        time.sleep(0.01)
                    raise KeyboardInterrupt()
                return super().wait(timeout=timeout)

        with tempfile.TemporaryDirectory() as temporary, patch.object(subprocess, "Popen", InterruptWait):
            prefix = Path(temporary) / "aborted"
            marker = Path(temporary) / "ready"
            command = [sys.executable, "-B", "-c",
                       "import pathlib, sys, time; print('started', flush=True); pathlib.Path(sys.argv[1]).touch(); time.sleep(60)",
                       str(marker)]
            with self.assertRaises(KeyboardInterrupt):
                qualifier._fresh_observer(command, prefix, generated=True)
            self.assertTrue(marker.exists())
            self.assertIsNotNone(processes[0].returncode)
            self.assertEqual(prefix.with_suffix(".driver.stdout.txt").read_bytes().strip(), b"started")

    def test_generated_refusals(self):
        for change, reason in (("slow", "30000"), ("driver", "non-driver"),
                               ("memory", "536870912"), ("order", "diagnostics"),
                               ("engine", "engine"), ("live", "descendants"), ("staging", "extra"),
                               ("stderr", "stderr"), ("process", "process"), ("workers", "workers"),
                               ("missing", "resources"), ("repeat", "between observations")):
            with self.subTest(change=change):
                with self.assertRaisesRegex(ValueError, reason):
                    self.exercise(change=change)
                self.assertEqual(len(self.attempts), {"repeat": 2, "slow": 3}.get(change, 1))
        with self.assertRaises(subprocess.TimeoutExpired):
            self.exercise(change="killed", correctness=True)
        self.assertEqual(len(self.attempts), 1)


class QualificationTests(unittest.TestCase):
    def test_outer_observer_rejects_changed_or_incomplete_admission(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            admitted, selected = root / "admitted", root / "Kelvin"
            for package in (admitted, selected):
                package.mkdir()
                (package / "package.json").write_text(json.dumps({"name": PACKAGE_NAME, "version": "5.0.0"}))
                (package / "cli.js").write_text("throw new Error('unexpected CLI execution');\n")
            refused = [
                ((str(admitted), "5.0.0"), "differs from the admitted package"),
                ((str(selected), "5.0.1"), "differs from the admitted package"),
                ((str(selected),), "requires both package root and version"),
            ]
            if sys.platform == "win32":
                distinct = root / "\N{KELVIN SIGN}elvin"
                self.assertEqual(distinct, selected)
                self.assertFalse(distinct.exists())
                refused.append(((str(distinct), "5.0.0"), "differs from the admitted package"))
            for action in ("--observe", "--observe-correctness"):
                for index, (identity, message) in enumerate(refused):
                    output = root / f"output-{action[2:]}-{index}"
                    with self.subTest(action=action, identity=identity):
                        result = subprocess.run(
                            [sys.executable, "-B", qualifier.__file__, action, "unused-node", str(selected / "cli.js"),
                             str(root), str(output), "", *identity],
                            capture_output=True, text=True, timeout=10,
                        )
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn(message, result.stderr)
                        self.assertEqual(result.stdout, "")
            self.assertFalse(any(root.glob("output-*")))

    def test_retired_candidate_stops_before_reading_or_launching_comparison(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "package.json").write_text(json.dumps({"name": PACKAGE_NAME, "version": "4.0.1"}))
            cli = root / "src/cli.js"
            cli.parent.mkdir()
            cli.write_text("export {};\n")
            output = root / "observations"
            with (patch.object(qualifier.sys, "platform", "linux"),
                  patch.object(qualifier, "observe_in_owned_scope") as own,
                  patch.object(qualifier, "load_incumbent") as load,
                  patch.object(qualifier.subprocess, "Popen") as launch,
                  patch.object(qualifier, "observe_process") as observe):
                with self.assertRaisesRegex(ValueError, "4.0.1 corpus measurements are retired"):
                    qualifier.qualify("node", str(cli), root / "corpora", output)
                for measure in (True, False):
                    with self.subTest(measure=measure):
                        with self.assertRaisesRegex(ValueError, "4.0.1 corpus measurements are retired"):
                            qualifier.observe("node", str(cli), root / "corpora", output, measure=measure)
                load.assert_not_called()
                launch.assert_not_called()
                observe.assert_not_called()
                own.assert_not_called()
                self.assertFalse(output.exists())

            (root / "package.json").write_text(json.dumps({"name": PACKAGE_NAME, "version": "5.0.0"}))
            with patch.object(qualifier, "observe_in_owned_scope", return_value="owned") as own:
                self.assertEqual(qualifier.observe("node", str(cli), root, output), "owned")
                own.assert_called_once_with(qualifier.observe_owned, "node", str(cli), root, output, None, True,
                                            (root, "5.0.0"))
                own.reset_mock()
                self.assertEqual(qualifier.observe("node", str(cli), root, output, None, str(root), "5.0.0",
                                                   measure=False), "owned")
                own.assert_called_once_with(qualifier.observe_owned, "node", str(cli), root, output, None, False,
                                            (root, "5.0.0"))

    def test_validator_keeps_the_timed_corpus_package_admission(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory).resolve()
            cli = package / "cli.js"
            cli.write_text("export {};\n")
            (package / "package.json").write_text(json.dumps({"name": PACKAGE_NAME, "version": "5.0.0"}))
            entry, admitted = qualifier.measurement_cli(cli)
            measured = []
            def observe(command, _cwd, _environment, stdout, stderr, *, measure, generated):
                self.assertTrue(measure)
                self.assertFalse(generated)
                measured.append(command)
                stdout.write_text(json.dumps({
                    "schemaVersion": 7, "package": {"version": "5.0.0"}, "tools": {},
                    "configuration": None, "outcome": "clean", "exitCode": 0,
                    "selection": {"files": []}, "diagnostics": [], "errors": [],
                }))
                stderr.write_bytes(b"")
                Path(command[8]).write_text('{"workers":0}')
                return 0, 1, {"timedOut": False, "activeDescendants": 0}
            with (patch.object(qualifier, "trusted_host_git", return_value="host-git"),
                  patch.object(qualifier, "observe_process", side_effect=observe),
                  patch.object(qualifier.subprocess, "run") as validate):
                qualifier.observe_owned("node", entry, package, package / "output", None, True, admitted)
            self.assertEqual(len(measured), 1)
            self.assertEqual(validate.call_count, 1)
            validator = validate.call_args.args[0]
            self.assertEqual(validator[:3], measured[0][:3])
            self.assertEqual(validator[3:5], ["--validate-result", str(package / "output.stdout.json")])
            self.assertEqual(validator[9:11], measured[0][9:11])
            self.assertEqual(validator[9:11], [str(package), "5.0.0"])

    def test_complete_reports_match_preexisting_oracles(self):
        for name in qualifier.CORPORA:
            result = qualifier.load_incumbent(name)
            expected = qualifier.ORACLES["corpora"][name]
            self.assertEqual(len(result["diagnostics"]), expected["diagnosticCount"])
            self.assertEqual(len(result["selection"]["files"]), expected["selected"])
            self.assertEqual(result["errors"], [])

    def test_missing_corrupt_and_changed_reports_are_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            fixtures = Path(directory)
            with patch.object(qualifier, "INCUMBENTS", fixtures):
                with self.assertRaises(FileNotFoundError):
                    qualifier.load_incumbent("owlapi")
                fixture = fixtures / "owlapi.json.gz"
                fixture.write_bytes(b"invalid gzip")
                with self.assertRaises(gzip.BadGzipFile):
                    qualifier.load_incumbent("owlapi")
                original = json.loads(gzip.decompress((ROOT / "test/fixtures/performance-incumbents/owlapi.json.gz").read_bytes()))
                original["diagnostics"][0]["message"] += " changed"
                fixture.write_bytes(gzip.compress(json.dumps(original).encode()))
                with self.assertRaisesRegex(ValueError, "retained full oracle"):
                    qualifier.load_incumbent("owlapi")

    def exercise(self, *, elapsed=29999, peak=536870912, mutate=None, change_stage=None, correctness_only=False,
                 version="1.0.3"):
        with tempfile.TemporaryDirectory() as directory:
            # The qualifier resolves the package. A Windows runner can have a short temporary path.
            root = Path(directory).resolve()
            (root / "package.json").write_text(json.dumps({"name": PACKAGE_NAME, "version": version}))
            cli = root / "src/cli.js"
            cli.parent.mkdir()
            cli.write_text("export {};\n")
            corpora = root / "corpora"
            manifests, pins = {}, {}
            for name, revision in qualifier.CORPORA.items():
                corpus = corpora / name
                corpus.mkdir(parents=True)
                content = f"# {name}\n".encode("utf-8")
                (corpus / "README.md").write_bytes(content)
                records = [{"path": "README.md", "bytes": len(content), "sha256": qualifier.digest(content)}]
                inventory_hash = qualifier.digest(json.dumps(records, sort_keys=True).encode("utf-8"))
                pins[name] = {**qualifier.ORACLES["corpora"][name], "fileCount": len(records),
                              "manifestSha256": inventory_hash}
                manifests[name] = {"revision": revision, "tree": pins[name]["tree"], "objectFormat": "sha1",
                                   "storage": "verified-git-tree", "files": records, "sha256": inventory_hash}
            calls = []

            class Observation:
                returncode = 0
                pid = 99999999

                def __init__(self, command, **options):
                    calls.append(command)
                    name = Path(command[5]).name.removesuffix("-data")
                    result = json.loads(gzip.decompress((ROOT / f"test/fixtures/performance-incumbents/{name}.json.gz").read_bytes()))
                    result["package"]["version"] = version
                    if mutate:
                        mutate(result)
                    result_bytes = json.dumps(result).encode("utf-8")
                    Path(command[6] + ".stdout.json").write_bytes(result_bytes)
                    self.report = {"version": version, "selected": len(result["selection"]["files"]),
                                   "diagnostics": result["diagnostics"], "resultSha256": qualifier.digest(result_bytes),
                                   "activeDescendants": 0, "timedOut": False}
                    if command[2] == "--observe":
                        self.report.update(elapsedMs=elapsed, peakTreeBytes=peak)
                    if change_stage:
                        change_stage(Path(command[5]))

                def communicate(self, **options):
                    return json.dumps(self.report).encode(), b""

                def poll(self):
                    return 0

            # Replay the observed pre-candidate Windows baseline failure. The
            # historical producer must never be launched by the repaired path.
            historical_failure = subprocess.CompletedProcess([], 2, b"", b'ANALYSIS_FAILURE: Document analysis is unavailable.')
            with patch.object(qualifier, "manifest", side_effect=lambda corpus, *_: manifests[corpus.name]), \
                    patch.dict(qualifier.ORACLES["corpora"], pins), \
                    patch.object(qualifier.subprocess, "check_output", return_value=b"v24.21.0\n"), \
                    patch.object(qualifier.subprocess, "run", return_value=historical_failure) as historical, \
                    patch.object(qualifier.subprocess, "Popen", Observation), \
                    patch.object(qualifier.os, "killpg", create=True):
                arguments = ["node", str(cli), corpora, root / "observations"]
                # Also permits replay against the defective pre-repair signature.
                if "incumbent_cli" in inspect.signature(qualifier.qualify).parameters:
                    arguments.append(root / "historical/src/cli.js")
                options = {"correctness_only": True} if correctness_only else {}
                try:
                    qualifier.qualify(*arguments, **options)
                except ValueError:
                    self.assertFalse((root / "observations/qualification.json").exists())
                    raise
                historical.assert_not_called()
            count = 1 if correctness_only else 6
            self.assertEqual(len(calls), count * len(qualifier.CORPORA))
            for command in calls:
                self.assertEqual(command[2], "--observe-correctness" if correctness_only else "--observe")
                self.assertEqual(command[4], str(cli))
                self.assertEqual(command[7:], [POLICY_PATH, str(root.resolve()), version])
            report = json.loads((root / "observations/qualification.json").read_text())
            for corpus in report["corpora"].values():
                self.assertTrue(corpus["retainedIncumbentFullResultOracleVerified"])
                self.assertNotIn("incumbentFullResultOracleReproduced", corpus)
                self.assertEqual(len(corpus["observations"]), count)
                if correctness_only:
                    self.assertEqual(report["mode"], "correctness")
                    self.assertNotIn("observedP95Ms", corpus)
                    self.assertNotIn("peakTreeBytes", corpus)
                    self.assertNotIn("elapsedMs", corpus["observations"][0])
                    self.assertNotIn("peakTreeBytes", corpus["observations"][0])

    def test_frozen_oracle_survives_historical_worker_failure_and_measures_all_candidates(self):
        self.exercise()

    def test_correctness_checks_each_full_corpus_once_without_measurements(self):
        self.exercise(correctness_only=True)

    def test_first_party_review_requires_exact_rule_counts_even_with_a_matching_digest(self):
        def replay(owl_rules):
            additions = iter((("owlapi", owl_rules), ("webvowl", ["layout"] * 19)))
            pins = {}

            def observed(result):
                name, rules = next(additions)
                result.update(schemaVersion=7, engine={"backend": "first-party"})
                rows = result["diagnostics"]
                for row in rows:
                    row["source"] = {"snapper": "sentence", "eslint": "markdown"}.get(row["source"], row["source"])
                extra = []
                for rule in rules:
                    record = {"source": "formatter", "rule": rule, "line": len(rows) + 1}
                    extra.append([len(rows), record])
                    rows.append(record)
                pins[name] = qualifier.digest(json.dumps(extra, sort_keys=True, separators=(",", ":")).encode())

            with patch.dict(qualifier.ORACLES, firstPartyDiagnosticAdditions=pins):
                self.exercise(version="5.0.0", mutate=observed, correctness_only=True)

        approved = ["layout"] * 17
        replay(approved)
        with self.assertRaisesRegex(ValueError, "owlapi diagnostic counts by rule"):
            replay(approved[:-1] + ["fused"])
        with self.assertRaisesRegex(ValueError, "owlapi diagnostic count differs"):
            replay(approved[:-1])

    def test_candidate_time_and_memory_gates_still_reject(self):
        for options, reason in [({"elapsed": 30001}, "observed p95"), ({"peak": 536870913}, "peak memory")]:
            with self.subTest(options=options), self.assertRaisesRegex(ValueError, reason):
                self.exercise(**options)

    def test_same_counts_with_changed_finding_reject_and_identify_the_first_difference(self):
        def change_finding(result):
            result["diagnostics"][1]["message"] += "\n" + "changed " * 1000

        changed = qualifier.load_incumbent("owlapi")["diagnostics"][1]
        for correctness_only in (False, True):
            with self.subTest(correctness_only=correctness_only):
                with self.assertRaisesRegex(ValueError, "owlapi diagnostics differ at item 2") as failure:
                    self.exercise(mutate=change_finding, correctness_only=correctness_only)
                message = str(failure.exception)
                self.assertIn(changed["path"], message)
                self.assertIn(changed["rule"], message)
                self.assertIn("Expected", message)
                self.assertIn("Observed", message)
                self.assertNotIn("\n", message)
                self.assertLess(len(message), 600)

    def test_correctness_refuses_a_changed_selected_path_or_exit_outcome(self):
        def change_path(result):
            result["selection"]["files"][0] += ".different"

        def change_exit_code(result):
            result["exitCode"] = 0

        def change_outcome(result):
            result["outcome"] = "clean"

        for mutate, reason in [(change_path, "owlapi selected paths differ at item 1.*[.]different"),
                               (change_exit_code, "exit code or outcome differs"),
                               (change_outcome, "exit code or outcome differs")]:
            with self.subTest(mutate=mutate.__name__), self.assertRaisesRegex(ValueError, reason):
                self.exercise(mutate=mutate, correctness_only=True)

    def test_correctness_requires_diagnostic_and_selected_path_arrays(self):
        def object_diagnostics(result):
            result["diagnostics"] = {"message": "Expected an array"}

        def object_selection(result):
            result["selection"]["files"] = {"README.md": None}

        for mutate, label in [(object_diagnostics, "diagnostics"), (object_selection, "selected paths")]:
            with self.subTest(label=label), self.assertRaisesRegex(ValueError, f"owlapi {label} must be JSON arrays"):
                self.exercise(mutate=mutate, correctness_only=True)

    def test_bounded_preview_centers_on_the_first_change_after_a_long_prefix(self):
        prefix = "same context " * 100 + "\n"
        wanted = {"path": "docs/example.md", "line": 12, "rule": "layout", "message": prefix + "expected ending"}
        actual = {**wanted, "message": prefix + "observed ending"}
        with self.assertRaisesRegex(ValueError, r'Field "message"\.') as failure:
            qualifier.verify_corpus_sequence("owlapi", "diagnostics", [wanted], [actual])
        message = str(failure.exception)
        self.assertIn("docs/example.md", message)
        self.assertIn("expected ending", message)
        self.assertIn("observed ending", message)
        self.assertIn("\\n", message)
        self.assertNotIn("\n", message)
        self.assertLess(len(message), 600)

    def test_long_diagnostic_path_retains_the_filename_rule_and_line(self):
        filename = "CommonJS to ESM_ an implementation playbook grounded in WebVOWL.md"
        wanted = next(diagnostic for diagnostic in qualifier.load_incumbent("webvowl")["diagnostics"]
                      if diagnostic["path"].endswith("/" + filename))
        self.assertGreater(len(qualifier.mismatch_text(wanted["path"])), 96)
        actual = {**wanted, "message": "Changed report"}
        with self.assertRaisesRegex(ValueError, 'Field "message"') as failure:
            qualifier.verify_corpus_sequence("webvowl", "diagnostics", [wanted], [actual])
        message = str(failure.exception)
        self.assertIn(filename, message)
        self.assertIn(wanted["rule"], message)
        self.assertIn(f"line {wanted['line']}", message)
        self.assertLess(len(message), 600)

    def test_basename_fits_when_the_directory_marker_does_not(self):
        filename = "a" * 89 + ".md"
        wanted = {"path": "docs/subdir/" + filename, "line": 12, "rule": "layout", "message": "Expected report"}
        self.assertEqual(len(qualifier.mismatch_text(filename)), 94)
        actual = {**wanted, "message": "Observed report"}
        with self.assertRaisesRegex(ValueError, 'Field "message"') as failure:
            qualifier.verify_corpus_sequence("webvowl", "diagnostics", [wanted], [actual])
        message = str(failure.exception)
        self.assertIn(f'path "{filename}", rule "layout", line 12', message)
        self.assertLess(len(message), 600)

    def test_untimed_qualifier_rejects_changes_to_the_staged_inputs(self):
        def edit_document(staged):
            path = staged / "README.md"
            path.write_bytes(path.read_bytes().replace(b"#", b"!", 1))

        def edit_policy(staged):
            (staged / POLICY_PATH).write_bytes(b"{}\n")

        def add_document(staged):
            (staged / "added.md").write_bytes(b"# Added during the check\n")

        def remove_document(staged):
            (staged / "README.md").unlink()

        for change, reason in [(edit_document, "file differs.*README.md"),
                               (edit_policy, "policy differs"),
                               (add_document, "membership differs.*added.md"),
                               (remove_document, "membership differs.*README.md")]:
            with self.subTest(change=change.__name__), self.assertRaisesRegex(ValueError, reason):
                self.exercise(change_stage=change, correctness_only=True)

    def test_measured_qualifier_checks_staging_before_starting_the_next_observation(self):
        attempts = 0

        def change_then_restore(staged):
            nonlocal attempts
            if staged.name != "owlapi-data":
                return
            attempts += 1
            document = staged / "README.md"
            if attempts == 1:
                document.write_bytes(b"! owlapi\n")
            elif attempts == 2:
                document.write_bytes(b"# owlapi\n")

        with self.assertRaisesRegex(ValueError, "Staged corpus file differs.*README.md"):
            self.exercise(change_stage=change_then_restore)
        self.assertEqual(attempts, 1)


if __name__ == "__main__":
    unittest.main()
