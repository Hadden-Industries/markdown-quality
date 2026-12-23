// SPDX-License-Identifier: AGPL-3.0-only
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fromMarkdown } from "mdast-util-from-markdown";
import { sentenceExamples } from "../scripts/formatter-oracle-sentences.mjs";
import { parse } from "../src/analysis.js";
import { selectChain, selectExpressions } from "../src/sentence-policy.js";
import {
  disjointExpressions,
  inlineExpressions,
  protectOpaqueLiterals,
} from "../src/literal-protection.js";
import { processLogicalDocument } from "../src/quality.js";
import {
  auditSentenceLayout,
  formatSentences,
} from "../src/sentence-layout.js";

const root = fileURLToPath(new URL("../", import.meta.url));

// Only an ordinary prose gap may change. The independent parse keeps
// all HTML, code, label contents, destinations and hard breaks intact.
function meaning(text) {
  const tree = fromMarkdown(text);
  const stack = [tree];
  while (stack.length) {
    const node = stack.pop();
    delete node.position;
    if (node.type === "text")
      node.value = node.value.replace(/[ \t\r\n]+/gu, " ");
    for (const child of node.children ?? []) stack.push(child);
  }
  return tree;
}

function checkLayout(input, expected, line = 1) {
  const tree = parse(input);
  const findings = auditSentenceLayout(input, tree);
  assert.deepEqual(
    findings.map(({ line, column, rule }) => [line, column, rule]),
    input === expected ? [] : [[line, 1, "fused"]],
    input,
  );
  assert.equal(formatSentences(input, tree), expected, input);
  const view = protectOpaqueLiterals(input, undefined, "lf");
  const protectedInput = view.sentenceView?.() ?? view;
  const output = formatSentences(
    protectedInput.text,
    parse(protectedInput.text),
    protectedInput,
  );
  assert.equal(protectedInput.restore(output), expected, input);
  assert.deepEqual(meaning(expected), meaning(input), input);
}

async function observe(input, mode) {
  const report = await processLogicalDocument({
    root,
    path: "docs/sentence-example.md",
    content: Buffer.from(input),
    mode,
  });
  assert.deepEqual(report.errors, [], input);
  assert.deepEqual(report.writtenPaths, [], input);
  for (const finding of report.diagnostics)
    if (finding.rule === "fused") assert.equal(finding.severity, "info", input);
  return {
    exit: report.exitCode,
    output: Buffer.from(report.document.contentBase64, "base64").toString(),
    rules: report.diagnostics.map(({ rule }) => rule),
  };
}

async function verify(input, expected, line = 1) {
  for (const source of new Set([input, expected])) {
    checkLayout(source, expected, line);
    const changed = source !== expected;
    assert.deepEqual(
      await observe(source, "check"),
      {
        exit: changed ? 1 : 0,
        output: source,
        rules: changed ? ["layout"] : [],
      },
      source,
    );
    assert.deepEqual(
      await observe(source, "format"),
      { exit: 0, output: expected, rules: [] },
      source,
    );
  }
}

async function beforeNext(phrase) {
  await verify(phrase + " Next.\n", phrase + "\nNext.\n");
}

test("a complete linked ending stays with its host inside the quotation", async () => {
  for (const suffix of ["m", "[m](./)", "[m<wbr>](./)", "[<wbr>m](./)"]) {
    await beforeNext("She said 'I'" + suffix + " ready.'");
  }
});

test("the following clause does not decide the preceding contraction", async () => {
  for (const suffix of ["m", "[m](./)"]) {
    const start = "She said 'I'" + suffix;
    await verify(
      start + " *ready.*' Next. Last.\n",
      start + " *ready.*'\nNext.\nLast.\n",
    );
    await beforeNext(start + " ready. Are you?'");
  }
});

test("a gap after an independent initial cannot keep a title open", async () => {
  await verify(
    "The film 'Up'[M](./) won. Next. Last.\n",
    "The film 'Up'[M](./) won.\nNext.\nLast.\n",
  );
});

test("an annotation after quoted punctuation has one visible continuation", async () => {
  for (const rest of ["ource", "<em>ource</em>"])
    await beforeNext("He wrote '*Yes.*'[s](./)" + rest + " and left.");
  for (const rest of ["ef", "<em>ef</em>", "<em>e</em>f"]) {
    const first = "He wrote '*Yes.*'[r](./)" + rest + " and left.";
    await verify(first + " Next. Last.\n", first + "\nNext.\nLast.\n");
  }
});

test("a textless link separates the linked initial from later prose", async () => {
  for (const content of ["", "<wbr>"])
    await beforeNext("Read 'Example'[Q](./)[" + content + "](./)today.");
});

test("word-break opportunities on either side leave the visible word unchanged", async () => {
  for (const [host, suffix] of [
    ["can", "t"],
    ["can<wbr>", "t<wbr>"],
    ["<wbr>can", "<wbr>t"],
    ["ca<wbr>n", "t"],
    ["**can**<wbr />", "t"],
  ]) {
    await beforeNext(
      "She said 'I [" + host + "](./)'[" + suffix + "](./) go.'",
    );
  }
});

test("a linked initial continues through HTML emphasis in the same name", async () => {
  for (const spelling of [
    "D'Angelo",
    "D'[A](./)ngelo",
    "D'[A<wbr>](./)ngelo",
    "D'[A<wbr>](./)<em>ngelo</em>",
    "D'[A](./)<em><strong>ngelo</strong></em>",
  ]) {
    await beforeNext("She said 'I met " + spelling + ". He waved.'");
  }
});

test("independent initials, citations, opaque content and hard breaks remain boundaries", async () => {
  for (const text of [
    "She wrote 'See map'[Q](./) for details.",
    "She wrote 'See map'[1](./) for details.",
    "She wrote 'See map'[Q](./) ![Hidden](https://example.com/image.jpg).",
    "She wrote 'See map'[Q](./)<em title=\"not a word\"></em> for details.",
  ])
    await beforeNext(text);
  for (const text of [
    "She said 'I'[m](./) ready.'\\\nNext.\n",
    "\x60\x60\x60text\nShe said 'I'[m<wbr>](./) ready.' Next.\n\x60\x60\x60\n",
  ])
    await verify(text, text);
});

test("an independent closing quote keeps complete linked endings inside speech", async () => {
  for (const phrase of [
    "She said 'He'[s](./) ready.'",
    "She said 'I'[d](./) go.'",
    "She said '*She*'[s<wbr>](./) ready. Are you?'",
    "She said 'Sam'[d](./) *agree.*'",
    "She said 'He'[s](./) sure I'[d](./) go.'",
    "She said 'I'[d](./) go (if I could).'",
  ])
    await beforeNext(phrase);
});

test("a linked initial after a title needs separate evidence of speech", async () => {
  for (const title of [
    "'Taxi'[M](./)",
    "'*Taxi*'[m](./)",
    "'Ta**x**i'[M](./)",
    "'Tax[i](./)'[m](./)",
    "'Tax<em>i</em>'[m](./)",
    "'Tax&#105;'[M](./)",
    "'Up'[s](./)",
    "'Up'[d](./)",
  ]) {
    const first = "The film " + title + " won.";
    await verify(first + " Next. Last.\n", first + "\nNext.\nLast.\n");
  }
  for (const host of ["I", "*I*", "[I](./)", "&#73;", "<em>I</em>"])
    await beforeNext("She said '" + host + "'[m](./) ready.'");
});

test("a later quotation or possessive cannot close a title a second time", async () => {
  for (const rest of [
    "The users' choices matter.",
    "The *users*' choices matter.",
    "Another title is 'Sun'.",
    "Use name=''.",
    "(They said 'Wait!')",
  ]) {
    const title = "The film 'Up'[s](./) won.";
    await verify(
      title + " " + rest + " Next.\n",
      title + "\n" + rest + "\nNext.\n",
    );
  }
  await verify(
    "The film 'Tax**i**'[M](./) won. I'm 6' tall.\n",
    "The film 'Tax**i**'[M](./) won.\nI'm 6' tall.\n",
  );
});

test("a textless HTML link ends a word regardless of its attributes or wrappers", async () => {
  for (const link of [
    '<a href="./"></a>',
    '<A HREF="./word"><em><wbr></em></A>',
    '<a title="Word" href="./"></a>',
    '<a href="./"><!-- prose --></a>',
  ]) {
    const first = "Read 'Example'[Q](./)" + link + "today.";
    await verify(first + " Next. Last.\n", first + "\nNext.\nLast.\n");
  }
  await beforeNext(
    "She said 'I met D'[A](./)<a href=\"./\"><em>nge</em></a>lo. He waved.'",
  );
});

test("dialogue and annotations preserve the preceding linked ending", async () => {
  for (const phrase of [
    "'I'[m](./) ready. Come too,' she said.",
    "'I'[m](./) ready. Come too…' she said.",
    "‘She said 'I'[m](./) meeting D’Angelo.'’",
    "She said 'I'[m](./) *ready.*'[ref](./) and left.",
  ])
    await beforeNext(phrase);
});

test("an opaque intervening object keeps the original host boundary", async () => {
  for (const object of ["[](./)", "![text](./)"]) {
    await beforeNext("She said 'I" + object + "'[m](./) ready.'");
    const title = "The film 'Taxi" + object + "'[M](./) won.";
    await verify(title + " I'm 6' tall.\n", title + "\nI'm 6' tall.\n");
  }
});

test("a later frame keeps its possessives and opening tags", async () => {
  const title = "The film 'Up'[s](./) won.";
  for (const next of [
    "She read 'The users' guide' aloud.",
    "The <em>users'</em> guide changed.",
    "Use <kbd>''</kbd>.",
    "I'm 6' tall.",
  ])
    await verify(title + " " + next + "\n", title + "\n" + next + "\n");
});

test("an enclosing quote and a confirmed nested pair keep their own closers", async () => {
  await beforeNext(
    `She said 'I'[m](./) sure "The film 'Up'[s](./) won" is correct.'`,
  );
  const title = "The film 'Up'[s](./) won.";
  const speech = "He said '*Wait!*'I see. Maybe later…'' and left.";
  await verify(title + " " + speech + "\n", title + "\n" + speech + "\n");
});

test("visible dialogue punctuation and quoted values survive HTML wrappers", async () => {
  await beforeNext("'I'[m](./) ready. Come too,<span>'</span> she said.");
  const title = "The film 'Up'[s](./) won.";
  const setting = "Set name=' ' for a space.";
  await verify(
    title + " " + setting + " Next.\n",
    title + "\n" + setting + "\nNext.\n",
  );
  for (const value of ["", " ", "word", " word"])
    await beforeNext(
      "She said 'I'[m](./) setting name='" + value + "' for testing.'",
    );
});

test("visible identifiers are distinct from measurements and possessive cues", async () => {
  for (const name of ["IPv6", "IPv**6**", "IPv&#54;", "[IPv6](./)"])
    await beforeNext("She said 'I'[m](./) ready. Use " + name + "' and left.");
  const title = "The film 'Up'[s](./) won.";
  for (const name of ["[API](./)", "<span>API</span>", "*API*"]) {
    const sentence = "The users' " + name + " keys expired.";
    await verify(title + " " + sentence + "\n", title + "\n" + sentence + "\n");
  }
  const first =
    "She said 'I'[m](./) ready. Use \x60text  \nIPv1234\x60' and left.";
  checkLayout(first + " Next.\n", first + "\nNext.\n", 2);
});

test("only matched assignment values own their delimiters", async () => {
  await verify(
    "Select 'C++' as the language. Click 'Save'.\n",
    "Select 'C++' as the language.\nClick 'Save'.\n",
  );
  await beforeNext("She said 'I'[m](./) ready. Set name=' ', then save.'");
  const title = "The film 'Up'[s](./) won.";
  const speech = "He said '*Wait!*'Use name='' for blank.'' and left.";
  await verify(title + " " + speech + "\n", title + "\n" + speech + "\n");
});

