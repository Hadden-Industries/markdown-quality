# SPDX-License-Identifier: AGPL-3.0-only
"""Frozen contracts shared by both historical paired evidence readers."""

import hashlib
from itertools import zip_longest
import json
from pathlib import Path

from performance_corpus import CORPUS_POLICY, verify_corpus_staging
from performance_host import pinned_bytes

ORACLES = json.loads(Path(__file__).with_name("performance-oracles.json").read_bytes())
INCUMBENT_BYTE_LIMIT = 32 * 1024 * 1024
# Archived receipts bind these literal labels even if the live sampler changes.
WINDOWS_MEMORY = "Windows Job Object peak committed bytes, including fresh Python driver and all descendants; not RSS"
LINUX_POLL_MS = 10
LINUX_MEMORY = ("Sum of Linux process-group and owned descendant VmRSS, including fresh Python driver, "
                f"sampled every {LINUX_POLL_MS} ms; brief peaks/children may be missed; shared pages may be counted more than once")
MEMORY_METRICS = {"win32": WINDOWS_MEMORY, "linux": LINUX_MEMORY}


def verify_staging(root, name, original):
    """Authenticate the archived policy independently of the reported workload."""
    pin = ORACLES["corpora"][name]
    policy = pinned_bytes(root / CORPUS_POLICY, pin["policySha256"], pin["policyBytes"])
    ensure(len(policy) == pin["policyBytes"], f"Wrong staged policy size for {name}.")
    verify_corpus_staging(root, original, policy)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


def verify_incumbent_result(name, original, pinned):
    """Check the complete historical result, normalizing only package.version."""
    normalized = json.loads(original)
    normalized["package"]["version"] = "<candidate>"
    canonical = json.dumps(normalized, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    ensure(digest(canonical) == pinned["resultSha256WithoutVersion"],
           f"{name} incumbent does not match the retained full oracle.")


def result_telemetry(result):
    return {"resultSchemaVersion": result["schemaVersion"], "version": result["package"]["version"],
            "tools": result["tools"], "engine": result.get("engine"),
            "analyzerLimits": (result["configuration"] or {}).get("analyzerLimits"),
            "resourcePolicy": result.get("resourcePolicy")}


def outcome(result):
    """Schema-3 incumbents state one overloaded outcome; schema 4 states it separately."""
    if "outcome" in result:
        return result["outcome"]
    if result["operationStatus"] == "failed":
        return "error"
    return "findings" if result["diagnostics"] else "clean"


MISSING = object()


def mismatch_text(value):
    return "<missing>" if value is MISSING else json.dumps(value, ensure_ascii=True, sort_keys=True)


def mismatch_excerpt(text, offset=0):
    start = max(0, offset - 40)
    end = offset + 96
    return ("..." if start else "") + text[start:end] + ("..." if end < len(text) else "")


def describe_mismatch(wanted, actual):
    detail = ""
    diagnostic = wanted if isinstance(wanted, dict) else actual
    if isinstance(diagnostic, dict):
        path = mismatch_text(diagnostic.get("path", MISSING))
        if len(path) > 96:
            _, separator, basename = path.rpartition("/")
            if separator and len(basename) <= 91:
                path = path[:92 - len(basename)] + ".../" + basename
            elif separator and len(basename) < 96:
                path = '"' + basename
            else:
                path = path[:40] + "..." + path[-53:]
        rule = mismatch_excerpt(mismatch_text(diagnostic.get("rule", MISSING)))
        line = mismatch_excerpt(mismatch_text(diagnostic.get("line", MISSING)))
        detail = f" Diagnostic path {path}, rule {rule}, line {line}."
    if isinstance(wanted, dict) and isinstance(actual, dict):
        field = next(key for key in sorted(wanted.keys() | actual.keys())
                     if wanted.get(key, MISSING) != actual.get(key, MISSING))
        detail += f" Field {mismatch_excerpt(mismatch_text(field))}."
        wanted, actual = wanted.get(field, MISSING), actual.get(field, MISSING)
    before, after = mismatch_text(wanted), mismatch_text(actual)
    # Find the offset in escaped text so even the displayed excerpts stay bounded.
    offset = next((index for index, (left, right) in enumerate(zip(before, after)) if left != right),
                  min(len(before), len(after)))
    return f"{detail} Expected {mismatch_excerpt(before, offset)}. Observed {mismatch_excerpt(after, offset)}."


def verify_corpus_diagnostics(name, incumbent, result):
    """Preserve the frozen sequence and the approved diagnostic additions."""
    version = result["package"]["version"]
    engine = result.get("engine") or {}
    current = version.startswith("5.")
    if current:
        ensure(result["schemaVersion"] == 7 and engine.get("backend") == "first-party",
               "V5 observations require a first-party schema-7 report.")
        expected_pin = ORACLES["firstPartyDiagnosticAdditions"][name]
    else:
        review = ORACLES["reviewedDiagnosticAdditions"]["4.0.1"]
        if version != "4.0.1" or engine.get("wasmSha256") != review["wasmSha256"]:
            verify_corpus_sequence(name, "diagnostics", incumbent["diagnostics"], result["diagnostics"])
            return None
        expected_pin = review["corpora"][name]

    # Compare in the original diagnostic vocabulary only for the digest.
    # The observed v5 report must carry the new labels and is never mutated.
    expected = incumbent["diagnostics"]
    actual = result["diagnostics"]
    ensure(isinstance(actual, list), f"{name} diagnostics must be an array.")
    cursor, extra = 0, []
    for index, observed in enumerate(actual):
        record = observed
        if current:
            source = observed["source"]
            ensure(source not in ("snapper", "eslint"), "Retired diagnostic source in v5 observation.")
            if source in ("sentence", "markdown"):
                record = {**observed, "source": "snapper" if source == "sentence" else "eslint"}
        if cursor < len(expected) and record == expected[cursor]:
            cursor += 1
        else:
            extra.append([index, record])
    ensure(cursor == len(expected), f"{name} lost or reordered a retained finding at item {cursor + 1}.")
    observed_pin = digest(json.dumps(extra, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode())
    ensure(observed_pin == expected_pin,
           f"{name} findings differ from the approved ordered diagnostic additions.")
    return observed_pin


def verify_corpus_sequence(name, label, expected, observed):
    ensure(isinstance(expected, list) and isinstance(observed, list),
           f"{name} {label} must be JSON arrays.")
    for index, (wanted, actual) in enumerate(zip_longest(expected, observed, fillvalue=MISSING), start=1):
        if wanted != actual:
            raise ValueError(f"{name} {label} differ at item {index}.{describe_mismatch(wanted, actual)}")
