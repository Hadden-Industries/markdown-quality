# SPDX-License-Identifier: AGPL-3.0-only
"""Supply-chain regression checks without downloading tools or installing Rust."""
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import tarfile
import unittest
from unittest.mock import patch
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('native_builder', ROOT / 'scripts/build-native.py')
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
freeze_spec = importlib.util.spec_from_file_location('native_freezer', ROOT / 'scripts/freeze-native.py')
freezer = importlib.util.module_from_spec(freeze_spec)
freeze_spec.loader.exec_module(freezer)


class BuildConfigurationTests(unittest.TestCase):
    def test_linux_elf_requires_no_glibc_version_above_supported_floor(self):
        requirements = b"Version needs section '.gnu.version_r' contains 1 entry:\n"
        builder.verify_glibc_floor(
            requirements + b'Name: GLIBC_2.2.5  Flags: none\nName: GLIBC_2.39  Flags: none\n'
            b'Name: GLIBC_ABI_DT_RELR  Flags: none\n')
        for unsupported in (b'2.40', b'2.43', b'PRIVATE'):
            with self.subTest(unsupported=unsupported):
                with self.assertRaisesRegex(ValueError, 'unsupported GLIBC'):
                    builder.verify_glibc_floor(requirements + b'Name: GLIBC_' + unsupported + b' Flags: none')
        with self.assertRaisesRegex(ValueError, 'No GNU libc version'):
            builder.verify_glibc_floor(b'Version definition section\nName: GLIBC_2.39')

    def test_workflow_uses_only_the_literal_reviewed_source_pins(self):
        path = ROOT / '.github/workflows/native.yml'
        source = path.read_text(encoding='utf-8')
        self.assertEqual(builder.project_native_workflow(source), source)
        self.assertEqual(re.findall(r'(?m)^          ref: (.+)$', source),
                         [json.loads((ROOT / name).read_bytes())['sourceCommit']
                          for name in builder.BUILD_CONFIGS])
        self.assertEqual(re.findall(r"(?m)^        if: inputs.build-config == '([^']+)'$", source),
                         list(builder.BUILD_CONFIGS))
        self.assertNotIn('steps.build-input.outputs', source)

    def test_changed_configuration_projects_a_new_pin_and_preserves_the_surrounding_workflow(self):
        source = (ROOT / '.github/workflows/native.yml').read_text(encoding='utf-8')
        accepted, candidate = builder.BUILD_CONFIGS
        accepted_bytes = (ROOT / accepted).read_bytes()
        shared_commit = json.loads(accepted_bytes)['sourceCommit']
        candidate_value = json.loads((ROOT / candidate).read_bytes())
        new_commit = 'a' * 40
        candidate_guard = f"        if: inputs.build-config == '{candidate}'\n"
        prefix, guard, remaining = source.partition(candidate_guard)
        step, end, suffix = remaining.partition('      # native-source-checkouts:end\n')
        self.assertTrue(guard and end, 'Candidate guard and end marker required')
        old_ref = f"          ref: {candidate_value['sourceCommit']}\n"
        self.assertEqual(step.count(old_ref), 1)
        self.assertNotEqual(shared_commit, new_commit)
        shared_ref = f'          ref: {shared_commit}\n'
        shared_source = prefix + guard + step.replace(old_ref, shared_ref) + end + suffix
        self.assertEqual(shared_source.count(shared_ref), 2)
        expected = prefix + guard + step.replace(old_ref, f'          ref: {new_commit}\n') + end + suffix
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            accepted_path, candidate_path = base / accepted, base / candidate
            for path in (accepted_path, candidate_path):
                path.parent.mkdir(parents=True, exist_ok=True)
            accepted_path.write_bytes(accepted_bytes)
            candidate_value['sourceCommit'] = shared_commit
            candidate_path.write_text(json.dumps(candidate_value), encoding='utf-8')
            with patch.object(builder, 'ROOT', base):
                self.assertEqual(builder.project_native_workflow(shared_source), shared_source)
                candidate_value['sourceCommit'] = new_commit
                candidate_path.write_text(json.dumps(candidate_value), encoding='utf-8')
                projected = builder.project_native_workflow(shared_source)
                self.assertEqual(projected, expected)
                self.assertEqual(builder.project_native_workflow(projected), projected)

    def test_workflow_projection_rejects_an_unpinned_repository_checkout(self):
        source = (ROOT / '.github/workflows/native.yml').read_text(encoding='utf-8')
        checkout_prefix = '      - uses: actions/checkout@'
        catalog = json.loads((ROOT / 'docs/release/action-versions.json').read_bytes())
        pinned_checkout = checkout_prefix + catalog['actions']['actions/checkout']['revision']
        self.assertEqual(source.count(pinned_checkout), 1)
        for ref in ('v7', 'a' * 41, 'a' * 40 + '#not-a-comment'):
            with self.subTest(ref=ref):
                drifted = source.replace(pinned_checkout, checkout_prefix + ref)
                with self.assertRaisesRegex(ValueError, 'Missing pinned repository checkout action'):
                    builder.project_native_workflow(drifted)

    def test_missing_or_ambiguous_workflow_markers_fail_closed(self):
        source = (ROOT / '.github/workflows/native.yml').read_text(encoding='utf-8')
        marker = '      # native-source-checkouts:start\n'
        for value in (source.replace(marker, ''), source.replace(marker, marker + marker)):
            with self.assertRaisesRegex(ValueError, 'projection markers'):
                builder.project_native_workflow(value)

    def test_workflow_check_mode_does_not_require_a_hosted_builder_or_change_source(self):
        path = ROOT / '.github/workflows/native.yml'
        before = path.read_bytes()
        result = subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/build-native.py'),
                                 '--check-workflow'], env={**os.environ, 'GITHUB_ACTIONS': 'false'},
                                capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(json.loads(result.stdout)['changed'])
        self.assertEqual(path.read_bytes(), before)

    def test_describe_candidate_locally_binds_checkout_to_the_authored_bytes(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = pathlib.Path(temporary) / 'github-output'
            result = subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/build-native.py'),
                                     '--config', 'scripts/native-build-next.json', '--describe-config',
                                     '--github-output', str(path)],
                                    env={**os.environ, 'GITHUB_ACTIONS': 'false'},
                                    capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            identity = json.loads(result.stdout)
            candidate = (ROOT / identity['config']).read_bytes()
            self.assertEqual(identity['configSha256'], builder.digest(candidate))
            self.assertEqual(identity['sourceCommit'], json.loads(candidate)['sourceCommit'])
            self.assertEqual(path.read_bytes(), ('source-commit=' + identity['sourceCommit'] + '\n').encode())

    def test_candidate_selection_does_not_enable_local_build_or_create_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = pathlib.Path(temporary) / 'output'
            result = subprocess.run([sys.executable, '-B', str(ROOT / 'scripts/build-native.py'),
                                     '--config', 'scripts/native-build-next.json', '--platform', 'win32-x64',
                                     '--source', temporary, '--output', str(output)],
                                    env={**os.environ, 'GITHUB_ACTIONS': 'false'},
                                    capture_output=True, timeout=10)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(b'restricted to hosted CI', result.stderr)
            self.assertFalse(output.exists())

    def test_unknown_config_and_unsafe_checkout_identity_are_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Unknown native build'):
            builder.describe_config('../unowned.json')
        candidate = json.loads((ROOT / 'scripts/native-build-next.json').read_bytes())
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            (base / 'scripts').mkdir()
            path = base / 'scripts/native-build-next.json'
            for field, value in [('sourceCommit', 'main\nunsafe=value'), ('snapperVersion', '')]:
                path.write_bytes(json.dumps({**candidate, field: value}).encode())
                with patch.object(builder, 'ROOT', base), self.assertRaises(ValueError):
                    builder.describe_config('scripts/native-build-next.json')
            path.write_bytes(json.dumps(candidate, indent=2).replace('\n', '\r\n').encode())
            with patch.object(builder, 'ROOT', base), self.assertRaisesRegex(ValueError, 'must use LF'):
                builder.describe_config('scripts/native-build-next.json')


