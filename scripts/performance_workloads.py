# SPDX-License-Identifier: AGPL-3.0-only
"""Reproduce the two repository-owned check workloads without an SDK or checkout."""

from collections import Counter
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import time

from performance_corpus import CORPUS_POLICY, generated_manifest, verify_corpus_staging

DEFINITIONS = Path(__file__).resolve().parents[1] / "test/fixtures/performance-workloads.json"


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def page(index):
    return f"docs/zone-{index % 8:02}/survey {index:03}.md"


def chart(index):
    return f"docs/drafts/chart {index:03}.md"


def _paragraph(index, number, literal_stride):
    # Distinct readings, names and prose. HTML exercises masking and restoration,
    # ordinary code alone would miss that operation. Keep the low-density control
    # byte-matched by substituting plain text of the same length.
    station = ("northern", "southern", "eastern", "western")[(number + index) % 4]
    reading = (index * 7919 + number * 137) % 10000
    name = f"gauge-{index:03}-{number:04}"
    labels = f"<span>tidal datum</span> and `{name}`"
    if number % literal_stride:
        labels = f"fixed tidal datum marker and ({name})"
    return (
        f"During survey {index:03} the {station} harbour crew compared observation {number:04} "
        f"against a reference level of {reading:04} millimetres above the old quay, "
        f"recording {labels} in the field register so the next watch could distinguish "
        f"a temporary rise near channel {reading % 29:02} from a change in the calibration "
        f"of the instrument mounted beside landing {number % 53:02} before forwarding "
        f"the signed record to station {(reading + index) % 71:02} for review."
    )


