# SPDX-License-Identifier: AGPL-3.0-only
"""Authenticate checked-out and data-only corpus bytes against a fixed Git tree."""

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess


def _git(source, *arguments):
    environment = {name: value for name, value in os.environ.items()
                   if not name.upper().startswith("GIT_")}
    environment.update(GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1", GIT_TERMINAL_PROMPT="0")
    return subprocess.check_output(
        ["git", "--no-replace-objects", "-C", str(source), *arguments],
        env=environment, timeout=30,
    )


def _tree(source, revision):
    object_format = _git(source, "rev-parse", "--show-object-format").decode().strip()
    size = {"sha1": 40, "sha256": 64}.get(object_format)
    if size is None or re.fullmatch(r"[a-f0-9]{" + str(size) + r"}", revision) is None:
        raise ValueError("Corpus revision must be an exact Git object ID.")
    commit = _git(source, "rev-parse", "--verify", revision + "^{commit}").decode().strip()
    if commit != revision:
        raise ValueError("Corpus revision does not name its own commit.")
    tree = _git(source, "rev-parse", revision + "^{tree}").decode().strip()
    expected = {}
    folded = set()
    for entry in _git(source, "ls-tree", "-r", "-z", "--full-tree", tree).split(b"\0"):
        if not entry:
            continue
        attributes, name_bytes = entry.split(b"\t", 1)
        mode, kind, object_id = attributes.decode("ascii").split()
        name = name_bytes.decode("utf-8")
        parts = name.split("/")
        if (kind != "blob" or mode not in ("100644", "100755")
                or any(part in ("", ".", "..") or "\\" in part or ":" in part for part in parts)
                or name in expected or name.casefold() in folded):
            raise ValueError(f"Corpus tree includes an unsupported or ambiguous path: {name}")
        expected[name] = (mode, object_id)
        folded.add(name.casefold())
    if not expected:
        raise ValueError("Corpus tree has no files.")
    return tree, object_format, expected


def _snapshot_members(root):
    if not root.is_dir() or root.is_symlink() or root.is_junction():
        raise ValueError("Corpus snapshot root must be a real directory.")
    members = {}
    directories = set()
    for parent, names, files in os.walk(root, followlinks=False):
        for name in names:
            path = Path(parent) / name
            if path.is_symlink() or path.is_junction():
                raise ValueError(f"Linked snapshot directory: {path.relative_to(root)}")
            directories.add(path.relative_to(root).as_posix())
        for name in files:
            path = Path(parent) / name
            if path.is_symlink() or not stat.S_ISREG(path.lstat().st_mode):
                raise ValueError(f"Expected a regular snapshot file: {path.relative_to(root)}")
            members[path.relative_to(root).as_posix()] = path
    return members, directories


def _hash_blob(path, object_format):
    before_path = path.lstat()
    if not stat.S_ISREG(before_path.st_mode):
        raise ValueError(f'Expected a regular tracked file: {path.name}')
    with path.open("rb") as stream:
        before = os.fstat(stream.fileno())
        if not os.path.samestat(before_path, before) or not stat.S_ISREG(before.st_mode):
            raise ValueError(f"Snapshot file identity changed: {path.name}")
        blob = hashlib.new(object_format)
        blob.update(f"blob {before.st_size}\0".encode("ascii"))
        digest = hashlib.sha256()
        size = 0
        while chunk := stream.read(1024 * 1024):
            blob.update(chunk)
            digest.update(chunk)
            size += len(chunk)
        after = os.fstat(stream.fileno())
    after_path = path.lstat()
    if (size != before.st_size or not os.path.samestat(after_path, after)
            or (after.st_size, after.st_mtime_ns, after.st_ctime_ns)
            != (before.st_size, before.st_mtime_ns, before.st_ctime_ns)):
        raise ValueError(f"Snapshot file changed during admission: {path.name}")
    return blob.hexdigest(), size, digest.hexdigest()


def snapshot_manifest(root, revision, git_source):
    """Match every regular file to its exact committed blob without a worktree."""
    root, git_source = Path(root), Path(git_source)
    tree, object_format, expected = _tree(git_source, revision)
    observed, directories = _snapshot_members(root)
    expected_dirs = {part for name in expected
                     for part in _parent_names(name)}
    if observed.keys() != expected.keys() or directories != expected_dirs:
        missing = sorted(expected.keys() - observed.keys())[:5]
        extra = sorted(observed.keys() - expected.keys())[:5]
        raise ValueError(f"Snapshot membership differs from the Git tree. Missing {missing}. Extra {extra}.")
    return _verified_manifest(revision, tree, object_format, expected, observed)


def checkout_manifest(root, revision):
    """Match the actual checkout root, index and tracked bytes to the committed tree."""
    root = Path(root)
    if not root.is_dir() or root.is_symlink() or root.is_junction():
        raise ValueError("Corpus checkout root must be a real directory.")
    top = Path(_git(root, "rev-parse", "--show-toplevel").decode("utf-8").strip())
    if top.resolve(strict=True) != root.resolve(strict=True):
        raise ValueError("Corpus working directory is not its checkout root.")
    if _git(root, "rev-parse", "HEAD").decode("ascii").strip() != revision:
        raise ValueError("Corpus checkout HEAD differs from the accepted revision.")
    tree, object_format, expected = _tree(root, revision)
    index = {}
    for entry in _git(root, "ls-files", "--stage", "-z").split(b"\0"):
        if not entry:
            continue
        attributes, name_bytes = entry.split(b"\t", 1)
        mode, object_id, stage = attributes.decode("ascii").split()
        name = name_bytes.decode("utf-8")
        if stage != "0" or name in index:
            raise ValueError(f"Corpus index has an unresolved or duplicate entry: {name}")
        index[name] = (mode, object_id)
    if index != expected:
        raise ValueError("Corpus index differs from the accepted Git tree.")
    observed = {}
    for name in expected:
        path = root
        for part in name.split("/")[:-1]:
            path /= part
            if not path.is_dir() or path.is_symlink() or path.is_junction():
                raise ValueError(f"Linked or missing checkout directory: {name}")
        observed[name] = root / name
    return _verified_manifest(revision, tree, object_format, expected, observed)


def _verified_manifest(revision, tree, object_format, expected, observed):
    records = []
    for name in sorted(expected):
        blob, size, sha256 = _hash_blob(observed[name], object_format)
        if blob != expected[name][1]:
            raise ValueError(f"Snapshot bytes differ from the committed Git blob: {name}")
        records.append({"path": name, "bytes": size, "sha256": sha256})
    return {"revision": revision, "tree": tree, "objectFormat": object_format,
            "storage": "verified-git-tree", "files": records,
            "sha256": hashlib.sha256(json.dumps(records, sort_keys=True).encode()).hexdigest()}


def _parent_names(name):
    parts = name.split("/")
    return ("/".join(parts[:index]) for index in range(1, len(parts)))