class CargoNoticesTests(unittest.TestCase):
    def serialize(self, source):
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / 'cargo-notices.json'
            path.write_bytes(source)
            result = builder.serialize_cargo_notices(path)
            return result, path.read_bytes()

    def test_repeated_doctest_retains_every_notice_and_component(self):
        source = b'{"licenses":[{"text":"Original\\r\\nnotice","used_by":[{"crate":{"name":"a","version":"1"}}]}],"crates":[{"targets":[{"doctest":true,"doctest":true},{"doctest":false,"doctest":false}]}]}'
        result, encoded = self.serialize(source)
        self.assertEqual(result['licenses'][0]['text'], 'Original\r\nnotice')
        self.assertEqual(result['licenses'][0]['used_by'][0]['crate'], {'name': 'a', 'version': '1'})
        self.assertEqual(result['crates'][0]['targets'], [{'doctest': True}, {'doctest': False}])
        self.assertEqual(encoded.count(b'"doctest"'), 2)

    def test_conflicting_or_unrecognized_duplicate_never_replaces_raw_report(self):
        for source in (b'{"doctest":true,"doctest":false}',
                       b'{"doctest":true,"doctest":1}',
                       b'{"text":"first","text":"second"}',
                       b'{"text":"same","text":"same"}'):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as directory:
                path = pathlib.Path(directory) / 'cargo-notices.json'
                path.write_bytes(source)
                with self.assertRaisesRegex(ValueError, 'duplicate'):
                    builder.serialize_cargo_notices(path)
                self.assertEqual(path.read_bytes(), source)

    def test_current_serialization_retains_original_unicode_as_utf8(self):
        result, encoded = self.serialize(b'{"authors":["Jos\\u00e9","Cafe\\u0301"],"licenses":[],"crates":[]}')
        self.assertEqual(result['authors'], ['Jos\u00e9', 'Cafe\u0301'])
        self.assertIn('Jos\u00e9'.encode('utf-8'), encoded)
        self.assertIn('Cafe\u0301'.encode('utf-8'), encoded)
        self.assertNotIn(b'\\u', encoded)


