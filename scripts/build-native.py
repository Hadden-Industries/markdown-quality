# SPDX-License-Identifier: AGPL-3.0-only
"""Owned hosted build; no registry credentials, installers, or local tool setup.

The embedded graph is conservative stable-Cargo metadata, not proof of exact
linker reachability. License harvest and Rust runtime coverage are separate.
Outputs require independent rights review and runtime qualification before use.
"""
import argparse
import hashlib
import io
import json
import os
import pathlib
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tomllib
import urllib.request
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
VOCABULARY = json.loads((pathlib.Path(__file__).resolve().parent / 'native-evidence-contract.json').read_text(encoding='utf-8'))
CONFIG = json.loads((ROOT / 'assets/native-build.json').read_text(encoding='utf-8'))
BUILD_CONFIGS = ('assets/native-build.json', 'scripts/native-build-next.json')
MAX_TEXT = 32_000_000


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path, limit=MAX_TEXT):
    with pathlib.Path(path).open('rb') as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError('Input exceeds evidence bound: ' + str(path))
    return data


def describe_config(name):
    """Inspect an authored build input without acquiring tools or changing selection."""
    if name not in BUILD_CONFIGS:
        raise ValueError('Unknown native build configuration')
    path = ROOT / name
    if any(p.is_symlink() for p in (path, path.parent)):
        raise ValueError('Linked native build configuration')
    data = read(path, 100_000)
    if b'\r' in data:
        raise ValueError('Authored build configuration must use LF before hashing')
    value = json.loads(data)
    if value.get('schemaVersion') != 1 or not re.fullmatch(r'[0-9a-f]{40}', value.get('sourceCommit', '')):
        raise ValueError('Invalid native build configuration identity')
    if name == BUILD_CONFIGS[1] and not re.fullmatch(r'\d+\.\d+\.\d+', value.get('snapperVersion', '')):
        raise ValueError('Candidate build must declare its Snapper version')
    return value, {'config': name, 'sourceCommit': value['sourceCommit'], 'configSha256': digest(data)}


def project_native_workflow(source):
    """Expose the reviewed source allowlist as literal, checked checkout pins."""
    start = '      # native-source-checkouts:start\n'
    end = '      # native-source-checkouts:end\n'
    if source.count(start) != 1 or source.count(end) != 1:
        raise ValueError('Missing or ambiguous native checkout projection markers')
    prefix, _, remaining = source.partition(start)
    if end not in remaining:
        raise ValueError('Native checkout projection markers are out of order')
    _, _, suffix = remaining.partition(end)
    # The action catalog owns the release comment. Carry it with the literal SHA.
    checkout = re.search(
        r'(?m)^      - uses: (actions/checkout@[0-9a-f]{40}(?:[ \t]+#[^\r\n]*)?)$',
        prefix)
    if checkout is None:
        raise ValueError('Missing pinned repository checkout action')
    steps = []
    for name in BUILD_CONFIGS:
        config, _ = describe_config(name)
        steps.append(f'      - name: Check out native source for {name}\n'
                     f"        if: inputs.build-config == '{name}'\n"
                     f'        uses: {checkout.group(1)}\n'
                     '        with:\n'
                     '          repository: TurtleTech-ehf/snapper\n'
                     f"          ref: {config['sourceCommit']}\n"
                     '          path: native-source\n'
                     '          persist-credentials: false\n')
    return prefix + start + ''.join(steps) + end + suffix


