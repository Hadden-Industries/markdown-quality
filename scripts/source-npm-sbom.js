// SPDX-License-Identifier: AGPL-3.0-only
/** Project and recheck the production closure of npm's exact virtual lock. */
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { producerToolchain } from "./commands.js";
import { assertNativeNpmRuntime } from "./consumer-toolchain.js";

const pathProperty = "markdown-quality:npm-lock-location";
const edgeProperty = "markdown-quality:npm-lock-edge";
const algorithms = {
  sha1: "SHA-1",
  sha256: "SHA-256",
  sha384: "SHA-384",
  sha512: "SHA-512",
};
const packageRef = (node) => "npm:" + (node.location || ".");
const ordered = (values) => [...values].sort();
const absoluteFilePath = (path) => /^\/(?!\/)|^[A-Za-z]:\//u.test(path);
const portablePath = (path) => posix.normalize(path.replaceAll("\\", "/"));

/** Compare recorded paths without resolving the old lock against the new scratch directory. */
function verifyRecipientArchiveEdge(edge, recipient) {
  assert.equal(edge.to.location, `node_modules/${recipient.package}`);
  assert.match(edge.spec, /^file:/u);
  assert.match(edge.to.resolved, /^file:/u);
  assert.match(recipient.lockResolved, /^file:/u);
  const requested = portablePath(edge.spec.slice(5));
  const locked = portablePath(recipient.lockResolved.slice(5));
  const url = new URL(recipient.distributionUrl);
  assert.ok(url.protocol === "file:" && !url.host && !url.search && !url.hash);
  const windows = /^\/[A-Za-z]:\//u.test(url.pathname);
  const distributed = portablePath(fileURLToPath(url, { windows }));
  for (const path of [requested, locked, distributed])
    assert.equal(posix.basename(path), recipient.filename);
  const matchesSuffix = (path) =>
    distributed.endsWith("/" + path.replace(/^(?:\.\.\/)+/u, ""));

  if (absoluteFilePath(requested)) {
    assert.equal(
      requested,
      distributed,
      "Recipient request differs from the original distribution",
    );
    // npm may have stored a path relative to the original installation root.
    const matches = absoluteFilePath(locked)
      ? locked === distributed
      : matchesSuffix(locked);
    assert.ok(
      matches,
      "Recipient resolution differs from the original distribution",
    );
  } else {
    assert.equal(
      locked,
      requested,
      "Recipient relative resolution differs from its request",
    );
    assert.ok(
      matchesSuffix(locked),
      "Recipient relative resolution differs from the original distribution",
    );
  }
}

async function productionGraph(
  root,
  cli,
  { recipient, omitOptional = false } = {},
) {
  const require = createRequire(cli);
  const npmRoot = realpathSync(dirname(dirname(cli)));
  const npm = { version: assertNativeNpmRuntime(cli).npm };
  const bundled = realpathSync(join(npmRoot, "node_modules"));
  const npmDependency = (name) => {
    const directory = realpathSync(join(bundled, name));
    const modulePath = realpathSync(require.resolve(directory));
    assert.ok(
      directory.startsWith(bundled + sep) &&
        modulePath.startsWith(directory + sep),
      "Unexpected npm-owned module path: " + name,
    );
    const metadata = JSON.parse(readFileSync(join(directory, "package.json")));
    assert.equal(metadata.name, name);
    return { module: require(modulePath), metadata };
  };
  const semver = npmDependency("semver").module;
  const [Arborist, ssri, npa] = [
    "@npmcli/arborist",
    "ssri",
    "npm-package-arg",
  ].map((name) => {
    const { module, metadata } = npmDependency(name);
    assert.ok(semver.satisfies(process.versions.node, metadata.engines.node));
    return module;
  });
  const encoder = realpathSync(
    join(npmRoot, "lib", "utils", "sbom-cyclonedx.js"),
  );
  assert.ok(encoder.startsWith(npmRoot + sep));
  const { cyclonedxOutput } = require(encoder);
  const tree = await new Arborist({ path: root }).loadVirtual();
  const actual = new Map();
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop();
    if (actual.has(node.location)) {
      assert.equal(actual.get(node.location).node, node);
      continue;
    }
    assert.ok(
      !node.isLink && !node.extraneous,
      "Linked or extraneous production dependency",
    );
    if (node !== tree) {
      assert.match(node.location, /^node_modules\//u);
      if (recipient && node.location === "node_modules/" + recipient.package) {
        assert.match(node.resolved, /^file:/u);
        assert.equal(node.integrity, recipient.integrity);
        assert.equal(node.version, recipient.version);
      } else assert.ok(node.resolved?.startsWith("https://"));
      assert.match(node.integrity, /^sha(?:256|384|512)-/u);
    }
    const edges = [];
    for (const edge of node.edgesOut.values()) {
      if (
        edge.type === "dev" &&
        !(recipient && node === tree && edge.name === recipient.package)
      )
        continue;
      if (
        omitOptional &&
        edge.to?.optional &&
        ["optional", "peerOptional"].includes(edge.type)
      )
        continue;
      if (!edge.to) {
        assert.ok(
          ["optional", "peerOptional"].includes(edge.type),
          "Unresolved production npm edge: " +
            node.location +
            " -> " +
            edge.name,
        );
        continue;
      }
      if (recipient && node === tree && edge.name === recipient.package)
        verifyRecipientArchiveEdge(edge, recipient);
      else
        assert.equal(
          edge.valid,
          true,
          "Invalid production npm edge: " + node.location + " -> " + edge.name,
        );
      edges.push({
        name: edge.name,
        type: edge.type,
        spec: edge.spec,
        target: packageRef(edge.to),
      });
      pending.push(edge.to);
    }
    actual.set(node.location, {
      node,
      edges: edges.sort((a, b) => a.name.localeCompare(b.name, "en")),
    });
  }
  return {
    tree,
    npm,
    cyclonedxOutput,
    ssri,
    npa,
    records: [...actual.values()].sort((a, b) =>
      a.node.location.localeCompare(b.node.location, "en"),
    ),
  };
}

