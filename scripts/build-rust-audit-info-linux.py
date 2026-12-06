# SPDX-License-Identifier: AGPL-3.0-only
"""Reproduce the Linux receipt extractor on the Windows x64 producer."""

import argparse
import json
import os
import pathlib
import platform
import struct
import tempfile
import tomllib

from wasm_build_support import (ROOT, exclusive_private_work, extract_tar, require_sha256,
                                run_logged, sha256, verified_inputs, write_json)


HOST = 'x86_64-pc-windows-msvc'


def verify_static_elf(path):
    """Verify the pinned ELF is Linux AMD64 data without a shared loader."""
    data = path.read_bytes()
    if data[:6] != b'\x7fELF\x02\x01':
        raise ValueError('Expected a little-endian ELF64 verifier')
    kind, machine = struct.unpack_from('<HH', data, 16)
    if kind not in (2, 3) or machine != 62:
        raise ValueError('Expected an AMD64 ELF executable')
    header_offset, = struct.unpack_from('<Q', data, 32)
    header_size, header_count = struct.unpack_from('<HH', data, 54)
    for index in range(header_count):
        base = header_offset + index * header_size
        segment_type, = struct.unpack_from('<I', data, base)
        if segment_type == 3:
            raise ValueError('The Linux extractor has a dynamic interpreter')
        if segment_type == 2:
            offset, = struct.unpack_from('<Q', data, base + 8)
            length, = struct.unpack_from('<Q', data, base + 32)
            if any(struct.unpack_from('<q', data, record)[0] == 1
                   for record in range(offset, offset + length, 16)):
                raise ValueError('The Linux extractor needs a shared library')


def build(inputs):
    pin_path = ROOT / 'scripts/snapper-rust-audit-info.json'
    pin = json.loads(pin_path.read_bytes())
    wasm = json.loads((ROOT / 'scripts/snapper-wasm-build.json').read_bytes())
    native = json.loads((ROOT / 'assets/native-build.json').read_bytes())
    if pin['version'] != wasm['rustAuditInfoVersion']:
        raise ValueError('Extractor versions differ between platform roles')
    expected = pin['executables']['linux-x64']
    target = expected['target']
    source = native['auditExtractor']
    components = (
        ('rustc', 'rustc', HOST),
        ('cargo', 'cargo', HOST),
        ('hostStd', 'rust-std', HOST),
        ('linuxStd', 'rust-std', target),
    )
    work = pathlib.Path(pin['canonicalWorkDirectory'])
    exclusive_private_work(work)
    logs = work / 'logs'
    rust, extractor = work / 'rust', work / 'extractor'
    with tempfile.TemporaryDirectory(dir=work, prefix='inputs-') as staged:
        staging = pathlib.Path(staged)
        channel, channel_records = verified_inputs(inputs, {'channel': wasm['rustChannel']}, staging)
        packages = tomllib.loads(channel['channel'].read_text(encoding='utf-8'))['pkg']
        specs = {'crate': source}
        for role, name, triple in components:
            package = packages[name]
            if package['git_commit_hash'] != native['rustSourceCommit']:
                raise ValueError('Unexpected Rust component source revision')
            component = package['target'][triple]
            specs[role] = {'url': component['xz_url'], 'sha256': component['xz_hash']}
        if specs['linuxStd'] != pin['linuxTargetLibrary']:
            raise ValueError('Pinned Linux standard library differs from the Rust channel')
        originals, records = verified_inputs(inputs, specs, staging)
        logs.mkdir()
        for role, name, triple in components:
            label = f"{name}-{native['rust']}-{triple}"
            prefix = (f'{name}-{triple}' if name == 'rust-std' else name,)
            extract_tar(originals[role], rust, label, prefix,
                        payload_roots=('bin', 'lib', 'libexec', 'share', 'etc'))
        extract_tar(originals['crate'], extractor, f"rust-audit-info-{pin['version']}")
    require_sha256(extractor / 'Cargo.lock', pin['lockSha256'])
    revision = json.loads((extractor / '.cargo_vcs_info.json').read_bytes())
    if revision['git']['sha1'] != source['sourceCommit']:
        raise ValueError('Unexpected rust-audit-info crate source revision')

    temp = work / 'temp'
    temp.mkdir()
    env = {key: value for key, value in os.environ.items()
           if not key.upper().startswith(('CARGO_', 'RUST', 'WASM_BINDGEN_'))}
    env.update(PATH=os.pathsep.join(map(str, (rust / 'bin', env['PATH']))),
               CARGO_HOME=str(work / 'cargo-home'), CARGO_TARGET_DIR=str(work / 'target'),
               RUSTC=str(rust / 'bin/rustc.exe'), TEMP=str(temp), TMP=str(temp))
    linker = rust / 'lib/rustlib' / HOST / 'bin/rust-lld.exe'
    flags = (f'--remap-path-prefix={work}=/rust-audit-build',
             f'-Clinker={linker}', '-Clinker-flavor=ld.lld', '-Clink-self-contained=yes',
             '-Ctarget-feature=+crt-static', '-Cstrip=symbols')
    env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join(flags)
    cargo = rust / 'bin/cargo.exe'
    rustc = run_logged('rust-version', [rust / 'bin/rustc.exe', '--version', '--verbose'],
                       extractor, env, logs).read_text(encoding='utf-8')
    if f"commit-hash: {native['rustSourceCommit']}" not in rustc.splitlines():
        raise ValueError('Unexpected Rust compiler source revision')
    run_logged('linker-version', [linker, '-flavor', 'gnu', '--version'], extractor, env, logs)
    metadata_file = run_logged(
        'target-metadata', [cargo, 'metadata', '--locked', '--format-version', '1',
                            '--filter-platform', target], extractor, env, logs)
    metadata = json.loads(metadata_file.read_bytes())
    if any('custom-build' in entry['kind'] for pkg in metadata['packages'] for entry in pkg['targets']):
        raise ValueError('Unexpected build script in the locked extractor graph')
    run_logged('cross-build-extractor', [cargo, 'build', '--locked', '--release', '--target', target],
               extractor, env, logs)
    require_sha256(extractor / 'Cargo.lock', pin['lockSha256'])
    executable = work / 'target' / target / 'release' / expected['file']
    require_sha256(executable, expected['sha256'])
    verify_static_elf(executable)
    write_json(work / 'cross-build-evidence.json', {
        'version': pin['version'], 'target': target, 'hostTarget': HOST,
        'source': source, 'lockSha256': pin['lockSha256'], 'pinSha256': sha256(pin_path),
        'compilerSourceCommit': native['rustSourceCommit'], 'originals': channel_records + records,
        'linkerSha256': sha256(linker), 'rustflags': flags,
        'producerSha256': sha256(pathlib.Path(__file__)),
        'executable': {**expected, 'bytes': executable.stat().st_size},
        'elf': {'class': 'ELF64', 'machine': 'AMD64', 'interpreter': None, 'neededLibraries': []},
        'linuxExecution': 'deferred',
    })
    print(executable, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs', type=pathlib.Path, required=True)
    args = parser.parse_args()
    if platform.system() != 'Windows' or platform.machine() != 'AMD64':
        parser.error('This recipe reproduces the Linux binary on Windows x64.')
    build(args.inputs.resolve())


if __name__ == '__main__':
    main()