class ToolAcquisitionTests(unittest.TestCase):
    def test_current_inventory_has_independent_base_and_supplement_expectations(self):
        expected = ('LICENSE.snapper', 'COPYRIGHT-library.html', 'THIRD-PARTY-NOTICES.txt',
                    'embedded-dependencies.json', 'component-inventory.json', 'cargo-notices.json',
                    'build-evidence.json', 'MPL-SOURCE.tar.xz')
        self.assertEqual(freezer.FILES, expected)
        self.assertEqual(builder.VOCABULARY['baseMembers'], list(expected))
        self.assertEqual(builder.VOCABULARY['supplementMembers'], ['rights-evidence.json', 'SUPPLEMENTAL-NOTICES.txt'])
        self.assertEqual(builder.VOCABULARY['selfHashExcluded'], 'build-evidence.json')
        self.assertEqual(builder.VOCABULARY['platformArchives'], {'win32-x64': 'snapper-windows.zip', 'linux-x64': 'snapper-linux.tar.xz'})

    def acquire(self, files, expected=None):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w') as archive:
            for name, contents in files:
                archive.writestr(name, contents)
        data = stream.getvalue()
        tool_spec = {'url': 'https://fixture.invalid/tool.zip',
                     'sha256': expected or hashlib.sha256(data).hexdigest()}
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(builder.urllib.request, 'urlopen', return_value=io.BytesIO(data)):
                result = builder.acquire_tool('cargo-about', tool_spec, pathlib.Path(directory), '.exe')
            paths = [p.name for p in pathlib.Path(directory).iterdir()]
            contents = (pathlib.Path(directory) / 'cargo-about.exe').read_bytes()
            return result, paths, contents

    def test_unrelated_traversal_member_is_never_extracted(self):
        result, paths, data = self.acquire([('bundle/cargo-about.exe', b'qualified tool'),
                                           ('../../unrelated.txt', b'not extracted')])
        self.assertEqual(paths, ['cargo-about.exe'])
        self.assertEqual(data, b'qualified tool')
        self.assertEqual(result['executableSha256'], hashlib.sha256(data).hexdigest())

    def test_hash_mismatch_never_executes_or_writes_tool(self):
        with self.assertRaisesRegex(ValueError, 'integrity'):
            self.acquire([('cargo-about.exe', b'tampered')], '0' * 64)

    def test_multiple_matching_members_are_rejected(self):
        with self.assertRaisesRegex(ValueError, 'ambiguity'):
            self.acquire([('one/cargo-about.exe', b'one'), ('two/cargo-about.exe', b'two')])

    def test_symlink_tool_is_rejected(self):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w') as archive:
            entry = zipfile.ZipInfo('cargo-about.exe')
            entry.create_system = 3
            entry.external_attr = 0o120777 << 16
            archive.writestr(entry, 'elsewhere')
        data = stream.getvalue()
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(builder.urllib.request, 'urlopen', return_value=io.BytesIO(data)):
                with self.assertRaisesRegex(ValueError, 'not regular'):
                    builder.acquire_tool('cargo-about', {'url': 'https://fixture.invalid/tool.zip',
                                         'sha256': hashlib.sha256(data).hexdigest()}, pathlib.Path(directory), '.exe')
            self.assertEqual(list(pathlib.Path(directory).iterdir()), [])

    def test_tar_symlink_tool_is_rejected_without_extraction(self):
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode='w:gz') as archive:
            entry = tarfile.TarInfo('bundle/cargo-about')
            entry.type, entry.linkname = tarfile.SYMTYPE, '../../elsewhere'
            archive.addfile(entry)
        data = stream.getvalue()
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(builder.urllib.request, 'urlopen', return_value=io.BytesIO(data)):
                with self.assertRaisesRegex(ValueError, 'ambiguity/type'):
                    builder.acquire_tool('cargo-about', {'url': 'https://fixture.invalid/tool.tar.gz',
                                         'sha256': hashlib.sha256(data).hexdigest()}, pathlib.Path(directory), '')
            self.assertEqual(list(pathlib.Path(directory).iterdir()), [])

    def test_tar_fixed_read_ignores_unrelated_traversal(self):
        stream = io.BytesIO()
        with tarfile.open(fileobj=stream, mode='w:xz') as archive:
            for name, contents in [('bundle/cargo-about', b'original tool'), ('../../outside', b'ignored')]:
                entry = tarfile.TarInfo(name)
                entry.size = len(contents)
                archive.addfile(entry, io.BytesIO(contents))
        data = stream.getvalue()
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(builder.urllib.request, 'urlopen', return_value=io.BytesIO(data)):
                builder.acquire_tool('cargo-about', {'url': 'https://fixture.invalid/tool.tar.xz',
                                     'sha256': hashlib.sha256(data).hexdigest()}, pathlib.Path(directory), '')
            self.assertEqual([p.name for p in pathlib.Path(directory).iterdir()], ['cargo-about'])