test("escaped contractions and inner double quotes keep authored breaks", async () => {
  for (const host of ["I", "*I*", "[I](./)"])
    await beforeNext("She said '" + host + "\\'[m](./) ready.'");
  await beforeNext(`"He said 'I'[m](./) ready to say "hi".'"`);
});

test("inline boundaries distinguish a label gap from subsequent prose", async () => {
  const title = "The film 'Up'[s](./) won.";
  for (const rest of [
    "The users'[ guide](./) changed.",
    "The users'[&#32;guide](./) changed.",
    "Press <kbd>Ctrl</kbd><kbd>'?'</kbd> to continue.",
  ])
    await verify(title + " " + rest + "\n", title + "\n" + rest + "\n");
  for (const edge of ["</span>", "</span><wbr>"]) {
    const text =
      "When she said <span>'I'[m](./) ready. Call Chris'" +
      edge +
      " I nodded.\n";
    await verify(text, text);
  }
});

test("reference labels, compact operands and enclosing quotations retain their source boundaries", async () => {
  {
    const text = "Read [step\n2.] now.\n\n[step 2.]: ./\n";
    await verify(text, text);
  }
  {
    const text = "She said ‘I’[m ready](./). Call me.’\nNext.\n";
    await verify(text, text);
  }
  await verify(
    "She said 'He yelled 'Go now!' Then I set x='yes' and left.' Next.\n",
    "She said 'He yelled 'Go now!' Then I set x='yes' and left.'\nNext.\n",
  );
  await verify(
    "She said 'He yelled 'Go now!' Then I set x='5' and left.' Next.\n",
    "She said 'He yelled 'Go now!' Then I set x='5' and left.'\nNext.\n",
  );
  {
    const text =
      "She said 'Set msg='I'[m](./) ready. Press 'OK' now'. Then go to step 2'.\nNext.\n";
    await verify(text, text);
  }
  {
    const text =
      "Set prompt='Set x='ok' and press 'OK'. Then update users' records'.\nNext.\n";
    await verify(text, text);
  }
  {
    const text =
      "She said ‘Pay 1’[234.50 CHF](./). Call us’ and left.\nNext.\n";
    await verify(text, text);
  }
  {
    const text = "She said ‘I’[*m* ready](./). Call me.’\nNext.\n";
    await verify(text, text);
  }
  await verify(
    "Download ‘Annual Report 2024’[123.50 KB](./). Check users’ permissions.\n",
    "Download ‘Annual Report 2024’[123.50 KB](./).\nCheck users’ permissions.\n",
  );
});

test("a soft join cannot change expression starts or ellipsis ownership on a second pass", async () => {
  for (const [input, expected, line] of [
    ["First. $x +\ny$.\n", "First.\n$x + y$.\n", 1],
    [
      "Set msg='I'[m](./)...\nready. Press 'OK'.' Next.\n",
      "Set msg='I'[m](./)... ready. Press 'OK'.'\nNext.\n",
      2,
    ],
  ]) {
    for (const lf of ["\n", "\r\n"]) {
      const source = input.replaceAll("\n", lf);
      const target = expected.replaceAll("\n", lf);
      const tree = parse(source);
      assert.deepEqual(
        auditSentenceLayout(source, tree).map((v) => [v.rule, v.line]),
        [
          ["fused", line],
          ["wrap", 2],
        ],
      );
      assert.equal(
        formatSentences(source, tree, { endOfLine: "preserve" }),
        target,
      );
      assert.equal(
        formatSentences(target, parse(target), { endOfLine: "preserve" }),
        target,
      );
      assert.deepEqual(meaning(source), meaning(target));
      const checked = await observe(source, "check");
      assert.equal(checked.exit, 1);
      const formatted = await observe(source, "format");
      assert.deepEqual(formatted, { exit: 0, output: expected, rules: [] });
    }
    await verify(expected, expected);
  }
});

test("mathematical evidence belongs to the leading number and ends at a hard break", async () => {
  for (const price of ["$5", "$4.50", "$𝟛"]) {
    for (const delimiter of [" ", "\n", "\\\n"]) {
      const first = "It costs " + price + ".";
      const second = "See the 2-D model ($E = mc^2. Extra terms$).\n";
      await verify(
        first + delimiter + second,
        first + (delimiter === " " ? "\n" : delimiter) + second,
      );
    }
  }
});

test("an assignment has the same delimiters before and after a soft join", async () => {
  const input = "She said 'Set name='New\nYork'.' Next.\n";
  const expected = "She said 'Set name='New York'.'\nNext.\n";
  assert.equal(formatSentences(input, parse(input)), expected);
  assert.deepEqual(meaning(input), meaning(expected));
  assert.equal((await observe(input, "check")).exit, 1);
  assert.deepEqual(await observe(input, "format"), {
    exit: 0,
    output: expected,
    rules: [],
  });
  await verify(expected, expected);
  for (const phrase of [
    "Set message='I'[m](./) ready. Call me.'",
    "She said 'Use name='A<wbr>lice'. Then save.'",
    "She said 'Set title='\\'Hello\\''. Then save.'",
    "She said 'I'[m](./) ready. Enter ' ' for a blank.'",
    "She said 'I'[m](./) ready. Set name = ' ' for a blank.'",
  ])
    await beforeNext(phrase);
});

test("escaping and padding leave the visible quotation context intact", async () => {
  for (const phrase of [
    "Read[](./)\\'T-shirt or jacket?'",
    "Read![text](./)\\'T-shirt or jacket?'",
    "When she said 'I'[m](./) ready. Call me<span>'</span>, I nodded.",
    `She said 'I'[m](./) sure "The film 'Up'[s](./) won " is correct.'`,
  ])
    await beforeNext(phrase);
  await verify(
    "Select 'C=' as the language. Click 'Save'.\n",
    "Select 'C=' as the language.\nClick 'Save'.\n",
  );
});

test("an assignment keeps escaped marks, independent names and annotations distinct", async () => {
  await beforeNext("Set text='Say \\'Hi\\'.'");
  await verify("Type '='. Then use x='y'.\n", "Type '='.\nThen use x='y'.\n");
  const first = "Set debug='true'[see docs](./).";
  await verify(first + " Restart. Retry.\n", first + "\nRestart.\nRetry.\n");
  for (const path of ["./", "\\./"])
    await beforeNext(
      "She said 'I'[m](./) ready. Set path='" + path + "'. Then save.'",
    );
});

test("quoted content is visible across markup but a following comma stays outside", async () => {
  for (const name of ["*hi*", "[hi](./)", "<em>hi</em>"])
    await beforeNext(`"He said 'I'[m](./) ready to say "${name}".'"`);
  const title = "The film 'Up'[s](./) won.";
  for (const key of ["X", ","]) {
    const command = "Press Ctrl+<kbd>'<em>" + key + "</em>'</kbd> now.";
    await verify(title + " " + command + "\n", title + "\n" + command + "\n");
  }
  const speech = "She said 'Enter ',' for a comma.'";
  await verify(
    title + " " + speech + " Next.\n",
    title + "\n" + speech + "\nNext.\n",
  );
});

test("an equals sign as data cannot open a new assignment", async () => {
  for (const name of ["=", "key=", "==", ":", "+"]) {
    for (const next of ["Then press '+'.", "Then use x='y'."]) {
      const first = "Set sep='" + name + "'.";
      await verify(first + " " + next + "\n", first + "\n" + next + "\n");
    }
  }
  await verify("Type 'C='. Then use x='y'.\n", "Type 'C='.\nThen use x='y'.\n");
});

test("a continuing name leaves the value closer for its annotation", async () => {
  for (const name of [
    "D'Angelo",
    "D'[A](./)ngelo",
    "D'[A](./)<em>ngelo</em>",
  ]) {
    const value = "Set message='I met " + name + ". He waved'[see docs](./).";
    await verify(value + "\n", value + "\n");
    // A terminal stop in the quote can retain an authored break.
    const authored = value.replace(". He waved", ".\nHe waved") + "\n";
    await verify(authored, authored);
    await beforeNext(value);
  }
  await beforeNext("Set msg='He'[s](./) ready. He waved'[see docs](./).");
});

test("the end of a quotation wrapper leaves the sentence stop outside", async () => {
  for (const quote of [
    "'",
    "<span>'</span>",
    '<span class="quote">\'</span>',
    "<em><span>'</span></em>",
  ])
    await beforeNext("She said 'I'[m](./) ready. Call me" + quote + ".");
  const first = "She said 'I'[m](./) ready. Call me<span>'</span>.";
  await verify(first + " 'Next.'\n", first + "\n'Next.'\n");
});

test("a quoted separator or numeric link owns its closing mark", async () => {
  const title = "The film 'Up'[s](./) won.";
  for (const value of [", ", ", and ", " / ", "; ", " -- ", ",", ": "]) {
    const second = "Join names with last+'" + value + "'+first.";
    await verify(title + " " + second + "\n", title + "\n" + second + "\n");
  }
  for (const label of [
    "[1](./)",
    "[1<wbr>2](./)",
    "[**2**](./)",
    "<em>[1](./)</em>",
    "[1](./)<wbr>",
  ]) {
    const second = "She said 'Select '" + label + "' to continue.'";
    await verify(
      title + " " + second + " Next.\n",
      title + "\n" + second + "\nNext.\n",
    );
  }
});

test("an assignment can start at a visible operand and end at a padded annotation", async () => {
  for (const key of ["name", "**name**", "[name](./)", "\x60name\x60"]) {
    await beforeNext("She said 'Set " + key + "='Alice'. Then save.'");
  }
  await beforeNext("Set msg='I'[m](./) ready. Call me '[see docs](./).");
  const first = "Set debug='true'[see docs](./).";
  await verify(
    first + " Set sep=','. Next.\n",
    first + "\nSet sep=','.\nNext.\n",
  );
  const annotated = "Set debug='true'[s](./).";
  await verify(
    annotated + " It won'[t](./) help.\n",
    annotated + "\nIt won'[t](./) help.\n",
  );
});

test("quoted operators retain their operand across styling", async () => {
  const title = "The film 'Up'[s](./) won.";
  for (const sentence of [
    "Use file+'.md'.",
    "Use last+<span>'</span>,<span>'</span>+first.",
    "Use last+', '+first.",
  ])
    await verify(title + " " + sentence + "\n", title + "\n" + sentence + "\n");
  const dialogue = "She said \\'I\\'[m](./) ready. Call me.\\'";
  await verify(
    title + " " + dialogue + " Next.\n",
    title + "\n" + dialogue + "\nNext.\n",
  );
});

test("a gap after dialogue cannot borrow a new speaker, citation or literal", async () => {
  for (const dialogue of [
    "When she said 'I'[m](./) ready. The rate is 5%', I nodded.",
    "'I'[m](./) ready. Come too,' [1](./) she said.",
    "'I'[m](./) ready. Wait—' 'No.'",
    "She said 'I'[m](./) ready. We still write C++' I nodded.",
  ])
    await beforeNext(dialogue);
  const literal = "'I'[m](./) ready. Wait—' \x60... \ntext\x60 'No.'\nNext.\n";
  await verify(literal, literal);
});

test("an entire annotation is distinct from a linked ending or an independently quoted link", async () => {
  for (const label of ["see docs", "s<wbr>ource", "D. Smith", "re*ad*"]) {
    const value = "Set debug='true'[" + label + "](./).";
    for (const action of ["Restart.", "Click '[Save](./)'."]) {
      await verify(value + " " + action + "\n", value + "\n" + action + "\n");
    }
  }
  await beforeNext("Set msg='We'[r<wbr>e](./) ready. Call us.'");
});

