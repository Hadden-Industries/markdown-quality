// SPDX-License-Identifier: AGPL-3.0-only
// Shared inputs for the literal-layout suite and the development comparison.
// Their contract is preservation and convergence. They have no golden layout.
const fence = "`".repeat(3);
export const literalInputs = [];
for (const body of [
  " first\n \n second",
  "def sample():\n    pass\n    \n    return 1",
  "a  \n\t \nend",
  "\n \n\n",
]) {
  const plain = `${fence}diff meta\n${body}\n${fence}\n`;
  literalInputs.push(
    plain,
    plain
      .split("\n")
      .slice(0, -1)
      .map((line) => "> " + line)
      .join("\n") + "\n",
    "100. " + plain.split("\n").slice(0, -1).join("\n     ") + "\n",
    "~~\n\n" + plain.replaceAll(fence, "~~~~"),
    plain.replaceAll("\n", "\r\n"),
  );
}
literalInputs.push(
  "    a  \n\n    b  \n",
  "    a  \n \n    b  \n",
  "    a  \n     \n    b  \n",
  ">     a  \n> \n>     b  \n",
  "-     a  \n\n      b  \n",
  "    ```diff  \n    a\n    ```\n",
  "        ```\n        a\n",
  "\t```\n\ta\n",
  "> \t```diff\n> a  \n>  \n> ```\n",
  "> > ```python\n> > a  \n> >  \n> > ```\n",
  "```text\na  \n> ``` \n",
  "  ```text\na  \n  ```\n",
  "```text\n\ue000  \n\t \n```\n",
  "```text\n \n```\n",
  "```text\n\n```\n",
  "```text\na\u00a0\n```\n",
  "```text\n \n",
  "```text\na\n    ```   ",
  "```text\na\n    ```   \n",
  "```text\n    ```  \n```\n",
  "```text\n```   \n",
  `${fence}text\n${Array.from({ length: 256 }, (_, i) => String.fromCharCode(0xe000 + i)).join("")}  \n \n${fence}\n`,
);

export function literalOptions(input) {
  return { endOfLine: input.includes("\r\n") ? "crlf" : "lf" };
}
