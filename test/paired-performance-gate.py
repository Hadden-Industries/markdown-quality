# SPDX-License-Identifier: AGPL-3.0-only
"""Synthetic numeric cases for the fixed paired decision rule."""

from pathlib import Path
import math
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from paired_performance_gate import evaluate_completed, pair_order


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


if __name__ == "__main__":
    unittest.main()
