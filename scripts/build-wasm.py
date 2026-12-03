# SPDX-License-Identifier: AGPL-3.0-only
"""Build and audit the pinned Snapper WASM and ESM glue in private storage.

Supply the original archives named in snapper-wasm-build.json, native-build.json,
and the pinned Rust channel. Cargo resolves locked dependencies in a private
registry cache. The verified WASM Syft executable comes from build-wasm-syft.py.
The producer makes no changes to the package source or published registry.
"""

import argparse
import json
import os
import pathlib
import platform
import shutil
import tomllib

from wasm_build_support import (ROOT, extract_tar, extract_zip, require_sha256,
                                run_logged, sha256, verified_inputs, write_json)


HOST = 'win32-x64'
AUDIT_CATALOGER = 'cargo-auditable-binary-cataloger'
REGISTRY = 'registry+https://github.com/rust-lang/crates.io-index'


def original_inputs(inputs, config, native):
    """Resolve the compiler and both standard libraries from the pinned channel."""
    channel_paths, records = verified_inputs(inputs, {'rustChannel': config['rustChannel']})
    channel = tomllib.loads(channel_paths['rustChannel'].read_text(encoding='utf-8'))
    host = native['tools'][HOST]['target']
    components = (
        ('rustc', 'rustc', host),
        ('cargo', 'cargo', host),
        ('hostStd', 'rust-std', host),
        ('wasmStd', 'rust-std', config['target']),
    )
    specs = {'snapper': config['sourceArchive'], 'wasmBindgen': config['wasmBindgen'],
             'cargoAuditable': native['tools'][HOST]['cargo-auditable'],
             'cargoAbout': native['tools'][HOST]['cargo-about'],
             'rustAuditInfo': native['auditExtractor']}
    for role, name, target in components:
        package = channel['pkg'][name]
        if package['git_commit_hash'] != native['rustSourceCommit']:
            raise ValueError(f'Unexpected Rust component source: {name}')
        component = package['target'][target]
        if not component['available']:
            raise ValueError(f'Pinned Rust component is unavailable: {role}')
        specs[role] = {'url': component['xz_url'], 'sha256': component['xz_hash']}
    for license in native['rustRuntimeLicenseInputs']:
        basename = pathlib.PurePosixPath(license['path']).name
        specs[f'rustLicense:{basename}'] = {
            **license, 'file': f'Rust-{basename}',
        }
    files, originals = verified_inputs(inputs, specs)
    return files, records + originals, components


def install_verified_inputs(paths, components, config, native, work):
    """Lay out checksum-verified archives without executing setup scripts."""
    source = work / 'candidate-source'
    rust = work / 'rust'
    tools = work / 'tools'
    extractor = work / 'extractor-source'
    extract_tar(paths['snapper'], source, f"snapper-{native['sourceCommit']}")
    extract_tar(paths['rustAuditInfo'], extractor, f"rust-audit-info-{config['rustAuditInfoVersion']}")
    for role, name, target in components:
        label = f"{name}-{native['rust']}-{target}"
        prefix = (f'{name}-{target}' if name == 'rust-std' else name,)
        extract_tar(paths[role], rust, label, prefix,
                    payload_roots=('bin', 'lib', 'libexec', 'share', 'etc'))
    extract_zip(paths['cargoAuditable'], tools, file_name='cargo-auditable.exe')
    extract_tar(paths['wasmBindgen'], tools, paths['wasmBindgen'].name.removesuffix('.tar.gz'),
                file_name='wasm-bindgen.exe')
    extract_tar(paths['cargoAbout'], tools, paths['cargoAbout'].name.removesuffix('.tar.gz'),
                file_name='cargo-about.exe')
    require_sha256(source / 'Cargo.toml', native['manifestSha256'])
    require_sha256(source / 'Cargo.lock', native['lockSha256'])
    vcs = json.loads((extractor / '.cargo_vcs_info.json').read_bytes())
    if vcs['git']['sha1'] != native['auditExtractor']['sourceCommit']:
        raise ValueError('Unexpected Rust audit extractor source')
    return source, rust, tools, extractor


