# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the qualifier's oracle admission, correctness and measurement."""
import gzip
import importlib.util
import inspect
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("qualifier", ROOT / "scripts/qualify-performance.py")
qualifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qualifier)


class QualificationTests(unittest.TestCase):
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
                with self.assertRaisesRegex(AssertionError, "retained full oracle"):
                    qualifier.load_incumbent("owlapi")

    def exercise(self, *, elapsed=29999, peak=536870912, mutate=None, correctness_only=False):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "package.json").write_text('{"version":"1.0.3"}')
            cli = root / "src/cli.js"
            cli.parent.mkdir()
            corpora = root / "corpora"
            for name in qualifier.CORPORA:
                (corpora / name).mkdir(parents=True)
            calls = []

            class Observation:
                returncode = 0
                pid = 99999999

                def __init__(self, command, **options):
                    calls.append(command)
                    name = Path(command[5]).name.removesuffix("-data")
                    result = json.loads(gzip.decompress((ROOT / f"test/fixtures/performance-incumbents/{name}.json.gz").read_bytes()))
                    result["package"]["version"] = "1.0.3"
                    if mutate:
                        mutate(result)
                    result_bytes = json.dumps(result).encode("utf-8")
                    Path(command[6] + ".stdout.json").write_bytes(result_bytes)
                    self.report = {"version": "1.0.3", "selected": len(result["selection"]["files"]),
                                   "diagnostics": result["diagnostics"], "resultSha256": qualifier.digest(result_bytes),
                                   "activeDescendants": 0, "timedOut": False}
                    if command[2] == "--observe":
                        self.report.update(elapsedMs=elapsed, peakTreeBytes=peak)

                def communicate(self, **options):
                    return json.dumps(self.report).encode(), b""

                def poll(self):
                    return 0

            # Replay the observed pre-candidate Windows baseline failure. The
            # historical producer must never be launched by the repaired path.
            historical_failure = subprocess.CompletedProcess([], 2, b"", b'ANALYSIS_FAILURE: Document analysis is unavailable.')
            with patch.object(qualifier, "manifest", return_value={"frozen": True, "files": []}), \
                    patch.object(qualifier.subprocess, "check_output", return_value=b"v24.21.0\n"), \
                    patch.object(qualifier.subprocess, "run", return_value=historical_failure) as historical, \
                    patch.object(qualifier.subprocess, "Popen", Observation), \
                    patch.object(qualifier.os, "killpg", create=True):
                arguments = ["node", str(cli), corpora, root / "observations"]
                # Also permits replay against the defective pre-repair signature.
                if "incumbent_cli" in inspect.signature(qualifier.qualify).parameters:
                    arguments.append(root / "historical/src/cli.js")
                options = {"correctness_only": True} if correctness_only else {}
                qualifier.qualify(*arguments, **options)
                historical.assert_not_called()
            count = 1 if correctness_only else 6
            self.assertEqual(len(calls), count * len(qualifier.CORPORA))
            for command in calls:
                self.assertEqual(command[2], "--observe-correctness" if correctness_only else "--observe")
                self.assertEqual(command[4], str(cli))
                self.assertEqual(command[-1], ".markdown-quality-trusted-inputs/policy.json")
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

    def test_candidate_time_and_memory_gates_still_reject(self):
        for options, reason in [({"elapsed": 30001}, "Candidate observed p95"), ({"peak": 536870913}, "Candidate peak memory")]:
            with self.subTest(options=options), self.assertRaisesRegex(AssertionError, reason):
                self.exercise(**options)

    def test_same_counts_with_changed_finding_still_reject(self):
        def change_finding(result):
            result["diagnostics"][0]["message"] += " changed"
        for correctness_only in (False, True):
            with self.subTest(correctness_only=correctness_only), self.assertRaisesRegex(AssertionError, "Candidate findings differ"):
                self.exercise(mutate=change_finding, correctness_only=correctness_only)

    def test_correctness_refuses_a_changed_selected_path_or_exit_outcome(self):
        def change_path(result):
            result["selection"]["files"][0] += ".different"

        def change_exit_code(result):
            result["exitCode"] = 0

        def change_outcome(result):
            result["outcome"] = "clean"

        for mutate, reason in [(change_path, "frozen corpus scope"),
                               (change_exit_code, "exit code or outcome differs"),
                               (change_outcome, "exit code or outcome differs")]:
            with self.subTest(mutate=mutate.__name__), self.assertRaisesRegex(AssertionError, reason):
                self.exercise(mutate=mutate, correctness_only=True)


if __name__ == "__main__":
    unittest.main()
