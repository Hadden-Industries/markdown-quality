# SPDX-License-Identifier: AGPL-3.0-only
"""Synthetic numeric cases for the fixed paired decision rule."""

from pathlib import Path
import hashlib
import json
import math
import runpy
import sys
import unittest
from unittest.mock import Mock, patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
from paired_performance_gate import evaluate_completed, pair_order

FIRST_PARTY = runpy.run_path(str(SCRIPTS / "qualify-first-party-pairs.py"))

def synthetic(ratios, *, milliseconds=100, memory=10_000_000):
    pairs = []
    for number, ratio in enumerate(ratios, 1):
        arms = [{"backend": backend,
                 "wallMs": milliseconds * ratio if backend == "wasm" else milliseconds,
                 "processWallMs": milliseconds * ratio if backend == "wasm" else milliseconds,
                 "peakTreeBytes": memory, "activeDescendants": 0, "outcomeSha256": "a" * 64}
                for backend in pair_order(number)]
        pairs.append({"index": number, "arms": arms})
    return pairs


class PairedGateTests(unittest.TestCase):
    def test_decisive_speedup_and_slowdown(self):
        self.assertEqual(evaluate_completed("sdk-dirty-check-32", synthetic([0.89] * 15))["status"], "passed")
        self.assertEqual(evaluate_completed("sdk-dirty-check-32", synthetic([1.04] * 15))["status"], "failed-ratio")

    def test_exact_ratio_meets_the_gate_without_relaxing_the_threshold(self):
        boundary = synthetic([0.95] * 15, milliseconds=200)
        result = evaluate_completed("sdk-dirty-check-32", boundary)
        self.assertEqual(result["status"], "passed")
        self.assertEqual(result["upper95"], 0.95)
        worse = synthetic([math.nextafter(0.95, math.inf)] * 15, milliseconds=1)
        self.assertEqual(evaluate_completed("sdk-dirty-check-32", worse)["status"], "failed-ratio")

    def test_initialized_dirty_metric_keeps_the_public_process_envelope(self):
        pairs = synthetic([0.9] * 15)
        for pair in pairs:
            for arm in pair["arms"]:
                if arm["backend"] == "wasm":
                    arm["processWallMs"] = 30_001
        self.assertEqual(evaluate_completed("sdk-dirty-check-32", pairs)["status"], "failed-envelope")

    def test_only_a_crossing_interval_can_extend_and_there_is_one_extension(self):
        uncertain = [0.91] * 8 + [1.01] * 7
        self.assertEqual(evaluate_completed("sdk-dirty-preview-32", synthetic(uncertain))["status"], "extend")
        self.assertEqual(evaluate_completed("sdk-dirty-preview-32", synthetic(uncertain + [0.9] * 15))["status"], "passed")
        self.assertEqual(evaluate_completed("sdk-dirty-preview-32", synthetic(uncertain * 2))["status"], "failed-ratio")
        with self.assertRaisesRegex(ValueError, "not eligible"):
            evaluate_completed("sdk-dirty-preview-32", synthetic([0.9] * 30))

    def test_public_envelope_and_private_diagnostic_are_distinct(self):
        self.assertEqual(evaluate_completed("large-sdk-check", synthetic([1.0] * 15, memory=536_870_913))["status"],
                         "failed-envelope")
        self.assertEqual(evaluate_completed("cold-cli-check-one", synthetic([1.0] * 15, milliseconds=30_001))["status"],
                         "failed-envelope")
        self.assertEqual(evaluate_completed("direct-format", synthetic([1.17] * 15))["status"], "recorded")

    def test_incomplete_pairs_order_and_wrong_outcomes_fail(self):
        with self.assertRaisesRegex(ValueError, "complete pairs"):
            evaluate_completed("sdk-clean-32", synthetic([1.0] * 14))
        swapped = synthetic([1.0] * 15)
        swapped[1]["arms"].reverse()
        with self.assertRaisesRegex(ValueError, "AB/BA"):
            evaluate_completed("sdk-clean-32", swapped)
        different = synthetic([1.0] * 15)
        different[1]["arms"][0]["outcomeSha256"] = "b" * 64
        with self.assertRaisesRegex(ValueError, "outcomes differ"):
            evaluate_completed("sdk-clean-32", different)


