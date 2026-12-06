# SPDX-License-Identifier: AGPL-3.0-only
"""Bind a reported formatter identity to the admitted immutable tool manifest."""

BUILD_FIELDS = ("rustVersion", "rustCommit", "wasmBindgenVersion", "cargoAuditableVersion",
                "cargoLockSha256", "profile", "cargoFeatures")


def validate_recorded_engine(engine, tool):
    expected = tool["engine"]
    admitted = {
        "backend": "wasm",
        "target": expected["target"],
        "wasmSha256": expected["wasm"]["sha256"],
        "glueSha256": expected["glue"]["sha256"],
        "sourceCommit": tool["source"]["commit"],
        "patchSha256": expected["patchSha256"],
        "build": {key: expected["build"][key] for key in BUILD_FIELDS},
    }
    if expected["backend"] != "wasm" or engine != admitted:
        raise ValueError("Recorded result differs from the admitted WASM engine.")
