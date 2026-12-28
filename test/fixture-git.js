// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from "node:child_process";

/** Keep an invoking checkout's index, work tree and Git configuration
 * overrides out of all commands that prepare disposable fixture repositories.
 */
export function fixtureGit(root, ...args) {
  return execFileSync("git", args, {
    cwd: root,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)),
    ),
    encoding: "utf8",
    windowsHide: true,
    timeout: 30000,
  });
}