class FirstPartyPairedGateTests(unittest.TestCase):
    def test_paired_corpus_uses_sdk_validation_after_the_versioned_oracle(self):
        observe = FIRST_PARTY["observe"]
        state = observe.__globals__
        observer = state["observer"]
        spec_path = Path("owlapi/spec.json")
        output = Path("arm")
        identity = {"version": "4.0.1"}
        result = {"package": {"version": "4.0.1"}, "engine": {"backend": "wasm"}}
        spec = {"method": "corpus", "root": "corpus", "oracle": "incumbent.json", "config": "config.json", "exitCode": 1}
        originals = {spec_path: spec, output / "worker-count.json": {"workers": 1}}
        verify_identity = Mock()
        verify_corpus = Mock(return_value="c" * 64)
        validator = Mock()
        stdout_sha256 = "a" * 64
        with patch.dict(state, read=originals.__getitem__, write=Mock(), verify_inputs=Mock(),
                        file_digest=Mock(return_value=Mock(hexdigest=Mock(return_value=stdout_sha256))),
                        pinned_bytes=Mock(return_value=json.dumps(result).encode()), verify_report_identity=verify_identity,
                        corpus_additions=verify_corpus, outcome_digest=Mock()), \
             patch.dict(observer, isolated_environment=Mock(return_value={}), performance_command=Mock(),
                        observe_process=Mock(return_value=(1, 1, {"timedOut": False, "activeDescendants": 0})),
                        result_telemetry=Mock(return_value={})), \
             patch.dict(state["legacy"], cli_path=Mock(), verify_public_workload=Mock()), \
             patch.object(state["subprocess"], "run", validator):
            observe("node", Path("package"), "wasm", identity, spec_path, output)
        verify_identity.assert_called_once_with(result, "wasm", identity)
        verify_corpus.assert_called_once_with("owlapi", Path("incumbent.json"), spec, result)
        self.assertEqual(validator.call_args.args[0][2], "validate-reviewed-corpus-result")
        self.assertEqual(validator.call_args.args[0][-2:], [str(output / "stdout.json"), stdout_sha256])

    def test_both_paired_observer_entries_delegate_to_the_owned_scope(self):
        main = FIRST_PARTY["main"]
        state = main.__globals__
        operation = Mock()
        owned = Mock()
        identity = {"version": "4.0.1"}
        for action, probes in (("--observe", False), ("--observe-workers", True)):
            with self.subTest(action=action), \
                 patch.object(sys, "argv", ["pairs", action, "node", "package", "wasm", "run", "spec", "output"]), \
                 patch.dict(state, observe=operation, read=Mock(return_value={"wasm": identity})), \
                 patch.dict(state["observer"], observe_in_owned_scope=owned):
                self.assertEqual(main(), 0)
                owned.assert_called_once_with(operation, "node", Path("package"), "wasm", identity,
                                              Path("spec"), Path("output"), probes)
                operation.assert_not_called()
                owned.reset_mock()

    def test_corpus_review_preserves_order_and_raw_source_names(self):
        verify = FIRST_PARTY["observer"]["verify_corpus_diagnostics"]
        kept = {"source": "quality", "rule": "one", "line": 2}
        added = {"source": "snapper", "rule": "fused", "line": 7}
        current = {**added, "source": "sentence"}
        expected = {"diagnostics": [kept]}
        digest = hashlib.sha256(json.dumps([[1, added]], separators=(",", ":"), sort_keys=True).encode()).hexdigest()
        pins = {"4.0.1": {"wasmSha256": "a" * 64, "corpora": {"owlapi": digest}}}
        previous = {"package": {"version": "4.0.1"}, "engine": {"wasmSha256": "a" * 64},
                    "diagnostics": [kept, added]}
        result = {"package": {"version": "5.0.0"}, "engine": {"backend": "first-party"},
                  "schemaVersion": 7, "diagnostics": [kept, current]}
        with patch.dict(verify.__globals__["ORACLES"], reviewedDiagnosticAdditions=pins):
            for report in (previous, result):
                self.assertEqual(verify("owlapi", expected, report), digest)
            self.assertEqual(result["diagnostics"][1]["source"], "sentence")
            for changed in ([current, kept], [kept, added], [kept], [current], [kept, {**current, "line": 8}]):
                with self.assertRaises(ValueError):
                    verify("owlapi", expected, {**result, "diagnostics": changed})

    def test_candidate_orientation_and_existing_absolute_envelope(self):
        series = synthetic([0.9] * 15)
        for pair in series:
            for arm in pair["arms"]:
                arm["backend"] = {"native": "wasm", "wasm": "first-party"}[arm["backend"]]
        decision = FIRST_PARTY["first_party_gate"]("sdk-dirty-check-32", series)
        self.assertEqual(decision["status"], "passed")
        self.assertEqual(decision["candidateMaxMs"], 90)
        self.assertEqual(decision["candidateMaxProcessMs"], 90)
        self.assertEqual(decision["candidateMaxTreeBytes"], 10_000_000)
        self.assertNotIn("wasmMaxMs", decision)
        series[0]["arms"][1]["processWallMs"] = 30_001
        self.assertEqual(FIRST_PARTY["first_party_gate"]("sdk-dirty-check-32", series)["status"], "failed-envelope")
        series[0]["arms"].reverse()
        with self.assertRaisesRegex(ValueError, "AB/BA"):
            FIRST_PARTY["first_party_gate"]("sdk-dirty-check-32", series)

    def test_outcome_projection_preserves_authored_diagnostic_severity_and_columns(self):
        baseline = {
            "schemaVersion": 6,
            "package": {"name": "@hadden-industries/markdown-quality", "version": "4.0.1"},
            "tools": {"snapper": "0.11.9"},
            "engine": {"backend": "wasm"},
            "configuration": {"lint": {"markdown/example": "info"}},
            "policy": {"eslintRules": {"markdown/example": ["warn", {"option": True}]}},
            "resourcePolicy": {"externalConstraints": "Node defaults, the Snapper WebAssembly memory maximum, and OS limits."},
            "diagnostics": [{"source": "eslint", "severity": "info", "rule": "markdown/example", "line": 1, "column": 2}],
            "documentResults": [{"path": "guide.md", "candidate": None}],
        }
        candidate = {
            **baseline,
            "schemaVersion": 7,
            "package": {**baseline["package"], "version": "5.0.0"},
            "tools": {"markdownLint": "5.0.0"},
            "engine": {"backend": "first-party"},
            "policy": {"markdownRules": {"markdown/example": ["info", {"option": True}]}},
            "resourcePolicy": {"externalConstraints": "Node defaults, and OS limits."},
            "diagnostics": [{**baseline["diagnostics"][0], "source": "markdown"}],
        }
        project = FIRST_PARTY["outcome_projection"]
        self.assertEqual(project(baseline, "wasm"), project(candidate, "first-party"))
        candidate["diagnostics"][0]["column"] += 1
        self.assertNotEqual(project(baseline, "wasm"), project(candidate, "first-party"))

    def test_lane_graph_binds_core_edges_and_omits_only_the_consumer_root(self):
        approve = FIRST_PARTY["approved_lock"]
        name, path = FIRST_PARTY["CORE_NAME"], FIRST_PARTY["CORE_LOCATION"]
        core = {"version": "4.0.1", "integrity": "sha512-test", "filename": "core.tgz"}
        libraries = {"node_modules/plain": {"version": "1.0.0", "integrity": "sha512-library"}}
        spec = "file:archives/core.tgz"
        installed = {"version": core["version"], "integrity": core["integrity"], "resolved": spec,
                     "dependencies": {"plain": "^1.0.0"}}

        def capture(record, consumer):
            root = {"name": consumer, "dependencies": {name: spec}}
            lock = {"lockfileVersion": 3, "packages": {"": root, path: record, **libraries}}
            raw = json.dumps(lock).encode()
            with patch.dict(approve.__globals__, pinned_bytes=Mock(return_value=raw)):
                digest, records = approve(Path("package-lock.json"), hashlib.sha256(raw).hexdigest(),
                                          core, "wasm")
            self.assertEqual(records, libraries)
            return digest

        original = capture(installed, "windows")
        self.assertEqual(original, capture(dict(reversed(installed.items())), "ubuntu"))
        for replacement in ({}, {"plain": "~1.0.0"}, {"different": "^1.0.0"}):
            self.assertNotEqual(original, capture({**installed, "dependencies": replacement}, "windows"))

    def test_owner_admission_requires_both_lanes_to_replay_the_same_release_tuple(self):
        windows, ubuntu = "windows-x64", "ubuntu-26.04-x64"
        pins = {windows: "1" * 64, ubuntu: "2" * 64}
        receipts = {windows: windows, ubuntu: ubuntu}
        common = {"baseline": {"version": "4.0.1"}, "candidate": {"version": "5.0.0"},
                  "workloadPreimageSha256": "3" * 64, "dependencyGraphSha256": "4" * 64,
                  "outcomes": {"owlapi": "5" * 64}, "targetedOutcomes": {"clean-check.json": "6" * 64},
                  "cliWorkerOutcomes": {"cold-cli-check-one": "7" * 64}, "passed": True, "workloads": {}}

        def replay(root, _pin, *_approved):
            return {"lane": root, **common}

        admit = FIRST_PARTY["admit_release"]
        with patch.dict(admit.__globals__, replay_lane=replay):
            result = admit(receipts, pins, "b" * 40, "b" * 64, "c" * 40, "c" * 64)
            self.assertEqual(result["schemaVersion"], 2)
            self.assertEqual(result["kind"], "paired-first-party-comparison")
            self.assertEqual(result["laneEvidenceSha256"], pins)
            self.assertEqual(result["baseline"], common["baseline"])
            with self.assertRaisesRegex(ValueError, "independent reference lane"):
                admit(receipts, {windows: pins[windows], ubuntu: pins[windows]}, "", "", "", "")

        for field in ("candidate", "dependencyGraphSha256", "outcomes", "targetedOutcomes", "cliWorkerOutcomes"):
            def swapped(root, _pin, *_approved):
                result = replay(root, _pin)
                if root == ubuntu:
                    result[field] = {"different": "8" * 64}
                return result

            with self.subTest(field=field), patch.dict(admit.__globals__, replay_lane=swapped):
                with self.assertRaisesRegex(ValueError, f"disagree on {field}"):
                    admit(receipts, pins, "", "", "", "")


if __name__ == "__main__":
    unittest.main()