def serialize_cargo_notices(path, facts=None, raw_evidence=None):
    """Repair cargo-about's repeated boolean doctest fields, refusing ambiguity.

    cargo-about 0.9.2 flattens Cargo targets with a repeated doctest field.
    Only identical booleans at that known field are redundant. Other duplicate
    names, differing values and non-JSON constants stop before replacement.
    Notice strings, arrays, component records and licence associations survive.
    """
    source = read(path)
    if raw_evidence is not None:
        pathlib.Path(raw_evidence).write_bytes(source)
    repeated = 0

    def unique_pairs(items):
        nonlocal repeated
        result = {}
        for key, value in items:
            if key in result:
                if key != 'doctest' or type(value) is not bool or value is not result[key]:
                    raise ValueError('Unqualified or conflicting cargo-about duplicate key: ' + key)
                repeated += 1
            result[key] = value
        return result

    def reject_constant(value):
        raise ValueError('Non-JSON cargo-about constant: ' + value)

    notices = json.loads(source.decode('utf-8'), object_pairs_hook=unique_pairs,
                        parse_constant=reject_constant)
    encoded = (json.dumps(notices, indent=2, ensure_ascii=False, allow_nan=False) + '\n').encode('utf-8')
    pathlib.Path(path).write_bytes(encoded)
    if facts is not None:
        facts.update({'sourceSha256': digest(source), 'sourceBytes': len(source),
                      'identicalDoctestDuplicates': repeated, 'sha256': digest(encoded),
                      'licenses': len(notices.get('licenses', [])),
                      'crates': len(notices.get('crates', []))})
    return notices


def run(args, cwd=None, capture=False, timeout=3600):
    result = subprocess.run(args, cwd=cwd, check=True, timeout=timeout,
                            stdout=subprocess.PIPE if capture else None)
    if capture:
        if len(result.stdout) > MAX_TEXT:
            raise ValueError('Command output exceeds evidence bound')
        return result.stdout


def verify_glibc_floor(version_info):
    """Enforce the supported glibc 2.39 floor on the actual Linux executable."""
    _, _, requirements = version_info.partition(b'Version needs section')
    versions = re.findall(rb'\bName:\s+GLIBC_(\S+)', requirements)
    if not versions:
        raise ValueError('No GNU libc version requirements in Linux ELF output')
    for version in versions:
        if version == b'ABI_DT_RELR':  # Available since glibc 2.36.
            continue
        match = re.fullmatch(rb'(\d+)\.(\d+)(?:\.(\d+))?', version)
        if match is None or tuple(int(part or 0) for part in match.groups()) > (2, 39, 0):
            raise ValueError(f'Linux executable requires unsupported GLIBC_{version.decode("ascii", "replace")}')


def acquire_tool(name, spec, directory, suffix):
    request = urllib.request.Request(spec['url'], headers={'User-Agent': 'markdown-quality-native-build'})
    with urllib.request.urlopen(request, timeout=60) as response:
        data = response.read(20_000_001)
    if len(data) > 20_000_000 or digest(data) != spec['sha256']:
        raise ValueError('Tool archive integrity failure: ' + name)
    expected = name + suffix
    if spec['url'].endswith('.zip'):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            entries = archive.infolist()
            if len(entries) > 64 or sum(x.file_size for x in entries) > 100_000_000:
                raise ValueError('Tool archive resource bound')
            members = [x for x in entries if pathlib.PurePosixPath(x.filename).name == expected]
            if len(members) != 1:
                raise ValueError('Tool archive member ambiguity')
            member = members[0]
            kind = stat.S_IFMT(member.external_attr >> 16)
            if member.is_dir() or member.external_attr & 0x10 or (member.create_system == 3 and kind not in (0, stat.S_IFREG)):
                raise ValueError('Tool member is not regular')
            executable = archive.read(member)
    else:
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:*') as archive:
            entries = archive.getmembers()
            if len(entries) > 64 or sum(x.size for x in entries) > 100_000_000:
                raise ValueError('Tool archive resource bound')
            members = [x for x in entries if pathlib.PurePosixPath(x.name).name == expected]
            if len(members) != 1 or not members[0].isfile():
                raise ValueError('Tool archive member ambiguity/type')
            executable = archive.extractfile(members[0]).read()
    destination = directory / expected
    destination.write_bytes(executable)
    destination.chmod(0o755)
    return {'archive': spec, 'executableSha256': digest(executable)}


