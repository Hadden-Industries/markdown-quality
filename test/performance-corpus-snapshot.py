# SPDX-License-Identifier: AGPL-3.0-only
"""Ordinary byte and inventory checks for data-only corpus admission."""

import hashlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import performance_corpus


class SnapshotAdmissionTests(unittest.TestCase):
    def test_exact_blob_is_required(self):
        original = b"Alpha.\n"
        blob = hashlib.sha1(b"blob 7\0" + original).hexdigest()
        tree = ("f" * 40, "sha1", {"docs/example.md": blob})
        with tempfile.TemporaryDirectory() as temporary, patch.object(
            performance_corpus, "_tree", return_value=tree
        ):
            root = Path(temporary)
            path = root / "docs/example.md"
            path.parent.mkdir()
            path.write_bytes(original)
            result = performance_corpus.snapshot_manifest(root, "a" * 40, root)
            self.assertEqual(result["files"], [{
                "path": "docs/example.md", "bytes": 7,
                "sha256": hashlib.sha256(original).hexdigest(),
            }])
            path.write_bytes(b"Gamma.\n")
            with self.assertRaisesRegex(ValueError, "differ from the committed Git blob"):
                performance_corpus.snapshot_manifest(root, "a" * 40, root)

    def test_extra_or_omitted_path_is_not_the_same_snapshot(self):
        tree = ("f" * 40, "sha1", {"expected.md": "a" * 40})
        with tempfile.TemporaryDirectory() as temporary, patch.object(
            performance_corpus, "_tree", return_value=tree
        ):
            root = Path(temporary)
            (root / "unrelated.md").write_bytes(b"neither tracked nor selected")
            with self.assertRaisesRegex(ValueError, "membership differs"):
                performance_corpus.snapshot_manifest(root, "a" * 40, root)


if __name__ == "__main__":
    unittest.main()