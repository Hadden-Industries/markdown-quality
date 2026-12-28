# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the qualifier's oracle admission, correctness and measurement."""
import gzip
import importlib.util
import inspect
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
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
            config = dict(analyzerLimits={"maxDocumentDiagnostics": None})
            effective = qualifier.digest(b"markdown-quality:effective-configuration:3\n" + workloads.canonical(config))
            policy = b'{"preset":"authored-gfm@2"}\n'
            staged = {}
            self.attempts = []
            def prepare(name, directory, *, timings):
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
                case = workloads.Workload(name, directory, definition, manifest, policy, answer)
                case.verify_staging()
                staged[name] = case
                timings.update(constructionMs=1, verificationMs=[1])
                return case

            def launch(command, prefix):
                name = command[-1]
                case = staged[name]
                self.assertEqual(command[-4:], [POLICY_PATH, str(package), "5.0.0", name])
                self.assertEqual(command[5], str(case.root))
                self.assertEqual(command[2], "--observe-correctness" if correctness else "--observe")
                self.attempts.append(prefix)
                if change == "term":
                    handler = signal.getsignal(signal.SIGTERM)
                    self.assertTrue(callable(handler))
                    handler(signal.SIGTERM, None)
                result = dict(json.loads(json.dumps(case.expected)), package=identity, engine=dict(engine),
                              runtime=dict(node="26.15.0"), preset="authored-gfm@2", configuration=config,
                              configurationOrigin=dict(kind="file", path=POLICY_PATH, source=None),
                              configurationBytesSha256=qualifier.digest(policy),
                              effectiveConfigurationSha256=effective,
                              resourcePolicy=dict(resourceLimitMode="configured",
                                                  origins={"analyzerLimits.maxDocumentDiagnostics": "invocation"}))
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

            with (patch.object(workloads, "prepare_workload", side_effect=prepare),
                  patch.object(qualifier, "_fresh_observer", side_effect=launch, create=True),
                  patch.object(subprocess, "check_output", return_value=b"v26.15.0\n")):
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
                        self.assertEqual(failure["workload"], "large-document")
                        self.assertEqual(failure["definitionSha256"], staged["large-document"].manifest["definitionSha256"])
                        self.assertEqual(failure["observation"], len(self.attempts))
                        self.assertEqual(failure["lastCompleteObservation"], len(self.attempts) - 1)
                        phase = ("observer" if change in ("killed", "term") else
                                 "staging" if change == "staging" else "verification")
                        self.assertEqual(failure["phase"], phase)
                        self.assertTrue(failure["error"])
            self.assertFalse((root / "output/failure.json").exists())
            report = json.loads((root / "output/qualification.json").read_bytes())
            self.assertEqual(report["schemaVersion"], 2)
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

    def test_callable_owner_restores_handler(self):
        previous = signal.getsignal(signal.SIGTERM)
        linux = SimpleNamespace(platform="linux", version_info=sys.version_info, executable=sys.executable)
        with patch.object(qualifier, "sys", linux):
            self.exercise(correctness=True)
            self.assertEqual(signal.getsignal(signal.SIGTERM), previous)
            with self.assertRaises(InterruptedError):
                self.exercise(change="term")
            self.assertEqual(signal.getsignal(signal.SIGTERM), previous)

    def test_only_positive_rss_contributes_to_sample(self):
        members = {os.getpid(): 1, 21: 2, 22: 3, 23: 4}
        with (patch.object(qualifier, "linux_processes", return_value={}),
              patch.object(qualifier, "scope_members", return_value=members),
              patch.object(Path, "read_text", side_effect=["VmRSS: 4 kB", FileNotFoundError(),
                                                         "VmRSS: 0 kB", "VmRSS: 5 kB"])):
            self.assertEqual(qualifier.linux_tree(contributors_only=True), ({os.getpid(): 1, 23: 4}, 9216))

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
