// SPDX-License-Identifier: AGPL-3.0-only
import { opendirSync } from "node:fs";

/** Visit one entry at a time so callers can charge or skip it before retention. */
export function visitDirectoryEntries(directory, checkpoint, accept) {
  checkpoint?.();
  const handle = opendirSync(directory, { bufferSize: 1 });
  try {
    for (;;) {
      checkpoint?.();
      const entry = handle.readSync();
      checkpoint?.();
      if (entry === null) return;
      accept(entry);
    }
  } finally {
    handle.closeSync();
  }
}
