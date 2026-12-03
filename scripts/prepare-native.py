# SPDX-License-Identifier: AGPL-3.0-only
"""Repack frozen native assets; no upstream installer is executed."""
import argparse, hashlib, io, json, os, pathlib, secrets, stat, sys, tarfile, zipfile

# Status records and authored metadata must not inherit Windows text translation.
sys.stdout.reconfigure(encoding='utf-8', newline='\n')
root = pathlib.Path(__file__).resolve().parent.parent
VOCABULARY = json.loads((pathlib.Path(__file__).resolve().parent / 'native-evidence-contract.json').read_text(encoding='utf-8'))
manifest = json.loads((root / 'scripts/legacy-native-tool-manifest.json').read_text(encoding='utf-8'))
expected_executables = {'win32-x64': 'bin/snapper-fmt.exe', 'linux-x64': 'bin/snapper-fmt'}


def redirected(info):
    return bool(getattr(info, 'st_file_attributes', 0) & getattr(stat, 'FILE_ATTRIBUTE_REPARSE_POINT', 0))


def owned_directory(path, *, create=False):
    if create:
        path.mkdir(exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or redirected(info) or path.resolve(strict=True) != path:
        raise ValueError(f'Unexpected or redirected native package directory: {path.name}')
    return info


def owned_member(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode) or redirected(info) or info.st_nlink != 1:
        raise ValueError(f'Unexpected or redirected native package member: {path.name}')
    return info


def stage_members(key, executable, files, component):
    packages = root / 'packages'
    package = packages / key
    binary_dir = package / 'bin'
    directories = {path: owned_directory(path, create=True) for path in (packages, package, binary_dir)}
    payloads = {executable: files[pathlib.PurePosixPath(executable).name],
                **{name: data for name, data in files.items() if name != pathlib.PurePosixPath(executable).name},
                'LICENSE': (root / 'LICENSE').read_bytes(),
                'component.json': (json.dumps(component, ensure_ascii=False, indent=2) + '\n').encode('utf-8')}
    expected = {package / name: owned_member(package / name) for name in payloads}
    for name, data in payloads.items():
        target = package / name
        temporary = target.parent / f'.prepare-native-{secrets.token_hex(16)}.tmp'
        created = None
        try:
            if any(not os.path.samestat(info, owned_directory(path)) for path, info in directories.items()):
                raise ValueError('Native package directory changed during preparation')
            with temporary.open('xb') as writer:
                created = os.fstat(writer.fileno())
                writer.write(data)
                writer.flush()
                os.fsync(writer.fileno())
            if not os.path.samestat(created, owned_member(temporary)):
                raise ValueError('Native package staging member changed')
            if name == executable:
                temporary.chmod(0o755)
            before, current = expected[target], owned_member(target)
            if ((before is None) != (current is None) or
                    (before is not None and (not os.path.samestat(before, current) or before.st_mtime_ns != current.st_mtime_ns)) or
                    any(not os.path.samestat(info, owned_directory(path)) for path, info in directories.items()) or
                    not os.path.samestat(created, owned_member(temporary))):
                raise ValueError('Native package destination changed during preparation')
            os.replace(temporary, target)
        finally:
            if created is not None:
                made = owned_member(temporary)
                if made is not None and os.path.samestat(created, made):
                    temporary.unlink()


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--archives', type=pathlib.Path, required=True)
args = parser.parse_args()
if (manifest['schemaVersion'] not in (1, 2) or
        set(manifest['platforms']) != expected_executables.keys() or
        any(spec['executable'] != expected_executables[key] for key, spec in manifest['platforms'].items())):
    raise ValueError('Unsupported native package layout')
for key, spec in manifest['platforms'].items():
    archive_path = args.archives / (VOCABULARY['platformArchives'][key])
    with archive_path.open('rb') as archive_input:
        archive_bytes = archive_input.read(40_000_001)
    if len(archive_bytes) > 40_000_000:
        raise ValueError('Archive size limit exceeded')
    if hashlib.sha256(archive_bytes).hexdigest() != spec['archiveSha256']:
        raise ValueError('Upstream archive digest mismatch: ' + key)
    if manifest['schemaVersion'] == 2:
        required = {*VOCABULARY['baseMembers'], pathlib.PurePosixPath(spec['executable']).name}
        if manifest['build'].get('rightsSupplement'):
            required.update(VOCABULARY['supplementMembers'])
        if set(spec['files']) != required:
            raise ValueError('Incomplete controlled native manifest')
        files = {}
        if key.startswith('win'):
            with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
                entries = archive.infolist()
                if len(entries) != len(required) or {x.filename for x in entries} != required or sum(x.file_size for x in entries) > 100_000_000:
                    raise ValueError('Controlled archive contents/resource mismatch')
                for member in entries:
                    kind = stat.S_IFMT(member.external_attr >> 16)
                    if member.is_dir() or (member.create_system == 3 and kind not in (0, stat.S_IFREG)):
                        raise ValueError('Expected regular controlled archive member')
                    files[member.filename] = archive.read(member)
        else:
            with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode='r:xz') as archive:
                entries = archive.getmembers()
                if len(entries) != len(required) or {x.name for x in entries} != required or sum(x.size for x in entries) > 100_000_000:
                    raise ValueError('Controlled archive contents/resource mismatch')
                for member in entries:
                    if not member.isfile():
                        raise ValueError('Expected regular controlled archive member')
                    files[member.name] = archive.extractfile(member).read()
        if any(hashlib.sha256(data).hexdigest() != spec['files'][name] for name, data in files.items()):
            raise ValueError('Controlled evidence digest mismatch')
        binary_name = pathlib.PurePosixPath(spec['executable']).name
        if spec['files'][binary_name] != spec['sha256']:
            raise ValueError('Controlled executable identity mismatch')
        if manifest['build'].get('rightsSupplement'):
            if (hashlib.sha256(files['rights-evidence.json']).hexdigest() != manifest['build']['rightsSupplementSha256']
                    or json.loads(files['rights-evidence.json']) != manifest['build']['rightsSupplement']):
                raise ValueError('Repack rights supplement identity mismatch')
        component = {'schemaVersion': 2, 'upstream': manifest['source'], 'asset': spec,
                     'build': manifest['build'], 'repackedFiles': {spec['executable']: spec['sha256'], **spec['files']},
                     'nativeTransitiveRights': manifest['build']['rights']}
        stage_members(key, spec['executable'], files, component)
        print(json.dumps({'platform': key, 'sha256': spec['sha256']}))
        continue
    if key.startswith('win'):
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
            entries = archive.infolist()
            if len(entries) > 16 or sum(i.file_size for i in entries) > 100_000_000:
                raise ValueError('Archive resource limit exceeded')
            for name in ('snapper-fmt.exe', 'LICENSE'):
                member = archive.getinfo(name)
                member_type = stat.S_IFMT(member.external_attr >> 16)
                if member.is_dir() or (member.create_system == 3 and member_type not in (0, stat.S_IFREG)):
                    raise ValueError('Expected regular archive members')
            data = archive.read('snapper-fmt.exe')
            notice = archive.read('LICENSE')
    else:
        with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode='r:xz') as archive:
            entries = archive.getmembers()
            if len(entries) > 16 or sum(i.size for i in entries) > 100_000_000:
                raise ValueError('Archive resource limit exceeded')
            prefix = 'snapper-fmt-x86_64-unknown-linux-gnu/'
            if not archive.getmember(prefix + 'snapper-fmt').isfile() or not archive.getmember(prefix + 'LICENSE').isfile():
                raise ValueError('Expected regular archive members')
            data = archive.extractfile(prefix + 'snapper-fmt').read()
            notice = archive.extractfile(prefix + 'LICENSE').read()
    if hashlib.sha256(data).hexdigest() != spec['sha256']:
        raise ValueError('Executable digest mismatch')
    component = {'schemaVersion': 1, 'upstream': manifest['source'], 'asset': spec, 'repackedFiles': {spec['executable']: spec['sha256']}, 'extractor': 'Python ' + sys.version.split()[0] + ' zipfile/tarfile; fixed member reads', 'nativeTransitiveRights': 'pending complete upstream compiled-component inventory before registry release'}
    stage_members(key, spec['executable'], {pathlib.PurePosixPath(spec['executable']).name: data, 'LICENSE.snapper': notice}, component)
    print(json.dumps({'platform': key, 'sha256': spec['sha256']}))
