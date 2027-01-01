// SPDX-License-Identifier: AGPL-3.0-only
// Real packed files and controlled fixtures qualify the streaming boundary.
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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
} from "node:fs";
import { rm } from "node:fs/promises";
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
const expected = new Set(packedMembers.keys());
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
  "scripts/package-archive.py",
];

function fixture(t, files = []) {
  const directory = mkdtempSync(join(tmpdir(), "markdown-evidence-transport-"));
  t.after(() =>
    rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    }),
  );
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

async function fixtureProvider(directory, signal) {
  const { provideRepositoryJson: provider } = await import(
    pathToFileURL(join(directory, "scripts/native-json-documents.mjs"))
  );
  return provider({ root: directory, signal });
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
  async (t) => {
    const packed = releaseQualificationDirectory("4.0.1");
    const manifestPath = join(root, packed, "release-manifest.json");
    const release = read(manifestPath);
    assert.equal(release.schemaVersion, 2);
    const [core] = release.archives;
    const directory = fixture(t, [
      packed + "/release-manifest.json",
      packed + "/" + core.filename,
    ]);
    mkdirSync(join(directory, "assets"));
    writeFileSync(
      join(directory, "assets/tool-manifest.json"),
      JSON.stringify(release.wasm),
    );
    writeFileSync(
      join(directory, "package.json"),
      JSON.stringify({
        type: "module",
        name: core.package,
        version: release.version,
      }),
    );
    assert.deepEqual(
      (await consumeProvider(directory)).sort(),
      core.files
        .filter(
          ({ path }) =>
            /\.(?:json|jsonld|sarif)$/iu.test(path) &&
            !path.startsWith("node_modules/"),
        )
        .map(({ path }) => packed + "/" + core.filename + "!/package/" + path)
        .sort(),
    );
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
    const platforms = ["win32-x64", "linux-x64"];
    assert.deepEqual(
      paths.sort(),
      [
        ...platforms.map(
          (platform) => "packages/" + platform + "/MPL-SOURCE.tar.xz!/" + vcs,
        ),
        ...[...platforms.map((platform) => "-" + platform), ""].map(
          (suffix) =>
            "dist/json-qualification/hadden-industries-markdown-quality" +
            suffix +
            "-3.0.4.tgz!/package/package.json",
        ),
      ].sort(),
    );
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

test("a source-only checkout has exactly one authority and two complete empty streams", async (t) => {
  const directory = fixture(t, ["package.json"]);
  const bytes = readFileSync(join(directory, "package.json"));
  const supplied = await fixtureProvider(directory);
  try {
    assert.deepEqual(await Array.fromAsync(supplied.authorities), [
      {
        path: "package.json",
        byteLength: String(bytes.length),
        sha256: sha256(bytes),
      },
    ]);
    assert.deepEqual(await Array.fromAsync(supplied.inventory), []);
    assert.deepEqual(await Array.fromAsync(supplied.documents), []);
  } finally {
    await supplied.close();
  }
});

const terminal = '    control({"type": "complete"})';
for (const phase of ["authorities", "inventory", "documents"]) {
  for (const [label, change, error] of [
    ["missing completion", "return", /completion missing/u],
    [
      "truncated frame",
      "sys.stdout.buffer.write(b'J')",
      /Truncated native provider frame/u,
    ],
  ]) {
    test("source-only stream refuses " + label + " in " + phase, async (t) => {
      const directory = fixture(t, ["package.json"]);
      mutateCollector(
        directory,
        terminal,
        "    if phase == '" +
          phase +
          "': " +
          change +
          "\n    else:\n    " +
          terminal,
      );
      await assert.rejects(consumeProvider(directory), error);
    });
  }
}

test("packed inventory requires even a consistently omitted member or authority", async (t) => {
  const { directory, manifest, archive } = packedFixture(t);
  const prefix = archive + "!/package/";
  assert.deepEqual(await consumeProvider(directory), [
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

const fragment = 65536;
const largeMember = "package/large.json";
const frameMembers = [
  "package.json",
  "data.JsOnLd",
  "scan.SARIF",
  "large.json",
];
function framePaths(archive) {
  return frameMembers.map((name) => archive + "!/package/" + name);
}

/** Place a split scalar inside a known multi-frame package member. */
function frameFixture(t) {
  // The opening quote and ASCII prefix leave one byte for the four-byte scalar.
  const body = Buffer.from(
    JSON.stringify("a".repeat(fragment - 2) + "🌍" + "b".repeat(fragment)),
  );
  const packedSample = packedFixture(t, { "large.json": body });
  const { directory, archive } = packedSample;
  const bytes = readFileSync(join(directory, archive));
  const pin = {
    path: archive,
    byteLength: String(bytes.length),
    sha256: sha256(bytes),
  };
  const path = archive + "!/" + largeMember;
  return { ...packedSample, body, pin, path };
}

test("multi-frame JSON preserves the packed source, order and original UTF-8 bytes", async (t) => {
  const { directory, manifest, archive, originals, pin, body } =
    frameFixture(t);
  assert.ok(body.length > 2 * fragment);
  assert.deepEqual(
    body.subarray(fragment - 1, fragment + 3),
    Buffer.from("🌍"),
  );
  const expected = frameMembers.map((name) => ({
    path: archive + "!/package/" + name,
    byteLength: String(originals[name].length),
    sha256: sha256(originals[name]),
    source: { kind: "archive-member", ...pin, memberPath: "package/" + name },
  }));
  const supplied = await fixtureProvider(directory);
  try {
    const authorities = await Array.fromAsync(supplied.authorities);
    assert.deepEqual(
      authorities.map((entry) => entry.path),
      [...releaseInputs, manifest, archive],
    );
    assert.deepEqual(authorities.at(-1), pin);
    const inventory = await Array.fromAsync(supplied.inventory);
    assert.deepEqual(inventory, expected);
    let index = 0;
    for await (const document of supplied.documents) {
      const { path, source, sha256: digest } = expected[index++];
      assert.equal(document.path, path);
      assert.deepEqual(document.source, source);
      const original = originals[source.memberPath.slice("package/".length)];
      let offset = 0;
      const hash = createHash("sha256");
      for await (const chunk of document.chunks) {
        assert.ok(
          Buffer.isBuffer(chunk) &&
            chunk.length > 0 &&
            chunk.length <= fragment,
        );
        assert.deepEqual(chunk, original.subarray(offset, offset + fragment));
        hash.update(chunk);
        offset += chunk.length;
      }
      assert.equal(offset, original.length);
      assert.equal(hash.digest("hex"), digest);
    }
    assert.equal(index, expected.length);
  } finally {
    await supplied.close();
  }
});

const dataFrame =
  '                    frame("D", body[offset : offset + FRAGMENT])';

/** Pause the reader at the first fragment of the selected member, after its siblings. */
async function atFirstFragment(
  { directory, archive, path, body },
  signal,
  check,
) {
  const supplied = await fixtureProvider(directory, signal);
  try {
    const paths = framePaths(archive);
    for await (const document of supplied.documents) {
      assert.equal(document.path, paths.shift());
      if (document.path !== path) {
        for await (const chunk of document.chunks) void chunk;
        continue;
      }
      const chunks = document.chunks[Symbol.asyncIterator]();
      assert.deepEqual((await chunks.next()).value, body.subarray(0, fragment));
      await check(supplied, chunks);
      return;
    }
    assert.fail("Missing " + path);
  } finally {
    await supplied.close();
  }
}

for (const action of ["close", "abort"]) {
  test(
    action +
      " reaps a blocked multi-frame producer while consumption is paused",
    async (t) => {
      const sample = frameFixture(t);
      const controller = new AbortController();
      const reason = new Error("cancel packed sample");
      // Publish the producer PID before flushing the fragment. Hold it in the
      // selected body so that buffered output or normal exit cannot pass the test.
      mutateCollector(
        sample.directory,
        dataFrame,
        [
          "                    import os, time",
          `                    if member == '${largeMember}':`,
          "                        (ROOT / 'producer.pid').write_text(str(os.getpid()))",
          dataFrame,
          `                    if member == '${largeMember}': time.sleep(20)`,
        ].join("\n"),
      );
      await atFirstFragment(
        sample,
        controller.signal,
        async (supplied, chunks) => {
          const pid = Number(
            readFileSync(join(sample.directory, "producer.pid"), "utf8"),
          );
          assert.equal(process.kill(pid, 0), true);
          const deadline = performance.now() + 5000;
          if (action === "close") await supplied.close();
          else {
            controller.abort(reason);
            while (performance.now() < deadline) {
              try {
                process.kill(pid, 0);
              } catch (error) {
                assert.equal(error.code, "ESRCH");
                break;
              }
              await delay(20);
            }
          }
          assert.ok(
            performance.now() < deadline,
            "Producer did not settle while paused",
          );
          assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
          await assert.rejects(
            chunks.next(),
            action === "close" ? /closed/u : (error) => error === reason,
          );
        },
      );
    },
  );
}

test("EOF inside the multi-frame member rejects the incomplete body", async (t) => {
  const sample = frameFixture(t);
  mutateCollector(
    sample.directory,
    dataFrame,
    dataFrame + `\n                    if member == '${largeMember}': return`,
  );
  await atFirstFragment(sample, undefined, async (_, chunks) => {
    await assert.rejects(
      chunks.next(),
      /completion missing|document end missing/u,
    );
  });
});

for (const phase of ["authorities", "inventory", "documents"]) {
  test(
    "multi-frame package requires explicit completion of " + phase,
    async (t) => {
      const { directory, manifest, archive } = frameFixture(t);
      mutateCollector(
        directory,
        terminal,
        `    if phase != '${phase}':\n    ` + terminal,
      );
      const supplied = await fixtureProvider(directory);
      const seen = [];
      try {
        await assert.rejects(async () => {
          for await (const entry of supplied[phase]) {
            if (phase === "documents") {
              for await (const chunk of entry.chunks) void chunk;
            } else assert.match(entry.sha256, /^[a-f0-9]{64}$/u);
            seen.push(entry.path);
          }
        }, /completion missing/u);
        if (phase === "authorities")
          assert.deepEqual(seen, [...releaseInputs, manifest, archive]);
        else assert.deepEqual(seen, framePaths(archive));
      } finally {
        await supplied.close();
      }
    },
  );
}

test("a changed multi-frame archive cannot supply bytes after inventory", async (t) => {
  const { directory, archive } = frameFixture(t);
  const supplied = await fixtureProvider(directory);
  try {
    assert.deepEqual(
      (await Array.fromAsync(supplied.inventory)).map((entry) => entry.path),
      framePaths(archive),
    );
    const file = join(directory, archive);
    const bytes = readFileSync(file);
    // Flip a gzip timestamp byte, preserving both length and expanded content.
    bytes[4] ^= 1;
    writeFileSync(file, bytes);
    await assert.rejects(async () => {
      for await (const document of supplied.documents) {
        assert.fail(
          "Unexpected document after archive change: " + document.path,
        );
      }
    }, /Native archive identity mismatch/u);
  } finally {
    await supplied.close();
  }
});
