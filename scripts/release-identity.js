// SPDX-License-Identifier: AGPL-3.0-only
/** Trusted repository and package names for release workflows. */
export const repository = "Hadden-Industries/markdown-quality";
export const repositoryUrl = `https://github.com/${repository}`;
export const corePackage = "@hadden-industries/markdown-quality";

// Publication writes the Windows and Linux companions before the core package.
export const nativeReleasePlatforms = Object.freeze(["win32-x64", "linux-x64"]);
export const nativeReleasePackages = Object.freeze(
  Object.fromEntries(
    nativeReleasePlatforms.map((platform) => [
      platform,
      `${corePackage}-${platform}`,
    ]),
  ),
);
export const releaseMembers = Object.freeze({
  ...nativeReleasePackages,
  core: corePackage,
});
export const releaseMemberNames = Object.freeze(Object.keys(releaseMembers));
export const releasePackages = Object.freeze(Object.values(releaseMembers));

/** Immutable original for the owner-authorized 4.0.0 cutover rollback. */
export const rollbackRelease = Object.freeze({
  version: "3.0.4",
  releaseId: 450796016,
  tagSha: "0170b6cdd9e9f618d9147b8211a65ae8ee4a08c2",
  qualificationAssetId: 765864967,
  qualificationSha256:
    "2d5b95d6eb41ff702c96bbc6ee83a95e29aa5ee4fdc0e6674dad1e9fb0fd13c6",
});