def producer_environment(work, rust, tools):
    env = {key: value for key, value in os.environ.items()
           if not key.upper().startswith(('CARGO_', 'RUST', 'WASM_BINDGEN_', 'SYFT_'))}
    runtime_temp = work / 'subprocess-temp'
    runtime_temp.mkdir()
    env.update(PATH=os.pathsep.join(map(str, (tools, rust / 'bin', env['PATH']))),
               CARGO_HOME=str(work / 'cargo-home'), RUSTC=str(rust / 'bin/rustc.exe'),
               CARGO_TARGET_DIR=str(work / 'candidate-target'),
               TEMP=str(runtime_temp), TMP=str(runtime_temp),
               SYFT_CHECK_FOR_APP_UPDATE='false')
    return env


def component_records(audit, metadata, lock, cargo_home):
    """Reconcile the embedded report to the locked target graph and registry archives."""
    resolved = {(item['name'], item['version']): item for item in metadata['packages']}
    locked = {(item['name'], item['version']): item for item in lock['package']
              if item.get('source') == REGISTRY}
    records = []
    seen = set()
    for package in audit['packages']:
        name, version = key = package['name'], package['version']
        kind = package.get('kind', 'runtime')
        target = resolved.get(key)
        if key in seen or target is None or kind not in ('runtime', 'build'):
            raise ValueError(f'Unreconciled embedded Cargo identity: {name} {version}')
        seen.add(key)
        record = {'name': name, 'version': version, 'kind': kind,
                  'licenseExpression': target['license'], 'root': package.get('root', False)}
        if package['source'] == 'crates.io' and target['source'] == REGISTRY:
            digest = locked[key]['checksum']
            sources = list((cargo_home / 'registry/cache').glob(f'*/{name}-{version}.crate'))
            if len(sources) != 1:
                raise ValueError(f'Verified registry archive unavailable: {name} {version}')
            require_sha256(sources[0], digest)
            record.update(source=REGISTRY, archiveSha256=digest)
        elif record['root'] and package['source'] == 'local' and target['source'] is None:
            record['source'] = 'snapper'
        else:
            raise ValueError(f'Unreconciled embedded Cargo source: {name} {version}')
        records.append(record)
    return records


def inventory_difference(report, records, wasm_sha256):
    """Identify separate missing, unexpected and build-only Cargo observations."""
    if report['source']['version'] != f'sha256:{wasm_sha256}':
        raise ValueError('Syft report source digest differs from the exact module')
    artifacts = report['artifacts']
    observed = {(item['name'], item['version']) for item in artifacts
                if item['type'] == 'rust-crate' and item['foundBy'] == AUDIT_CATALOGER}
    if len(artifacts) != len(observed):
        raise ValueError('Syft returned duplicate or unexpected artifact records')
    expected = {(item['name'], item['version']) for item in records if item['kind'] == 'runtime'}
    build = {(item['name'], item['version']) for item in records if item['kind'] == 'build'}
    return {'expectedRuntime': len(expected), 'expectedBuildOnly': len(build),
            'observedRuntime': len(observed), 'missing': sorted(expected - observed),
            'unexpected': sorted(observed - expected), 'buildOnlyMisclassified': sorted(observed & build)}