test("operators at the end of speech cannot borrow a later apostrophe", async () => {
  for (const lead of ["She said 'I'[m](./)", "Set msg='I'[m](./)"]) {
    for (const key of ["key", "**key**", "[key](./)", "`key`"])
      await beforeNext(lead + " ready. Type " + key + "='.");
  }
  await beforeNext(
    "He said 'I'[m](./) fluent. I write C++' but I don't believe him.",
  );
  await beforeNext("Use '**+**=' to update users' scores.");
  await beforeNext("Use '+=' to update users' scores.");
  for (const citation of ["[1](./)", "<sup>[1](./)</sup>"])
    await beforeNext(
      "She said 'I'[m](./) ready. Battery is at 50%'" + citation + ".",
    );
});

test("local quote pairs can enclose padding, code, abbreviations and escaped speech", async () => {
  const film = "The film 'Up'[s](./) won.";
  const rule = "The rule 'Suffix'[s](./) applies.";
  for (const [first, second] of [
    [rule, "Use name+', Jr.' instead."],
    [film, "Use last+', `and` '+first."],
    [film, "She said 'I'[m](./) ready. Say \\'hi\\'.'\nNext."],
  ])
    await verify(first + " " + second + "\n", first + "\n" + second + "\n");
  await beforeNext(`"He said 'I'[m](./) ready. Enter " " here.'"`);
});

function withReadBudget(text) {
  // Count scalar reads on this input alone. A timing threshold would
  // depend on the host. A scan per quote exceeds this budget by orders
  // of magnitude and fails before traversing all the repeated suffixes.
  let reads = 0;
  const observed = Object(text);
  observed.codePointAt = (offset) => {
    assert.ok(++reads <= 4 * text.length, "repeated quote scan");
    return text.codePointAt(offset);
  };
  return formatSentences(observed, parse(text));
}

test("escaped assignments leave the next sentence independent even in long runs", () => {
  const text = "Examples: " + "name=\\' \\' ".repeat(1600) + "done. Next.\n";
  const expected = text.replace("done. Next.", "done.\nNext.");
  assert.equal(withReadBudget(text), expected);
  assert.equal(formatSentences(expected, parse(expected)), expected);
});

test("encoded measurements cannot trigger overlapping quotation scans", () => {
  const text =
    "The film 'Up'[s](./) won. " + "&#53;' [1](./) ".repeat(800) + "done.\n";
  const result = withReadBudget(text);
  assert.equal(formatSentences(result, parse(result)), result);
});

test("local assignments keep padded values and escaped delimiters", async () => {
  for (const suffix of ["ms", "123"])
    await beforeNext(
      "She said 'Set suffix=' " + suffix + "' for latency. Then save.'",
    );
  await beforeNext("She said 'I'[m](./) setting suffix=\\' kg\\'.'");
  await beforeNext(
    "He said 'I'[m](./) fluent. I write C++' but I don't use '--help'.",
  );
});

test("a separate assignment can start after a literal or annotation", async () => {
  for (const [first, second] of [
    ["Type 'name='[docs](./).", "Set name='Alice'."],
    ["Set debug='true'[docs](./).", "Set msg='[Hello](./)! Try again.'\nNext."],
  ])
    await verify(first + " " + second + "\n", first + "\n" + second + "\n");
});

test("marked operand endings and source annotations retain their visible roles", async () => {
  for (const key of [
    "`items[0]`",
    "`call()`",
    "`field_`",
    "*field_*",
    "field_",
  ])
    await beforeNext("She said 'Set " + key + "='Alice'. Then save.'");
  await beforeNext("Set text='Say \\'Hi\\'. Type key='[docs](./).");
  await beforeNext(
    "She wrote 'I'[m](./) fluent. I use C++'[1](./) in the users' guide.",
  );
  await beforeNext("She said 'Set suffix=' kg'[1](./). Then save.'");
  for (const first of [
    "Set suffix=' kg'[units](./).",
    "Set debug='true'[See<br>RE](./).",
  ])
    await verify(first + " Restart.\n", first + "\nRestart.\n");
});

test("a local value can contain a contraction or a known abbreviation", async () => {
  const first = "Set debug='true'[see docs](./).";
  for (const second of [
    "Set message=' I can't wait'.",
    "Set suffix=', Dr. Evans'.",
  ])
    await verify(first + " " + second + "\n", first + "\n" + second + "\n");
});

test("a padded assignment can leave a closer for the enclosing quotation", async () => {
  await beforeNext("She said 'Set timeout=' 10 ms' and retry.'");
  await beforeNext("Check the 'id=' fields' values.");
  for (const name of ["René", "Ren&eacute;", "Ren𐐀"])
    await beforeNext("She said 'Set title=' " + name + "'s book'. Then save.'");
});

test("separate source marks confirm assignment and speech boundaries", async () => {
  await beforeNext("Set msg='Say \\'Hi\\'. Name='+name.");
  await beforeNext("Set msg='Call O'[Brien](./). Use key='[docs](./).");
  await beforeNext(
    "She said \\'I\\'[m](./) ready. I write C++\\' and pressed \\'OK\\'.",
  );
  const prefix = "Set debug='true'[docs](./).";
  const value = "Set sep=' '—one space.";
  await verify(
    prefix + " " + value + " Next.\n",
    prefix + "\n" + value + "\nNext.\n",
  );
});

test("independent value pairs preserve the enclosing speech or prompt", async () => {
  for (const assignment of ["file='.env'", "status='*ready*'"])
    await beforeNext("She wrote '" + assignment + ". Save it.'");
  await beforeNext("Set prompt='Use color='blue'. Then save.'");
  await beforeNext("Print 'It'[s](./) ready. Code=' '%s' in order.");
});

test("groups and opaque atoms leave the enclosing value intact", async () => {
  const first = "Set debug='true'[docs](./).";
  for (const content of [
    "Log in (click 'OK')",
    "Click ![OK](./)",
    "Click [](./)",
  ]) {
    const message = "Set msg='" + content + ". Then go.'";
    await verify(
      first + " " + message + " Next.\n",
      first + "\n" + message + "\nNext.\n",
    );
  }
  const padded = "Set prefix='From '[1](./).";
  await verify(
    first + " " + padded + " Restart.\n",
    first + "\n" + padded + "\nRestart.\n",
  );
});

test("title annotations and later possessives do not own assigned values", async () => {
  const command = "Run 'export VAR=' to reset users' settings.";
  await verify(command + " Then restart.\n", command + "\nThen restart.\n");
  const title = "The rule 'Suffix'[s](./) applies.";
  const suffix = "Set suffix=' ms' for latency.\n";
  await verify(title + " " + suffix, title + "\n" + suffix);
  const echo = "Use 'Echo'[s](./).";
  const escaped = "Set msg=\\' Don\\'t panic. Stay calm.\\'.";
  await verify(
    echo + " " + escaped + " Next.\n",
    echo + "\n" + escaped + "\nNext.\n",
  );
});

test("an independent following assignment cannot take an earlier closing mark", async () => {
  const follow = "Set enabled='yes'.\n";
  for (const first of [
    "Check the 'id=' fields' values.",
    "Set msg='Say \\'Hi\\'. Name='+name.",
    "Set msg='Call O'[Brien](./). Use key='[docs](./).",
  ]) {
    await verify(first + " Next. " + follow, first + "\nNext.\n" + follow);
  }
  const prefix = "Set title='bold'[docs](./).";
  const prompt = "Set message='Assign color='blue'. Then save it.'";
  await verify(
    prefix + " " + prompt + " Next.\n",
    prefix + "\n" + prompt + "\nNext.\n",
  );
});

test("nested assignments and sibling groups have a bounded read count", () => {
  for (const body of [
    "Set x=" +
      "'Use x=".repeat(400) +
      "'inner'" +
      ". Then save'".repeat(400) +
      ".",
    "Set msg='Click " + "(press 'OK') ".repeat(400) + "now. Then go.'",
  ]) {
    const prefix = "Set flag='true'[docs](./).";
    const wanted = prefix + "\n" + body + "\nNext.\n";
    assert.equal(withReadBudget(prefix + " " + body + " Next.\n"), wanted);
    assert.equal(formatSentences(wanted, parse(wanted)), wanted);
  }
});

test("an attached label can end a title without breaking a linked surname", async () => {
  const title = "Use 'Echo'[docs](./).";
  const set = "Set suffix=' 10 ms' for latency.\n";
  await verify(title + " " + set, title + "\n" + set);
  await beforeNext("She said 'O'[Neil](./). He waved.'");
  const prefix = "Set flag='true'[docs](./).";
  for (const body of [
    "Set msg='Look （press 'OK'）. Then go.'",
    "Set msg='![OK](./)! Then go.'",
    "Set prefix=' kg'<sup>[1](./)</sup>.",
    "Set msg='Use name='*yes*' or alt='red'. Then go.'",
  ])
    await verify(
      prefix + " " + body + " Next.\n",
      prefix + "\n" + body + "\nNext.\n",
    );
});

// Each fused fixture also has a separately frozen authored control.
// Exercise both through the protected view and public document API.
for (const { id, input, expected } of sentenceExamples) {
  if (
    (id.startsWith("follow-up/") || id.startsWith("selected-review/")) &&
    !id.endsWith("-authored")
  )
    test("independent sentence boundary " + id, async () => {
      await verify(input, expected.output);
    });
}

test("adjacent operand chains, wide subgroups, decimal continuations and read budgets", async () => {
  await verify(
    "Set prompt='Set mode='auto'. Then use a+'/'+b+'.'+c.' Next.\n",
    "Set prompt='Set mode='auto'. Then use a+'/'+b+'.'+c.'\nNext.\n",
  );
  await verify(
    "Use 'Echo'[docs](./). Pass '--msg='Hi. Bye.'' to the command.\n",
    "Use 'Echo'[docs](./).\nPass '--msg='Hi. Bye.'' to the command.\n",
  );
  for (const body of [
    "Set msg='（'' saves）. Then go.'",
    "Set msg='【'OK' saves】. Then go.'",
    'Set msg=\'Click （replace "【" with "】"）. Then go.\'',
    "Set msg='Click （press 'OK' or 'type 【'）. Then go.'",
  ])
    await verify(body + " Next.\n", body + "\nNext.\n");
  for (const label of ["[2](./).&#53; hours", "[a](./)./bin files"]) {
    const first = "Set debug='true'[docs](./).";
    const second = "Set label='" + label + "' for clarity.";
    await verify(first + " " + second + "\n", first + "\n" + second + "\n");
  }
  const prefix = "Set flag='true'[docs](./).";
  const body =
    "Set prompt='Set a=" + "'1' and b=".repeat(400) + "'2'. Then go.'";
  const wanted = prefix + "\n" + body + "\nNext.\n";
  assert.equal(withReadBudget(prefix + " " + body + " Next.\n"), wanted);
  assert.equal(formatSentences(wanted, parse(wanted)), wanted);
});

for (const { id, input, expected } of sentenceExamples) {
  if (id.startsWith("review-3ba/") && !id.endsWith("-authored"))
    test("frozen boundary " + id, () =>
      verify(
        input,
        expected.output,
        id === "review-3ba/scope-01-control"
          ? 3
          : id === "review-3ba/04"
            ? 2
            : 1,
      ),
    );
}

