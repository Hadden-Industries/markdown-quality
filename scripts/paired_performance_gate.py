# SPDX-License-Identifier: AGPL-3.0-only
"""Pure quality gates for the predeclared paired reference-platform timing series."""

import hashlib
import math
import random
from statistics import median


FIRST_PAIRS = 15
EXTENDED_PAIRS = 30
MAX_PUBLIC_MS = 30_000
MAX_PUBLIC_BYTES = 512 * 1024 * 1024
BOOTSTRAP_RESAMPLES = 20_000
WORKLOAD_LIMITS = {
    "sdk-clean-32": 1.10,
    "sdk-dirty-check-32": 0.95,
    "sdk-dirty-preview-32": 0.95,
    "cold-cli-check-one": 1.10,
    "cold-sdk-check-one": 1.10,
    "large-cli-check": 1.10,
    "large-sdk-check": 1.10,
    "sdk-idempotent-format": 1.10,
    "owlapi": 1.10,
    "webvowl": 1.10,
    "direct-format": None,
    "direct-check": None,
}


def pair_order(number):
    return ["native", "wasm"] if number % 2 else ["wasm", "native"]


def _quantile(sorted_values, quantile):
    offset = (len(sorted_values) - 1) * quantile
    lower = math.floor(offset)
    upper = math.ceil(offset)
    return sorted_values[lower] + (sorted_values[upper] - sorted_values[lower]) * (offset - lower)


def paired_interval(workload, pairs):
    """Use a fixed-seed percentile bootstrap on the median paired log ratio."""
    logs = []
    for index, pair in enumerate(pairs, 1):
        order = pair_order(index)
        if pair["index"] != index or [arm["backend"] for arm in pair["arms"]] != order:
            raise ValueError(f"{workload}: invalid or incomplete AB/BA pair {index}")
        by_arm = {arm["backend"]: arm for arm in pair["arms"]}
        if by_arm["native"]["outcomeSha256"] != by_arm["wasm"]["outcomeSha256"]:
            raise ValueError(f"{workload}: paired product outcomes differ at pair {index}")
        for row in by_arm.values():
            wall = row["wallMs"]
            peak = row["peakTreeBytes"]
            if (type(wall) not in (int, float) or not math.isfinite(wall) or wall <= 0
                    or type(peak) is not int or peak <= 0 or row["activeDescendants"] != 0):
                raise ValueError(f"{workload}: invalid or incomplete observation at pair {index}")
        logs.append(math.log(by_arm["wasm"]["wallMs"]) - math.log(by_arm["native"]["wallMs"]))
    seed = int.from_bytes(hashlib.sha256(workload.encode("utf-8")).digest()[:8], "big")
    rng = random.Random(seed)
    estimates = sorted(median(rng.choices(logs, k=len(logs))) for _ in range(BOOTSTRAP_RESAMPLES))
    return {"median": math.exp(median(logs)),
            "lower95": math.exp(_quantile(estimates, 0.025)),
            "upper95": math.exp(_quantile(estimates, 0.975)),
            "bootstrapSeed": seed, "bootstrapResamples": BOOTSTRAP_RESAMPLES}


def evaluate(workload, pairs):
    """Allow an extension once, and only for a confidence interval crossing the gate."""
    limit = WORKLOAD_LIMITS[workload]
    if len(pairs) not in (FIRST_PAIRS, EXTENDED_PAIRS):
        raise ValueError(f"{workload}: expected {FIRST_PAIRS} or {EXTENDED_PAIRS} complete pairs")
    interval = paired_interval(workload, pairs)
    candidate = [arm for pair in pairs for arm in pair["arms"] if arm["backend"] == "wasm"]
    slowest = max(arm["wallMs"] for arm in candidate)
    largest = max(arm["peakTreeBytes"] for arm in candidate)

    if limit is None:
        if len(pairs) != FIRST_PAIRS:
            raise ValueError(f"{workload}: informational series has no extension")
        status = "recorded"
    elif slowest > MAX_PUBLIC_MS or largest > MAX_PUBLIC_BYTES:
        status = "failed-envelope"
    elif interval["upper95"] <= limit:
        status = "passed"
    elif interval["lower95"] <= limit and len(pairs) == FIRST_PAIRS:
        status = "extend"
    else:
        status = "failed-ratio"

    return {"workload": workload, "pairs": len(pairs), "limit": limit,
            "status": status, "wasmMaxMs": slowest, "wasmMaxTreeBytes": largest, **interval}


def evaluate_completed(workload, pairs):
    """A 30-pair series must have been eligible for extension at pair 15."""
    if len(pairs) == EXTENDED_PAIRS and evaluate(workload, pairs[:FIRST_PAIRS])["status"] != "extend":
        raise ValueError(f"{workload}: the planned extension was not eligible")
    return evaluate(workload, pairs)