def _table(index, params):
    entries = []
    for row in range(params["rows"]):
        if row % 2:
            target = (index + (row // 2) * (params["pages"] - 1)) % params["charts"]
            link = f"[Chart {target:03}](../drafts/chart%20{target:03}.md#chart-{target:03})"
        else:
            target = (index + row + 1) % params["pages"]
            link = f"[Survey {target:03}](../zone-{target % 8:02}/survey%20{target:03}.md#survey-{target:03})"
        entries.append((f"{row:03}", link))
    # Alternate already aligned tables with deliberately compact tables.
    width = max(len(link) for _, link in entries) if index % 2 == 0 else 6
    for key, link in [("Row", "Record"), ("---", "-" * width), *entries]:
        yield f"| {key} | {link:<{width}} |"


def _document(index, params):
    heading = f"# Survey {index:03}"
    if index == params["pages"] - 1:
        return heading + "\n\nArchive complete for `tidal datum`.\n"
    lines = [
        heading, "",
        f"[Lost marker](../drafts/chart%20{index:03}.md#absent)", "",
        f"[Lost map](missing-{index:03}.md)", "",
        f"- Record the tide for survey {index:03}.",
        "- Check the quay reference.", "",
        *_table(index, params),
    ]
    count = params["firstParagraphs"] if index == 0 else params["paragraphs"]
    for number in range(count):
        lines.extend(("", _paragraph(index, number, params["literalStride"])))
    return "\n".join(lines) + "\n"


def _inputs(params):
    for index in range(params["pages"]):
        yield page(index), _document(index, params)
    for index in range(params["charts"]):
        # Valid dependency anchor and unmistakable errors if accidentally selected.
        yield chart(index), f"# Chart {index:03}\n\n[Discarded note](missing-note.md)\n\n"
    for index in range(params["siblings"]):
        zone = index % 8
        shelf = (index // 8) % params["shelves"]
        yield f"docs/zone-{zone:02}/shelf-{shelf:03}/log {index:04}.txt", f"Reading {index:04}\n"


def _findings(index, params):
    path = page(index)
    if index % 2:
        yield dict(path=path, source="formatter", rule="layout", line=1, column=1,
                   severity="error", message="Document requires formatting.")
    yield dict(path=path, source="quality", rule="quality/unresolved-local-fragment",
               line=3, column=1, severity="error",
               message=f"Local fragment #absent does not match a heading or supported anchor in {chart(index)}.")
    yield dict(path=path, source="links", rule="local-target", line=5, column=1,
               severity="error", message="Local target is missing, invalid, linked, or outside the root.")
    count = params["paragraphs"] if index else params["firstParagraphs"]
    for offset in range(count):
        yield dict(path=path, source="quality", rule="quality/long-prose-line",
                   line=13 + params["rows"] + 2 * offset, column=121, severity="info",
                   message="Prose line exceeds the informational 120-character threshold.")


def _expected(params):
    # Authored categories, independent of file enumeration and glob matching.
    indexes = sorted(range(params["pages"]), key=page)
    files = [page(index) for index in indexes]
    charts = [chart(index) for index in range(params["charts"])]
    omissions = [dict(path=path, matchedPath=path, reason="excluded", pattern="docs/**/chart *.md")
                 for path in charts]
    diagnostics = [finding for index in indexes if index != params["pages"] - 1
                   for finding in _findings(index, params)]
    return {
        "schemaVersion": 7, "operation": "check", "strict": False, "dryRun": False,
        "updateLinks": False, "document": None, "root": None,
        "selection": dict(mode="full", files=files, omissions=omissions,
                          reconciliationDecisions=[], readDependencies=charts),
        "documentResults": [dict(path=path, analysisStatus="completed",
                                 writeStatus="not-requested", candidate=None) for path in files],
        "diagnostics": diagnostics, "errors": [], "writtenPaths": [], "refusals": [],
        "proposedChanges": [], "anchorChanges": [], "backlinkCoverage": None,
        "operationStatus": "completed", "qualityStatus": "findings", "qualityBasis": "input",
        "exitCode": 1,
    }


def _pins(manifest, policy_bytes, invocation, expected):
    selected = set(expected["selection"]["files"])
    sizes = [item["bytes"] for item in manifest["files"] if item["path"] in selected]
    return {
        "manifestSha256": manifest["sha256"],
        "policySha256": sha256(policy_bytes),
        "invocationSha256": sha256(canonical(invocation)),
        "expectedResultSha256": sha256(canonical(expected)),
        "fileCount": len(manifest["files"]),
        "selected": len(sizes),
        "selectedBytes": sum(sizes),
        "largestBytes": max(sizes),
        "diagnosticCount": len(expected["diagnostics"]),
        "diagnosticsByRule": dict(Counter(record["rule"] for record in expected["diagnostics"])),
        "exitCode": expected["exitCode"],
        "operationStatus": expected["operationStatus"],
        "qualityStatus": expected["qualityStatus"],
    }


def _compare(field, expected, actual):
    if type(expected) is not type(actual):
        raise ValueError(f"{field} has a different type.")
    if isinstance(expected, dict):
        if expected.keys() != actual.keys():
            raise ValueError(f"{field} fields differ.")
        for key, value in expected.items():
            _compare(f"{field}.{key}", value, actual[key])
    elif isinstance(expected, list):
        for index, (left, right) in enumerate(zip(expected, actual)):
            _compare(f"{field}[{index}]", left, right)
        if len(expected) != len(actual):
            raise ValueError(f"{field}[{min(len(expected), len(actual))}] missing or extra.")
    elif expected != actual:
        raise ValueError(f"{field} differs. Expected {ascii(expected)[:180]}. Observed {ascii(actual)[:180]}.")


@dataclass(frozen=True)
class Workload:
    name: str
    root: Path
    definition: dict
    manifest: dict
    policy_bytes: bytes
    expected: dict

    def verify_staging(self):
        if (self.manifest["storage"] != "generated" or self.manifest["workload"] != self.name
                or self.manifest["definitionVersion"] != self.definition["revision"]
                or sha256(canonical(self.definition)) != self.manifest["definitionSha256"]
                or self.definition["manifestSha256"] != self.manifest["sha256"]
                or self.definition["policySha256"] != sha256(self.policy_bytes)):
            raise ValueError("Workload identity changed.")
        verify_corpus_staging(self.root, self.manifest, self.policy_bytes)

    def verify_answer(self, result):
        observed = {key: result[key] for key in self.expected}
        _compare("result", self.expected, observed)
        digest = sha256(canonical(observed))
        _compare("expectedResultSha256", self.definition["expectedResultSha256"], digest)
        return digest

    def verify_result(self, result, version):
        """Check semantic identity after the installed SDK validates the complete record."""
        _compare("package", {"name": "@hadden-industries/markdown-quality", "version": version},
                 result["package"])
        _compare("backend", "first-party", result["engine"]["backend"])
        _compare("preset", self.definition["policy"]["preset"], result["preset"])
        _compare("configurationOrigin", dict(kind="file", path=CORPUS_POLICY, source=None),
                 result["configurationOrigin"])
        _compare("configurationBytesSha256", self.definition["policySha256"],
                 result["configurationBytesSha256"])
        effective = sha256(b"markdown-quality:effective-configuration:3\n" + canonical(result["configuration"]))
        _compare("configuration", self.definition["effectiveConfigurationSha256"], effective)
        _compare("effectiveConfigurationSha256", effective, result["effectiveConfigurationSha256"])
        resources = result["resourcePolicy"]
        _compare("resourceLimitMode", "configured", resources["resourceLimitMode"])
        for limit in result["configuration"]["analyzerLimits"]:
            key = "analyzerLimits." + limit
            origin = "invocation" if limit == "maxDocumentDiagnostics" else "package-default"
            _compare(key, origin, resources["origins"][key])
        return self.verify_answer(result)


def _check_construction(params):
    """Bound expansion before allocating lists or rendering any documents."""
    if any(type(n) is not int or n < (0 if key == "siblings" else 1)
           for key, n in params.items()):
        raise ValueError("Invalid workload construction parameters.")
    pages, charts, siblings = params["pages"], params["charts"], params["siblings"]
    first, rest = params["firstParagraphs"], params["paragraphs"]
    # Conservative UTF-8 upper bounds for the fixed-width recipe above.
    fixed = 512 + 96 * params["rows"]
    paragraphs = first + max(0, pages - 2) * rest
    if (pages < 2 or pages > 10000 or charts > 10000 or pages + charts + 2 * siblings + 16 > 100000
            or fixed + max(first, rest) * 512 > 2097152
            or fixed * pages + paragraphs * 512 > 33554432
            or paragraphs + 2 * (pages - 1) + (pages - 1) // 2 > 10000):
        raise ValueError("Workload construction exceeds the analyzer envelope.")


def prepare_workload(name, root, *, timings=None, attempt=None):
    """Create one exclusive data root and check it before any child may run."""
    started = time.perf_counter()
    definitions = json.loads(DEFINITIONS.read_bytes())
    definition = definitions[name]
    definition_digest = sha256(canonical(definition))
    if attempt is not None:
        attempt["definitionSha256"] = definition_digest
    if set(definitions) != {"large-document", "linked-tree"}:
        raise ValueError("Expected the two repository-owned workloads.")
    _compare("revision", 1, definition["revision"])
    invocation = dict(mode="check", config=CORPUS_POLICY, analyzerLimits={"maxDocumentDiagnostics": None})
    _compare("invocation", invocation, definition["invocation"])
    params = definition["construction"]
    _check_construction(params)
    expected = _expected(params)
    policy_bytes = canonical(definition["policy"]) + b"\n"
    manifest = generated_manifest(root, name, definition["revision"], definition_digest,
                                  _inputs(params), policy_bytes)
    for key, value in _pins(manifest, policy_bytes, invocation, expected).items():
        _compare(key, definition[key], value)
    workload = Workload(name, root, definition, manifest, policy_bytes, expected)
    constructed = time.perf_counter()
    workload.verify_staging()
    if timings is not None:
        timings.update(constructionMs=(constructed - started) * 1000,
                       verificationMs=[(time.perf_counter() - constructed) * 1000])
    return workload
