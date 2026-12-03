# SPDX-License-Identifier: AGPL-3.0-only
"""Recover a repository qualification cache under an OS-owned file lease."""

from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile


def real_directory(path):
    return (path.is_dir() and not path.is_symlink() and not path.is_junction()
            and path.resolve() == path)


def file_hash(path, maximum):
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > maximum:
        raise ValueError(f"Expected a bounded original file: {path.name}")
    with path.open("rb") as stream:
        opened = os.fstat(stream.fileno())
        if not os.path.samestat(before, opened):
            raise ValueError(f"Original was replaced: {path.name}")
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
        after = os.fstat(stream.fileno())
    if (opened.st_size, opened.st_mtime_ns) != (after.st_size, after.st_mtime_ns) or not os.path.samestat(after, path.lstat()):
        raise ValueError(f"Original changed during verification: {path.name}")
    return digest


def names_and_hashes(path, expected, *, subset=False):
    if not real_directory(path):
        raise ValueError(f"Expected an owned generation directory: {path.name}")
    names = {member.name for member in path.iterdir()}
    if (not names <= expected.keys()) or (not subset and names != expected.keys()):
        raise ValueError(f"Incomplete or unexpected generation members: {path.name}")
    for name in sorted(names):
        if file_hash(path / name, 20_000_000) != expected[name]:
            raise ValueError(f"Generation member differs: {name}")
    return names


def remove_verified_generation(path, expected):
    for name in names_and_hashes(path, expected, subset=True):
        (path / name).unlink()
    path.rmdir()


@contextmanager
def lease(path):
    # Keep one inode for cooperating processes. A process exit releases the
    # byte-range lock without interpreting a PID or unlinking another owner.
    flags = os.O_RDWR | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        if not stat.S_ISREG(path.lstat().st_mode):
            raise ValueError("Unowned qualification cache lease")
        fd = os.open(path, flags)
    try:
        observed = os.fstat(fd)
        if (not stat.S_ISREG(observed.st_mode) or observed.st_nlink != 1 or observed.st_size
                or path.is_symlink() or not os.path.samestat(observed, path.lstat())):
            raise ValueError("Unowned qualification cache lease")
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise ValueError("Another qualification cache writer holds the lease") from error
        if not os.path.samestat(observed, path.lstat()):
            raise ValueError("Qualification cache lease was replaced")
        yield
    finally:
        os.close(fd)


def member_map(value):
    if (not isinstance(value, dict) or not (1 <= len(value) <= 32)
            or "release-manifest.json" not in value
            or any(not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name)
                   or not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest)
                   for name, digest in value.items())):
        raise ValueError("Invalid qualification cache preimage")
    return value


def bound_intent(record, output, workspace):
    if (not isinstance(record, dict) or record.keys() !=
            {"schemaVersion", "output", "generation", "previous", "proposed", "history", "historySha256"}
            or record["schemaVersion"] != 1 or record["output"] != output.name
            or not re.fullmatch(r"\.markdown-quality-release-[A-Za-z0-9_-]+", record["generation"])
            or not re.fullmatch(r"\.markdown-quality-retained-[A-Za-z0-9_-]+/[a-f0-9]{40}\.zip", record["history"])
            or not re.fullmatch("[a-f0-9]{64}", record["historySha256"])):
        raise ValueError("Unowned qualification cache rotation record")
    before, after = member_map(record["previous"]), member_map(record["proposed"])
    if before["release-manifest.json"] == after["release-manifest.json"]:
        raise ValueError("Qualification cache rotation does not change the manifest")
    history = output.parent / record["history"]
    if not real_directory(history.parent) or file_hash(history, 65_000_000) != record["historySha256"]:
        raise ValueError("Retained qualification cache archive differs from the rotation record")
    return before, after, workspace / record["generation"]


def exists(path):
    # A dangling symlink is an occupied, unowned destination.
    return os.path.lexists(path)


def recover(output, workspace, state):
    if not exists(state):
        return
    if not real_directory(state) or not {member.name for member in state.iterdir()} <= {"intent.json", "original"}:
        raise ValueError("Unowned qualification cache rotation directory")
    intent = state / "intent.json"
    original = state / "original"
    body = intent.read_bytes() if real_directory(state) and intent.is_file() and not intent.is_symlink() and intent.stat().st_size <= 16_384 else None
    if body is None:
        raise ValueError("Missing qualification cache rotation intent")
    before, after, generation = bound_intent(json.loads(body), output, workspace)
    if not exists(output):
        names_and_hashes(original, before)
        original.rename(output)
    if not real_directory(output):
        raise ValueError("Unowned active qualification cache")
    current = file_hash(output / "release-manifest.json", 20_000_000)
    if current == after["release-manifest.json"]:
        names_and_hashes(output, after)
        if exists(generation):
            raise ValueError("Published qualification cache has an unexpected second proposal")
        if exists(original):
            remove_verified_generation(original, before)
    else:
        names_and_hashes(output, before)
        if exists(original):
            raise ValueError("Unpublished qualification cache has an unexpected second original")
        if exists(generation):
            remove_verified_generation(generation, after)
    # Rename the entry away before removing its sole marker. An interruption
    # cannot expose an empty canonical rotation directory for the next writer.
    settled_root = Path(tempfile.mkdtemp(prefix="settled-", dir=workspace))
    settled = settled_root / "rotation"
    state.rename(settled)
    (settled / "intent.json").unlink()
    settled.rmdir()
    settled_root.rmdir()


def run(mode, target):
    output = Path(target)
    if not output.is_absolute() or not real_directory(output.parent):
        raise ValueError("Qualification cache requires a real parent directory")
    workspace = output.parent / "node_modules"
    if not real_directory(workspace):
        raise ValueError("Qualification cache requires a real private staging namespace")
    state = workspace / (output.name + ".advance-v2")
    with lease(workspace / (output.name + ".advance.lock")):
        recover(output, workspace, state)
        if mode == "recover":
            return
        record = json.loads(sys.stdin.buffer.read(16_385))
        if mode == "publish":
            if (record.keys() != {"generation", "proposed"}
                    or not re.fullmatch(r"\.markdown-quality-release-[A-Za-z0-9_-]+", record["generation"])):
                raise ValueError("Invalid qualification cache publication")
            generation = workspace / record["generation"]
            names_and_hashes(generation, member_map(record["proposed"]))
            reserved_empty = exists(output)
            if reserved_empty:
                if not real_directory(output) or any(output.iterdir()):
                    raise ValueError("Qualification cache publication lost its vacant destination")
                output.rmdir()
            try:
                generation.rename(output)
            except OSError:
                if reserved_empty and not exists(output):
                    output.mkdir()
                raise
            return
        if mode != "rotate":
            raise ValueError("Unknown qualification cache operation")
        before, after, generation = bound_intent(record, output, workspace)
        names_and_hashes(output, before)
        names_and_hashes(generation, after)
        prepared = Path(tempfile.mkdtemp(prefix="rotation-", dir=workspace))
        with (prepared / "intent.json").open("x", encoding="utf-8", newline="\n") as writer:
            json.dump(record, writer, indent=2)
            writer.write("\n")
            writer.flush()
            os.fsync(writer.fileno())
        prepared.rename(state)
        output.rename(state / "original")
        generation.rename(output)
        recover(output, workspace, state)


if __name__ == "__main__":
    run(*sys.argv[1:])