function locationComponent(native, { node, edges }) {
  // Native CycloneDX metadata is kept. The virtual lock owns package locations
  // and edge types, including repeated versions and npm aliases.
  return {
    ...native,
    "bom-ref": packageRef(node),
    properties: [
      ...native.properties.filter(
        ({ name }) => name !== "cdx:npm:package:development",
      ),
      { name: pathProperty, value: node.location || "." },
      ...edges.map((edge) => ({
        name: edgeProperty,
        value: JSON.stringify(edge),
      })),
    ],
  };
}

/** npm's CycloneDX encoder remains the component authority. Reachability comes from Arborist. */
export async function generateSourceNpmSbom(
  root,
  cli = producerToolchain().cli,
) {
  const graph = await productionGraph(root, cli);
  const { npm, tree, records, cyclonedxOutput } = graph;
  const npmCdx = (nodes) =>
    cyclonedxOutput({
      npm,
      nodes,
      packageType: "library",
      packageLockOnly: true,
    });
  const result = npmCdx([tree]);
  const rootRecord = records.find(({ node }) => node === tree);
  result.metadata.component = locationComponent(
    result.metadata.component,
    rootRecord,
  );
  result.components = records
    .filter(({ node }) => node !== tree)
    .map((record) => {
      const [component] = npmCdx([tree, record.node]).components;
      return locationComponent(component, record);
    });
  result.dependencies = records.map(({ node, edges }) => ({
    ref: packageRef(node),
    dependsOn: ordered(new Set(edges.map(({ target }) => target))),
  }));
  verifyGraph(result, graph);
  return result;
}

function verifyGraph(bom, { tree, records, ssri, npa }) {
  assert.equal(bom.bomFormat, "CycloneDX");
  assert.equal(bom.specVersion, "1.5");
  assert.equal(bom.metadata.component["bom-ref"], packageRef(tree));
  const components = [bom.metadata.component, ...bom.components];
  const componentByRef = new Map(
    components.map((value) => [value["bom-ref"], value]),
  );
  const dependencies = new Map(
    bom.dependencies.map((value) => [value.ref, value.dependsOn]),
  );
  const references = ordered(records.map(({ node }) => packageRef(node)));
  assert.equal(
    componentByRef.size,
    components.length,
    "Duplicate npm source inventory component",
  );
  assert.equal(
    dependencies.size,
    bom.dependencies.length,
    "Duplicate npm source inventory edge list",
  );
  assert.deepEqual(
    ordered(componentByRef.keys()),
    references,
    "Missing or extra npm source inventory location",
  );
  assert.deepEqual(
    ordered(dependencies.keys()),
    references,
    "Missing or extra npm source inventory edge list",
  );
  for (const { node, edges } of records) {
    const ref = packageRef(node),
      component = componentByRef.get(ref);
    assert.equal(
      component.name,
      node.packageName,
      "Wrong npm package identity at " + ref,
    );
    assert.equal(
      component.version,
      node.version,
      "Wrong npm version at " + ref,
    );
    const spec = npa(node.pkgid);
    assert.equal(
      component.purl,
      npa.toPurl(spec.type === "alias" ? spec.subSpec : spec),
      "Wrong npm package URL at " + ref,
    );
    assert.deepEqual(
      component.properties
        .filter(({ name }) => name === pathProperty)
        .map(({ value }) => value),
      [node.location || "."],
    );
    const recordedEdges = component.properties
      .filter(({ name }) => name === edgeProperty)
      .map(({ value }) => JSON.parse(value));
    assert.deepEqual(
      recordedEdges,
      edges,
      "npm source edge identities differ at " + ref,
    );
    assert.deepEqual(
      ordered(dependencies.get(ref)),
      ordered(new Set(edges.map(({ target }) => target))),
      "npm source dependency edges differ at " + ref,
    );
    if (node === tree) continue;
    const sri = ssri.parse(node.integrity, { single: true });
    assert.deepEqual(component.hashes, [
      { alg: algorithms[sri.algorithm], content: sri.hexDigest() },
    ]);
    assert.deepEqual(
      component.externalReferences
        .filter(({ type }) => type === "distribution")
        .map(({ url }) => url),
      [node.resolved],
    );
  }
  return {
    packages: records.length - 1,
    edges: records.reduce((sum, record) => sum + record.edges.length, 0),
  };
}

