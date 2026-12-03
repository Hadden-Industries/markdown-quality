# SPDX-License-Identifier: AGPL-3.0-only
"""Verify producer inputs and keep their extraction and command evidence private."""

import hashlib
import json
import pathlib
import shutil
import stat
import subprocess
import tarfile
import zipfile
from urllib.parse import urlparse


ROOT = pathlib.Path(__file__).resolve().parents[1]


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def require_sha256(path, expected):
    if not path.is_file() or path.is_symlink() or sha256(path) != expected:
        raise ValueError(f'Original input integrity failure: {path.name}')


def verified_inputs(directory, specs):
    """Open only explicitly pinned archives from the supplied input directory."""
    paths = {}
    records = []
    for role, spec in specs.items():
        name = spec.get('file') or pathlib.PurePosixPath(urlparse(spec['url']).path).name
        path = directory / name
        require_sha256(path, spec['sha256'])
        paths[role] = path
        records.append({'role': role, 'file': name, 'url': spec['url'],
                        'sha256': spec['sha256'], 'bytes': path.stat().st_size})
    return paths, records


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n',
                    encoding='utf-8', newline='\n')


def member_parts(name):
    parts = pathlib.PurePosixPath(name).parts
    if not parts or any(part in ('..', '.', '') or any(c in part for c in '/\\:') for part in parts):
        raise ValueError(f'Invalid archive member path: {name}')
    return parts


def copy_member(output, parts, contents, size, seen):
    key = '/'.join(parts).casefold()
    if key in seen or len(seen) >= 30_000 or size > 200_000_000:
        raise ValueError(f'Archive member collision or resource bound: {key}')
    seen.add(key)
    destination = output.joinpath(*parts)
    if not destination.resolve().is_relative_to(output):
        raise ValueError(f'Archive member escapes its private output: {key}')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open('xb') as stream:
        shutil.copyfileobj(contents, stream)


def extract_tar(path, output, root, prefix=(), file_name=None, *, omit_test_links=False,
                payload_roots=None):
    """Extract regular files from a verified archive without running its installer."""
    seen = set()
    total = 0
    with tarfile.open(path, 'r|*') as archive:
        for member in archive:
            parts = member_parts(member.name)
            if parts[0] != root:
                raise ValueError(f'Unexpected archive root: {member.name}')
            if parts[1:1 + len(prefix)] != prefix or member.isdir():
                continue
            relative = parts[1 + len(prefix):]
            if payload_roots and relative and relative[0] not in payload_roots:
                continue
            if omit_test_links and member.issym() and 'testdata' in relative[:-1]:
                continue
            if file_name:
                if parts[-1] != file_name or parts[1:-1] != prefix:
                    continue
                relative = (file_name,)
            if not relative or not member.isfile():
                raise ValueError(f'Expected a regular archive member: {member.name}')
            total += member.size
            if total > 1_000_000_000:
                raise ValueError(f'Archive resource bound: {path.name}')
            with archive.extractfile(member) as content:
                copy_member(output, relative, content, member.size, seen)
    if not seen:
        raise ValueError(f'No eligible files in {path.name}')


def extract_zip(path, output, root=None, file_name=None):
    """Extract a checked Go distribution or a single named runner executable."""
    seen = set()
    total = 0
    with zipfile.ZipFile(path) as archive:
        for member in archive.infolist():
            parts = member_parts(member.filename)
            if root is not None and parts[0] != root:
                raise ValueError(f'Unexpected archive root: {member.filename}')
            if member.is_dir() or (file_name is not None and parts[-1] != file_name):
                continue
            kind = stat.S_IFMT(member.external_attr >> 16)
            if member.create_system == 3 and kind not in (0, stat.S_IFREG):
                raise ValueError(f'Expected a regular archive member: {member.filename}')
            relative = (file_name,) if file_name else parts[1:]
            total += member.file_size
            if not relative or total > 1_000_000_000:
                raise ValueError(f'Archive resource bound: {path.name}')
            with archive.open(member) as content:
                copy_member(output, relative, content, member.file_size, seen)
    if not seen:
        raise ValueError(f'No eligible files in {path.name}')


def run_logged(name, args, cwd, env, logs, *, timeout=900, accepted=(0,)):
    """Retain the command and both original streams, including on failure."""
    argv = [str(arg) for arg in args]
    stdout = logs / f'{name}.stdout'
    stderr = logs / f'{name}.stderr'
    write_json(logs / f'{name}.command.json', {'argv': argv, 'cwd': str(cwd)})
    print(name, flush=True)
    with stdout.open('xb') as output, stderr.open('xb') as error:
        result = subprocess.run(argv, cwd=cwd, env=env, stdout=output,
                                stderr=error, timeout=timeout, check=False)
    write_json(logs / f'{name}.exit.json', {'exitCode': result.returncode})
    if result.returncode not in accepted:
        raise ValueError(f'{name} failed ({result.returncode}): {stderr}')
    return stdout