// Observe the actual collection reads in the scanner. Counting source
// characters cannot detect repeated hops over bound events or stack scans.
function measuredQuoteWork(text) {
  const reads = { edges: 0, wide: 0, frames: 0 };
  function quoteStorage(kind, value) {
    return new Proxy(value, {
      get(target, key, receiver) {
        if (kind === "edges") {
          if (key === "next" || key === "skip" || key === "close")
            reads.edges++;
        } else if (typeof key === "string" && /^\d+$/u.test(key)) reads[kind]++;
        return Reflect.get(target, key, receiver);
      },
    });
  }
  const expected = text.replace(" Next.\n", "\nNext.\n");
  assert.equal(formatSentences(text, parse(text), { quoteStorage }), expected);
  assert.equal(formatSentences(expected, parse(expected)), expected);
  return reads;
}

for (const [family, metric, source] of [
  [
    "exhausted operand chains",
    "edges",
    (n) => "Set " + "x='ok', ".repeat(n - 1) + "x='ok'. Next.\n",
  ],
  ...['"x" ', "'x' "].map((word) => [
    "wide groups with " + word.trim(),
    "wide",
    (n) =>
      "Set msg='（" +
      "(".repeat(n) +
      word.repeat(n) +
      ")".repeat(n) +
      "）. Then go.' Next.\n",
  ]),
  [
    "curly apostrophes",
    "frames",
    (n) =>
      "Set msg='" +
      "(".repeat(n) +
      "It’s ".repeat(n) +
      ")".repeat(n) +
      ". Then go.' Next.\n",
  ],
])
  test("bounded quote work for " + family, () => {
    let last;
    for (const n of [64, 128, 256, 512]) {
      const count = measuredQuoteWork(source(n))[metric];
      assert.ok(count >= n, "the requested traversal must be exercised");
      if (last !== undefined)
        assert.ok(
          count <= last * 3,
          `${family}: ${last} to ${count} reads on doubling`,
        );
      last = count;
    }
  });

test("ownership remains local across formatting, scope boundaries and quoted punctuation", async () => {
  for (const first of [
    "She wrote 'file='.[env](./)'. Save it.'",
    "She wrote 'file='.<em>env</em>'. Save it.'",
    "Set msg='Click （use 'OK' or 'type 【'）'.",
    "She said 'Set limit='≥ 10'. Then save.'",
  ]) {
    const authored = first + "\nNext.\n";
    await verify(authored, authored);
  }
  const command = "Type 'key='[docs](./).";
  const prefix = "(Set x='ok'.)";
  await verify(
    prefix + " " + command + " Use '?' instead.\n",
    prefix + "\n" + command + "\nUse '?' instead.\n",
  );
  await beforeNext("She wrote ‘Don’t change O’Brien. Keep it.’");
});

test("curly names and numeric separators stay within the utterance", async () => {
  {
    const authored = "She said ‘O’[Neil](./) arrived. He waved.’\nNext.\n";
    await verify(authored, authored);
  }
  {
    const authored = "She said ‘Use 1’000 units. Then retry.’\nNext.\n";
    await verify(authored, authored);
  }
});

test("a complete operand or group cannot lend its marks to a later clause", async () => {
  {
    const authored =
      "Set prefix='id='.\nSet msg='Try \\'Hi\\'. Call Chris' now.\n";
    await verify(authored, authored);
  }
  {
    const authored =
      "Set prompt='path(name='log')+'.txt'. Then save.'\nNext.\n";
    await verify(authored, authored);
  }
  await verify(
    "Run 'export VAR='[docs](./). Set x='ok'. Check users' IDs.\n",
    "Run 'export VAR='[docs](./).\nSet x='ok'.\nCheck users' IDs.\n",
  );
  await verify(
    "Use 'id='+id. Type ',' to separate entries.\n",
    "Use 'id='+id.\nType ',' to separate entries.\n",
  );
  await verify(
    "Set prefix='id=' for users' records. Check users' IDs.\n",
    "Set prefix='id=' for users' records.\nCheck users' IDs.\n",
  );
  await verify(
    "The film 'Up'[s](./) won. Read 'Echo'[docs](./).\nSet msg='Hi '+name+'!'.\n",
    "The film 'Up'[s](./) won.\nRead 'Echo'[docs](./).\nSet msg='Hi '+name+'!'.\n",
  );
});

test("nested labels and sibling quotations leave the speech end available", async () => {
  {
    const authored =
      "She said 'Set file='.*env*' and press 'OK'. Then go.'\nNext.\n";
    await verify(authored, authored);
  }
  {
    const authored =
      "Set prompt='mode='auto'[S](./) by default. Then save.'\nNext.\n";
    await verify(authored, authored);
  }
  {
    const authored =
      "Set msg='Click （press 'type 【 here'）. Then go.'\nNext.\n";
    await verify(authored, authored);
  }
  {
    const authored =
      "Set msg='Click （press 'OK' when \"Continue (type \"yes\")\" appears）. Then go.'\nNext.\n";
    await verify(authored, authored);
  }
});

test("an attached annotation keeps the stop of the quoted sentence", async () => {
  for (const label of ["[note](./)", "*[note](./)*", "**[note](./)**"]) {
    const quoted = "She said ‘Pay 3’500 now. Then retry.’" + label;
    await beforeNext(quoted);
    const continued = quoted + " and left.\nNext.\n";
    await verify(continued, continued);
  }
});

// Combine independently specified outcomes. A later possessive, elision
// or balanced command cannot donate a closing mark to the first sentence.
test("complete titles and commands remain closed under concatenation", () => {
  for (const first of [
    "Read ‘Echo’[docs](./).",
    "Read 'Echo'[docs](./).",
    "Type 'id='.",
    "Set prefix='id='[docs](./).",
    "Set flag='true'[docs](./).",
    "Type 'width=', then enter 6'.",
    "Set x='ok'.",
    "Use 'config().key=' for the users' IDs.",
  ])
    for (const tail of [
      "It was popular in the ’90s.",
      "Compare users’ names with their managers’.",
      "Check users' records.",
      "Pass '--color='blue'' to the command.",
      "The default is 5'.",
      "Type 'id='.\nUse ',' instead.",
      "She said 'I'[m](./) ready. Call me.'\nNext.",
      "Set x='ok'.\nShe said 'I'[m](./) ready. Call me.'\nNext.",
    ]) {
      const authored = first + "\n" + tail + "\n";
      checkLayout(first + " " + tail.replaceAll("\n", " ") + "\n", authored);
      checkLayout(authored, authored);
    }
});

test("adding a sibling preserves both endpoints of a child operand", () => {
  for (const prefix of ["She said 'Set retries=", "Set prompt='Set retries="])
    for (const value of [
      "'5'",
      "' '",
      "'auto'",
      "'auto'[docs](./)",
      "'He's ready'",
      "'He'[s](./) ready'",
    ])
      for (const sibling of [
        "",
        " and press 'OK'",
        " and press 'OK'[docs](./)",
      ]) {
        const body = prefix + value + sibling + ". Then go.'";
        const authored = body + "\nNext.\n";
        checkLayout(body + " Next.\n", authored);
        checkLayout(authored, authored);
      }
});

test("emphasis does not turn a textless link into a sentence annotation", () => {
  for (const marker of ["", "*", "**"])
    for (const link of ["[](./)", "[![x](./)](./)"]) {
      for (const gap of [" ", "\n"]) {
        const text =
          "She said ‘Go.’" + marker + link + marker + gap + "Next.\n";
        checkLayout(text, text);
      }
    }
});

test("an exterior stop survives sibling choices in speech and assignments", async () => {
  for (const prefix of ["She said '", "Set msg='"]) {
    for (const text of [
      "Press 'OK' or 'Back'[docs](./). Then go.",
      "Set x='ok'. Pass '--color='green''. Then save.",
      "I'[m](./), as usual, ready. Let's go.",
    ])
      await beforeNext(prefix + text + "'");
  }
});

test("a quoted choice cannot take a linked contraction's closing mark", async () => {
  for (const host of ["I'm", "I'[m](./)"]) {
    for (const choice of [
      "'X'[docs](./)",
      "'K'[help](./)",
      "'X'[see docs](./)",
    ]) {
      await beforeNext("She said '" + host + " ready. Press " + choice + ".'");
    }
  }
});

test("visible word and amount evidence can span markup within a link", async () => {
  for (const first of [
    "Call O’[Neill-Smith](./).",
    "Call O’[Neill-*Smith*](./).",
    "Call O’[*Neill*-Smith](./).",
    "Pay 1’[234.50 CHF](./).",
    "Pay 1’[**234**.50 CHF](./).",
  ]) {
    const text = "She said ‘" + first + " Then retry.’\nNext.\n";
    await verify(text, text);
  }
});

test("compact values and nested voices retain their own terminal gaps", async () => {
  for (const opener of ["She said '", "Set prompt='"]) {
    for (const value of ["'5'", "'auto'", "' ms'"]) {
      await beforeNext(
        opener +
          "Set retries=" +
          value +
          " now. Press 'OK'[docs](./). Then go.'",
      );
    }
  }
  for (const subject of ["Y'all", "Y'[all](./)"]) {
    await beforeNext(
      "She said 'He yelled '" + subject + ", come here!' Then I left.'",
    );
  }
});

test("moving an exterior stop does not let the next sentence claim a closer", () => {
  for (const prefix of [
    "She said 'Set retries='5' now. Press 'OK'. Then go",
    "Set prompt='Set mode='auto' and press 'OK'[docs](./) now",
  ]) {
    for (const ending of [".'", "'."]) {
      const first = prefix + ending;
      for (const tail of [
        "Check users' records.",
        "Check users' IDs.",
        "The width is 6'.",
        "See the appendix (’21 edition).",
        "See the appendix (’[21](./) edition).",
        "Try ’em all.",
        "Check Acme Inc.'s policy.",
        "She said 'He'[s](./) ready.'",
        "She said 'I'[m](./) ready.'",
        "Repeat.",
      ]) {
        const expected = first + "\n" + tail + "\n";
        checkLayout(first + " " + tail + "\n", expected);
        checkLayout(expected, expected);
      }
    }
  }
});

test("a choice followed by a comma stays in the same assigned or spoken message", async () => {
  for (const intro of ["She said '", "Set msg='"]) {
    for (const host of ["I'm", "I'[m](./)"]) {
      await beforeNext(
        intro + host + " ready. Press 'X'[help](./), then quit. Then go.'",
      );
    }
  }
  for (const host of ["O", "*O*"])
    await beforeNext(
      "She said 'I'[m](./) fine. He yelled '" +
        host +
        "'[Neill](./), come here!' Then I left.'",
    );
});

test("annotated statements cannot share closing marks with another assignment", () => {
  for (const first of [
    "She said 'Go.'[source](./)",
    "Set flag='true'[docs](./) first.",
    "She said 'Set mode='auto'[docs](./) and press 'OK'.'",
    "Set msg='I'[m](./), as usual, ready. Go to step 2'.",
  ])
    for (const tail of [
      "Use ',' instead.",
      "The width is 6'.",
      "Press 'OK' to confirm users' IDs.",
      "Set msg='He'[s](./) ready.'",
      "Set a='O'[Neil](./) won.'\nSet b='He'[s](./) here.'",
    ]) {
      const expected = first + "\n" + tail + "\n";
      checkLayout(first + " " + tail.replaceAll("\n", " ") + "\n", expected);
      checkLayout(expected, expected);
    }
});

test("emphasis around a file size keeps the preceding identifier intact", async () => {
  for (const marker of ["", "*", "**"]) {
    const first =
      "Download ‘Release c5’" + marker + "[123.4 KB](./)" + marker + ".";
    await verify(
      first + " Check users’ records.\n",
      first + "\nCheck users’ records.\n",
    );
  }
});