def collect_notices(run, source, paths, rust, tools, work, selected_features):
    """Retain the original notice files and the full Cargo report outside the module."""
    notices = work / 'notice-originals'
    notices.mkdir()
    shutil.copyfile(source / 'LICENSE', notices / 'LICENSE.snapper')
    copyright = rust / 'share/doc/rust/COPYRIGHT-library.html'
    if not copyright.is_file():
        copyright = rust / 'share/doc/rustc/COPYRIGHT-library.html'
    shutil.copyfile(copyright, notices / 'COPYRIGHT-library.html')
    for role, path in paths.items():
        if role.startswith('rustLicense:'):
            shutil.copyfile(path, notices / path.name)
    config = notices / 'about.toml'
    config.write_text('accepted = ["MIT", "Apache-2.0", "Unicode-3.0", "Zlib", "Unlicense"]\n'
                      'ignore-dev-dependencies = true\nignore-build-dependencies = false\n'
                      'ignore-transitive-dependencies = false\n'
                      'targets = ["wasm32-unknown-unknown"]\n', encoding='utf-8', newline='\n')
    original = notices / 'cargo-notices.json'
    run('cargo-notices', [tools / 'cargo-about.exe', 'generate', '--locked', '--fail',
                          '--format', 'json', '--config', config, '--no-default-features',
                          '--features', selected_features, '--output-file', original], source)
    return {path.name: {'sha256': sha256(path), 'bytes': path.stat().st_size}
            for path in sorted(notices.iterdir())}


def compact_rust_notices(cargo_notice_path, runtime_license_paths, records, output):
    """Render the notice texts covering the actual embedded runtime crates."""
    runtime = {(item['name'], item['version']) for item in records
               if item.get('kind', 'runtime') == 'runtime' and not item.get('root', False)}
    cargo = json.loads(cargo_notice_path.read_bytes())
    covered = set()
    sections = []
    for license in cargo['licenses']:
        users = {(item['crate']['name'], item['crate']['version']) for item in license['used_by']}
        selected = runtime & users
        if selected:
            covered.update(selected)
            labels = ', '.join(f'{name} {version}' for name, version in sorted(selected))
            sections.append((license['id'], labels, license['text'].rstrip()))
    if covered != runtime:
        raise ValueError(f'Runtime crate notices missing: {sorted(runtime - covered)}')
    for path in runtime_license_paths:
        sections.append((path.name.removeprefix('Rust-'), 'Rust standard library',
                         path.read_text(encoding='utf-8').rstrip()))
    heading = ('Third-party Rust notices for the Snapper WebAssembly module\n'
               '\nSnapper is covered separately by LICENSE.snapper.\n')
    contents = [heading] + [f'{license} ({labels})\n\n{text}' for license, labels, text in sorted(sections)]
    output.write_text('\n\n'.join(contents) + '\n', encoding='utf-8', newline='\n')


