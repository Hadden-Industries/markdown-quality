# SPDX-License-Identifier: AGPL-3.0-only
"""Recover a repository qualification cache under an OS-owned file lease."""

from contextlib import contextmanager
import errno
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import tempfile
import time


def real_directory(path):
    return (path.is_dir() and not path.is_symlink() and not path.is_junction()
            and path.resolve() == path)


def file_hash(path, maximum, links=1):
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != links or before.st_size > maximum:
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
def lease(path, *, wait=False):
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
        # Ordinary packers may converge on one identical publication. Wait only
        # for lock contention, before recovery or any generation mutation.
        deadline = time.monotonic() + 5
        while True:
            try:
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as error:
                if error.errno not in (errno.EACCES, errno.EAGAIN):
                    raise
                remaining = deadline - time.monotonic()
                if not wait or remaining <= 0:
                    raise ValueError("Another qualification cache writer holds the lease") from error
                time.sleep(min(0.05, remaining))
        current = path.lstat()
        if not os.path.samestat(observed, current) or current.st_size or current.st_nlink != 1:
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


def identity(path):
    return file_identity(path.lstat())


def file_identity(info):
    return [str(info.st_dev), str(info.st_ino)]


def write_intent(record, workspace, state):
    prepared = Path(tempfile.mkdtemp(prefix="rotation-", dir=workspace))
    with (prepared / "intent.json").open("x", encoding="utf-8", newline="\n") as writer:
        json.dump(record, writer, indent=2)
        writer.write("\n")
        writer.flush()
        os.fsync(writer.fileno())
    prepared.rename(state)


def recover_reserved_legacy(record, output, workspace):
    if (record.keys() != {"schemaVersion", "output", "generation", "proposed", "destination", "members"}
            or record["output"] != output.name
            or not re.fullmatch(r"\.markdown-quality-release-[A-Za-z0-9_-]+", record["generation"])):
        raise ValueError("Unowned reserved qualification cache intent")
    generation = workspace / record["generation"]
    proposed = member_map(record["proposed"])
    members = record["members"]

    def destination():
        if not real_directory(output) or identity(output) != record["destination"]:
            raise ValueError("Reserved qualification directory identity changed")

    destination()
    if (members.keys() != proposed.keys() or
            not {path.name for path in output.iterdir()} <= proposed.keys() or
            (exists(generation) and (not real_directory(generation)
                or not {path.name for path in generation.iterdir()} <= proposed.keys()))):
        raise ValueError("Unexpected reserved qualification cache files")
    published = exists(output / "release-manifest.json")
    for name in proposed:
        _, present = bound_member(generation / name, output / name, members[name], proposed[name])
        if published and not present:
            raise ValueError("A legacy manifest has missing delivered files")
    for name in proposed:
        destination()
        source, target = generation / name, output / name
        if published:
            transfer_member(source, target, members[name], proposed[name])
        else:
            # Reassemble the exact legacy proposal before local-access delivery.
            transfer_member(target, source, members[name], proposed[name])
    if published:
        names_and_hashes(output, proposed)
        if exists(generation):
            generation.rmdir()
    else:
        names_and_hashes(generation, proposed)
        if any(output.iterdir()):
            raise ValueError("Unknown members in a rolled-back reservation")
    return published