class RegistryCacheTests(unittest.TestCase):
    def fixture(self, base):
        package = base / 'registry/src/index-fixture/demo-1.0.0'
        package.mkdir(parents=True)
        (package / 'Cargo.toml').write_text('fixture manifest')
        cache = base / 'registry/cache/index-fixture/demo-1.0.0.crate'
        cache.parent.mkdir(parents=True)
        cache.write_bytes(b'fixture immutable crate archive')
        metadata = {'name': 'demo', 'version': '1.0.0', 'source': 'registry+fixture',
                    'manifest_path': str(package / 'Cargo.toml')}
        locked = {('demo', '1.0.0', 'registry+fixture'): {'checksum': builder.digest(cache.read_bytes())}}
        return metadata, locked, cache

    def test_normal_registry_cache_needs_no_vendor_checksum_file(self):
        with tempfile.TemporaryDirectory() as directory:
            metadata, locked, cache = self.fixture(pathlib.Path(directory))
            result = builder.registry_source(metadata, locked)
            self.assertEqual(result['sourceArchiveSha256'], builder.digest(cache.read_bytes()))
            self.assertEqual(result['sourceFileSha256']['Cargo.toml'], builder.digest(b'fixture manifest'))

    def test_changed_cache_archive_is_rejected_against_frozen_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            metadata, locked, cache = self.fixture(pathlib.Path(directory))
            cache.write_bytes(b'changed cached source')
            with self.assertRaisesRegex(ValueError, 'frozen lock'):
                builder.registry_source(metadata, locked)


