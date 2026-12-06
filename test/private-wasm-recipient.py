# SPDX-License-Identifier: AGPL-3.0-only
"""Ordinary admission checks for the private recipient reader."""

import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
spec = importlib.util.spec_from_file_location("verify_private_wasm", SCRIPTS / "verify-private-wasm-recipient.py")
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class RecipientAdmissionTests(unittest.TestCase):
    def test_packer_cannot_omit_an_admitted_readme(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            archive = b"fixture: admission must stop before reading tar members"
            filename = "hadden-industries-markdown-quality-4.0.0.tgz"
            (directory / filename).write_bytes(archive)
            members = [{"path": "README.md", "bytes": 5, "sha256": "a" * 64}]
            identity = {
                "clean": False,
                "stagedContentSha256": receiver.digest(json.dumps(
                    members, ensure_ascii=False, separators=(",", ":")).encode()),
            }
            source = (json.dumps(identity, indent=2, ensure_ascii=False) + "\n").encode()
            receipt = {
                "identity": identity,
                "stagedMembers": members,
                "archive": {
                    "id": "@hadden-industries/markdown-quality@4.0.0",
                    "filename": filename,
                    "sha256": receiver.digest(archive),
                    "size": len(archive),
                    "integrity": "sha512-" + base64.b64encode(hashlib.sha512(archive).digest()).decode(),
                    "entryCount": 1,
                    "unpackedSize": len(source),
                    "files": [{"path": "assets/source-identity.json", "size": len(source), "mode": 420}],
                },
            }
            with self.assertRaisesRegex(ValueError, "complete staged member set"):
                receiver.verify_packed_members(directory, receipt, directory)

    def test_qualified_lane_requires_the_exact_link_and_frozen_outputs(self):
        expected = "a" * 64
        stage = {"producerEvidenceSha256": expected}
        record = {"bytes": 1, "sha256": "1" * 64}
        build = {
            "qualifiedArtifacts": True,
            "sbomChainPassed": True,
            "files": {name: record for name in receiver.QUALIFIED_OUTPUTS},
        }
        receiver.require_qualified_producer(stage, build, expected)
        for receipt in ({}, {"producerEvidenceSha256": "b" * 64}):
            with self.subTest(receipt=receipt):
                with self.assertRaisesRegex(ValueError, "authenticated producer evidence"):
                    receiver.require_qualified_producer(receipt, build, expected)
        with self.assertRaisesRegex(ValueError, "not qualified"):
            receiver.require_qualified_producer(stage, {**build, "qualifiedArtifacts": False}, expected)
        with self.assertRaisesRegex(ValueError, "frozen producer output"):
            receiver.require_qualified_producer(stage, {**build, "files": {}}, expected)


if __name__ == "__main__":
    unittest.main()