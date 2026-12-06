// SPDX-License-Identifier: AGPL-3.0-only
/** Qualify JSON from the actual staged/packed tuple before transporting archives. */
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { packRelease } from "./pack.js";
import { runJsonQualityCli } from "@hadden-industries/json-quality";
import { provideRepositoryJson } from "./native-json-documents.mjs";
import { resolveQualificationMatrix } from "./node-matrix.js";
import { metadata } from "../src/contracts.js";
import { releaseQualificationDirectory } from "./release-coordinates.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = releaseQualificationDirectory(metadata.version);
const matrix = process.env.NODE_QUALIFICATION_MATRIX
  ? JSON.parse(process.env.NODE_QUALIFICATION_MATRIX)
  : resolveQualificationMatrix();
packRelease(join(root, directory), matrix, { advanceCache: true });
process.exitCode = await runJsonQualityCli(["check"], () => ({
  root,
  requiredOutputs: [
    `${directory}/release-manifest.json`,
    `${directory}/source-sbom.cdx.json`,
  ],
  nativeProviders: { repositoryEvidence: provideRepositoryJson },
}));
