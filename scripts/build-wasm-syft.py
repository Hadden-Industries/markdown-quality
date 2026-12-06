# SPDX-License-Identifier: AGPL-3.0-only
"""Reproduce the Windows and Linux x64 Syft verifiers on the Windows producer.

The producer uses the v1.54.1 Rust parser with WASM file discovery enabled.
The stock native release verifier and its inputs keep their existing identity.
"""

import argparse
import json
import os
import pathlib
import platform
import tempfile

from wasm_build_support import (ROOT, exclusive_private_work, extract_tar, extract_zip,
                                require_sha256, run_logged, sha256, verified_inputs, write_json)


def build(inputs, work):
    config_path = ROOT / 'scripts/snapper-wasm-syft.json'
    config = json.loads(config_path.read_bytes())
    stock = json.loads((ROOT / 'scripts/release-sbom-tools.json').read_bytes())['syft']
    if (config['baseTag'], config['baseSource']) != (stock['tag'], stock['source']):
        raise ValueError('WASM Syft base does not match the reviewed upstream release')
    specs = {
        'syft': config['sourceArchive'],
        'go': config['go']['archive'],
    }
    exclusive_private_work(work, create_parents=True)
    source = work / 'source'
    goroot = work / 'go'
    logs = work / 'logs'
    with tempfile.TemporaryDirectory(dir=work, prefix='inputs-') as staged:
        paths, sources = verified_inputs(inputs, specs, pathlib.Path(staged))
        logs.mkdir()
        # Upstream test fixtures contain Unix links, including deliberately invalid
        # ones. Keep them in the verified archive without creating them on Windows.
        extract_tar(paths['syft'], source, f"syft-{config['baseSource']}", omit_test_links=True)
        extract_zip(paths['go'], goroot, root='go')
    for name, digest in config['sourceFiles'].items():
        require_sha256(source / name, digest)

    env = {key: value for key, value in os.environ.items()
           if not key.upper().startswith(('GO', 'CGO_', 'SYFT_'))}
    for name, directory in {'TEMP': 'temp', 'TMP': 'temp', 'APPDATA': 'appdata',
                            'LOCALAPPDATA': 'local-appdata', 'GOPATH': 'gopath',
                            'GOMODCACHE': 'modules', 'GOCACHE': 'cache'}.items():
        path = work / directory
        path.mkdir(exist_ok=True)
        env[name] = str(path)
    # Go's Windows UserConfigDir resolves from APPDATA. This mode file belongs
    # only to the private compiler process, including any toolchain child.
    telemetry = work / 'appdata/go/telemetry'
    telemetry.mkdir(parents=True)
    (telemetry / 'mode').write_text('off\n', encoding='utf-8', newline='\n')
    env.update(GOENV='off', GOTOOLCHAIN='local', GOWORK='off', CGO_ENABLED='0',
               GOOS='windows', GOARCH='amd64', GOAMD64='v1', GOROOT=str(goroot),
               GOPROXY='https://proxy.golang.org', GOSUMDB='sum.golang.org',
               SYFT_CHECK_FOR_APP_UPDATE='false')
    # Go needs the verbatim Windows path to preserve a trailing space in an
    # upstream go-mtree test fixture. Compilation uses the ordinary alias for
    # the same cache because the Go embed loader requires it.
    verbatim_cache = dict(env, GOMODCACHE='\\\\?\\' + env['GOMODCACHE'])
    go = goroot / 'bin/go.exe'
    go_version = run_logged('go-version', [go, 'version'], source, env, logs)
    if go_version.read_text(encoding='utf-8').strip() != f"go version {config['go']['version']} windows/amd64":
        raise ValueError('Unexpected Go toolchain')
    run_logged('go-download-mtree-original', [go, 'mod', 'download', 'github.com/vbatts/go-mtree@v0.7.0'],
               source, verbatim_cache, logs)

    patch = ROOT / 'scripts/snapper-wasm-syft.patch'
    require_sha256(patch, config['patchSha256'])
    run_logged('git-apply-check', ['git', '-c', 'core.autocrlf=false', 'apply',
                                  '--check', patch], source, env, logs)
    run_logged('git-apply', ['git', '-c', 'core.autocrlf=false', 'apply', patch],
               source, env, logs)
    flags = (f"-s -w -X main.version={config['version']} "
             f"-X main.gitCommit={config['baseSource']} "
             f"-X main.gitDescription={config['version']}")
    builds = {}
    for host, settings in config['executables'].items():
        cross = host == 'linux-x64'
        if host not in ('win32-x64', 'linux-x64'):
            raise ValueError(f'Unsupported verifier target: {host}')
        go_os = 'linux' if cross else 'windows'
        target_env = dict(env, GOOS=go_os)
        tags = ['-tags', 'containers_image_openpgp,exclude_graphdriver_btrfs'] if cross else []
        exe = work / settings['file']
        run_logged('go-build-' + host, [go, 'build', '-trimpath', '-buildvcs=false',
                   '-mod=readonly', '-p=4', *tags, '-ldflags', flags, '-o', exe, './cmd/syft'],
                   source, target_env, logs, timeout=1800)
        require_sha256(exe, settings['sha256'])
        metadata = run_logged('go-build-info-' + host, [go, 'version', '-m', exe],
                              source, env, logs)
        embedded = metadata.read_text(encoding='utf-8')
        if f'GOOS={go_os}\n' not in embedded or 'GOARCH=amd64\n' not in embedded:
            raise ValueError(f'Unexpected executable platform metadata: {host}')
        builds[host] = {'file': exe.name, 'sha256': settings['sha256'], 'bytes': exe.stat().st_size,
                        'goBuildInfoSha256': sha256(metadata)}
    for name in ('go.mod', 'go.sum'):
        require_sha256(source / name, config['sourceFiles'][name])
    run_logged('go-mod-verify', [go, 'mod', 'verify'], source, verbatim_cache, logs)
    windows_exe = work / config['executables']['win32-x64']['file']
    version = run_logged('syft-version', [windows_exe, 'version'], work, env, logs)
    reported = {key: value.strip()
                for key, value in [line.split(':', 1) for line in
                                   version.read_text(encoding='utf-8').splitlines() if ':' in line]}
    if (reported.get('Version'), reported.get('GitCommit')) != (config['version'], config['baseSource']):
        raise ValueError('Unexpected WASM Syft software identity')
    evidence = {'version': config['version'], 'upstreamSource': config['baseSource'],
                'configSha256': sha256(config_path), 'patchSha256': sha256(patch),
                'producerSha256': sha256(pathlib.Path(__file__)),
                'buildSupportSha256': sha256(ROOT / 'scripts/wasm_build_support.py'),
                'originals': sources, 'goExecutableSha256': sha256(go), 'executables': builds}
    write_json(work / 'syft-build.json', evidence)
    print(json.dumps(evidence), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs', type=pathlib.Path, required=True)
    parser.add_argument('--work', type=pathlib.Path, required=True)
    args = parser.parse_args()
    if platform.system() != 'Windows' or platform.machine() != 'AMD64':
        parser.error('This recipe builds the pinned Windows x64 verifier.')
    build(args.inputs.resolve(), args.work.resolve())


if __name__ == '__main__':
    main()
