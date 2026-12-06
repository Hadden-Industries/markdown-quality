# SPDX-License-Identifier: AGPL-3.0-only
"""Transport one qualified WASM build and its independently compiled Linux verifiers."""

import argparse
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tomllib
import urllib.request
from urllib.parse import urlparse

from wasm_build_support import ROOT, require_real_work_parents, require_sha256, sha256, write_json


def acquire(spec, directory):
    """Fetch one pinned original into an exclusive input directory."""
    name = spec.get('file') or pathlib.PurePosixPath(urlparse(spec['url']).path).name
    path = directory / name
    request = urllib.request.Request(spec['url'], headers={'User-Agent': 'markdown-quality-verifier-build'})
    with urllib.request.urlopen(request, timeout=90) as network, path.open('xb') as disk:
        total = 0
        while chunk := network.read(1_048_576):
            total += len(chunk)
            if total > 200_000_000:
                raise ValueError(f'Verifier input exceeds its bound: {name}')
            disk.write(chunk)
    require_sha256(path, spec['sha256'])
    return path


def prepare(work, source):
    signed = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    if signed != source:
        raise ValueError('Verifier checkout does not match the admitted source')
    require_real_work_parents(work, create_parents=True)
    work.mkdir(exist_ok=False)
    inputs = work / 'inputs'
    inputs.mkdir()
    syft = json.loads((ROOT / 'scripts/snapper-wasm-syft.json').read_bytes())
    rust = json.loads((ROOT / 'scripts/snapper-rust-audit-info.json').read_bytes())
    wasm = json.loads((ROOT / 'scripts/snapper-wasm-build.json').read_bytes())
    native = json.loads((ROOT / 'assets/native-build.json').read_bytes())
    channel = tomllib.loads(acquire(wasm['rustChannel'], inputs).read_text(encoding='utf-8'))
    host = native['tools']['win32-x64']['target']
    for spec in (syft['sourceArchive'], syft['go']['archive'], native['auditExtractor'],
                 rust['linuxTargetLibrary']):
        acquire(spec, inputs)
    for name in ('rustc', 'cargo', 'rust-std'):
        component = channel['pkg'][name]['target'][host]
        acquire({'url': component['xz_url'], 'sha256': component['xz_hash']}, inputs)
    target = channel['pkg']['rust-std']['target'][wasm['target']]
    acquire({'url': target['xz_url'], 'sha256': target['xz_hash']}, inputs)
    for spec in (wasm['sourceArchive'], wasm['wasmBindgen'],
                 native['tools']['win32-x64']['cargo-auditable'],
                 native['tools']['win32-x64']['cargo-about']):
        acquire(spec, inputs)
    for spec in native['rustRuntimeLicenseInputs']:
        basename = pathlib.PurePosixPath(spec['path']).name
        acquire({**spec, 'file': f'Rust-{basename}'}, inputs)
    syft_build = work / 'syft'
    subprocess.run([sys.executable, '-B', ROOT / 'scripts/build-wasm-syft.py',
                    '--inputs', inputs, '--work', syft_build], cwd=ROOT, check=True, timeout=2400)
    subprocess.run([sys.executable, '-B', ROOT / 'scripts/build-rust-audit-info-linux.py',
                    '--inputs', inputs], cwd=ROOT, check=True, timeout=900)
    subprocess.run([sys.executable, '-B', ROOT / 'scripts/build-wasm.py',
                    '--inputs', inputs, '--syft-wasm',
                    syft_build / syft['executables']['win32-x64']['file']],
                   cwd=ROOT, check=True, timeout=1200)
    rust_build = pathlib.Path(rust['canonicalWorkDirectory'])
    syft_pin = syft['executables']['linux-x64']
    rust_pin = rust['executables']['linux-x64']
    artifacts = work / 'artifacts'
    artifacts.mkdir()
    outputs = (
        (syft_build / syft_pin['file'], syft_pin),
        (rust_build / 'target' / rust_pin['target'] / 'release' / rust_pin['file'], rust_pin),
    )
    for path, pin in outputs:
        require_sha256(path, pin['sha256'])
        shutil.copyfile(path, artifacts / path.name)
    shutil.copyfile(syft_build / 'syft-build.json', artifacts / 'syft-build.json')
    shutil.copyfile(rust_build / 'cross-build-evidence.json', artifacts / 'rust-audit-info-build.json')
    formatter = pathlib.Path(wasm['canonicalWorkDirectory'])
    formatter_paths = ('build-evidence.json', 'embedded-components.json', 'logs/rust-audit-final.stdout',
                       'notice-originals/COPYRIGHT-library.html', 'notice-originals/cargo-notices.json')
    for name in formatter_paths:
        destination = artifacts / 'formatter' / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(formatter / name, destination)
    write_json(artifacts / 'verifier-transport.json', {
        'schemaVersion': 1,
        'source': source,
        'linux': {pin['file']: pin['sha256'] for _, pin in outputs},
        'originals': {name: sha256(artifacts / name)
                      for name in ('syft-build.json', 'rust-audit-info-build.json')},
        'formatter': {name: sha256(artifacts / 'formatter' / name) for name in formatter_paths},
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work', type=pathlib.Path, required=True)
    parser.add_argument('--source', required=True)
    args = parser.parse_args()
    prepare(pathlib.Path(os.path.abspath(args.work)), args.source)


if __name__ == '__main__':
    main()
