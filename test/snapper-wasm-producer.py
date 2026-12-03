# SPDX-License-Identifier: AGPL-3.0-only
"""Exercise the producer's archive-independent Cargo coverage decision."""

import hashlib
import pathlib
import runpy
import sys
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
PRODUCER = runpy.run_path(str(ROOT / 'scripts/build-wasm.py'))
REGISTRY = PRODUCER['REGISTRY']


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
