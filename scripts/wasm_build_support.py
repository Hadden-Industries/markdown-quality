# SPDX-License-Identifier: AGPL-3.0-only
"""Verify producer inputs and keep their extraction and command evidence private."""

import hashlib
import json
import os
import pathlib
import shutil
import stat
import subprocess
import tarfile
import tempfile
import zipfile
from contextlib import contextmanager, suppress
from urllib.parse import urlparse


ROOT = pathlib.Path(__file__).resolve().parents[1]
MAX_ORIGINAL_BYTES = 200_000_000


def require_real_work_parents(work, *, create_parents=False):
    """Check lexical work ancestors before following them to a new directory."""
    for parent in reversed(work.parents):
        if create_parents:
            parent.mkdir(exist_ok=True)
        state = parent.lstat()
        if not _is_real_directory(state):
            raise ValueError(f'Linked or redirected build directory ancestor: {parent}')


def _is_real_directory(state):
    return (stat.S_ISDIR(state.st_mode)
            and not getattr(state, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def exclusive_private_work(work, *, create_parents=False):
    """Create a fresh Windows build root and return its filesystem identity."""
    require_real_work_parents(work, create_parents=create_parents)
    if os.path.lexists(work):
        raise ValueError(f'Build work directory already exists: {work}')
    admission = subprocess.run(
        ['node', '--input-type=module', '-e',
         'import { pathToFileURL } from "node:url";'
         'const [owner, directory] = process.argv.slice(1);'
         'const { createPrivateDirectory } = await import(pathToFileURL(owner));'
         'createPrivateDirectory(directory);', '--',
         str(ROOT / 'src/private-directory.js'), str(work)],
        cwd=ROOT, capture_output=True, timeout=15, creationflags=subprocess.CREATE_NO_WINDOW,
    )
    if admission.returncode:
        detail = admission.stderr.decode('utf-8', errors='replace').strip()[-4096:]
        raise ValueError(f'Private build directory admission failed: {detail or admission.returncode}')
    state = work.lstat()
    if not _is_real_directory(state) or work.resolve(strict=True) != work:
        raise ValueError('Private build root changed or resolved elsewhere')
    return state


@contextmanager
def private_input_staging(work, *, create_parents=False):
    """Stage inputs privately and release an empty owned root after a refusal."""
    identity = exclusive_private_work(work, create_parents=create_parents)
    try:
        with tempfile.TemporaryDirectory(dir=work, prefix='inputs-') as staged:
            yield pathlib.Path(staged)
    except Exception:
        # Preserve the input failure and any existing extraction logs or outputs.
        with suppress(OSError):
            state = work.lstat()
            if (_is_real_directory(state) and os.path.samestat(identity, state)
                    and work.resolve(strict=True) == work and not any(work.iterdir())):
                state = work.lstat()
                if _is_real_directory(state) and os.path.samestat(identity, state):
                    work.rmdir()
        raise


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def require_sha256(path, expected):
    if not path.is_file() or path.is_symlink() or sha256(path) != expected:
        raise ValueError(f'Original input integrity failure: {path.name}')


def verified_inputs(directory, specs, staging):
    """Copy pinned originals into an exclusive, private staging directory owned by the caller."""
    paths = {}
    records = []
    for role, spec in specs.items():
        name = spec.get('file') or pathlib.PurePosixPath(urlparse(spec['url']).path).name
        if not name or name.endswith(('.', ' ')) or any(char in name for char in '/\\:'):
            raise ValueError(f'Expected an original input basename: {name}')
        original = directory / name
        failure = f'Original input integrity failure: {name}'
        try:
            state = original.lstat()
        except FileNotFoundError as error:
            raise ValueError(failure) from error
        if (not stat.S_ISREG(state.st_mode)
                or getattr(state, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError(failure)
        staged = staging / name
        size = 0
        digest = hashlib.sha256()
        with original.open('rb') as source, staged.open('xb') as destination:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                raise ValueError(failure)
            while chunk := source.read(1_048_576):
                size += len(chunk)
                if size > MAX_ORIGINAL_BYTES:
                    raise ValueError(f'Original input exceeds its bound: {name}')
                destination.write(chunk)
                digest.update(chunk)
        if digest.hexdigest() != spec['sha256']:
            raise ValueError(failure)
        paths[role] = staged
        records.append({'role': role, 'file': name, 'url': spec['url'],
                        'sha256': spec['sha256'], 'bytes': size})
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