class ArtifactBindingTests(unittest.TestCase):
    def test_selected_candidate_changes_output_identity_without_relabeling_accepted_inputs(self):
        config_path = ROOT / 'scripts/native-build-next.json'
        config = json.loads(config_path.read_bytes())
        accepted_path = ROOT / 'scripts/legacy-native-tool-manifest.json'
        accepted = accepted_path.read_bytes()
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            with patch.object(builder, 'CONFIG', config):
                self.inputs(base, config_path)
            with self.assertRaisesRegex(ValueError, 'configuration/version mismatch'):
                freezer.freeze(base, base / 'wrong-config', '123', 'f' * 40,
                               'https://fixture.invalid/release')
            result = freezer.freeze(base, base / 'candidate', '123', 'f' * 40,
                                    'https://fixture.invalid/release', config_path=config_path)
            self.assertEqual(result['snapperVersion'], config['snapperVersion'])
            self.assertEqual(result['source']['commit'], config['sourceCommit'])
            self.assertEqual(result['source']['tag'], 'v' + config['snapperVersion'])
            self.assertEqual(result['build']['configSha256'], freezer.sha(config_path.read_bytes()))
            self.assertEqual(result['build']['rights'], 'pending independent reconciliation')
            self.assertEqual(accepted_path.read_bytes(), accepted)

    def test_configuration_edited_after_build_cannot_relabel_or_refreeze_artifacts(self):
        config_path = ROOT / 'scripts/native-build-next.json'
        config = json.loads(config_path.read_bytes())
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            with patch.object(builder, 'CONFIG', config):
                self.inputs(base, config_path)
            changed = base / 'changed-config.json'
            for field, value in [('snapperVersion', '99.0.0'), ('rustSourceCommit', '0' * 40)]:
                with self.subTest(field=field):
                    changed.write_bytes(json.dumps({**config, field: value}).encode())
                    with self.assertRaisesRegex(ValueError, 'configuration/version mismatch'):
                        freezer.freeze(base, base / field, '123', 'f' * 40,
                                       'https://fixture.invalid/release', config_path=changed)

    def inputs(self, directory, config_path=None):
        for key, config in builder.CONFIG['tools'].items():
            platform = directory / ('native-' + key)
            platform.mkdir()
            binary = 'snapper-fmt.exe' if key.startswith('win') else 'snapper-fmt'
            data = {name: b'original fixture evidence' for name in freezer.FILES if name != 'build-evidence.json'}
            data[binary] = b'fixture executable, never executed'
            binary_hash = freezer.sha(data[binary])
            data['component-inventory.json'] = json.dumps({'binarySha256': binary_hash,
                'packages': [{'name': 'demo', 'version': '1.0.0', 'sourceArchiveSha256': 'a' * 64,
                              'sourceFileSha256': {'src/native.c': 'b' * 64}}]}).encode()
            evidence = {'githubRun': '123', 'workflowCommit': 'f' * 40,
                        'source': builder.CONFIG['sourceCommit'], 'lockSha256': builder.CONFIG['lockSha256'],
                        'manifestSha256': builder.CONFIG['manifestSha256'], 'target': config['target'],
                        'profile': builder.CONFIG['profile'], 'features': builder.CONFIG['features'],
                        'extractorSource': builder.CONFIG['auditExtractor'],
                        'rust': 'rustc ' + builder.CONFIG['rust'] + ' fixture',
                        'rustRuntimeLicenseInputs': builder.CONFIG['rustRuntimeLicenseInputs'],
                        'tools': {name: {'archive': config[name]} for name in ('cargo-about', 'cargo-auditable')},
                        'binarySha256': binary_hash, 'files': {name: freezer.sha(value) for name, value in data.items()}}
            if config_path is not None:
                evidence.update(configSha256=freezer.sha(config_path.read_bytes()),
                                snapperVersion=builder.CONFIG['snapperVersion'])
            data['build-evidence.json'] = json.dumps(evidence).encode()
            for name, value in data.items():
                (platform / name).write_bytes(value)

    def test_changed_binary_is_rejected_even_with_matching_declared_run(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            self.inputs(base)
            (base / 'native-win32-x64/snapper-fmt.exe').write_bytes(b'changed binary')
            with self.assertRaisesRegex(ValueError, 'byte mismatch'):
                freezer.freeze(base, base / 'output', '123', 'f' * 40, 'https://fixture.invalid/release')

    def test_different_workflow_commit_is_rejected(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            self.inputs(base)
            with self.assertRaisesRegex(ValueError, 'provenance mismatch'):
                freezer.freeze(base, base / 'output', '123', 'e' * 40, 'https://fixture.invalid/release')

    def test_matching_inputs_still_do_not_issue_rights_approval(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            self.inputs(base)
            result = freezer.freeze(base, base / 'output', '123', 'f' * 40, 'https://fixture.invalid/release')
            self.assertEqual(result['build']['rights'], 'pending independent reconciliation')
            self.assertEqual(result['platforms']['win32-x64']['archiveSha256'],
                             freezer.sha((base / 'output/snapper-windows.zip').read_bytes()))

    def test_candidate_manifest_uses_lf_and_original_upstream_crlf_is_preserved(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            self.inputs(base)
            platform = base / 'native-win32-x64'
            original_notice = b'Original upstream notice\r\nCopyright fixture\r\n'
            (platform / 'LICENSE.snapper').write_bytes(original_notice)
            evidence = json.loads((platform / 'build-evidence.json').read_bytes())
            evidence['files']['LICENSE.snapper'] = freezer.sha(original_notice)
            (platform / 'build-evidence.json').write_bytes(json.dumps(evidence).encode('utf-8'))
            freezer.freeze(base, base / 'output', '123', 'f' * 40, 'https://fixture.invalid/release')
            manifest = (base / 'output/tool-manifest.candidate.json').read_bytes()
            self.assertNotIn(b'\r', manifest)
            self.assertTrue(manifest.endswith(b'\n'))
            with zipfile.ZipFile(base / 'output/snapper-windows.zip') as archive:
                self.assertEqual(archive.read('LICENSE.snapper'), original_notice)

    def test_crlf_authored_rights_are_rejected_before_output_or_hashing(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            self.inputs(base)
            path, value = self.supplement(base)
            path.write_bytes(json.dumps(value, indent=2).replace('\n', '\r\n').encode('utf-8'))
            with self.assertRaisesRegex(ValueError, 'must use LF before hashing'):
                freezer.freeze(base, base / 'output', '123', 'f' * 40, 'https://fixture.invalid/release', path)
            self.assertFalse((base / 'output').exists())

    def supplement(self, base):
        text = 'Copyright © 2026 Fixture owner. Original fixture notice.\n'
        value = {'schemaVersion': 1, 'sourceCommit': builder.CONFIG['sourceCommit'],
                 'githubRun': '123', 'workflowCommit': 'f' * 40,
                 'binarySha256': {key: freezer.sha(b'fixture executable, never executed')
                                  for key in builder.CONFIG['tools']},
                 'components': [{'name': 'demo', 'version': '1.0.0',
                     'sourceArchiveSha256': 'a' * 64,
                     'notices': [{'text': text, 'sha256': freezer.sha(text.encode())}]}]}
        path = base / 'rights.json'
        path.write_text(json.dumps(value), encoding='utf-8')
        return path, value

    def test_supplement_retains_original_build_outputs_and_does_not_approve_rights(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            self.inputs(base)
            path, value = self.supplement(base)
            result = freezer.freeze(base, base / 'output', '123', 'f' * 40,
                                    'https://fixture.invalid/release', path)
            self.assertEqual(result['build']['rightsSupplement'], value)
            self.assertEqual(result['build']['rights'], 'pending independent reconciliation')
            with zipfile.ZipFile(base / 'output/snapper-windows.zip') as archive:
                self.assertEqual(archive.read('build-evidence.json'),
                                 (base / 'native-win32-x64/build-evidence.json').read_bytes())

    def test_supplement_notice_rendering_is_lf_and_original_text_identity_is_retained(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = pathlib.Path(temporary)
            self.inputs(base)
            path, value = self.supplement(base)
            text = 'Original ©\r\nTabs\t and  spaces\rLone CR\nEscaped \\r\\n\u2028separator\n'
            notice = value['components'][0]['notices'][0]
            notice.update(text=text, sha256=freezer.sha(text.encode('utf-8')))
            path.write_bytes(json.dumps(value).encode('utf-8'))
            freezer.freeze(base, base / 'output', '123', 'f' * 40,
                           'https://fixture.invalid/release', path)
            with zipfile.ZipFile(base / 'output/snapper-windows.zip') as archive:
                rendered = archive.read('SUPPLEMENTAL-NOTICES.txt')
                self.assertNotIn(b'\r', rendered)
                self.assertIn('Original ©\nTabs\t and  spaces\nLone CR\nEscaped \\r\\n\u2028separator\n'.encode('utf-8'), rendered)
                retained = json.loads(archive.read('rights-evidence.json'))['components'][0]['notices'][0]
                self.assertEqual(retained, notice)

    def test_supplement_rejects_changed_notice_or_binary_identity(self):
        for field in ('notice', 'binary', 'original-file'):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as temporary:
                base = pathlib.Path(temporary)
                self.inputs(base)
                path, value = self.supplement(base)
                if field == 'notice':
                    value['components'][0]['notices'][0]['text'] = 'changed attribution'
                elif field == 'binary':
                    value['binarySha256']['win32-x64'] = '0' * 64
                else:
                    value['components'][0]['notices'][0].update(path='src/native.c', sourceFileSha256='0' * 64)
                path.write_text(json.dumps(value), encoding='utf-8')
                with self.assertRaisesRegex(ValueError, 'Rights supplement .* mismatch'):
                    freezer.freeze(base, base / 'output', '123', 'f' * 40,
                                   'https://fixture.invalid/release', path)


if __name__ == '__main__':
    unittest.main()