def notice_files(base):
    """Retain original copyright/notice/license texts, including native subtrees."""
    result = []
    for parent, directories, files in os.walk(base, followlinks=False):
        directories[:] = sorted(d for d in directories if d not in ('.git', 'target')
                                and not (pathlib.Path(parent) / d).is_symlink())
        for name in sorted(files):
            path = pathlib.Path(parent) / name
            if path.is_symlink() or not re.match(r'(?i)^(licen[sc]e|copying|copyright|notice|authors)([.\-_]|$)', name):
                continue
            data = read(path, 2_000_000)
            try:
                text = data.decode('utf-8')
            except UnicodeDecodeError:
                raise ValueError('Non-text notice requires manual qualification: ' + str(path))
            result.append({'path': path.relative_to(base).as_posix(), 'sha256': digest(data), 'text': text})
    return result


def acquire_extractor(directory):
    spec = CONFIG['auditExtractor']
    with urllib.request.urlopen(spec['url'], timeout=60) as response:
        data = response.read(2_000_001)
    if len(data) > 2_000_000 or digest(data) != spec['sha256']:
        raise ValueError('Audit extractor source integrity failure')
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        members = archive.getmembers()
        if len(members) > 32 or sum(x.size for x in members) > 2_000_000:
            raise ValueError('Audit extractor source resource bound')
        seen = set()
        for member in members:
            parts = pathlib.PurePosixPath(member.name).parts
            if (not member.isfile() or not parts or parts[0] != 'rust-audit-info-0.5.4'
                    or any(p in ('..', '.', '') or ':' in p or '\\' in p for p in parts)
                    or member.name in seen):
                raise ValueError('Unexpected extractor source member')
            seen.add(member.name)
            path = directory.joinpath(*parts[1:])
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(archive.extractfile(member).read())
    vcs = json.loads(read(directory / '.cargo_vcs_info.json'))
    if vcs['git']['sha1'] != spec['sourceCommit']:
        raise ValueError('Extractor source revision mismatch')
    return spec


def registry_source(package, locked):
    """Normal Cargo cache archives are verified against the frozen lock, not vendor metadata."""
    base = pathlib.Path(package['manifest_path']).parent
    identity = (package['name'], package['version'], package['source'])
    checksum = locked[identity]['checksum']
    archive_name = package['name'] + '-' + package['version'] + '.crate'
    cache = base.parent.parent.parent / 'cache' / base.parent.name / archive_name
    data = read(cache, 100_000_000)
    if digest(data) != checksum:
        raise ValueError('Cargo cache archive does not match frozen lock')
    source_files = {}
    for path in sorted(base.rglob('*')):
        if path.is_symlink():
            raise ValueError('Registry source symlink requires qualification')
        if path.is_file() and path.name != '.cargo-ok':
            if len(source_files) >= 10000:
                raise ValueError('Registry source file count bound')
            source_files[path.relative_to(base).as_posix()] = digest(read(path))
    return {'sourceArchiveSha256': checksum, 'sourceFileSha256': source_files,
            'sourceArchiveUrl': 'https://static.crates.io/crates/' + package['name'] + '/' + archive_name}