/** Reopen the graph totals carried by the authenticated source inventory. */
export function sourceNpmCensus(bom) {
  return {
    packages: bom.components.length,
    edges: [bom.metadata.component, ...bom.components].reduce(
      (count, part) =>
        count +
        part.properties.filter(({ name }) => name === edgeProperty).length,
      0,
    ),
  };
}

/** Verify exact production components and dependencies against the original lock, without a network read. */
export async function verifySourceNpmSbom(
  bom,
  root,
  cli = producerToolchain().cli,
) {
  return verifyGraph(bom, await productionGraph(root, cli));
}

async function withOriginalLock(bytes, operation, packageBytes) {
  const root = mkdtempSync(
    join(realpathSync(tmpdir()), "markdown-quality-lock-census-"),
  );
  try {
    const lock = JSON.parse(bytes);
    assert.equal(lock.lockfileVersion, 3);
    writeFileSync(join(root, "package-lock.json"), bytes, { flag: "wx" });
    writeFileSync(
      join(root, "package.json"),
      packageBytes ?? JSON.stringify(lock.packages[""]),
      { flag: "wx" },
    );
    return await operation(root);
  } finally {
    if (realpathSync(root) === root)
      rmSync(root, { recursive: true, force: true });
  }
}

/** Re-admit the archived producer's independently frozen production graph and input ranges. */
export async function verifyArchivedSourceNpmSbom(
  bom,
  lock,
  packageBytes,
  shippedMetadata,
) {
  const metadata = JSON.parse(packageBytes);
  assert.deepEqual(
    metadata.dependencies,
    shippedMetadata.dependencies,
    "Packed JavaScript dependency declarations differ from the original source",
  );
  return withOriginalLock(
    lock,
    async (root) => {
      const graph = await productionGraph(root, producerToolchain().cli);
      const rootEdges = graph.records.find(
        ({ node }) => node === graph.tree,
      ).edges;
      assert.deepEqual(
        Object.fromEntries(
          rootEdges
            .filter(({ type }) => type === "prod")
            .map(({ name, spec }) => [name, spec]),
        ),
        // A missing dependencies section projects to an empty production
        // edge map. Keep explicit invalid values distinguishable.
        Object.hasOwn(shippedMetadata, "dependencies")
          ? shippedMetadata.dependencies
          : {},
        "Packed JavaScript dependency declarations differ from the original producer lock",
      );
      return verifyGraph(bom, graph);
    },
    packageBytes,
  );
}

/** npm needs a name and version for the private fixture's CycloneDX root. */
export function recipientBomPackage(metadata) {
  return {
    ...metadata,
    name: metadata.name ?? "markdown-quality-frozen-consumer",
    version: metadata.version ?? "1.0.0",
  };
}

