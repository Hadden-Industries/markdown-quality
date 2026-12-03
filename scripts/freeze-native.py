# SPDX-License-Identifier: AGPL-3.0-only
"""Freeze downloaded hosted outputs into deterministic archives and a candidate manifest.

This binds acquisition bytes; it does not issue rights or release approval.
"""
import argparse
import hashlib
import io
import json
import pathlib
import re
import sys
import tarfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
VOCABULARY = json.loads((pathlib.Path(__file__).resolve().parent / 'native-evidence-contract.json').read_text(encoding='utf-8'))
FILES = tuple(VOCABULARY['baseMembers'])


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError('Native evidence must be a regular file')
    with path.open('rb') as stream:
        data = stream.read(100_000_001)
    if len(data) > 100_000_000:
        raise ValueError('Invalid/bounded native evidence input')
    return data


def read_authored_json(path):
    data = read(path)
    if b'\r' in data:
        raise ValueError('Authored provenance JSON must use LF before hashing: ' + str(path))
    return data


def freeze(inputs, output, run_id, workflow_commit, release_url, rights_path=None,
           config_path=None):
    manifest = json.loads(read_authored_json(ROOT / 'scripts/legacy-native-tool-manifest.json'))
    build_bytes = read_authored_json(config_path or ROOT / 'assets/native-build.json')
    build = json.loads(build_bytes)
    version = build.get('snapperVersion', manifest['snapperVersion'])
    legacy_config = (sha(build_bytes) == manifest['build']['configSha256']
                     and build['sourceCommit'] == manifest['source']['commit']
                     and version == manifest['snapperVersion'])
    if 'snapperVersion' in build or build['sourceCommit'] != manifest['source']['commit']:
        version = build.get('snapperVersion', '')
        if not re.fullmatch(r'\d+\.\d+\.\d+', version):
            raise ValueError('Changed native source requires an explicit Snapper version')
        manifest['snapperVersion'] = version
        manifest['source'].update(commit=build['sourceCommit'], tag='v' + version)
    manifest['schemaVersion'] = 2
    manifest['build'] = {'runId': run_id, 'workflowCommit': workflow_commit,
                         'rights': 'pending independent reconciliation', 'configSha256': sha(build_bytes)}
    supplement = None
    if rights_path is not None:
        supplement_bytes = read_authored_json(rights_path)
        if len(supplement_bytes) > 1_000_000:
            raise ValueError('Rights supplement exceeds bound')
        supplement = json.loads(supplement_bytes)
        if (supplement['schemaVersion'] != 1 or supplement['sourceCommit'] != build['sourceCommit']
                or str(supplement['githubRun']) != str(run_id)
                or supplement['workflowCommit'] != workflow_commit):
            raise ValueError('Rights supplement provenance mismatch')
        manifest['build']['rightsSupplementSha256'] = sha(supplement_bytes)
        # This separately authored repack evidence must never masquerade as build output.
        manifest['build']['rightsSupplement'] = supplement
    output.mkdir(parents=True, exist_ok=False)
    for key, spec in manifest['platforms'].items():
        directory = inputs / ('native-' + key)
        binary_name = pathlib.PurePosixPath(spec['executable']).name
        evidence_bytes = {name: read(directory / name) for name in (*FILES, binary_name)}
        evidence = json.loads(evidence_bytes['build-evidence.json'])
        if (evidence.get('configSha256') != sha(build_bytes)
                or evidence.get('snapperVersion') != version):
            if not (legacy_config and 'configSha256' not in evidence and 'snapperVersion' not in evidence):
                raise ValueError('Hosted build configuration/version mismatch: ' + key)
        if (str(evidence['githubRun']) != str(run_id) or evidence['workflowCommit'] != workflow_commit
                or evidence['source'] != build['sourceCommit'] or evidence['lockSha256'] != build['lockSha256']
                or evidence['manifestSha256'] != build['manifestSha256']
                or evidence['target'] != build['tools'][key]['target']
                or evidence['profile'] != build['profile'] or evidence['features'] != build['features']
                or not evidence['rust'].startswith('rustc ' + build['rust'] + ' ')
                or evidence['rustRuntimeLicenseInputs'] != build['rustRuntimeLicenseInputs']
                or any(evidence['tools'][name]['archive'] != build['tools'][key][name]
                       for name in ('cargo-about', 'cargo-auditable'))
                or evidence['extractorSource'] != build['auditExtractor']):
            raise ValueError('Hosted build provenance mismatch: ' + key)
        expected = {name: sha(data) for name, data in evidence_bytes.items() if name != VOCABULARY['selfHashExcluded']}
        if evidence['files'] != expected or evidence['binarySha256'] != expected[binary_name]:
            raise ValueError('Hosted evidence byte mismatch: ' + key)
        inventory = json.loads(evidence_bytes['component-inventory.json'])
        if inventory['binarySha256'] != expected[binary_name]:
            raise ValueError('Native inventory is not bound to binary')
        if supplement is not None:
            if supplement['binarySha256'][key] != expected[binary_name]:
                raise ValueError('Rights supplement binary mismatch')
            components = {(p['name'], p['version']): p for p in inventory['packages']}
            for item in supplement['components']:
                component = components[(item['name'], item['version'])]
                if component['sourceArchiveSha256'] != item['sourceArchiveSha256']:
                    raise ValueError('Rights supplement source mismatch')
                for notice in item['notices']:
                    if sha(notice['text'].encode('utf-8')) != notice['sha256']:
                        raise ValueError('Rights supplement notice mismatch')
                    if ('sourceFileSha256' in notice and
                            component['sourceFileSha256'].get(notice['path']) != notice['sourceFileSha256']):
                        raise ValueError('Rights supplement original-file mismatch')
                for matched in item.get('sourceCorrespondence', {}).get('sourceMatches', []):
                    if component['sourceFileSha256'].get(matched['cratePath']) != matched['sha256']:
                        raise ValueError('Rights supplement correspondence mismatch')
            evidence_bytes['rights-evidence.json'] = supplement_bytes
            sections = ['Original source notices added during qualified repacking.\n'
                        'Original hosted build outputs remain unchanged.\n'
                        'Component licenses remain applicable; wrapper license is AGPL-3.0-only.']
            for item in supplement['components']:
                for notice in item['notices']:
                    sections.append(f"\n===== {item['name']} {item['version']} / {notice.get('path', 'source notice')} =====\n{notice['text']}")
            # Render with LF; rights-evidence retains original text and its byte hash.
            evidence_bytes['SUPPLEMENTAL-NOTICES.txt'] = ('\n'.join(sections) + '\n').replace('\r\n', '\n').replace('\r', '\n').encode('utf-8')
            expected.update({name: sha(evidence_bytes[name]) for name in VOCABULARY['supplementMembers']})
        archive_name = VOCABULARY['platformArchives'][key]
        stream = io.BytesIO()
        if key.startswith('win'):
            with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
                for name, data in sorted(evidence_bytes.items()):
                    info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
                    info.create_system = 3
                    info.external_attr = 0o100644 << 16
                    info.compress_type = zipfile.ZIP_DEFLATED
                    archive.writestr(info, data)
        else:
            with tarfile.open(fileobj=stream, mode='w:xz') as archive:
                for name, data in sorted(evidence_bytes.items()):
                    info = tarfile.TarInfo(name)
                    info.size = len(data)
                    info.mode = 0o755 if name == binary_name else 0o644
                    info.mtime = 0
                    archive.addfile(info, io.BytesIO(data))
        data = stream.getvalue()
        if len(data) > 40_000_000:
            raise ValueError('Frozen archive exceeds acquisition bound')
        (output / archive_name).write_bytes(data)
        spec.update({'sha256': expected[binary_name], 'archiveSha256': sha(data),
                     'url': release_url.rstrip('/') + '/' + archive_name,
                     'files': {name: sha(data) for name, data in sorted(evidence_bytes.items())}})
    (output / 'tool-manifest.candidate.json').write_bytes((json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8'))
    return manifest


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', newline='\n')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs', type=pathlib.Path, required=True)
    parser.add_argument('--output', type=pathlib.Path, required=True)
    parser.add_argument('--run-id', required=True)
    parser.add_argument('--workflow-commit', required=True)
    parser.add_argument('--release-url', required=True)
    parser.add_argument('--rights', type=pathlib.Path,
                        help='Separate reviewed original-notice supplement; does not grant approval')
    parser.add_argument('--config', type=pathlib.Path, default=ROOT / 'assets/native-build.json',
                        help='Exact build input used by the hosted run; accepted manifest remains unchanged')
    args = parser.parse_args()
    print(json.dumps(freeze(args.inputs, args.output, args.run_id, args.workflow_commit, args.release_url, args.rights, args.config)))
