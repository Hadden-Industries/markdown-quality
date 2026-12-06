# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the producer's original-input and Cargo coverage decisions."""

import hashlib
import io
import pathlib
import runpy
import sys
import tarfile
import tempfile
import tomllib
import unittest
import zipfile


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
import wasm_build_support

PRODUCER = runpy.run_path(str(ROOT / 'scripts/build-wasm.py'))
REGISTRY = PRODUCER['REGISTRY']


class OriginalInputsTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = pathlib.Path(temporary.name)
        self.originals = self.root / 'originals'
        self.staging = self.root / 'staging'
        self.originals.mkdir()
        self.staging.mkdir()

    def test_consumers_use_the_pinned_private_copies(self):
        channel = self.originals / 'channel.toml'
        channel.write_bytes(b'version = "fixture-version"\n')
        rust = self.originals / 'rust-tool.tar.gz'
        rust_contents = b'Rust tool fixture\n'
        with tarfile.open(rust, 'w:gz') as archive:
            member = tarfile.TarInfo('rust-tool/bin/fixture.txt')
            member.size = len(rust_contents)
            archive.addfile(member, io.BytesIO(rust_contents))
        go = self.originals / 'go-tool.zip'
        with zipfile.ZipFile(go, 'w') as archive:
            archive.writestr('go/bin/fixture.txt', b'Go tool fixture\n')
        expected = []
        specs = {}
        for role, original in {'channel': channel, 'rust': rust, 'go': go}.items():
            content = original.read_bytes()
            url = f'https://example.invalid/{original.name}'
            digest = hashlib.sha256(content).hexdigest()
            specs[role] = {'url': url, 'sha256': digest}
            expected.append({'role': role, 'file': original.name, 'url': url,
                             'sha256': digest, 'bytes': len(content)})

        staged, records = wasm_build_support.verified_inputs(self.originals, specs, self.staging)

        self.assertEqual(records, expected)
        self.assertEqual(staged, {record['role']: self.staging / record['file'] for record in expected})
        for original in (channel, rust, go):
            original.unlink()
        self.assertEqual(tomllib.loads(staged['channel'].read_text(encoding='utf-8')),
                         {'version': 'fixture-version'})
        wasm_build_support.extract_tar(staged['rust'], self.root / 'rust', 'rust-tool')
        wasm_build_support.extract_zip(staged['go'], self.root / 'go', root='go')
        self.assertEqual((self.root / 'rust/bin/fixture.txt').read_bytes(), rust_contents)
        self.assertEqual((self.root / 'go/bin/fixture.txt').read_bytes(), b'Go tool fixture\n')

    def test_rejects_an_original_that_does_not_match_its_pin(self):
        original = self.originals / 'fixture.txt'
        original.write_bytes(b'wrong fixture')
        spec = {'url': 'https://example.invalid/download', 'file': original.name,
                'sha256': hashlib.sha256(b'expected fixture').hexdigest()}
        with self.assertRaisesRegex(ValueError, 'Original input integrity failure: fixture.txt'):
            wasm_build_support.verified_inputs(self.originals, {'fixture': spec}, self.staging)


class CargoComponentGraphTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.work = pathlib.Path(temporary.name)
        slot = self.work / 'registry/cache/source'
        slot.mkdir(parents=True)
        packages = [
            {'id': 'root', 'name': 'snapper-fmt', 'version': '0.11.9', 'source': None,
             'license': 'MIT', 'targets': [{'kind': ['cdylib']}]},
            {'id': 'runtime', 'name': 'fixture-parser', 'version': '1.0.0', 'source': REGISTRY,
             'license': 'MIT', 'targets': [{'kind': ['lib']}]},
            {'id': 'derive', 'name': 'fixture-derive', 'version': '1.0.0', 'source': REGISTRY,
             'license': 'MIT', 'targets': [{'kind': ['proc-macro']}]},
            {'id': 'dev', 'name': 'fixture-dev', 'version': '1.0.0', 'source': REGISTRY,
             'license': 'MIT', 'targets': [{'kind': ['lib']}]},
        ]
        self.lock = {'package': []}
        for package in packages[1:]:
            content = package['id'].encode('utf-8')
            name, version = package['name'], package['version']
            (slot / f'{name}-{version}.crate').write_bytes(content)
            self.lock['package'].append({
                'name': name, 'version': version, 'source': REGISTRY,
                'checksum': hashlib.sha256(content).hexdigest(),
            })

        def dependency(package, kind=None):
            return {'pkg': package, 'dep_kinds': [{'kind': kind, 'target': None}]}

        self.metadata = {
            'packages': packages,
            'resolve': {
                'root': 'root',
                'nodes': [
                    {'id': 'root', 'features': ['wasm'],
                     'deps': [dependency('runtime'), dependency('derive'), dependency('dev', 'dev')]},
                    {'id': 'runtime', 'deps': []},
                    {'id': 'derive', 'deps': [dependency('runtime')]},
                    {'id': 'dev', 'deps': []},
                ],
            },
        }
        self.root_entry = {'name': 'snapper-fmt', 'version': '0.11.9', 'source': 'local', 'root': True}
        self.runtime_entry = {'name': 'fixture-parser', 'version': '1.0.0', 'source': 'crates.io'}
        self.build_entry = {'name': 'fixture-derive', 'version': '1.0.0', 'source': 'crates.io', 'kind': 'build'}

    def records(self, packages):
        return PRODUCER['component_records'](
            {'packages': packages}, self.metadata, self.lock, self.work,
        )

    def test_complete_reachable_graph(self):
        records = self.records([self.root_entry, self.runtime_entry, self.build_entry])
        self.assertEqual([(item['name'], item['kind']) for item in records],
                         [('snapper-fmt', 'runtime'), ('fixture-parser', 'runtime'), ('fixture-derive', 'build')])

    def test_a_dependency_omitted_from_the_embedded_report(self):
        with self.assertRaisesRegex(ValueError, 'Cargo target graph'):
            self.records([self.root_entry, self.build_entry])

    def test_build_only_dependency_reported_as_runtime(self):
        with self.assertRaisesRegex(ValueError, 'Cargo target graph'):
            self.records([self.root_entry, self.runtime_entry, {**self.build_entry, 'kind': 'runtime'}])

    def test_unreachable_development_dependency_in_the_report(self):
        with self.assertRaisesRegex(ValueError, 'Cargo target graph'):
            self.records([self.root_entry, self.runtime_entry, self.build_entry,
                          {'name': 'fixture-dev', 'version': '1.0.0', 'source': 'crates.io'}])

    def test_equal_name_and_version_from_a_different_source(self):
        with self.assertRaisesRegex(ValueError, 'Cargo target graph'):
            self.records([self.root_entry, {**self.runtime_entry, 'source': 'local'}, self.build_entry])


if __name__ == '__main__':
    unittest.main()
