# SPDX-License-Identifier: AGPL-3.0-only
"""Create one bounded deterministic transport ZIP, excluding diagnostic copies."""
import hashlib
import json
import pathlib
import stat
import sys
import zipfile


AUDITED_FORMATTER_MEMBER = "formatter/logs/rust-audit-final.stdout"


def verify_formatter_audit(root, original, info):
    receipt = root / "formatter" / "build-evidence.json"
    observed = receipt.lstat()
    if (not stat.S_ISREG(observed.st_mode) or observed.st_nlink != 1
            or receipt.resolve(strict=True) != receipt or observed.st_size > 65_536
            or info.st_size > 8_388_608):
        raise ValueError("Invalid formatter audit transport original")
    with receipt.open("rb") as reader:
        build = json.loads(reader.read(65_537))
    record = build["files"]["rustAudit"]
    if (build.get("qualifiedArtifacts") is not True or build.get("sbomChainPassed") is not True
            or record["bytes"] != info.st_size):
        raise ValueError("Unqualified formatter audit transport original")
    with original.open("rb") as reader:
        if hashlib.file_digest(reader, "sha256").hexdigest() != record["sha256"]:
            raise ValueError("Formatter audit transport digest differs from its producer receipt")


def pack(source, destination, maximum):
    root = pathlib.Path(source).resolve(strict=True)
    if not root.is_dir():
        raise ValueError("Artifact source must be a directory")
    entries, total = [], 0
    for path in sorted(root.rglob("*")):
        if (path.is_symlink() or path.is_junction()
                or not path.resolve().is_relative_to(root)):
            raise ValueError("Redirected artifact member")
        info = path.lstat()
        if stat.S_ISDIR(info.st_mode):
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("Unsupported artifact member")
        name = path.relative_to(root).as_posix()
        parts = {part.casefold() for part in path.relative_to(root).parts}
        if (len(name) > 512 or path.suffix.casefold() == ".log"
                or parts & {"node_modules", "diagnostics"}):
            raise ValueError("Artifact has no admitted transport purpose")
        if "logs" in parts:
            if name != AUDITED_FORMATTER_MEMBER:
                raise ValueError("Artifact has no admitted transport purpose")
            verify_formatter_audit(root, path, info)
        total += info.st_size
        entries.append((path, name, info))
        if len(entries) > 4096 or total > maximum:
            raise ValueError("Artifact transport budget exceeded")
    if not entries:
        raise ValueError("Empty artifact transport")
    with zipfile.ZipFile(destination, "x", compression=zipfile.ZIP_STORED) as output:
        for path, name, before in entries:
            entry = zipfile.ZipInfo(name, date_time=(2000, 1, 1, 0, 0, 0))
            permissions = 0o755 if before.st_mode & 0o111 else 0o644
            entry.external_attr = (stat.S_IFREG | permissions) << 16
            written = 0
            with path.open("rb") as reader, output.open(entry, "w", force_zip64=True) as writer:
                while block := reader.read(65536):
                    written += len(block)
                    if written > before.st_size:
                        raise ValueError("Artifact grew during packing")
                    writer.write(block)
            after = path.lstat()
            if ((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns)
                    != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns)):
                raise ValueError("Artifact input changed during packing")


if __name__ == "__main__":
    pack(sys.argv[1], sys.argv[2], int(sys.argv[3]))