/** Reconcile each native recipient BOM against its own installed lock, not the producer's versions. */
export async function verifyRecipientNpmSbom(
  bom,
  lock,
  archive,
  shippedMetadata,
) {
  const { lockfileVersion, packages } = JSON.parse(lock);
  assert.equal(lockfileVersion, 3);
  const wrapper = packages["node_modules/" + archive.package];
  assert.equal(shippedMetadata.name, archive.package);
  assert.equal(shippedMetadata.version, archive.version);
  assert.equal(wrapper.version, archive.version);
  assert.equal(wrapper.integrity, archive.integrity);
  // The consumer lock chooses locations and resolutions. The original shipped
  // package owns the root edge specs, including aliases and optional peers.
  for (const field of [
    "dependencies",
    "optionalDependencies",
    "peerDependencies",
    "peerDependenciesMeta",
  ])
    assert.deepEqual(
      Object.hasOwn(wrapper, field) ? wrapper[field] : {},
      Object.hasOwn(shippedMetadata, field) ? shippedMetadata[field] : {},
      `Recipient core ${field} differ from the immutable packed package`,
    );
  const metadata = recipientBomPackage(packages[""]);
  const distributions = bom.components
    .find(({ name }) => name === archive.package)
    ?.externalReferences.filter(({ type }) => type === "distribution");
  assert.equal(
    distributions?.length,
    1,
    "Ambiguous recipient archive distribution",
  );
  return withOriginalLock(
    lock,
    async (root) => {
      const graph = await productionGraph(root, producerToolchain().cli, {
        recipient: {
          ...archive,
          distributionUrl: distributions[0].url,
          lockResolved: wrapper.resolved,
        },
        omitOptional: true,
      });
      const nativeId = (node) => node.packageName + "@" + node.version;
      const groups = new Map();
      const refByLocation = new Map(
        graph.records.map(({ node }) => [packageRef(node), nativeId(node)]),
      );
      for (const record of graph.records) {
        const id = nativeId(record.node);
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(record);
      }
      const items = [bom.metadata.component, ...bom.components];
      const byId = new Map(items.map((item) => [item["bom-ref"], item]));
      const dependencies = new Map(
        bom.dependencies.map(({ ref, dependsOn }) => [ref, dependsOn]),
      );
      assert.equal(byId.size, items.length, "Duplicate recipient component");
      assert.equal(
        dependencies.size,
        bom.dependencies.length,
        "Duplicate recipient edge list",
      );
      assert.deepEqual(
        ordered(byId.keys()),
        ordered(groups.keys()),
        "Recipient BOM components differ from the frozen consumer lock",
      );
      assert.deepEqual(
        ordered(dependencies.keys()),
        ordered(groups.keys()),
        "Recipient BOM edge lists differ from the frozen consumer lock",
      );
      for (const [id, occurrences] of groups) {
        const item = byId.get(id);
        const identities = new Set(
          occurrences.map(({ node }) => node.resolved + "\n" + node.integrity),
        );
        assert.equal(
          identities.size,
          1,
          "Conflicting same-version identities in the recipient lock: " + id,
        );
        const { node } = occurrences[0];
        if (node !== graph.tree)
          assert.ok(
            [node.packageName, node.name].includes(item.name),
            "Unexpected recipient package display name",
          );
        const spec = graph.npa(node.pkgid);
        assert.equal(
          item.purl,
          graph.npa.toPurl(spec.type === "alias" ? spec.subSpec : spec),
        );
        assert.equal(item.version, node.version);
        if (node !== graph.tree) {
          const sri = graph.ssri.parse(node.integrity, { single: true });
          assert.deepEqual(item.hashes, [
            { alg: algorithms[sri.algorithm], content: sri.hexDigest() },
          ]);
          if (node.packageName !== archive.package)
            assert.deepEqual(
              item.externalReferences
                .filter(({ type }) => type === "distribution")
                .map(({ url }) => url),
              [node.resolved],
            );
        }
        const observed = ordered(dependencies.get(id));
        // npm's native installed BOM represents a single physical occurrence per
        // name/version. Validate its exact adjacency against the independently
        // enumerated physical contexts, retaining the full location graph in the lock.
        assert.ok(
          occurrences.some(({ edges }) =>
            isDeepStrictEqual(
              observed,
              ordered(
                new Set(edges.map(({ target }) => refByLocation.get(target))),
              ),
            ),
          ),
          "Recipient BOM contains an unexplained dependency context: " + id,
        );
      }
      return {
        packages: graph.records.length - 1,
        identities: groups.size - 1,
      };
    },
    JSON.stringify(metadata),
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [mode, root, cli, sbom] = process.argv.slice(2);
  assert.ok(root && cli);
  if (mode === "generate" && !sbom) {
    process.stdout.write(
      JSON.stringify(await generateSourceNpmSbom(root, cli)) + "\n",
    );
  } else {
    assert.equal(mode, "verify");
    assert.ok(sbom);
    process.stdout.write(
      JSON.stringify(
        await verifySourceNpmSbom(JSON.parse(readFileSync(sbom)), root, cli),
      ) + "\n",
    );
  }
}