def main():
    """Produce a controlled build with LF authored text and original-byte inventories."""
    global CONFIG
    sys.stdout.reconfigure(encoding='utf-8', newline='\n')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', choices=BUILD_CONFIGS, default=BUILD_CONFIGS[0])
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument('--describe-config', action='store_true')
    modes.add_argument('--check-workflow', action='store_true')
    modes.add_argument('--write-workflow', action='store_true')
    parser.add_argument('--github-output', type=pathlib.Path,
                        help='Write validated checkout identity for --describe-config')
    parser.add_argument('--platform', choices=CONFIG['tools'])
    parser.add_argument('--source', type=pathlib.Path)
    parser.add_argument('--output', type=pathlib.Path)
    parser.add_argument('--raw-evidence', type=pathlib.Path,
                        help='Retain original cargo-about bytes outside recipient output')
    args = parser.parse_args()
    if args.github_output and not args.describe_config:
        parser.error('--github-output requires --describe-config')
    if args.check_workflow or args.write_workflow:
        path = ROOT / '.github/workflows/native.yml'
        source = read(path, 100_000).decode('utf-8')
        projected = project_native_workflow(source)
        if args.check_workflow and projected != source:
            raise ValueError('Native checkout pins drifted; run build-native.py --write-workflow')
        if args.write_workflow and projected != source:
            path.write_bytes(projected.encode('utf-8'))
        print(json.dumps({'workflow': '.github/workflows/native.yml', 'changed': projected != source}))
        return
    CONFIG, identity = describe_config(args.config)
    if args.describe_config:
        if args.github_output:
            with args.github_output.open('a', encoding='utf-8', newline='\n') as stream:
                stream.write('source-commit=' + identity['sourceCommit'] + '\n')
        print(json.dumps(identity))
        return
    if args.github_output or not all((args.platform, args.source, args.output)):
        parser.error('Build mode requires --platform, --source and --output; --github-output is describe-only')
    if os.environ.get('GITHUB_ACTIONS') != 'true':
        raise ValueError('This procedure is restricted to hosted CI')
    source, output = args.source.resolve(), args.output.resolve()
    if run(['git', 'rev-parse', 'HEAD'], source, True).decode().strip() != CONFIG['sourceCommit']:
        raise ValueError('Unexpected native source revision')
    for filename, field in [('Cargo.lock', 'lockSha256'), ('Cargo.toml', 'manifestSha256')]:
        # Git checkout on Windows must preserve the committed LF bytes.
        if digest(read(source / filename)) != CONFIG[field]:
            raise ValueError('Frozen source identity mismatch: ' + filename)
    source_manifest = tomllib.loads(read(source / 'Cargo.toml').decode())
    snapper_version = source_manifest['package']['version']
    if CONFIG.get('snapperVersion', snapper_version) != snapper_version:
        raise ValueError('Declared Snapper version differs from frozen source')
    if source_manifest['features']['default'] != CONFIG['features']:
        raise ValueError('Declared feature set differs from frozen source defaults')
    locked = {(p['name'], p['version'], p.get('source')): p
              for p in tomllib.loads(read(source / 'Cargo.lock').decode())['package']}
    output.mkdir(parents=True, exist_ok=False)
    tools = output.parent / ('native-tools-' + args.platform)
    tools.mkdir(exist_ok=False)
    audit = tools / 'extractor-source'
    audit.mkdir()
    extractor_provenance = acquire_extractor(audit)
    suffix = '.exe' if args.platform.startswith('win') else ''
    spec = CONFIG['tools'][args.platform]
    provenance = {name: acquire_tool(name, spec[name], tools, suffix)
                  for name in ('cargo-auditable', 'cargo-about')}
    os.environ['PATH'] = str(tools) + os.pathsep + os.environ['PATH']
    os.environ['RUSTUP_TOOLCHAIN'] = CONFIG['rust']
    # rustup is the runner's installed tool manager; no downloaded installer runs.
    run(['rustup', 'toolchain', 'install', CONFIG['rust'], '--profile', 'minimal'])
    toolchain = run(['rustc', '--version', '--verbose'], capture=True).decode()
    if not toolchain.startswith('rustc ' + CONFIG['rust'] + ' '):
        raise ValueError('Unexpected Rust toolchain')
    if 'commit-hash: ' + CONFIG['rustSourceCommit'] not in toolchain.splitlines():
        raise ValueError('Unexpected Rust source revision')
    target = spec['target']
    features = ['--no-default-features', '--features', ','.join(CONFIG['features'])]
    metadata = json.loads(run(['cargo', 'metadata', '--locked', '--format-version', '1',
                              '--filter-platform', target, *features], source, True))
    config_path = tools / 'about.toml'
    config_path.write_text('accepted = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", '
                          '"Unicode-3.0", "Unicode-DFS-2016", "Zlib", "BSL-1.0", "CC0-1.0", "Unlicense"]\n'
                          'ignore-dev-dependencies = true\nignore-build-dependencies = false\n'
                          'ignore-transitive-dependencies = false\ntargets = ["' + target + '"]\n'
                          '[webpki-roots]\naccepted = ["MPL-2.0"]\n', encoding='utf-8', newline='\n')
    run([str(tools / ('cargo-about' + suffix)), 'generate', '--locked', '--fail', '--format', 'json',
         '--config', str(config_path), '--manifest-path', str(source / 'Cargo.toml'),
         '--output-file', str(output / 'cargo-notices.json'), '--no-default-features',
         '--features', ' '.join(CONFIG['features'])], source)
    cargo_notice_facts = {}
    if args.raw_evidence is not None:
        args.raw_evidence.parent.mkdir(parents=True, exist_ok=True)
    cargo_notices = serialize_cargo_notices(output / 'cargo-notices.json',
                                           cargo_notice_facts, args.raw_evidence)
    packages = []
    mpl_source = output / 'MPL-SOURCE.tar.xz'
    mpl_packages = [p for p in metadata['packages'] if 'MPL-2.0' in (p.get('license') or '')]
    if [(p['name'], p['version'], p['license']) for p in mpl_packages] != [('webpki-roots', '0.25.4', 'MPL-2.0')]:
        raise ValueError('Changed MPL component set requires new rights qualification')
    with tarfile.open(mpl_source, mode='w:xz') as archive:
        total = 0
        for package in mpl_packages:
            base = pathlib.Path(package['manifest_path']).parent
            for path in sorted(base.rglob('*')):
                if path.is_symlink():
                    raise ValueError('MPL source contains a symlink')
                if path.is_file():
                    data = read(path, 8_000_000)
                    total += len(data)
                    if total > MAX_TEXT:
                        raise ValueError('MPL source resource bound')
                    info = tarfile.TarInfo(package['name'] + '-' + package['version'] + '/' + path.relative_to(base).as_posix())
                    info.size, info.mode, info.mtime = len(data), 0o644, 0
                    archive.addfile(info, io.BytesIO(data))
    notice_sections = [f'Third-party notices for controlled Snapper {snapper_version} build.\n'
                       'Conservative coverage includes build-only dependencies; this does not relicense components.\n'
                       'Unmodified webpki-roots 0.25.4 source is provided in MPL-SOURCE.tar.xz under MPL-2.0.\n'
                       'The wrapper remains AGPL-3.0-only; original native component licenses remain applicable.']
    for package in sorted(metadata['packages'], key=lambda p: (p['name'], p['version'])):
        base = pathlib.Path(package['manifest_path']).parent
        notices = notice_files(base)
        entry = {key: package.get(key) for key in ('name', 'version', 'license', 'source', 'repository')}
        if (package.get('source') or '').startswith('registry+'):
            entry.update(registry_source(package, locked))
        elif package['name'] == 'snapper-fmt' and base == source and package.get('source') is None:
            entry['sourceCommit'] = CONFIG['sourceCommit']
        else:
            raise ValueError('Unqualified non-registry dependency: ' + package['name'])
        entry['notices'] = notices
        packages.append(entry)
        for notice in notices:
            notice_sections.append(f"\n===== {package['name']} {package['version']} / {notice['path']} =====\n{notice['text']}")
    for license in cargo_notices['licenses']:
        names = ', '.join(item['crate']['name'] + ' ' + item['crate']['version'] for item in license['used_by'])
        notice_sections.append(f"\n===== cargo-about: {license['id']} / {names} =====\n{license['text']}")
    sysroot = pathlib.Path(run(['rustc', '--print', 'sysroot'], capture=True).decode().strip())
    runtime = sysroot / 'share/doc/rust/COPYRIGHT-library.html'
    if not runtime.is_file():
        runtime = sysroot / 'share/doc/rustc/COPYRIGHT-library.html'
    if not runtime.is_file():
        raise ValueError('Official Rust standard-library notices missing')
    shutil.copyfile(runtime, output / 'COPYRIGHT-library.html')
    rust_commit = re.search(r'^commit-hash: ([0-9a-f]{40})$', toolchain, re.MULTILINE)
    if rust_commit is None or rust_commit.group(1) != CONFIG['rustSourceCommit']:
        raise ValueError('Rust source revision unavailable')
    runtime_terms = []
    for license_spec in CONFIG['rustRuntimeLicenseInputs']:
        name, url = license_spec['path'], license_spec['url']
        with urllib.request.urlopen(url, timeout=60) as response:
            data = response.read(1_000_001)
        if len(data) > 1_000_000 or digest(data) != license_spec['sha256']:
            raise ValueError('Rust license text integrity/resource failure')
        runtime_terms.append(license_spec)
        notice_sections.append('\n===== Rust runtime / ' + name + ' =====\n' + data.decode('utf-8'))
    # This readable rendering uses LF; inventory text and source hashes retain originals.
    notices_text = ('\n'.join(notice_sections) + '\n').replace('\r\n', '\n').replace('\r', '\n')
    if len(notices_text.encode()) > MAX_TEXT:
        raise ValueError('Notices resource bound')
    (output / 'THIRD-PARTY-NOTICES.txt').write_text(notices_text, encoding='utf-8', newline='\n')
    # Notice/source collection is a cheap preflight; compile only after it passes.
    run(['cargo', 'build', '--locked', '--release', '--manifest-path',
         str(audit / 'Cargo.toml')], audit)
    extractor = audit / ('target/release/rust-audit-info' + suffix)
    run(['cargo', 'auditable', 'build', '--locked', '--profile', CONFIG['profile'],
         '--bin', 'snapper-fmt', '--target', target, *features], source)
    executable = source / 'target' / target / CONFIG['profile'] / ('snapper-fmt' + suffix)
    if args.platform == 'linux-x64':
        version_info = run(['env', 'LC_ALL=C', 'readelf', '--wide',
                            '--version-info', str(executable)], capture=True)
        verify_glibc_floor(version_info)
    binary = read(executable, 100_000_000)
    embedded = json.loads(run([str(extractor), str(executable), '100000000', '8388608'], capture=True))
    shutil.copyfile(source / 'LICENSE', output / 'LICENSE.snapper')
    shutil.copyfile(executable, output / ('snapper-fmt' + suffix))
    def save(name, value):
        """Emit LF JSON before build-evidence hashes the retained file bytes."""
        (output / name).write_text(json.dumps(value, indent=2, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
    save('embedded-dependencies.json', embedded)
    save('component-inventory.json', {'schemaVersion': 1, 'binarySha256': digest(binary),
         'coverage': 'Conservative target-filtered Cargo graph, original nested notices, embedded auditable graph, official Rust runtime notices. Native and system linkage requires independent reconciliation.',
         'packages': packages})
    for filename, field in [('Cargo.lock', 'lockSha256'), ('Cargo.toml', 'manifestSha256')]:
        if digest(read(source / filename)) != CONFIG[field]:
            raise ValueError('Native build changed frozen source inputs')
    expected_files = (set(VOCABULARY['baseMembers']) - {VOCABULARY['selfHashExcluded']}) | {executable.name}
    if {p.name for p in output.iterdir()} != expected_files:
        raise ValueError('Unexpected native build evidence inventory')
    # Absolute runner paths are not part of the recipient inventory.
    save('build-evidence.json', {'schemaVersion': 1, 'status': 'pending independent rights review and platform qualification',
         'configSha256': identity['configSha256'], 'snapperVersion': snapper_version,
         'source': CONFIG['sourceCommit'], 'lockSha256': CONFIG['lockSha256'],
         'manifestSha256': CONFIG['manifestSha256'], 'rust': toolchain,
         'target': target, 'profile': CONFIG['profile'], 'features': CONFIG['features'],
         'tools': provenance, 'extractorSource': extractor_provenance,
         'rustRuntimeLicenseInputs': runtime_terms,
         'githubRun': os.environ['GITHUB_RUN_ID'], 'workflowCommit': os.environ['GITHUB_SHA'],
         'binarySha256': digest(binary),
         'cargoNoticeSerialization': cargo_notice_facts,
         'files': {p.name: digest(read(p, 100_000_000)) for p in sorted(output.iterdir())}})
    # No automatic rights approval or manifest mutation is performed here.
    print(json.dumps({'platform': args.platform, 'binarySha256': digest(binary), 'packages': len(packages)}))


if __name__ == '__main__':
    main()
