// SPDX-License-Identifier: AGPL-3.0-only
globalThis.fetch = () => {
  throw new Error("Offline qualification prohibits fetch");
};
