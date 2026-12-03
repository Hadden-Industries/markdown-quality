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
        tree = ("f" * 40, "sha1", {"docs/example.md": ("100644", blob)})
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

    def test_checkout_authenticates_the_directory_index_and_physical_blob(self):
        revision = "a" * 40
        body = b"Alpha.\n"
        blob = hashlib.sha1(b"blob 7\0" + body).hexdigest()
        tree = ("f" * 40, "sha1", {"source.md": ("100644", blob)})
        with tempfile.TemporaryDirectory() as temporary, patch.object(
            performance_corpus, "_tree", return_value=tree
        ):
            root = Path(temporary).resolve()
            file = root / "source.md"
            file.write_bytes(body)
            state = {"root": str(root), "index": blob}

            def git(source, *arguments):
                self.assertEqual(source, root)
                match arguments:
                    case ("rev-parse", "--show-toplevel"):
                        return (state["root"] + "\n").encode()
                    case ("rev-parse", "HEAD"):
                        return (revision + "\n").encode()
                    case ("ls-files", "--stage", "-z"):
                        return f"100644 {state['index']} 0\tsource.md\0".encode()
                    case _:
                        self.fail(arguments)

            with patch.object(performance_corpus, "_git", side_effect=git):
                self.assertEqual(performance_corpus.checkout_manifest(root, revision)["files"][0]["bytes"], 7)
                state["root"] = str(root.parent)
                with self.assertRaisesRegex(ValueError, "not its checkout root"):
                    performance_corpus.checkout_manifest(root, revision)
                state["root"] = str(root)
                state["index"] = "0" * 40
                with self.assertRaisesRegex(ValueError, "index differs"):
                    performance_corpus.checkout_manifest(root, revision)
                state["index"] = blob
                file.write_bytes(b"Gamma.\n")
                with self.assertRaisesRegex(ValueError, "differ from the committed Git blob"):
                    performance_corpus.checkout_manifest(root, revision)

    def test_extra_or_omitted_path_is_not_the_same_snapshot(self):
        tree = ("f" * 40, "sha1", {"expected.md": ("100644", "a" * 40)})
        with tempfile.TemporaryDirectory() as temporary, patch.object(
            performance_corpus, "_tree", return_value=tree
        ):
            root = Path(temporary)
            (root / "unrelated.md").write_bytes(b"neither tracked nor selected")
            with self.assertRaisesRegex(ValueError, "membership differs"):
                performance_corpus.snapshot_manifest(root, "a" * 40, root)


if __name__ == "__main__":
    unittest.main()
