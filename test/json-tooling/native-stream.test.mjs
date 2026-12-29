// SPDX-License-Identifier: AGPL-3.0-only
// Real packed files and frozen oracles qualify the streaming boundary.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  readFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { canonicalJson } from "../../src/contracts.js";
import { provideRepositoryJson } from "../../scripts/native-json-documents.mjs";
import { repositoryPython } from "../../scripts/python-target.js";
import {
  releaseContract,
  releaseQualificationDirectory,
} from "../../scripts/release-coordinates.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const { qualificationDirectory: packed, backend } = releaseContract(
  read(join(root, "package.json")).version,
);
const releaseAuthority =
  backend === "first-party" ? "package.json" : "assets/tool-manifest.json";
const releaseInputs = [...new Set(["package.json", releaseAuthority])];
const manifestPath = join(root, packed, "release-manifest.json");
const release = existsSync(manifestPath) ? read(manifestPath) : null;
const core = release?.archives[0];
const incumbentFiles = ["owlapi", "webvowl"].map(
  (name) => "test/fixtures/performance-incumbents/" + name + ".json.gz",
);
const incumbentPaths = incumbentFiles.map(
  (path) => path + "!/" + path.split("/").at(-1).slice(0, -3),
);
const expected = new Set(incumbentPaths);
const packedMembers = new Map(
  (core?.files ?? [])
    .filter(
      ({ path }) =>
        /\.(?:json|jsonld|sarif)$/iu.test(path) &&
        !path.startsWith("node_modules/"),
    )
    .map((member) => [
      packed + "/" + core.filename + "!/package/" + member.path,
      member,
    ]),
);
for (const path of packedMembers.keys()) expected.add(path);
const fixtureFiles = [
  "scripts/release-bytes.js",
  "scripts/release-coordinates.js",
  "scripts/release-identity.js",
  "scripts/commands.js",
  "scripts/ci-observation.js",
  "scripts/qualification-budgets.js",
  "scripts/consumer-toolchain.js",
  "scripts/native-json-documents.mjs",
  "scripts/python-target.js",
  "scripts/collect-json-documents.py",
  "scripts/qualify-performance.py",
  "scripts/package-archive.py",
  "test/fixtures/performance-oracles.json",
  "test/fixtures/performance-policies.json",
  "test/fixtures/performance-incumbent-severities.json",
  ...incumbentFiles,
];

function fixture(t, files = []) {
  const directory = mkdtempSync(join(tmpdir(), "markdown-evidence-transport-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const path of [...fixtureFiles, ...files]) {
    const target = join(directory, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, path), target);
  }
  symlinkSync(
    dirname(dirname(repositoryPython(root))),
    join(directory, ".venv"),
    process.platform === "win32" ? "junction" : "dir",
  );
  return directory;
}

async function fixtureProvider(directory) {
  const { provideRepositoryJson: provider } = await import(
    pathToFileURL(join(directory, "scripts/native-json-documents.mjs"))
  );
  return provider({ root: directory });
}