test("moving link edges cannot split an otherwise identical rendered word", async () => {
  for (const host of [
    "He's",
    "He'[s](./)",
    "He'd",
    "He'[d](./)",
    "O'Neill",
    "O'[Neill](./)",
  ]) {
    await beforeNext("Set msg='" + host + " ready. Press 'OK'.'");
  }
  for (const host of ["I'm,", "I'[m](./),", "I'[m,](./)"]) {
    const text = "Set msg='" + host + " as usual, ready. Go to step 2'.\n";
    await verify(text, text);
  }
  for (const amount of ["000 francs", "*000 francs*", "*[000 francs](./)*"]) {
    const text = "She said ‘Pay 1’" + amount + ". Check users’ IDs.’\n";
    await verify(text, text);
  }
});

test("intervening assignments and later possessives do not own an earlier speech end", async () => {
  for (const action of ["set x=ok", "set x='ok'"]) {
    await beforeNext(
      "She said 'He yelled 'Go now!' Then I " + action + " and left.'",
    );
  }
  const first = "She said 'Set mode='auto' and press 'X'[Help](./) now.'";
  await verify(
    first + " Next. Use ',' instead.\n",
    first + "\nNext.\nUse ',' instead.\n",
  );
  const choice = "She said 'Press 'X'[help](./).'";
  await verify(
    choice + " Those files are my parents'.\n",
    choice + "\nThose files are my parents'.\n",
  );
  for (const step of ["2", "two"]) {
    await beforeNext(
      "She said 'Set msg='I'[m](./) ready. Press 'OK'.' Then go to step " +
        step +
        "'.",
    );
  }
  await beforeNext(
    "Set prompt='Set x='5'. Press 'OK'[docs](./) first. Check users' IDs.'",
  );
});

test("a one-letter title and a linked initial cannot capture a padded operand", () => {
  for (const initial of ["s", "d"])
    for (const unit of [" ms", " 5 ms", " 5 seconds"]) {
      const first = "The film 'I'[" + initial + "](./) won.";
      const second = "Set name='" + unit + "' for latency.\n";
      checkLayout(first + " " + second, first + "\n" + second);
      checkLayout(first + "\n" + second, first + "\n" + second);
    }
});

test("paired math, linked annotations and styled stops use the same gap boundaries", async () => {
  for (const { id, input, expected } of sentenceExamples.filter((x) =>
    x.id.startsWith("scope/"),
  )) {
    const target = expected.output;
    const diagnostics = {
      "scope/04": [["wrap", 2]],
      "scope/06": [["fused", 2]],
      "scope/07": [["fused", 1]],
    };
    assert.deepEqual(
      auditSentenceLayout(input, parse(input)).map((t) => [t.rule, t.line]),
      diagnostics[id] ?? [],
      id,
    );
    assert.equal(formatSentences(input, parse(input)), target, id);
    assert.deepEqual(meaning(input), meaning(target), id);
    const check = await observe(input, "check");
    assert.equal(check.exit, input === target ? 0 : 1, id);
    assert.deepEqual(
      await observe(input, "format"),
      { exit: 0, output: target, rules: [] },
      id,
    );
  }
});

test("indentation after a hard break cannot create headings inside ordinary inline markup", async () => {
  for (const [left, right] of [
    ["*", "*"],
    ["**", "**"],
    ["[", "](./)"],
    ["[*", "*](./)"],
  ]) {
    const input = left + "First  \n    # tag" + right + ".\n";
    const expected = left + "First\\\n\\# tag" + right + ".\n";
    assert.deepEqual(meaning(input), meaning(expected));
    assert.deepEqual(await observe(input, "format"), {
      exit: 0,
      output: expected,
      rules: [],
    });
    await verify(expected, expected);
  }
  for (const suffix of ["", "[]", "[step 2.]"]) {
    const source = "Read [step\n2.]" + suffix + " now.\n\n[step 2.]: ./\n";
    await verify(source, source);
  }
});

test("a dotted identifier cannot hide a separate uneditable stop", async () => {
  for (const identifier of ["v1.2", "v1.*2*", "r5", "2025"]) {
    const input =
      "Download ‘Release " +
      identifier +
      "’[123.45 KB](./).\nAlpha!Beta.\nSee “Users’ Guide”.\n";
    assert.deepEqual(
      auditSentenceLayout(input, parse(input)).map((t) => [t.rule, t.line]),
      [["fused", 2]],
      input,
    );
    for (const mode of ["check", "format"]) {
      const r = await processLogicalDocument({
        root,
        path: "docs/identifier.md",
        mode,
        content: Buffer.from(input),
      });
      assert.equal(r.exitCode, 0, input);
      assert.deepEqual(r.errors, []);
      assert.deepEqual(r.writtenPaths, []);
      assert.deepEqual(
        r.diagnostics.map((t) => [t.rule, t.line, t.severity]),
        [["fused", 2, "info"]],
      );
      assert.equal(
        Buffer.from(r.document.contentBase64, "base64").toString(),
        input,
      );
    }
  }
});

test("a closing dollar before a unit keeps numeric and grouped expressions literal", async () => {
  for (const formula of [
    "$x  +  f(x)$",
    "$2  +  \\sqrt{3}$",
    "$2  +  (a + b)$",
    "$3  +  -x$",
    "$2x^2  +  y$",
  ]) {
    const text = "The length is " + formula + "cm.\n";
    await verify(text, text);
    await beforeNext(text.trim());
  }
});
test("an expression and ordinary prose agree on lowercase ellipsis continuations", async () => {
  for (const eol of ["\n", "\r\n"]) {
    const source = "First. $x..." + eol + "y$." + eol;
    const target = "First." + eol + "$x... y$." + eol;
    assert.equal(
      formatSentences(source, parse(source), { endOfLine: "preserve" }),
      target,
    );
    assert.equal(
      formatSentences(target, parse(target), { endOfLine: "preserve" }),
      target,
    );
    assert.deepEqual(meaning(source), meaning(target));
    assert.equal((await observe(source, "check")).exit, 1);
    const output = await observe(source, "format");
    assert.deepEqual(output, {
      exit: 0,
      output: "First.\n$x... y$.\n",
      rules: [],
    });
    await verify(output.output, output.output);
  }
});
test("a trailing price operator cannot hide an uneditable sentence boundary", async () => {
  for (const price of ["$10+", "$10.50+", "$𝟙𝟘+"]) {
    const text =
      "Tickets are " + price + ". Alpha!Beta. Last time I paid 5$.\n";
    assert.deepEqual(
      auditSentenceLayout(text, parse(text)).map((t) => [t.rule, t.line]),
      [["fused", 1]],
    );
    for (const mode of ["check", "format"])
      assert.deepEqual(await observe(text, mode), {
        exit: 0,
        output: text,
        rules: ["fused"],
      });
  }
});
test("linked speech, styled abbreviations and ellipses retain equivalent ownership", async () => {
  for (const words of [
    "I’m ready",
    "I’[m](./) ready",
    "I’[m ready](./)",
    "I’[*m* ready](./)",
  ]) {
    const t = "She said ‘" + words + ". Call us’ and left.\n";
    await verify(t, t);
  }
  for (const title of ["Dr.", "*Dr.*", "**Dr.**", "[Dr.](./)"]) {
    const t =
      "She said 'Set x='ok' and press 'OK' to send users' files to " +
      title +
      " Jones'.\n";
    await verify(t, t);
  }
  for (const amount of [
    "234.50 CHF",
    "*234.50 CHF*",
    "[234.50 CHF](./)",
    "*[234.50 CHF](./)*",
  ]) {
    const t = "She said ‘Pay ...1’" + amount + ". Then retry.’\n";
    await verify(t, t);
  }
});

test("a confirmed formula owns its delimiters after a price or rate", async () => {
  for (const math of [
    "$2  +  |x|. More$",
    "$2  +  ∞. More$",
    "$2  +  \\sqrt{3}. More$",
  ]) {
    const literal = "Use " + math + ".\n";
    await verify(literal, literal);
    await beforeNext(literal.trim());
  }
  for (const price of ["$10/month", "$10.50/day", "$.99", "$0.99"]) {
    for (const body of ["$a  +  b$", "$2  +  |x|$", "$z  +  f(x)$cm"]) {
      const first = "It costs " + price + ".";
      const next = "Use x=" + body + ".\n";
      await verify(first + " " + next, first + "\n" + next);
    }
  }
});

test("a complete formula beats a price on either side of its assignment", async () => {
  for (const operator of ["=", "≠", "≤", "+"]) {
    const next = "Use x" + operator + "$a  +  b. Extra terms$.\n";
    await verify("It costs $10/month. " + next, "It costs $10/month.\n" + next);
  }
  for (const group of ["", "{}", "{ }", "{} {}"]) {
    const literal = "Use $2  +  " + group + "\\sqrt{3}. More$.\n";
    await verify(literal, literal);
  }
});

const gapExamples = [
  "Price: $10 | Unit\nprice: 4. I paid 5$.\n",
  "Pick 'X' or *A.* Set msg='I'[m](./) using 'safe'.' Next.\n",
];
test("swapping one soft gap never changes the second sentence pass", () => {
  const seeds = new Set([
    ...gapExamples,
    ...sentenceExamples.map((x) => x.input),
  ]);
  const seen = new Set();
  for (const input of seeds)
    for (const match of input.matchAll(/(?<=\S)[ \n](?=\S)/gu)) {
      const source =
        input.slice(0, match.index) +
        (match[0] === " " ? "\n" : " ") +
        input.slice(match.index + 1);
      if (seen.has(source)) continue;
      seen.add(source);
      const once = formatSentences(source, parse(source));
      assert.equal(formatSentences(once, parse(once)), once, source);
    }
});

test("pricing fields and styled initial boundaries agree across soft wraps", async () => {
  const price = "Price: $10 | Unit price: 4.\nI paid 5$.\n";
  const option = "Pick 'X' or *A.*\nSet msg='I'[m](./) using 'safe'.'\nNext.\n";
  for (const [input, target] of [
    [gapExamples[0], price],
    [gapExamples[1], option],
  ]) {
    assert.equal((await observe(input, "check")).exit, 1, input);
    assert.deepEqual(await observe(input, "format"), {
      exit: 0,
      output: target,
      rules: [],
    });
    await verify(target, target);
  }
});

test("literal starts, symbol endings and quotation cues survive transparent markup", async () => {
  await verify(
    "It costs $10/month. Use x=$a  +  |b|$.\n",
    "It costs $10/month.\nUse x=$a  +  |b|$.\n",
  );
  for (const text of [
    "Use $! p = ¬p$.\n",
    "Define $2 | n  :\\iff  n \\bmod 2 = 0$.\n",
    "She yelled ‘I’[M READY](./). CALL US’ and left.\n",
    "She said ‘Yes,&nbsp; I’[m ready](./). Call us’ and left.\n",
    "She said ‘Pay `...`1’[234.50 CHF](./). Call us’ and left.\n",
    "She yelled ‘*I*’[*M READY*](./). CALL US’ and left.\n",
    "She said ‘Yes, &nbsp; I’[m ready](./). Call us’ and left.\n",
  ])
    await verify(text, text);
});

test("prices cannot borrow a complete operand after an operator or an unmatched bar", async () => {
  for (const amount of ["$10/month", "$5.50/month", "$.99/month"])
    for (const prefix of [
      "Use x=",
      "Use x>=",
      "Use x<=",
      "Use x≠",
      "Use x==",
      "Use x∈",
      "Use (",
      "First |x|, then |",
      "Use x + ",
    ])
      for (const formula of [
        "$a  +  b$",
        "$E = mc^2. Extra terms$",
        "$2  +  |x|$",
      ]) {
        const source = amount + ". " + prefix + formula + ".";
        const ranges = [...inlineExpressions(source)];
        assert.deepEqual(
          ranges.map((r) => source.slice(r.start, r.end)),
          [formula],
          source,
        );
      }
  await verify(
    "It costs $10/month. Use x>=$E = mc^2. Extra terms$.\n",
    "It costs $10/month.\nUse x>=$E = mc^2. Extra terms$.\n",
  );
  await verify(
    "It costs $10/month. First |x|, then |$a  +  b$|.\n",
    "It costs $10/month.\nFirst |x|, then |$a  +  b$|.\n",
  );
});