def read_record(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 16_384:
        raise ValueError(f"Unowned qualification cache record: {path.name}")
    with path.open("rb") as reader:
        if not os.path.samestat(info, os.fstat(reader.fileno())):
            raise ValueError(f"Qualification cache record was replaced: {path.name}")
        return reader.read(16_385)


def durable_record(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as writer:
        json.dump(value, writer, indent=2)
        writer.write("\n")
        writer.flush()
        os.fsync(writer.fileno())


def progress_update(path, temporary, value):
    durable_record(temporary, value)
    temporary.replace(path)  # Only the lease holder updates its own progress record.


def bound_history(output, history, digest):
    if (not isinstance(history, str)
            or not re.fullmatch(r"\.markdown-quality-retained-[A-Za-z0-9_-]+/[a-f0-9]{40}\.zip", history)
            or not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest)):
        raise ValueError("Invalid retained qualification cache identity")
    archive = output.parent / history
    if not real_directory(archive.parent) or file_hash(archive, 65_000_000) != digest:
        raise ValueError("Retained qualification cache archive differs from the rotation record")


def bound_member(source, target, recorded, digest):
    has_source, has_target = exists(source), exists(target)
    links = int(has_source) + int(has_target)
    if not links:
        raise ValueError(f"Missing transaction member: {target.name}")
    for path, present in [(source, has_source), (target, has_target)]:
        if present and (identity(path) != recorded or file_hash(path, 20_000_000, links) != digest):
            raise ValueError(f"Unowned transaction member: {path.name}")
    return has_source, has_target


def transfer_member(source, target, recorded, digest, before_transfer=None):
    has_source, has_target = bound_member(source, target, recorded, digest)
    if not has_source:
        return
    if not has_target:
        if before_transfer:
            before_transfer()
        if os.name == "nt":
            source.rename(target)  # Windows rename is exclusive for files.
            return
        os.link(source, target)  # POSIX rename can overwrite an unrelated file.
    source.unlink()


def recreate_copy(source, target, recorded, digest):
    with source.open("rb") as reader:
        content = reader.read(20_000_001)
    if len(content) > 20_000_000 or hashlib.sha256(content).hexdigest() != digest:
        raise ValueError(f"Proposal member differs: {source.name}")
    initial = target.lstat()
    if (not stat.S_ISREG(initial.st_mode) or initial.st_nlink != 1
            or file_identity(initial) != recorded):
        raise ValueError(f"Unowned staging copy: {target.name}")
    with target.open("r+b") as writer:
        if not os.path.samestat(initial, os.fstat(writer.fileno())):
            raise ValueError(f"Staging copy was replaced: {target.name}")
        writer.seek(0)
        writer.truncate()
        writer.write(content)
        writer.flush()
        os.fsync(writer.fileno())


def delivery_members(record, output):
    keys = {"schemaVersion", "output", "destination", "token", "proposed", "previous",
            "previousMembers", "history", "historySha256"}
    if record.get("schemaVersion") == 4:
        keys |= {"generation", "generationIdentity"}
    if (record.keys() != keys or record["schemaVersion"] not in (3, 4)
            or record["output"] != output.name or not re.fullmatch("[a-f0-9]{32}", record["token"])):
        raise ValueError("Unowned in-place qualification cache intent")
    after = member_map(record["proposed"])
    before = member_map(record["previous"]) if record["previous"] is not None else {}
    old_ids = record["previousMembers"]
    if not isinstance(old_ids, dict) or old_ids.keys() != before.keys():
        raise ValueError("Incomplete prior qualification cache identities")
    return before, after, old_ids


def verify_delivery_history(record, output, before):
    if before:
        bound_history(output, record["history"], record["historySha256"])
    elif record["history"] is not None or record["historySha256"] is not None:
        raise ValueError("A vacant reservation has no prior cache archive")


def delivery_progress(path, body, after):
    progress = json.loads(read_record(path))
    if (not isinstance(progress, dict) or progress.keys() != {"intentSha256", "parked", "members"}
            or progress["intentSha256"] != hashlib.sha256(body).hexdigest()
            or type(progress["parked"]) is not bool
            or not isinstance(progress["members"], dict)
            or not progress["members"].keys() <= after.keys()):
        raise ValueError("Unowned qualification cache progress")
    return progress


def clean_legacy_progress(workspace, body, after):
    for path in workspace.glob("progress-*"):
        if (not re.fullmatch("progress-[a-zA-Z0-9_]{8}", path.name) or not real_directory(path)
                or {member.name for member in path.iterdir()} != {"progress.json"}):
            continue
        record = path / "progress.json"
        try:
            delivery_progress(record, body, after)
        except (OSError, ValueError):
            continue
        record.unlink()
        path.rmdir()


def proposal_source(record, workspace):
    if not re.fullmatch(r"\.markdown-quality-release-[A-Za-z0-9_-]+", record["generation"]):
        raise ValueError("Unowned proposed qualification cache generation")
    return workspace / record["generation"]


def claim_proposal(record, proposal, workspace, after):
    generation = proposal_source(record, workspace)
    if exists(proposal):
        if identity(proposal) != record["generationIdentity"] or exists(generation):
            raise ValueError("Unowned or duplicate proposed qualification cache generation")
    elif exists(generation):
        names_and_hashes(generation, after)
        if identity(generation) != record["generationIdentity"]:
            raise ValueError("Proposed qualification cache directory identity changed")
        generation.rename(proposal)
    return exists(proposal)


def finish_delivery(record, body, output, workspace, state):
    before, after, old_ids = delivery_members(record, output)
    verify_delivery_history(record, output, before)
    progress_path = state / "progress.json"
    progress = delivery_progress(progress_path, body, after)
    progress_next = state / f".progress-{record['token']}.json"
    original, proposal = state / "original", state / "proposal"
    manifest = "release-manifest.json"

    def destination():
        if not real_directory(output) or identity(output) != record["destination"]:
            raise ValueError("Reserved qualification directory identity changed")

    destination()
    if record["schemaVersion"] == 3:
        clean_legacy_progress(workspace, body, after)
    if record["schemaVersion"] == 4 and not progress["parked"] and not exists(original):
        # An interrupted earlier worker could already have discarded this empty
        # shell. Recognize it only while all active originals are intact.
        if (progress["members"] or {member.name for member in state.iterdir()}
                != {"intent.json", "progress.json"} or exists(proposal_source(record, workspace))):
            raise ValueError("An incomplete cache transaction has lost its original directory")
        names_and_hashes(output, before)
        for name in before:
            if identity(output / name) != old_ids[name]:
                raise ValueError(f"Active qualification original identity changed: {name}")
        return False
    if exists(progress_next):
        # Only the nonce-bound, uncommitted metadata slot may be discarded.
        file_hash(progress_next, 16_384)
        progress_next.unlink()
    if not progress["parked"]:
        if (progress["members"] or not real_directory(original)
                or not {path.name for path in output.iterdir()} <= before.keys()
                or not {path.name for path in original.iterdir()} <= before.keys()):
            raise ValueError("Unexpected reserved qualification cache files before parking")
        for name, digest in before.items():
            bound_member(output / name, original / name, old_ids[name], digest)
        if record["schemaVersion"] == 4 and not claim_proposal(record, proposal, workspace, after):
            # A normal caller can discard its own unclaimed scratch on failure.
            # Abort only if the original generation never started moving.
            names_and_hashes(original, {})
            names_and_hashes(output, before)
            return False
        names_and_hashes(proposal, after)
        for name in sorted(before, key=lambda member: member != manifest):
            destination()
            transfer_member(output / name, original / name, old_ids[name], before[name])
        progress["parked"] = True
        progress_update(progress_path, progress_next, progress)

    members = progress["members"]
    temporary_names = {name: f".qualification-{record['token']}-{index}.tmp"
                       for index, name in enumerate(sorted(after))}
    manifest_path = output / manifest
    withdrawn = state / "withdrawn-manifest"

    def precommit(temporary):
        # Read back the entire non-manifest tree immediately before the
        # commit marker. The lease serializes cooperating producers.
        for name in after.keys() - {manifest}:
            if identity(output / name) != members[name] or file_hash(output / name, 20_000_000) != after[name]:
                raise ValueError(f"Reserved qualification member changed before commit: {name}")
        destination()
        expected = after.keys() - {manifest}
        if temporary.parent == output:
            expected.add(temporary.name)
        if {path.name for path in output.iterdir()} != expected:
            raise ValueError("Unexpected reserved qualification cache files before publishing the manifest")

    try:
        if not {path.name for path in output.iterdir()} <= after.keys() | set(temporary_names.values()):
            raise ValueError("Unexpected reserved qualification cache files")
        if exists(manifest_path):
            if manifest not in members or not after.keys() <= {path.name for path in output.iterdir()}:
                raise ValueError("Unowned or incomplete qualification release manifest")
        elif not exists(withdrawn):
            names_and_hashes(proposal, after)
            names_and_hashes(original, before)
        for name in sorted(name for name in after if name != manifest) + [manifest]:
            destination()
            temporary, target = output / temporary_names[name], output / name
            if name == manifest and exists(withdrawn):
                temporary = withdrawn
            if name not in members:
                if exists(target):
                    raise ValueError(f"Unowned reserved qualification cache member: {name}")
                if not exists(temporary):
                    with temporary.open("xb"):
                        pass
                # This nonce-bound slot is empty until its ID is durable. A copy
                # interrupted after that point can be recreated only on that inode.
                file_hash(temporary, 0)
                members[name] = identity(temporary)
                progress_update(progress_path, progress_next, progress)
            if not exists(target):
                if not exists(temporary) or identity(temporary) != members[name]:
                    raise ValueError(f"Unowned staging copy: {name}")
                if file_hash(temporary, 20_000_000) != after[name]:
                    recreate_copy(proposal / name, temporary, members[name], after[name])
            transfer_member(temporary, target, members[name], after[name],
                            (lambda: precommit(temporary)) if name == manifest else None)
        destination()
        names_and_hashes(output, after)
        for name in after:
            if identity(output / name) != members[name]:
                raise ValueError(f"Reserved qualification member identity changed after commit: {name}")
    except (OSError, ValueError):
        if (real_directory(output) and identity(output) == record["destination"]
                and manifest in members and exists(manifest_path)
                and identity(manifest_path) == members[manifest]):
            # Keep the exact owned commit marker and its inherited access for a
            # retry. Other members and the caller's changes remain untouched.
            transfer_member(manifest_path, withdrawn, members[manifest], after[manifest])
        raise

    if exists(proposal):
        remove_verified_generation(proposal, after)
    if exists(original):
        remove_verified_generation(original, before)
    return True


def start_delivery(record, output, generation, workspace, state):
    before = record.get("previous")
    if before:
        names_and_hashes(output, before)
        bound_history(output, record["history"], record["historySha256"])
    elif not real_directory(output) or any(output.iterdir()):
        raise ValueError("Qualification cache publication lost its vacant destination")
    after = member_map(record["proposed"])
    names_and_hashes(generation, after)
    intent = {"schemaVersion": 4, "output": output.name, "destination": identity(output),
              "token": secrets.token_hex(16), "proposed": after, "previous": before,
              "previousMembers": {name: identity(output / name) for name in before or {}},
              "history": record.get("history"), "historySha256": record.get("historySha256"),
              "generation": generation.name, "generationIdentity": identity(generation)}
    pending = Path(tempfile.mkdtemp(prefix="delivery-intent-", dir=workspace))
    durable_record(pending / "intent.json", intent)
    durable_record(pending / "progress.json", {
        "intentSha256": file_hash(pending / "intent.json", 16_384), "parked": False, "members": {},
    })
    (pending / "original").mkdir()
    # Expose an authenticated recovery path before moving any proposal bytes.
    # A crash while preparing this shell can leave only small metadata files.
    if exists(state):
        raise ValueError("An unrecognized qualification cache intent occupies the destination")
    pending.rename(state)


def recover_legacy_proposal(output, workspace, state):
    if not real_directory(output):
        return
    matches = []
    for pending in sorted(workspace.glob("delivery-*")):
        if (not re.fullmatch("delivery-[a-zA-Z0-9_]{8}", pending.name)
                or not real_directory(pending) or not exists(pending / "proposal")):
            continue
        try:
            body = read_record(pending / "intent.json")
            record = json.loads(body)
        except (OSError, ValueError):
            continue  # Unrelated staging remnants are neither claims nor ours to remove.
        if (not isinstance(record, dict) or record.get("schemaVersion") != 3
                or record.get("output") != output.name or record.get("destination") != identity(output)):
            continue
        before, after, old_ids = delivery_members(record, output)
        # The reserved directory can survive many generations. Establish that
        # this journal still owns the active members before opening stale files.
        if {path.name for path in output.iterdir()} != before.keys():
            continue
        if any(identity(output / name) != old_ids[name] for name in before):
            continue
        names_and_hashes(output, before)
        verify_delivery_history(record, output, before)
        expected = {"intent.json", "progress.json", "original", "proposal"}
        progress = delivery_progress(pending / "progress.json", body, after)
        if ({member.name for member in pending.iterdir()} != expected
                or progress["parked"] or progress["members"]):
            raise ValueError("Unowned pending legacy qualification cache delivery")
        names_and_hashes(pending / "proposal", after)
        names_and_hashes(pending / "original", {})
        matches.append(pending)
    if len(matches) > 1:
        raise ValueError("Ambiguous pending legacy qualification cache deliveries")
    if matches:
        matches[0].rename(state)


def validate_delivery_directory(state, record):
    allowed = {"intent.json", "progress.json", "original", "proposal", "withdrawn-manifest",
               f".progress-{record.get('token')}.json"}
    if not real_directory(state) or not {member.name for member in state.iterdir()} <= allowed:
        raise ValueError("Unowned in-place qualification cache directory")


def replay_legacy_reservation(record, output, workspace, state):
    replay = state / "delivery"
    if not exists(replay):
        if recover_reserved_legacy(record, output, workspace):
            return
        start_delivery(record, output, workspace / record["generation"], workspace, replay)
    if not real_directory(replay):
        raise ValueError("Unowned replay of a legacy qualification reservation")
    body = read_record(replay / "intent.json")
    replacement = json.loads(body)
    if (replacement.get("schemaVersion") != 4
            or any(replacement[key] != record[key] for key in ("output", "destination", "generation", "proposed"))
            or replacement["previous"] is not None):
        raise ValueError("Legacy reservation replay changed its original proposal")
    validate_delivery_directory(replay, replacement)
    if not finish_delivery(replacement, body, output, workspace, replay):
        raise ValueError("Legacy reservation lost its exact original proposal")


def recover(output, workspace, state):
    if not exists(state):
        recover_legacy_proposal(output, workspace, state)
        if not exists(state):
            return False
    if not real_directory(state):
        raise ValueError("Unowned qualification cache rotation directory")
    intent = state / "intent.json"
    original = state / "original"
    body = read_record(intent)
    record = json.loads(body)
    files = {member.name for member in state.iterdir()}
    completed = True
    if record.get("schemaVersion") in (3, 4):
        validate_delivery_directory(state, record)
        completed = finish_delivery(record, body, output, workspace, state)
    elif record.get("schemaVersion") == 2:
        if not files <= {"intent.json", "delivery"}:
            raise ValueError("Unexpected parked files in a reserved cache delivery")
        replay_legacy_reservation(record, output, workspace, state)
    else:
        if not files <= {"intent.json", "original"}:
            raise ValueError("Unowned qualification cache rotation directory")
        before, after, generation = bound_intent(record, output, workspace)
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
    if not completed and exists(settled / "original"):
        (settled / "original").rmdir()
    (settled / "intent.json").unlink()
    if record.get("schemaVersion") in (3, 4):
        (settled / "progress.json").unlink()
    if (settled / "delivery").exists():
        replay = settled / "delivery"
        (replay / "progress.json").unlink()
        (replay / "intent.json").unlink()
        replay.rmdir()
    settled.rmdir()
    settled_root.rmdir()
    return completed


def run(mode, target):
    output = Path(target)
    if not output.is_absolute() or not real_directory(output.parent):
        raise ValueError("Qualification cache requires a real parent directory")
    workspace = output.parent / "node_modules"
    if not real_directory(workspace):
        raise ValueError("Qualification cache requires a real private staging namespace")
    state = workspace / (output.name + ".advance-v2")
    with lease(workspace / (output.name + ".advance.lock"), wait=mode in ("prepare", "ensure")):
        recover(output, workspace, state)
        if mode in ("prepare", "recover"):
            return
        record = json.loads(sys.stdin.buffer.read(16_385))
        if mode in ("ensure", "publish"):
            if (record.keys() != {"generation", "proposed"}
                    or not re.fullmatch(r"\.markdown-quality-release-[A-Za-z0-9_-]+", record["generation"])):
                raise ValueError("Invalid qualification cache publication")
            generation = workspace / record["generation"]
            after = member_map(record["proposed"])
            names_and_hashes(generation, after)
            if not exists(output):
                output.mkdir()
            elif mode == "ensure" and real_directory(output) and any(output.iterdir()):
                # The caller must reopen every byte, including a competing
                # writer's winning manifest, against the fresh pack inputs.
                return
            start_delivery(record, output, generation, workspace, state)
            if not recover(output, workspace, state):
                raise ValueError("Qualification cache publication lost its original proposal")
            return
        if mode != "rotate":
            raise ValueError("Unknown qualification cache operation")
        before, after, generation = bound_intent(record, output, workspace)
        names_and_hashes(output, before)
        names_and_hashes(generation, after)
        start_delivery(record, output, generation, workspace, state)
        if not recover(output, workspace, state):
            raise ValueError("Qualification cache rotation lost its exact proposal")


if __name__ == "__main__":
    run(*sys.argv[1:])