def build(inputs, work, verifier):
    config_path = ROOT / 'scripts/snapper-wasm-build.json'
    native_path = ROOT / 'assets/native-build.json'
    verifier_path = ROOT / 'scripts/snapper-wasm-syft.json'
    config = json.loads(config_path.read_bytes())
    native = json.loads(native_path.read_bytes())
    verifier_config = json.loads(verifier_path.read_bytes())
    patch = ROOT / 'scripts/snapper-wasm.patch'
    require_sha256(patch, config['patchSha256'])
    verifier_pin = verifier_config['executables'][HOST]
    require_sha256(verifier, verifier_pin['sha256'])
    paths, originals, components = original_inputs(inputs, config, native)
    work.mkdir(parents=True, exist_ok=False)
    logs = work / 'logs'
    logs.mkdir()
    source, rust, tools, extractor = install_verified_inputs(paths, components, config, native, work)
    env = producer_environment(work, rust, tools)
    syft = tools / verifier_pin['file']
    shutil.copyfile(verifier, syft)
    require_sha256(syft, verifier_pin['sha256'])

    def run(name, args, cwd=work, *, accepted=(0,)):
        return run_logged(name, args, cwd, env, logs, accepted=accepted)

    rustc = rust / 'bin/rustc.exe'
    cargo = rust / 'bin/cargo.exe'
    linker = rust / 'lib/rustlib' / native['tools'][HOST]['target'] / 'bin/rust-lld.exe'
    bindgen = tools / 'wasm-bindgen.exe'
    toolchain = run('rust-version', [rustc, '--version', '--verbose']).read_text(encoding='utf-8')
    if (f"release: {native['rust']}" not in toolchain.splitlines()
            or f"commit-hash: {native['rustSourceCommit']}" not in toolchain.splitlines()):
        raise ValueError('Unexpected compiler identity')
    run('linker-version', [linker, '-flavor', 'wasm', '--version'])
    version = run('bindgen-version', [bindgen, '--version']).read_text(encoding='utf-8').strip()
    if version != f"wasm-bindgen {config['wasmBindgen']['version']}":
        raise ValueError('Unexpected wasm-bindgen identity')
    version = run('syft-wasm-version', [syft, 'version']).read_text(encoding='utf-8')
    if not any(line.startswith('Version:') and line.split(':', 1)[1].strip() == verifier_config['version']
               for line in version.splitlines()):
        raise ValueError('Unexpected WASM Syft identity')
    node_policy = json.loads((ROOT / 'assets/node-support.json').read_bytes())
    version = run('node-version', ['node', '--version']).read_text(encoding='utf-8').strip()
    if version != 'v' + node_policy['reference']:
        raise ValueError('The reference Node release is required for build verification')

    run('git-apply-check', ['git', '-c', 'core.autocrlf=false', 'apply', '--check', patch], source)
    run('git-apply', ['git', '-c', 'core.autocrlf=false', 'apply', patch], source)
    target = config['target']
    features = ','.join(config['features'])
    feature_flags = ['--no-default-features', '--features', features]
    lock = tomllib.loads((source / 'Cargo.lock').read_text(encoding='utf-8'))
    cargo_metadata = run('cargo-target-metadata', [cargo, 'metadata', '--locked',
                         '--format-version', '1', '--filter-platform', target, *feature_flags], source)
    notices = collect_notices(run, source, paths, rust, tools, work, features)
    run('build-rust-audit-info', [cargo, 'build', '--locked', '--release', '--jobs', '4'], extractor)
    rust_audit_info = work / 'candidate-target/release/rust-audit-info.exe'
    linker_flags = (f'--remap-path-prefix={work}=/snapper-build',
                    f"-Clink-arg=--max-memory={config['maxMemoryBytes']}")
    env['CARGO_ENCODED_RUSTFLAGS'] = '\x1f'.join(linker_flags)
    run('cargo-auditable-build', [cargo, 'auditable', 'build', '--locked', '--profile',
                                config['profile'], *feature_flags, '--lib', '--target',
                                target, '--jobs', '4'], source)
    require_sha256(source / 'Cargo.lock', native['lockSha256'])
    require_sha256(source / 'Cargo.toml', native['manifestSha256'])
    raw = work / 'candidate-target' / target / config['profile'] / 'snapper_fmt.wasm'
    output = work / 'candidate-wasm'
    run('wasm-bindgen', [bindgen, '--target', 'web', '--out-dir', output, '--out-name',
                        'snapper', '--no-typescript', raw], source)
    wasm, glue = output / 'snapper_bg.wasm', output / 'snapper.js'
    test = ROOT / 'test/snapper-wasm-bindings.mjs'
    run('bounded-bindings', ['node', test, glue, wasm])
    before = run('raw-module-identity', ['node', test, glue, raw, '--describe'])
    after = run('generated-module-identity', ['node', test, glue, wasm, '--describe'])
    before, after = json.loads(before.read_bytes()), json.loads(after.read_bytes())
    if (before['auditableSectionSha256'] != after['auditableSectionSha256']
            or after['memory']['maximumPages'] != config['maxMemoryBytes'] // 65_536
            or any(item['kind'] == 'memory' for item in after['imports'])):
        raise ValueError('WASM memory declaration or auditable section changed')
    raw_audit = run('rust-audit-raw', [rust_audit_info, raw, '16000000', '8388608'])
    final_audit = run('rust-audit-final', [rust_audit_info, wasm, '16000000', '8388608'])
    if raw_audit.read_bytes() != final_audit.read_bytes():
        raise ValueError('Rust audit inventories differ across wasm-bindgen')
    records = component_records(json.loads(final_audit.read_bytes()),
                                json.loads(cargo_metadata.read_bytes()), lock,
                                work / 'cargo-home')
    roots = [item for item in records if item['root']]
    if len(roots) != 1 or roots[0]['name'] != 'snapper-fmt' or roots[0]['kind'] != 'runtime':
        raise ValueError('Missing expected Snapper package in the embedded graph')
    write_json(work / 'embedded-components.json', records)
    compact = work / 'THIRD_PARTY_RUST_NOTICES.txt'
    compact_rust_notices(work / 'notice-originals/cargo-notices.json',
                         [path for role, path in paths.items() if role.startswith('rustLicense:')],
                         records, compact)
    syft_config = work / 'syft.yaml'
    syft_config.write_text('check-for-app-update: false\n', encoding='utf-8', newline='\n')
    scan_flags = ('--config', syft_config, '--override-default-catalogers',
                  AUDIT_CATALOGER, '-o', 'syft-json')
    syft_report = run('syft-wasm-inventory', [syft, 'scan', wasm, *scan_flags])
    wasm_sha256 = sha256(wasm)
    difference = inventory_difference(json.loads(syft_report.read_bytes()), records, wasm_sha256)
    stripped = work / 'without-auditable-section.wasm'
    run('strip-audit-negative-control', ['node', test, glue, wasm, '--omit-audit', stripped])
    run('rust-audit-refuses-stripped', [rust_audit_info, stripped, '16000000', '8388608'],
        accepted=(1,))
    negative_inventory = run('syft-inventory-without-auditable-section',
                             [syft, 'scan', stripped, *scan_flags])
    stripped_sha256 = sha256(stripped)
    negative = inventory_difference(json.loads(negative_inventory.read_bytes()), records,
                                    stripped_sha256)
    if not negative['missing'] or negative['observedRuntime']:
        raise ValueError('Stripped module negative control did not expose a missing inventory')
    passed = not (difference['missing'] or difference['unexpected'])
    files = {'rawModule': raw, 'module': wasm, 'glue': glue, 'targetMetadata': cargo_metadata,
             'compactRustNotices': compact,
             'rustAudit': final_audit, 'syftInventory': syft_report,
             'componentRecords': work / 'embedded-components.json'}
    executables = {'rustc': rustc, 'cargo': cargo, 'wasmLinker': linker, 'wasmBindgen': bindgen,
                   'cargoAuditable': tools / 'cargo-auditable.exe', 'cargoAbout': tools / 'cargo-about.exe',
                   'rustAuditInfo': rust_audit_info, 'syftWasm': syft}
    report = {'sourceCommit': native['sourceCommit'], 'snapperVersion': roots[0]['version'],
              'target': target, 'profile': config['profile'], 'features': config['features'],
              'rustflags': linker_flags, 'originals': originals,
              'producerInputs': {path.name: sha256(path) for path in
                                 (config_path, native_path, verifier_path, patch, test,
                                  pathlib.Path(__file__), ROOT / 'scripts/wasm_build_support.py')},
              'cargoManifestSha256': native['manifestSha256'], 'cargoLockSha256': native['lockSha256'],
              'tools': {name: sha256(path) for name, path in executables.items()},
              'files': {name: {'sha256': sha256(path), 'bytes': path.stat().st_size}
                        for name, path in files.items()},
              'module': after, 'noticeOriginals': notices,
              'inventory': difference,
              'negativeInventory': {'moduleSha256': stripped_sha256, **negative},
              'sbomChainPassed': passed}
    write_json(work / 'build-evidence.json', report)
    if not passed:
        raise ValueError('Syft inventory differs from the exact module audit. See build-evidence.json.')
    print(f'Verified {difference["observedRuntime"]} runtime crates in {wasm_sha256}', flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs', type=pathlib.Path, required=True)
    parser.add_argument('--work', type=pathlib.Path, required=True)
    parser.add_argument('--syft-wasm', type=pathlib.Path, required=True)
    args = parser.parse_args()
    if platform.system() != 'Windows' or platform.machine() != 'AMD64':
        parser.error('This recipe uses the pinned Windows x64 producer.')
    build(args.inputs.resolve(), args.work.resolve(), args.syft_wasm.absolute())


if __name__ == '__main__':
    main()
