# SPDX-License-Identifier: AGPL-3.0-only
"""Read the pinned prototype's literal fixture data without running its benchmark."""

import ast
import hashlib
import io
import json
from pathlib import Path
import re
import zipfile


PACKET = Path(__file__).resolve().parents[1] / "docs/plans/2026-12-03-snapper-wasm-prototype-evidence.zip"
PACKET_SHA256 = "0b15156cca9b743d9be0181c3c038856d207eac3881e1794aa9c9206774db3b2"
STRING = r'''"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*' '''
ENTRY = re.compile(
    r'''[ \t]+(?P<key>"[^"]+"|[A-Za-z][A-Za-z0-9-]*):\s*(?P<value>'''
    + STRING.strip() + r'''|`(?:[^`\\]|\\.)*`),[ \t]*(?:\r?\n|$)'''
)
REPEAT = re.compile(
    r'''^`(?P<before>[^\x24]*)\$\{(?P<text>''' + STRING.strip()
    + r''')\.repeat\((?P<count>[1-9][0-9]?)\)\}(?P<after>[^`]*)`$'''
)


def _literal(token):
    if not token.startswith("`"):
        return ast.literal_eval(token)
    repeat = REPEAT.fullmatch(token)
    if repeat is None:
        raise ValueError("Unsupported pinned benchmark template")
    # The pinned template is a literal prefix/suffix and one repeated literal term.
    before, after = (ast.literal_eval('"' + repeat[name] + '"') for name in ("before", "after"))
    return before + ast.literal_eval(repeat["text"]) * int(repeat["count"]) + after


def prototype_inputs(path=PACKET):
    raw = Path(path).read_bytes()
    if hashlib.sha256(raw).hexdigest() != PACKET_SHA256:
        raise ValueError("Prototype evidence archive differs from the accepted digest")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        benchmark = archive.read("benchmark.mjs").decode("utf-8")
        reports = json.loads(archive.read("windows-x64.json"))
    definition = benchmark.split("const fixtures = {\n", 1)[1].split("\n};", 1)[0]
    offset = 0
    fixtures = {}
    for entry in ENTRY.finditer(definition):
        if entry.start() != offset:
            raise ValueError("Unrecognized text in the pinned fixture inventory")
        key = entry["key"].strip('"')
        if key in fixtures:
            raise ValueError("Duplicate pinned prototype fixture")
        fixtures[key] = _literal(entry["value"]).encode("utf-8")
        offset = entry.end()
    frozen_oracles = {row["name"].removeprefix("fixture/"): (row["inputBytes"], row["inputSha256"])
                      for row in reports["parity"]["engine"] if row["name"].startswith("fixture/")}
    if offset != len(definition) or len(fixtures) != 25 or fixtures.keys() != frozen_oracles.keys():
        raise ValueError("Incomplete pinned prototype fixture inventory")
    for name, value in fixtures.items():
        if frozen_oracles[name] != (len(value), hashlib.sha256(value).hexdigest()):
            raise ValueError(f"Prototype fixture differs from its stored observation: {name}")
    return fixtures