test("a complete expression outranks a possible rate even before an adjacent unit", async () => {
  await verify(
    "Define $2 | n  :⇔  ∃k ∈ ℤ, n = 2k$.\n",
    "Define $2 | n  :⇔  ∃k ∈ ℤ, n = 2k$.\n",
  );
  await verify(
    "It costs $10/month. Use d=$a  +  | x |$cm.\n",
    "It costs $10/month.\nUse d=$a  +  | x |$cm.\n",
  );
  await verify(
    "Use $2x/ab!  +  f(x)$cm. It costs 5$.\n",
    "Use $2x/ab!  +  f(x)$cm.\nIt costs 5$.\n",
  );
  await verify(
    "Pick 'X' or *A.* Set **msg**='ok'.\n",
    "Pick 'X' or *A.*\nSet **msg**='ok'.\n",
  );
  await verify(
    "She said ‘Pay 1’000.00`...`15’[234.50 CHF](./). Then call.’\n",
    "She said ‘Pay 1’000.00`...`15’[234.50 CHF](./). Then call.’\n",
  );
  await verify("Use \\[$]0,  1[$\\].\n", "Use \\[$]0,  1[$\\].\n");
  for (const operand of ["+∞", "a  +  | x |", "a  +  |x|"]) {
    const formula = "$" + operand + "$cm";
    const input = "It costs $10/month. Use " + formula + ".\n";
    await verify(input, input.replace(". Use", ".\nUse"));
  }
});
test("an unrelated final line cannot hide a prior mandatory stop", async () => {
  const first = "Read ‘I’[M SMITH, 2024](./).\nAlpha!Beta.\n";
  for (const suffix of [
    "",
    "See “The ‘New’ Guide” for users’ records.\n",
    "See “The ‘New’ Guide” for records.\n",
  ]) {
    const text = first + suffix;
    assert.deepEqual(
      auditSentenceLayout(text, parse(text)).map((t) => [t.rule, t.line]),
      [["fused", 2]],
    );
    assert.deepEqual(await observe(text, "check"), {
      exit: 0,
      output: text,
      rules: ["fused"],
    });
  }
});

test("prices and surrounding prose cannot displace formulas with terminal operators", async () => {
  await verify(
    "Use $2/xy!  \\cdot  f(x)$. I paid 5$.\n",
    "Use $2/xy!  \\cdot  f(x)$.\nI paid 5$.\n",
  );
  await verify(
    "It costs $10k/month. Use y=-$E = mc^2. Extra terms$.\n",
    "It costs $10k/month.\nUse y=-$E = mc^2. Extra terms$.\n",
  );
  await verify(
    "It costs $10/month! + tax. Use y=-$E = mc^2. Extra terms$.\n",
    "It costs $10/month! + tax.\nUse y=-$E = mc^2. Extra terms$.\n",
  );
  await verify(
    "Use $E(X | Y)  +  |b|$cm. I paid 5$.\n",
    "Use $E(X | Y)  +  |b|$cm.\nI paid 5$.\n",
  );
  await verify(
    "Pick *A.* Set msg<wbr>='ok'.\n",
    "Pick *A.*\nSet msg<wbr>='ok'.\n",
  );
  await verify(
    "She said ‘I’[m ready](./) for *Dr.* Smith. Call us’ and left.\n",
    "She said ‘I’[m ready](./) for *Dr.* Smith. Call us’ and left.\n",
  );
  await verify(
    "> Ask *J.* Smith\n> Then use $N!M!$.\n",
    "> Ask *J.* Smith\n> Then use $N!M!$.\n",
  );
});

test("adding a price cannot change the approved contents of an independent expression", async () => {
  await verify(
    "Tickets cost $10 + tax. Use a=$n!  +  2. More$.\n",
    "Tickets cost $10 + tax.\nUse a=$n!  +  2. More$.\n",
  );
  await verify(
    "It costs $10/month. Use x=$! p = ¬p$.\n",
    "It costs $10/month.\nUse x=$! p = ¬p$.\n",
  );
  await verify(
    "Discount: $2/xy!  +  z^{2}$%. I paid 5$.\n",
    "Discount: $2/xy!  +  z^{2}$%.\nI paid 5$.\n",
  );
  await verify(
    "Define $2 | n  :⟷  ∃k ∈ ℤ, n = 2k$.\n",
    "Define $2 | n  :⟷  ∃k ∈ ℤ, n = 2k$.\n",
  );
  await verify(
    "Tickets cost $10 + tax. Use v=$a  +  2|x|$cm.\n",
    "Tickets cost $10 + tax.\nUse v=$a  +  2|x|$cm.\n",
  );
  await verify(
    "Use \\[$]\\alpha,  \\beta[$\\].\n",
    "Use \\[$]\\alpha,  \\beta[$\\].\n",
  );
});

test("signed operands, grouped separators and interval endpoints remain literal", async () => {
  await verify(
    "It costs $10/month. Use ($x  =  -1$).\n",
    "It costs $10/month.\nUse ($x  =  -1$).\n",
  );
  await verify(
    "It costs $10/month! + sales tax. Use y=-$E = mc^2. Extra terms$.\n",
    "It costs $10/month! + sales tax.\nUse y=-$E = mc^2. Extra terms$.\n",
  );
  await verify(
    "Use $2x  +  yz. See f(x)$m/s. I paid 5$.\n",
    "Use $2x  +  yz. See f(x)$m/s.\nI paid 5$.\n",
  );
  await verify(
    "Define $2 | n  :⇔  0 = n \\bmod 2$.\n",
    "Define $2 | n  :⇔  0 = n \\bmod 2$.\n",
  );
  await verify(
    "Use $E(X|Y)  +  |b|$m/s. I paid 5$.\n",
    "Use $E(X|Y)  +  |b|$m/s.\nI paid 5$.\n",
  );
  await verify("Use \\[$]0,  1]$\\].\n", "Use \\[$]0,  1]$\\].\n");
  await verify("Use \\[$]0,5;  1,5[$\\].\n", "Use \\[$]0,5;  1,5[$\\].\n");
  await verify(
    "She said ‘I’[m ready](./). Type \\[!NOTE] to notify us’ and left.\n",
    "She said ‘I’[m ready](./). Type \\[!NOTE] to notify us’ and left.\n",
  );
});

test("operands, postfix expressions and complete interval endpoints keep their original spelling", async () => {
  await verify(
    "It costs $10k/month! + tax. Use y=-$E = mc^2. Extra terms$.\n",
    "It costs $10k/month! + tax.\nUse y=-$E = mc^2. Extra terms$.\n",
  );
  await verify(
    "Use $2  +  ln x. See f(x)$m/s². I paid 5$.\n",
    "Use $2  +  ln x. See f(x)$m/s².\nI paid 5$.\n",
  );
  await verify(
    "It costs $10/month! + .50 tax. Use y=-$E = mc^2. Extra terms$.\n",
    "It costs $10/month! + .50 tax.\nUse y=-$E = mc^2. Extra terms$.\n",
  );
  await verify(
    "It costs $10/month. Use ($x  +  {}\\sqrt{3}$).\n",
    "It costs $10/month.\nUse ($x  +  {}\\sqrt{3}$).\n",
  );
  await verify(
    "Define $2 | n  :<=>  n \\bmod 2 = 0$.\n",
    "Define $2 | n  :<=>  n \\bmod 2 = 0$.\n",
  );
  await verify(
    "It costs $10/month. Use x=$a/b!  =  2$.\n",
    "It costs $10/month.\nUse x=$a/b!  =  2$.\n",
  );
  await verify("Use \\[$]0,  1/2[$\\].\n", "Use \\[$]0,  1/2[$\\].\n");
  await verify(
    "Use \\[$]0,  \\sqrt{2}[$\\].\n",
    "Use \\[$]0,  \\sqrt{2}[$\\].\n",
  );
  await verify(
    "Use $|]0,  1[|$m/s². I paid 5$.\n",
    "Use $|]0,  1[|$m/s².\nI paid 5$.\n",
  );
});

test("Unicode numbers and complete expression operands retain spacing across independent prose", async () => {
  await verify(
    "It costs $10/month. The formula—$E = mc^2. Extra terms$—is useful.\n",
    "It costs $10/month.\nThe formula—$E = mc^2. Extra terms$—is useful.\n",
  );
  await verify(
    "Use $2  +  ½. Extra terms$.\n",
    "Use $2  +  ½. Extra terms$.\n",
  );
  await verify("Use $-2(x + 1)  =  4$.\n", "Use $-2(x + 1)  =  4$.\n");
  await verify("Use $-2!  +  3$.\n", "Use $-2!  +  3$.\n");
  await verify(
    "Use $2  ×  \\$5  =  \\$10$.\n",
    "Use $2  ×  \\$5  =  \\$10$.\n",
  );
  await verify(
    "Define $2 | n  :  ∃k ∈ ℤ, n = 2k$.\n",
    "Define $2 | n  :  ∃k ∈ ℤ, n = 2k$.\n",
  );
  await verify(
    "It costs $10/month. Use ($!(p  ∧  q)$).\n",
    "It costs $10/month.\nUse ($!(p  ∧  q)$).\n",
  );
  await verify(
    "It costs $10/month. Use ($n  !  +  2$).\n",
    "It costs $10/month.\nUse ($n  !  +  2$).\n",
  );
});

test("TeX controls and complete operations stay protected before amounts", async () => {
  await verify("Use $2\\,x  +  3$.\n", "Use $2\\,x  +  3$.\n");
  await verify("Use $2\\! x$.\n", "Use $2\\! x$.\n");
  await verify("Use $2 + n! \\cdot x = 4$.\n", "Use $2 + n! \\cdot x = 4$.\n");
  await verify("Use $2/x = 1. Set x = 2$.\n", "Use $2/x = 1. Set x = 2$.\n");
  await verify("Use $2 + x^2. Let x = 3$.\n", "Use $2 + x^2. Let x = 3$.\n");
  await verify(
    "The cost is $10 + |$x  +  y$|.\n",
    "The cost is $10 + |$x  +  y$|.\n",
  );
  await verify("Use $2\\|A:B\\|  =  4$.\n", "Use $2\\|A:B\\|  =  4$.\n");
  await verify(
    "It costs $10/month. Use ($-2/x. Extra terms$).\n",
    "It costs $10/month.\nUse ($-2/x. Extra terms$).\n",
  );
});

test("an entire operation takes precedence over a possible monetary ending", async () => {
  for (const expression of [
    "2 (x  +  1) =  4. Extra terms",
    "2 (x  +  1)",
    "2 + x = 4. Set y \\le 3",
    "2 + x = 4. Set y ≤ 3",
    "2 + 3! mod 2",
    "2 + n! mod 2",
  ]) {
    const source = "Use $" + expression + "$.\n";
    await verify(source, source);
  }
  for (const unit of ["h", "hour"]) {
    const rate = "Rate: $5/" + unit + ".";
    const next = "Calculate 2^$n  +  1$.\n";
    await verify(rate + " " + next, rate + "\n" + next);
  }
});

test("math relations and symbolic expressions keep their local delimiters", async () => {
  for (const text of [
    "Compute $2 + 3! ≡ 3 mod 5$.\n",
    "Use $2\\|A:B\\| = 4. Case 2$.\n",
    "Use $2  +  ln x. See f(x)$m/s for 5$.\n",
  ])
    await verify(text, text);
  await verify(
    "It costs $10 (tax included). Solve ($sin  x  =  0$).\n",
    "It costs $10 (tax included).\nSolve ($sin  x  =  0$).\n",
  );
});

