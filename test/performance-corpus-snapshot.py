# SPDX-License-Identifier: AGPL-3.0-only
"""Ordinary byte and inventory checks for data-only corpus admission."""

import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import performance_corpus
import performance_workloads as workloads


class SnapshotAdmissionTests(unittest.TestCase):
    def test_refuse_oversized_construction_before_expanding_answers(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for key, value in (("firstParagraphs", 10001), ("siblings", 100001),
                               ("rows", 100000), ("pages", 10001), ("literalStride", 0)):
                definitions = json.loads(workloads.DEFINITIONS.read_bytes())
                definitions["large-document"]["construction"][key] = value
                fixture = root / "definitions.json"
                fixture.write_text(json.dumps(definitions))
                with (self.subTest(key=key), patch.object(workloads, "DEFINITIONS", fixture),
                      patch.object(workloads, "_expected", side_effect=AssertionError("allocated")),
                      self.assertRaisesRegex(ValueError, "construction")):
                    workloads.prepare_workload("large-document", root / "data")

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


class GeneratedWorkloadTests(unittest.TestCase):
    def test_both_pinned_expansions_and_every_physical_position(self):
        definitions = json.loads(workloads.DEFINITIONS.read_bytes())
        self.assertEqual(set(definitions), {"large-document", "linked-tree"})
        for name, definition in definitions.items():
            params = definition["construction"]
            answer = workloads._expected(params)
            records = []
            physical = []
            selected = []
            for path, text in sorted(workloads._inputs(params)):
                data = text.encode("utf-8")
                records.append(dict(path=path, bytes=len(data), sha256=hashlib.sha256(data).hexdigest()))
                self.assertNotIn(b"\r", data)
                if "/survey " not in path:
                    continue
                selected.append(path)
                lines = text.splitlines()
                if "Archive complete" in text:
                    self.assertEqual(len(lines), 3)
                    continue
                # Count the actual table columns and locate each source line
                # without consulting the answer generator's offsets or stride.
                widths = {len(line) for line in lines if line.startswith("|")}
                if len(widths) > 1:
                    physical.append((path, "layout", 1, 1, "error"))
                for number, line in enumerate(lines, 1):
                    if line.startswith("[Lost marker]"):
                        physical.append((path, "quality/unresolved-local-fragment", number, 1, "error"))
                    if line.startswith("[Lost map]"):
                        physical.append((path, "local-target", number, 1, "error"))
                    if line.startswith("During survey"):
                        self.assertGreater(line.index("<span>tidal datum</span>"), 120)
                        self.assertIn("`gauge-", line)
                        physical.append((path, "quality/long-prose-line", number, 121, "info"))
            self.assertEqual(selected, answer["selection"]["files"])
            self.assertEqual(physical, [(item["path"], item["rule"], item["line"], item["column"],
                                         item["severity"]) for item in answer["diagnostics"]])
            manifest = dict(files=records, sha256=performance_corpus._inventory_digest(records))
            pins = workloads._pins(manifest, workloads.canonical(definition["policy"]) + b"\n",
                                   definition["invocation"], answer)
            for key, value in pins.items():
                self.assertEqual(value, definition[key], (name, key))
            self.assertLess(len(workloads.canonical(answer["diagnostics"])), 4 * 1024 * 1024)
            if name == "large-document":
                self.assertGreater(sum(item[0] == selected[0] for item in physical), 1000)

    def test_changed_selection_findings_or_status_fail_at_first_difference(self):
        with tempfile.TemporaryDirectory() as temporary:
            case = workloads.prepare_workload("large-document", Path(temporary) / "data")
            answer = json.loads(workloads.canonical(case.expected))
            self.assertEqual(case.verify_answer(answer), case.definition["expectedResultSha256"])
            answer["selection"]["files"].pop()
            with self.assertRaisesRegex(ValueError, r"selection.files\[59\]"):
                case.verify_answer(answer)
            answer["selection"] = case.expected["selection"]
            findings = answer["diagnostics"]
            findings[2], findings[3] = findings[3], findings[2]
            with self.assertRaisesRegex(ValueError, r"diagnostics\[2\].line"):
                case.verify_answer(answer)
            del findings[2]
            with self.assertRaisesRegex(ValueError, r"diagnostics\[3\].line"):
                case.verify_answer(answer)
            answer["diagnostics"] = case.expected["diagnostics"]
            answer["exitCode"] = 0
            with self.assertRaisesRegex(ValueError, "exitCode"):
                case.verify_answer(answer)

    def test_generated_members_and_policy_are_exclusive_and_rechecked(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "data"
            case = workloads.prepare_workload("large-document", root)
            with self.assertRaises(FileExistsError):
                workloads.prepare_workload("large-document", root)
            for key, changed in (("workload", "linked-tree"), ("definitionVersion", 2)):
                with patch.dict(case.manifest, {key: changed}), self.assertRaisesRegex(ValueError, "identity"):
                    case.verify_staging()
            for path in [root / "docs/drafts/chart 000.md", root / workloads.CORPUS_POLICY]:
                original = path.read_bytes()
                path.write_bytes(original.replace(b"chart *", b"chart ?") if path.suffix == ".json"
                                 else original[:-1] + b" ")
                with self.assertRaisesRegex(ValueError, "Staged bytes differ"):
                    case.verify_staging()
                path.write_bytes(original)
            target = root / "docs/zone-01/survey 001.md"
            alias = root.parent / "outside.md"
            target.rename(alias)
            with self.assertRaisesRegex(ValueError, "Missing staged member"):
                case.verify_staging()
            target.hardlink_to(alias)
            with self.assertRaisesRegex(ValueError, "link count"):
                case.verify_staging()
            alias.unlink()
            case.verify_staging()
            unexpected = root / "empty"
            unexpected.mkdir()
            with self.assertRaisesRegex(ValueError, "Unexpected staged member"):
                case.verify_staging()
            unexpected.rmdir()
            drafts = root / "docs/drafts"
            outside = root.parent / "same-bytes"
            drafts.rename(outside)
            if os.name == "nt":
                import _winapi
                _winapi.CreateJunction(str(outside), str(drafts))
            else:
                drafts.symlink_to(outside, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, "real staged directory"):
                case.verify_staging()

    def test_ambiguous_names_and_traversal_never_form_an_inventory(self):
        for path in ("docs/a.md", "docs/A.md", "Docs/other.md", "../outside", "docs/CON.md"):
            with self.subTest(path=path), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary) / "data"
                with self.assertRaisesRegex(ValueError, "generated"):
                    performance_corpus.generated_manifest(
                        root, "test", 1, "a" * 64, [("docs/a.md", "First"), (path, "Second")], b"{}")
                self.assertFalse((root.parent / "outside").exists())


if __name__ == "__main__":
    unittest.main()