function python(code, ...args) {
  const result = spawnSync(
    repositoryPython(root),
    ["-I", "-B", "-c", code, ...args],
    { cwd: root, encoding: "utf8", windowsHide: true, timeout: 30000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("archive owner streams the complete current JSON inventory in bounded fragments", async () => {
  if (release)
    assert.deepEqual(
      release.archives.map(({ name }) => name),
      ["core"],
    );
  const supplied = await provideRepositoryJson({ root });
  try {
    for (const key of ["authorities", "inventory", "documents"])
      assert.equal(
        typeof supplied[key]?.[Symbol.asyncIterator],
        "function",
        key,
      );
    const authorities = new Map(),
      inventory = new Map(),
      seen = new Set();
    for await (const entry of supplied.authorities) {
      assert.equal(typeof entry.byteLength, "string");
      assert.equal(authorities.has(entry.path), false);
      authorities.set(entry.path, entry);
    }
    for await (const entry of supplied.inventory) {
      assert.equal(typeof entry.byteLength, "string");
      assert.equal(authorities.has(entry.source.path), true, entry.source.path);
      assert.equal(inventory.has(entry.path), false);
      inventory.set(entry.path, entry);
      const member = packedMembers.get(entry.path);
      if (member) {
        assert.equal(entry.byteLength, String(member.size));
        assert.equal(entry.sha256, member.sha256);
        assert.equal(entry.source.sha256, core.sha256);
      }
    }
    assert.deepEqual(new Set(inventory.keys()), expected);
    for await (const document of supplied.documents) {
      assert.equal(seen.has(document.path), false);
      seen.add(document.path);
      const pin = inventory.get(document.path);
      assert.ok(pin);
      let length = 0n;
      const hash = createHash("sha256");
      for await (const chunk of document.chunks) {
        assert.ok(Buffer.isBuffer(chunk) && chunk.length <= 65536);
        hash.update(chunk);
        length += BigInt(chunk.length);
      }
      assert.equal(String(length), pin.byteLength);
      assert.equal(hash.digest("hex"), pin.sha256);
    }
    assert.deepEqual(seen, expected);
  } finally {
    await supplied.close();
  }
});

function readPackedCoreArchive(manifestFile, summaryLines) {
  return JSON.parse(
    python(
      [
        "import hashlib, json, runpy, sys",
        "from pathlib import Path",
        "manifest = json.loads(Path(sys.argv[1]).read_bytes())",
        "core, = manifest['archives']",
        "reader = runpy.run_path('scripts/package-archive.py')['read_archive_members']",
        "_, _, _, bodies = reader(Path(sys.argv[1]).parent / core['filename'],",
        "    expected_sha256=core['sha256'], package_only=True, core_inventory=core['files'])",
        ...summaryLines,
      ].join("\n"),
      manifestFile,
    ),
  );
}

test(
  "the first-party core binds all packaged source bytes and contains no third-party runtime",
  { skip: !release },
  () => {
    const observed = readPackedCoreArchive(manifestPath, [
      "sources = {path[8:]: hashlib.sha256(data).hexdigest() for path,data in sorted(bodies.items())",
      "           if path.startswith('package/src/') and path.endswith('.js')}",
      "print(json.dumps({'sources':sources,'members':list(bodies),'package':json.loads(bodies['package/package.json'])}))",
    ]);
    assert.equal(release.schemaVersion, 3);
    assert.deepEqual(observed.sources, release.engineSources);
    assert.equal(
      createHash("sha256")
        .update(canonicalJson(observed.sources))
        .digest("hex"),
      release.engine.sourceSha256,
    );
    assert.ok(
      observed.members.every(
        (name) =>
          !/(?:node_modules|assets\/wasm|tool-manifest\.json|\.wasm$)/u.test(
            name,
          ),
      ),
    );
    for (const field of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "bundleDependencies",
      "bundledDependencies",
    ])
      assert.ok(!Object.hasOwn(observed.package, field));
  },
);

test(
  "archived v4 core contains the admitted module, glue and rights originals",
  {
    skip: !existsSync(
      join(
        root,
        releaseQualificationDirectory("4.0.1"),
        "release-manifest.json",
      ),
    ),
  },
  () => {
    const packed = releaseQualificationDirectory("4.0.1");
    const manifestPath = join(root, packed, "release-manifest.json");
    const release = read(manifestPath);
    assert.equal(release.schemaVersion, 2);
    const observed = readPackedCoreArchive(manifestPath, [
      "tool = bodies['package/assets/tool-manifest.json']",
      "print(json.dumps({'tool': json.loads(tool), 'toolSha256': hashlib.sha256(tool).hexdigest(),",
      "    'assets': {name.removeprefix('package/assets/wasm/'):",
      "         {'bytes': len(body), 'sha256': hashlib.sha256(body).hexdigest()}",
      "         for name, body in bodies.items() if name.startswith('package/assets/wasm/')}}))",
    ]);
    assert.equal(observed.toolSha256, release.toolManifestSha256);
    assert.deepEqual(observed.tool, release.wasm);
    const { engine } = observed.tool;
    assert.equal(engine.backend, "wasm");
    assert.deepEqual(observed.assets, {
      "snapper_bg.wasm": engine.wasm,
      "snapper.js": engine.glue,
      ...engine.notices,
    });
    assert.deepEqual(Object.keys(engine.notices).sort(), [
      "LICENSE.snapper",
      "THIRD_PARTY_RUST_NOTICES.txt",
    ]);
    for (const [file, pin] of Object.entries(release.wasmEvidence))
      assert.equal(
        createHash("sha256")
          .update(readFileSync(join(root, packed, file)))
          .digest("hex"),
        pin,
        file,
      );
  },
);

test("historical three-member stream still admits the byte-pinned native source member", async (t) => {
  const directory = fixture(t);
  const vcs = "webpki-roots-0.25.4/.cargo_vcs_info.json";
  const memberSha256 =
    "555820648728561eac884844e331dd2612e40e257637734b51bb4976bc1307e6";
  // A small historical fixture uses the exact original VCS record. The member
  // digest is independent of the new tar containers made for this test.
  python(
    [
      "import hashlib, io, json, sys, tarfile",
      "from pathlib import Path",
      "root, vcs = Path(sys.argv[1]), sys.argv[2]",
      "sha = lambda body: hashlib.sha256(body).hexdigest()",
      "version = '3.0.4'",
      "name = '@hadden-industries/markdown-quality'",
      "source_json = json.dumps({'git': {'sha1': '56a48f107273719904b3749010c35ef40e737039'},",
      "    'path_in_vcs': ''}, indent=2).encode()",
      "def pack(path, mode, entries):",
      "    path.parent.mkdir(parents=True, exist_ok=True)",
      "    with tarfile.open(path, mode) as archive:",
      "        for name, body in entries.items():",
      "            member = tarfile.TarInfo(name)",
      "            member.size = len(body)",
      "            archive.addfile(member, io.BytesIO(body))",
      "stage = root / 'dist/json-qualification'",
      "archive_list, platforms = [], {}",
      "for role in ('win32-x64', 'linux-x64', 'core'):",
      "    package = name if role == 'core' else name + '-' + role",
      "    members = {'package.json': json.dumps({'name': package, 'version': version}).encode()}",
      "    if role != 'core':",
      "        source = root / 'packages' / role / 'MPL-SOURCE.tar.xz'",
      "        pack(source, 'w:xz', {vcs: source_json})",
      "        members['MPL-SOURCE.tar.xz'] = source.read_bytes()",
      "        platforms[role] = {'package': package, 'files': {'MPL-SOURCE.tar.xz': sha(members['MPL-SOURCE.tar.xz'])}}",
      "    filename = package[1:].replace('/', '-') + '-' + version + '.tgz'",
      "    archive = stage / filename",
      "    pack(archive, 'w:gz', {'package/' + path: body for path, body in members.items()})",
      "    archive_list.append({'name': role, 'package': package, 'version': version,",
      "        'filename': filename, 'sha256': sha(archive.read_bytes()),",
      "        'files': [{'path': path, 'size': len(body), 'sha256': sha(body)} for path, body in members.items()]})",
      "(stage / 'release-manifest.json').write_text(json.dumps({'schemaVersion': 1, 'version': version,",
      "    'archives': archive_list}), encoding='utf-8')",
      "(root / 'assets').mkdir()",
      "(root / 'assets/tool-manifest.json').write_text(json.dumps({'platforms': platforms}), encoding='utf-8')",
      "(root / 'package.json').write_text(json.dumps({'name': name, 'version': version, 'type': 'module'}), encoding='utf-8')",
    ].join("\n"),
    directory,
    vcs,
  );
  const supplied = await fixtureProvider(directory);
  try {
    const paths = [];
    for await (const entry of supplied.inventory) {
      paths.push(entry.path);
      if (entry.path.endsWith("!/" + vcs)) {
        assert.equal(entry.byteLength, "94");
        assert.equal(entry.sha256, memberSha256);
      }
    }
    assert.deepEqual(
      paths.filter((path) => path.endsWith("!/" + vcs)).sort(),
      ["linux-x64", "win32-x64"].map(
        (platform) => "packages/" + platform + "/MPL-SOURCE.tar.xz!/" + vcs,
      ),
    );
    assert.equal(
      paths.filter((path) => path.endsWith("!/package/package.json")).length,
      3,
    );
    assert.equal(paths.length, 7);
  } finally {
    await supplied.close();
  }
});

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Build the manifest from the input bytes independently of either archive reader. */
function packedFixture(t, extra = {}, { includeJson = true } = {}) {
  const directory = fixture(t, releaseInputs);
  const { name, version } = read(join(directory, "package.json"));
  const filename = "sample.tgz";
  const archive = packed + "/" + filename;
  const manifest = packed + "/release-manifest.json";
  const originals = {
    "src/example.js": Buffer.from("export default 1;\n"),
    ...(includeJson && {
      "package.json": Buffer.from(JSON.stringify({ name, version })),
      "data.JsOnLd": Buffer.from("{}\n"),
      "scan.SARIF": Buffer.from("[]\n"),
    }),
    ...extra,
  };
  const files = Object.entries(originals).map(([path, body]) => {
    const file = join(directory, "inputs", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
    return { path, size: body.length, sha256: sha256(body) };
  });
  mkdirSync(join(directory, packed), { recursive: true });
  python(
    [
      "import sys, tarfile",
      "from pathlib import Path",
      "with tarfile.open(sys.argv[1], 'w:gz') as archive:",
      "    for path in sys.argv[3:]:",
      "        archive.add(Path(sys.argv[2]) / path, 'package/' + path)",
    ].join("\n"),
    join(directory, archive),
    join(directory, "inputs"),
    ...Object.keys(originals),
  );
  const engineSources = {
    "src/example.js": sha256(originals["src/example.js"]),
  };
  const pin = sha256(readFileSync(join(directory, archive)));
  writeFileSync(
    join(directory, manifest),
    JSON.stringify({
      schemaVersion: 3,
      version,
      engineSources,
      engine: {
        backend: "first-party",
        target: "node",
        version,
        sourceSha256: sha256(JSON.stringify(engineSources)),
      },
      archives: [
        { name: "core", package: name, version, filename, sha256: pin, files },
      ],
    }),
  );
  return { directory, manifest, archive, originals };
}

function mutateCollector(directory, anchor, replacement) {
  const file = join(directory, "scripts/collect-json-documents.py");
  const original = readFileSync(file, "utf8");
  assert.equal(original.split(anchor).length, 2, anchor);
  writeFileSync(file, original.replace(anchor, replacement));
}

async function consumeProvider(directory) {
  const supplied = await fixtureProvider(directory);
  try {
    for await (const entry of supplied.authorities) void entry;
    const paths = [];
    for await (const entry of supplied.inventory) paths.push(entry.path);
    const documents = [];
    for await (const document of supplied.documents) {
      for await (const chunk of document.chunks) void chunk;
      documents.push(document.path);
    }
    assert.deepEqual(documents, paths);
    return paths;
  } finally {
    await supplied.close();
  }
}

test("packed inventory requires even a consistently omitted member or authority", async (t) => {
  const { directory, manifest, archive } = packedFixture(t);
  const prefix = archive + "!/package/";
  assert.deepEqual(await consumeProvider(directory), [
    ...incumbentPaths,
    ...["package.json", "data.JsOnLd", "scan.SARIF"].map(
      (path) => prefix + path,
    ),
  ]);
  const logical = '            logical = path + "!/" + member';
  const authority = "        for path in authority_paths():";
  const file = join(directory, "scripts/collect-json-documents.py");
  const original = readFileSync(file);
  for (const [label, anchor, change] of [
    ["one", logical, "if member == 'package/data.JsOnLd': continue"],
    ["all", logical, "if path.endswith('.tgz'): continue"],
    ["manifest", authority, `if path == '${manifest}': continue`],
    ["archive", authority, `if path == '${archive}': continue`],
    [
      "case",
      logical,
      "logical = logical.replace('data.JsOnLd', 'data.jsonld')",
    ],
    [
      "origin",
      logical,
      "if member == 'package/scan.SARIF': member = 'package/other.json'",
    ],
    ["bytes", logical, "if member == 'package/scan.SARIF': body = b'{}\\n'"],
    [
      "source size",
      logical,
      "if member == 'package/scan.SARIF': source['byteLength'] = '1'",
    ],
    [
      "source digest",
      logical,
      "if member == 'package/scan.SARIF': source['sha256'] = '0' * 64",
    ],
    [
      "duplicate",
      authority,
      "if path.endswith('.tgz'): control({'type':'authority', 'entry':identity(path, read_owned(path))})",
    ],
    ["extra", logical, "if member == 'package/scan.SARIF': logical += '.json'"],
    [
      "document origin",
      logical,
      "if phase == 'documents' and member == 'package/scan.SARIF': member = 'package/other.json'",
    ],
    [
      "document missing",
      logical,
      "if phase == 'documents' and member == 'package/scan.SARIF': continue",
    ],
  ]) {
    await t.test(label, async () => {
      writeFileSync(file, original);
      mutateCollector(directory, anchor, anchor + "\n            " + change);
      await assert.rejects(consumeProvider(directory), /Packed JSON/u);
    });
  }
});

test("a packed tuple cannot declare only non-JSON members", async (t) => {
  const { directory } = packedFixture(t, {}, { includeJson: false });
  await assert.rejects(
    consumeProvider(directory),
    /Packed JSON package manifest missing/u,
  );
});

test("packed inventory rejects mixed-case unsupported dialects", async (t) => {
  const { directory } = packedFixture(t, {
    "extra.JsOnC": Buffer.from("{}\n"),
  });
  await assert.rejects(
    consumeProvider(directory),
    /Packed JSON unsupported dialect/u,
  );
});

test("closing a paused native body revokes delivery and settles its owned child", async () => {
  const supplied = await provideRepositoryJson({ root });
  const documents = supplied.documents[Symbol.asyncIterator]();
  try {
    const first = await documents.next();
    assert.equal(first.done, false);
    const chunks = first.value.chunks[Symbol.asyncIterator]();
    assert.ok((await chunks.next()).value.length > 0);
    await supplied.close();
    await assert.rejects(chunks.next(), /closed/u);
  } finally {
    await documents.return();
    await supplied.close();
  }
});

test("EOF after admitted metadata cannot replace the explicit completion frame", async (t) => {
  const directory = fixture(t, [
    ...releaseInputs,
    ...(release
      ? [packed + "/release-manifest.json", packed + "/" + core.filename]
      : []),
  ]);
  const collector = join(directory, "scripts/collect-json-documents.py");
  const before = readFileSync(collector, "utf8");
  const terminal = '    control({"type": "complete"})';
  assert.equal(
    before.split(terminal).length,
    2,
    "The fault changes exactly the final marker",
  );
  writeFileSync(
    collector,
    before.replace(terminal, "    # Deliberate EOF before completion."),
  );
  const supplied = await fixtureProvider(directory);
  const paths = [];
  try {
    await assert.rejects(async () => {
      for await (const entry of supplied.authorities) {
        assert.match(entry.sha256, /^[a-f0-9]{64}$/u);
        paths.push(entry.path);
      }
    }, /completion missing/u);
    assert.deepEqual(paths, [
      releaseAuthority,
      "test/fixtures/performance-oracles.json",
      ...incumbentFiles,
      ...(release
        ? [packed + "/release-manifest.json", packed + "/" + core.filename]
        : []),
    ]);
  } finally {
    await supplied.close();
  }
});

test("EOF within a sample cannot admit a complete archived document", async (t) => {
  const directory = fixture(t, releaseInputs);
  const collector = join(directory, "scripts/collect-json-documents.py");
  const owner = readFileSync(collector, "utf8");
  const frameBody = [
    "                for offset in range(0, len(body), FRAGMENT):",
    '                    frame("D", body[offset : offset + FRAGMENT])',
  ].join("\n");
  assert.equal(owner.split(frameBody).length, 2);
  writeFileSync(
    collector,
    owner.replace(
      frameBody,
      '                frame("D", body[:1])\n                return',
    ),
  );
  const supplied = await fixtureProvider(directory);
  const documents = supplied.documents[Symbol.asyncIterator]();
  try {
    const { value: first } = await documents.next();
    assert.equal(first.path, incumbentFiles[0] + "!/owlapi.json");
    const chunks = first.chunks[Symbol.asyncIterator]();
    assert.equal((await chunks.next()).value.length, 1);
    await assert.rejects(
      chunks.next(),
      /completion missing|document end missing/u,
    );
  } finally {
    await documents.return();
    await supplied.close();
  }
});