test("a price label with a tab still reports the attached sentence", async () => {
  const text = "Price: $10 | Unit\tprice: 4. Alpha!Beta. I paid 5$.\n";
  for (const mode of ["check", "format"]) {
    const report = await processLogicalDocument({
      root,
      mode,
      path: "docs/diagnostic.md",
      content: Buffer.from(text),
    });
    assert.equal(report.exitCode, Number(mode === "check"));
    assert.deepEqual(report.writtenPaths, []);
    assert.deepEqual(report.errors, []);
    assert.deepEqual(
      report.diagnostics.map((t) => [t.rule, t.line, t.severity]),
      mode === "check"
        ? [
            ["fused", 1, "info"],
            ["layout", 1, "error"],
          ]
        : [["fused", 1, "info"]],
    );
    assert.equal(
      Buffer.from(report.document.contentBase64, "base64").toString(),
      mode === "check" ? text : text.replace("\t", " "),
    );
  }
});

test("infix numbers and complete equations cannot close a price passage", async () => {
  for (const text of [
    "Compute $2 + 3! mod 1,000,000$.\n",
    "Use $2  +  x. Let y = x +1$.\n",
    "Use $2  +  x. For x = 1, see Eq. 3$.\n",
    "Define $2 | n : n  ≡  0 mod 2$.\n",
    "Use $2  +  f(x). Set x to 3$.\n",
    "Use $±2  +  x. Case 2$.\n",
    "Compute $2 + 3! mod -5$.\n",
    "Compute $2 + 3! mod .50$.\n",
    "Use $2  +  x. Let y = x + 1$.\n",
    "Use ${}2  +  x. Case 2$.\n",
  ])
    await verify(text, text);
});

test("unchanged bytes retain uneditable findings across prices and styled hosts", async () => {
  const cases = [
    ["Use $2  +  ln x. See f(x)$. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    [
      "It costs $10/month. Alpha!Beta. Use x=$a/b = c mod 5$.\n",
      [["fused", 1]],
    ],
    [
      "Save $10/month! + shipping & handling. Alpha!Beta. I paid 5$.\n",
      [["fused", 1]],
    ],
    [
      "Price: $10 |Stock: in stores only| → Buy now. Alpha!Beta. I paid 5$.\n",
      [["fused", 1]],
    ],
    ["It costs $10/month today. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["It costs $10 (incl. tax). Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["It costs $10 (tax included). Alpha!Beta. I paid .50$.\n", [["fused", 1]]],
    ["Price: $10 | Note: Alpha!Beta | Total: 5$.\n", [["fused", 1]]],
    [
      "Discount: $-10.00 (per ticket). Alpha!Beta. I paid 5$.\n",
      [["fused", 1]],
    ],
    ["Tickets cost $10 + tax. Alpha!Beta. Total: 5$.\n", [["fused", 1]]],
    ["Tickets cost $10 \\+ tax. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    [
      "Price: $10 | Stock: 4 | → Buy now. Alpha!Beta. I paid 5$.\n",
      [["fused", 1]],
    ],
    ["It costs $10/month. Alpha!Beta. Use x=$a  +  b$.\n", [["fused", 1]]],
    [
      "It costs $.99...\nfor now. Alpha!Beta. Yesterday I paid 5$.\n",
      [
        ["fused", 2],
        ["wrap", 2],
      ],
    ],
    [
      "Read ‘*Appendix I*’[M Smith](./).\nAlpha!Beta.\nSee “Users’ Guide”.\n",
      [["fused", 2]],
    ],
    [
      "Set x='ok'[docs](./) and choose *option A.*\nWait!Set y='no'.\n",
      [["fused", 2]],
    ],
    [
      "Download ‘Diff `1...2`’[123.45 KB](./).\nAlpha!Beta.\nSee “Users’ Guide”.\n",
      [["fused", 2]],
    ],
    [
      "It costs $10/month. Use ($a  +  f(x)$). Alpha!Beta. I paid 5$.\n",
      [["fused", 1]],
    ],
    [
      "Set x='ok'[docs](./) and choose option *A.*\nWait!Set y='no'.\n",
      [["fused", 2]],
    ],
    [
      "Read ‘Appendi&#120; I’[M Smith](./).\nAlpha!Beta.\nCheck users’ records.\n",
      [["fused", 2]],
    ],
    [
      "Download ‘Range `0xA...15`’[123.45 KB](./).\nAlpha!Beta.\nCheck users’ permissions.\n",
      [["fused", 2]],
    ],
    [
      "Read ‘*Volume: I*’[M Smith, 2024](./).\nAlpha!Beta.\nCheck users’ records.\n",
      [["fused", 2]],
    ],
    ["Price: $10 | Stock: 4. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Use $2 + |x|$cm. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Use $]0, 1[$.\nAlpha!Beta.\n", [["fused", 2]]],
    ["Price ($): 10. Alpha!Beta. Tax ($): 5.\n", [["fused", 1]]],
    ["Price: $10 | Change: +5%. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    [
      "Set x='ok'[docs](./) and choose option *A.*\nThen wait!Set y='no'.\n",
      [["fused", 2]],
    ],
    [
      "Download ‘Range 1`...`15’[123.45 KB](./).\nAlpha!Beta.\nCheck users’ permissions.\n",
      [["fused", 2]],
    ],
    [
      "Read ‘I’[M SMITH, 2024](./).\nAlpha!Beta.\nSee “Users’ Guide”.\n",
      [["fused", 2]],
    ],
    [
      "Read ‘Volume:&nbsp; I’[m = 1](./).\nAlpha!Beta.\nSee “Users’ Guide”.\n",
      [["fused", 2]],
    ],
    ["It costs $10/month. Alpha!Beta. Use t=$+∞$s.\n", [["fused", 1]]],
    [
      "Read ‘I’[M SMITH, 2024](./).\nAlpha!Beta.\nSee “The ‘New’ Guide” for users’ records.\n",
      [["fused", 2]],
    ],
    [
      "She said 'Set x='ok'[docs](./) and ask *J.* Smith for users' IDs!'Next.\n",
      [["fused", 1]],
    ],
    ["Price: $10 | Stock: <5. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Price \\($): 10. Alpha!Beta. Tax \\($): 5.\n", [["fused", 1]]],
    [
      "Set x='ok'[docs](./) and choose option *A.*\nThen *wait*!Set y='no'.\n",
      [["fused", 2]],
    ],
    [
      "Download ‘Releases 2020...2025’[123.45 KB](./).\nAlpha!Beta.\nThe files are my parents’.\n",
      [["fused", 2]],
    ],
    ["Price ($)10. Alpha!Beta. Tax ($)5.\n", [["fused", 1]]],
    [
      "Download ‘Release 1’[123.45 KB](./) from Acme Inc.\nAlpha!Beta.\nCheck users’ records.\n",
      [["fused", 2]],
    ],
    [
      "Set x='ok'[docs](./) and choose option *A.*\nThen use $x$ and wait!Set y='no'.\n",
      [["fused", 2]],
    ],
    ["Price: $10 | Change: +USD 5. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Price \\[$]: 10. Alpha!Beta. Later, tax \\[$]: 5.\n", [["fused", 1]]],
    ["Ask *J.* Smith about $x$ \nAlpha!Beta.\n", [["fused", 2]]],
    ["Tickets cost $10 + \\$5. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Price: $10 | Stock: ≤5. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    [
      "Download ‘Release 1’[123.45 KB](./).\nSto&#112;!Check users’ records.\n",
      [["fused", 2]],
    ],
    ["Ask *J.* Smith about $N!M! + 1$.\nAlpha!Beta.\n", [["fused", 2]]],
    ["It costs $10/month. Alpha!Beta. Use ($x² + y²$).\n", [["fused", 1]]],
    ["Price: $10 \\| Stock: 4. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Tickets cost $10 + tax. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["It costs $10/month. Alpha!Beta. Use ($x→∞$).\n", [["fused", 1]]],
    ["It costs $10/month. Alpha!Beta. Use ($x→+∞$).\n", [["fused", 1]]],
    ["Use $2 + ∞$m/s^2. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Ask *J.* Smith about $x + 1$&nbsp;\nAlpha!Beta.\n", [["fused", 2]]],
    ["It costs $10 (tax included). Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["It costs $10! + sales tax. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
    ["Tickets cost $10 + ½% tax. Alpha!Beta. I paid 5$.\n", [["fused", 1]]],
  ];
  for (const [text, findings] of cases) {
    const tree = parse(text);
    assert.deepEqual(
      auditSentenceLayout(text, tree).map((t) => [t.rule, t.line]),
      findings,
      text,
    );
    assert.equal(formatSentences(text, tree), text, text);
    for (const mode of ["check", "format"]) {
      const report = await processLogicalDocument({
        root,
        mode,
        path: "docs/diagnostic.md",
        content: Buffer.from(text),
      });
      assert.equal(report.exitCode, 0, text);
      assert.deepEqual(report.errors, []);
      assert.deepEqual(report.writtenPaths, []);
      assert.deepEqual(
        report.diagnostics.map((t) => [t.rule, t.line, t.severity]),
        findings.map(([rule, line]) => [rule, line, "info"]),
        text,
      );
      assert.equal(
        Buffer.from(report.document.contentBase64, "base64").toString(),
        text,
      );
    }
  }
});

test("competing expression candidates never share a dollar or rescan an earlier wrap", () => {
  const unit = "Pay $10/month. Use x=$a +\nb$. Then $f(x)$cm. ";
  for (const count of [1, 32, 256]) {
    const source = unit.repeat(count);
    let visits = 0;
    const ranges = [
      ...inlineExpressions(source, 0, source.length, (_text, start) => {
        visits++;
        return { start, end: start + 1 };
      }),
    ];
    assert.equal(visits, count);
    assert.equal(ranges.length, 2 * count);
    let end = 0;
    for (const [i, r] of ranges.entries()) {
      assert.ok(r.start >= end);
      assert.equal(
        source.slice(r.start, r.end),
        i % 2 === 0 ? "$a +\nb$" : "$f(x)$",
      );
      assert.equal(r.joins?.length ?? 0, i % 2 === 0 ? 1 : 0);
      end = r.end;
    }
  }
});

test("numeric starts never override a better disjoint path in either representation", () => {
  let tested = 0,
    directLoss = 0,
    packedLoss = 0;
  for (let n = 1; n <= 8; n++) {
    const subsets = [];
    for (let bits = 1; bits < 2 ** n; bits++) {
      if (bits & (bits << 1)) continue;
      subsets.push(
        Array.from({ length: n }, (_, i) => i).filter((i) => bits & (1 << i)),
      );
    }
    const optimum = Math.max(...subsets.map((set) => set.length));
    for (let flags = 0; flags < 2 ** n; flags++) {
      const path = Array.from({ length: n }, (_, i) => ({
        start: 2 * i,
        end: 2 * i + 3,
        strong: true,
        credible: true,
        independent: true,
        number: Boolean(flags & (1 << i)),
        opener: true,
      }));
      const direct = [...selectChain(path)],
        compact = [...selectExpressions(path)];
      directLoss += Number(direct.length !== optimum);
      packedLoss += Number(compact.length !== optimum);
      assert.deepEqual(
        compact.map((p) => p.start),
        direct.map((p) => p.start),
      );
      tested++;
    }
  }
  assert.deepEqual(
    { tested, directLoss, packedLoss },
    { tested: 510, directLoss: 0, packedLoss: 0 },
  );
});

test("compact selection respects weak-price ties and the full independent score", () => {
  for (let n = 2; n <= 6; n++) {
    const subsets = [];
    for (let mask = 1; mask < 2 ** n; mask++) {
      if (mask & (mask << 1)) continue;
      subsets.push(
        Array.from({ length: n }, (_, i) => i).filter((i) => mask & (1 << i)),
      );
    }
    for (let flags = 0; flags < 4 ** n; flags++) {
      const path = Array.from({ length: n }, (_, i) => ({
        start: i * 2,
        end: i * 2 + 3,
        number: Boolean(flags & (1 << (i * 2))),
        opener: Boolean(flags & (2 << (i * 2))),
        strong: false,
        credible: true,
        independent: true,
      }));
      // All candidates have the same weight. Handoff may resolve ties
      // only within the independently enumerated maximum subsets.
      for (const select of [selectChain, selectExpressions]) {
        const chosen = [...select(path)].map((p) => p.start / 2);
        assert(
          subsets.some(
            (set) =>
              set.length === Math.ceil(n / 2) &&
              set.length === chosen.length &&
              set.every((v, i) => chosen[i] === v),
          ),
        );
        if (n === 2)
          assert.equal(chosen[0], Number(path[0].number && path[1].opener));
      }
    }
  }
});

test("disjoint formula selection equals exhaustive matching on short paths", () => {
  // Independent enumeration is deliberately limited to tiny paths.
  for (let n = 1; n <= 8; n++) {
    for (let kinds = 0; kinds < 4 ** n; kinds++) {
      const chain = Array.from({ length: n }, (_, i) => ({
        start: 2 * i,
        end: 2 * i + 3,
        strong: Math.floor(kinds / 4 ** i) % 4 === 3,
        credible: Math.floor(kinds / 4 ** i) % 4 >= 2,
        independent: Math.floor(kinds / 4 ** i) % 4 >= 1,
      }));
      let best = [],
        strong = -1,
        formulas = -1,
        independent = -1;
      for (let mask = 0; mask < 2 ** n; mask++) {
        if (mask & (mask << 1)) continue;
        const selected = chain.filter((_, i) => mask & (1 << i));
        const weight = selected.filter((p) => p.strong).length;
        const credible = selected.filter((p) => p.credible).length;
        const ordinary = selected.filter((p) => p.independent).length;
        if (
          weight > strong ||
          (weight === strong &&
            (credible > formulas ||
              (credible === formulas &&
                (ordinary > independent ||
                  (ordinary === independent &&
                    selected.length > best.length)))))
        ) {
          best = selected;
          strong = weight;
          formulas = credible;
          independent = ordinary;
        }
      }
      assert.deepEqual([...disjointExpressions(chain)], best);
      assert.deepEqual(
        [...selectExpressions(chain)].map((x) => x.start),
        best.map((x) => x.start),
      );
    }
  }
  for (const count of [64, 512, 4096]) {
    let reads = 0,
      independentReads = 0;
    const chain = Array.from({ length: count }, (_, i) => ({
      get start() {
        reads++;
        return 2 * i;
      },
      get end() {
        reads++;
        return 2 * i + 3;
      },
      get independent() {
        independentReads++;
        return false;
      },
      get credible() {
        reads++;
        return true;
      },
      get strong() {
        reads++;
        return i % 2 === 0;
      },
    }));
    const chosen = [...disjointExpressions(chain)];
    assert.equal(chosen.length, count / 2);
    assert.ok(reads <= 4 * count);
    assert.equal(independentReads, count);
    assert.ok(chosen.every((p, i) => p === chain[2 * i]));
  }
});

test("a displaced dollar interval cannot remove either neighboring formula", async () => {
  const atoms = [
    "$2  +  f(x)$cm",
    "$a  +  b$",
    "$2  +  ( x + y ). More$",
    "$.5  <  x  <  1$",
    "$2x^2  +  y$",
    "$2  +  |x|$",
  ];
  for (const x of atoms) await verify("Use " + x + ".\n", "Use " + x + ".\n");
  const input = "Use " + atoms[0] + " and (" + atoms[1] + ")kg.\n";
  await verify(input, input);
  const run = Array.from(
    { length: 8 },
    (_, i) => "(" + atoms[i % atoms.length] + ")kg",
  ).join(" and ");
  const source = "Use " + run + ". Next.\n";
  const target = "Use " + run + ".\nNext.\n";
  checkLayout(source, target);
  checkLayout(target, target);
  for (const text of [source, target])
    assert.deepEqual(await observe(text, "format"), {
      exit: 0,
      output: target,
      rules: ["quality/long-prose-line"],
    });
});

test("later prices cannot absorb an earlier mandatory diagnostic", async () => {
  for (const text of [
    "Use $x + |y|$. Alpha!Beta. I paid 5$.\n",
    "Use $2 + f(x)$. Alpha!Beta. I paid 5$.\n",
    "Prices: $10/month. Alpha!Beta. Tax ($.99) extra.\n",
  ]) {
    assert.deepEqual(
      auditSentenceLayout(text, parse(text)).map((t) => [t.rule, t.line]),
      [["fused", 1]],
      text,
    );
    for (const mode of ["check", "format"])
      assert.deepEqual(
        await observe(text, mode),
        { exit: 0, output: text, rules: ["fused"] },
        text,
      );
  }
});

test("an initial, clause and numeric range retain their roles across emphasis", async () => {
  for (const text of [
    "Set x='ok'[docs](./) and ask *J.* Smith to set y='no'.\n",
    "She said ‘*Yes, I*’[m ready](./). Call us’ and left.\n",
    "She said ‘The total is...1’[234.50 CHF](./). Pay today.’\n",
    "She said ‘Yes, I’[m ready](./). Call us’ and left.\n",
    "She said ‘Yes, *I*’[m ready](./). Call us’ and left.\n",
    "She said ‘The total *is*...1’[234.50 CHF](./). Pay today.’\n",
  ])
    await verify(text, text);
});

// The two ambiguous cases are outside this repair. Permit an unchanged
// preview or a break after the complete utterance, never within it.
test("deferred labels do not gain edits inside quoted text", async () => {
  for (const first of [
    "Read 'The Sun'[<sup>t</sup>](./).",
    "He said '*Wait!*'[I<wbr>](./) will!''",
  ]) {
    const source = first + " Next. Last.\n";
    const { output } = await observe(source, "format");
    assert.ok(
      output === source || output === first + "\nNext.\nLast.\n",
      output,
    );
    assert.deepEqual(meaning(output), meaning(source));
    assert.equal((await observe(output, "format")).output, output);
  }
});

test("a complete title and annotation retain their own stop across the next clause", () => {
  const titles = [
    "Read ‘Getting Started’",
    "Use 'config().key='",
    "Download ‘Annual Report 2025’",
    "Set mode='auto'",
  ];
  const labels = [
    "[docs](./)",
    "[D. Smith](./)",
    "[123 KB](./)",
    "*[see docs](./)*",
  ];
  const tails = [
    "Next.",
    "Check users’ permissions.",
    "Press 'OK' to confirm users' IDs.",
    "The width is 6'.",
  ];
  for (const title of titles)
    for (const label of labels)
      for (const tail of tails) {
        const first = title + label + ".";
        const expected = first + "\n" + tail + "\n";
        checkLayout(first + " " + tail + "\n", expected);
        checkLayout(expected, expected);
      }
});

test("quoted values retain their own ends across clause punctuation, padding and options", async () => {
  for (const ending of ["I'm,", "I'[m](./),", "I'[m,](./)", "I'[*m*](./),"]) {
    const text =
      "Set msg='" + ending + " as usual, ready. Press 'OK'.'[1](./)\nNext.\n";
    await verify(text, text);
  }
  for (const value of [
    'She said ‘Pay 1’000. Press "OK"’[docs](./).\n',
    "Set msg='I'[m](./) ready. Press 'OK' for details'.\n",
    "Set msg=‘ Pay 1’000. Then save. ’[1](./)\n",
    "Set msg='I'[m](./)... ready. Go to step 2'.\n",
  ])
    await verify(value, value);
  await beforeNext("Set msg='I'[m](./) ready. Press 'OK' to save '.");
});

test("an intervening sentence isolates a later measurement or possessive", async () => {
  await verify(
    "She said 'Press 'X'[help](./).' Set msg='Check users' records.'\n",
    "She said 'Press 'X'[help](./).'\nSet msg='Check users' records.'\n",
  );
  await verify(
    "She said 'Set letter='I'[M](./) and press 'OK'.' Next. The width is 6'.\n",
    "She said 'Set letter='I'[M](./) and press 'OK'.'\nNext.\nThe width is 6'.\n",
  );
});

test("inline expressions keep their spelling and the surrounding sentences stay editable", async () => {
  for (const [input, expected] of [
    ["$E = mc^2. Extra terms$\n", "$E = mc^2. Extra terms$\n"],
    [
      "Use $E = mc^2. Extra terms$. Next.\n",
      "Use $E = mc^2. Extra terms$.\nNext.\n",
    ],
    [
      "Try $a +  b. Extra$ and $t  = z! Why?$. Next.\n",
      "Try $a +  b. Extra$ and $t  = z! Why?$.\nNext.\n",
    ],
    [
      "First. $E = mc^2. Extra terms$ holds. Next.\n",
      "First.\n$E = mc^2. Extra terms$ holds.\nNext.\n",
    ],
    [
      "It costs $5. Next item costs $10. Continue.\n",
      "It costs $5.\nNext item costs $10.\nContinue.\n",
    ],
    [
      "Write \\$E = mc^2. Extra terms\\$. Next.\n",
      "Write \\$E = mc^2.\nExtra terms\\$.\nNext.\n",
    ],
    [
      "Write $E = mc^2. Extra terms. Next.\n",
      "Write $E = mc^2.\nExtra terms.\nNext.\n",
    ],
    [
      "Use $x + \\$y. More$ for this. Next.\n",
      "Use $x + \\$y. More$ for this.\nNext.\n",
    ],
    [
      "Use `$E = mc^2. Extra terms$`. Next.\n",
      "Use `$E = mc^2. Extra terms$`.\nNext.\n",
    ],
    [
      "It costs $5. A second item is 10$. Next.\n",
      "It costs $5.\nA second item is 10$.\nNext.\n",
    ],
  ])
    await verify(input, expected);
  const display = "$$\nE = mc^2. Extra terms\n$$\n\n";
  await verify(display + "First. Next.\n", display + "First.\nNext.\n", 5);
});
test("the ending of a rendered word can precede more content in the same link", async () => {
  await verify(
    "Set msg='I'[m ready](./). Press 'OK'.' Next.\n",
    "Set msg='I'[m ready](./). Press 'OK'.'\nNext.\n",
  );
  await verify(
    "Set msg='I'[m, as usual,](./) ready. Press 'OK'.' Next.\n",
    "Set msg='I'[m, as usual,](./) ready. Press 'OK'.'\nNext.\n",
  );
  await verify(
    "Set msg='He'[s](./), as usual, ready. Press 'OK'.' Next.\n",
    "Set msg='He'[s](./), as usual, ready. Press 'OK'.'\nNext.\n",
  );
  await verify(
    "Read ‘Getting Started’[D.Smith](./). Next.\n",
    "Read ‘Getting Started’[D.Smith](./).\nNext.\n",
  );
  await verify("Check $7/2. Extra$. Next.\n", "Check $7/2. Extra$.\nNext.\n");
});

test("attached HTML line breaks keep their source lines across tags and emphasis", async () => {
  for (const end of ["here.<BR/>", "**here.**<br>", "here<br />"]) {
    const text = "It ends " + end + "\nNext line.\n";
    await verify(text, text);
  }
});
