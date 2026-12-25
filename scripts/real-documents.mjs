// SPDX-License-Identifier: AGPL-3.0-only
import { checkLinks, parse } from "../src/analysis.js";
import { defaultAnalyzerLimits as limits } from "../src/analyzer-limits.js";
import { diagnosticBudget, digest, OperationError } from "../src/contracts.js";
import { createDocumentMemo } from "../src/document-memo.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import {
  heldDiagnostics,
  prepareFormattedDocument,
} from "../src/formatting.js";
import { holdNotices } from "../src/literal-protection.js";
import { lintDocument } from "../src/markdown-lint.js";
import { packageConfigurationDefaults } from "../src/preset.js";
import { checkProse } from "../src/prose-diagnostics.js";
import { checkQualityRules } from "../src/quality-diagnostics.js";
import { checkSentences } from "../src/sentence-checks.js";
import { terminalMarks } from "../src/sentence-policy.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import { paragraphs } from "../src/source-positions.js";
import { checkTrailingWhitespace } from "../src/whitespace.js";
import {
  damagedBoxes,
  damagedCommands,
  damagedFormulas,
  rowsReadAlone,
} from "../test/page-check.js";
import { checkoutSnapperRuntime } from "./formatter-oracle/pinned-snapper.mjs";
import { repositoryPython } from "./python-target.js";
import { frontmatter } from "micromark-extension-frontmatter";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import {
  micromark,
  parse as markdownTokens,
  postprocess,
  preprocess,
} from "micromark";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { Worker, parentPort, workerData } from "node:worker_threads";
import { parseFragment } from "parse5";

// Run separately from npm test. The partition is a property of the upstream path,
// independent of the file's contents, source revision and local cache location.

export function heldBack(path) {
  return /^[012]/u.test(digest(path));
}

const gap = /[ \t\r\n]*/y;
function skip(text, offset) {
  gap.lastIndex = offset;
  gap.exec(text);
  return gap.lastIndex;
}
const lineBreak = /[\r\n]/u;
const closingMark = /[)\]}"'“”’»›*_~」』）】]/u;
// Independently tokenize the original spelling, including closing tags
// whose opener precedes this paragraph. A repaired DOM can omit them.
function markupRanges(source, inline) {
  const ranges = new Map();
  const parser = markdownTokens({ extensions: htmlOptions.extensions });
  const chunks = preprocess()(source, undefined, true);
  const tokenizer = inline ? parser.text() : parser.document();
  for (const [phase, token] of postprocess(tokenizer.write(chunks))) {
    if (phase === "enter" && token.type === "htmlText")
      ranges.set(token.start.offset, token.end.offset);
  }
  return ranges;
}

// Aligned gaps arrive in source order. Advance once over the original UTF-16
// units without substituting decoded text or changing any event offsets.
function sentenceEndings(source, ranges) {
  let cursor = 0;
  let stopped = false;
  return function followsStop(end) {
    // Only direct string callers supply inline Markdown. A projected paragraph
    // already has its original token identities, even when its map is empty.
    if (ranges === undefined)
      ranges = source.includes("<") ? markupRanges(source, true) : null;
    while (cursor < end) {
      const after = ranges?.get(cursor);
      if (after !== undefined) {
        cursor = after;
        continue;
      }
      const char = source[cursor++];
      if (!closingMark.test(char) && !/\p{Zs}|\t/u.test(char))
        stopped = char === "…" || terminalMarks.test(char);
    }
    return cursor === end && stopped;
  };
}

/** Align on successive non-whitespace characters, retaining UTF-16 offsets even
 * with repeated prose. Never credit an unaligned comparison as agreement. */
export function compareBreaks(source, snapper, candidate, ranges) {
  const events = [];
  const followsStop = sentenceEndings(source, ranges);
  let i = 0,
    j = 0,
    k = 0;
  while (true) {
    const a = skip(source, i),
      b = skip(snapper, j),
      c = skip(candidate, k);
    if (source[a] !== snapper[b] || source[a] !== candidate[c])
      throw new Error("Cannot align paragraph contents");
    if (a === source.length) return events;
    if (i && (a !== i || b !== j || c !== k)) {
      const was = lineBreak.test(source.slice(i, a));
      const reference = lineBreak.test(snapper.slice(j, b));
      const now = lineBreak.test(candidate.slice(k, c));
      if (reference !== now) {
        const kind = !was
          ? reference
            ? "snapperSplit"
            : "candidateSplit"
          : now
            ? "snapperJoin"
            : followsStop(i)
              ? "authoredRemoval"
              : null;
        if (kind) events.push({ kind, offset: i });
      }
    }
    i = a + 1;
    j = b + 1;
    k = c + 1;
  }
}

const htmlOptions = {
  allowDangerousHtml: true,
  allowDangerousProtocol: true,
  extensions: [gfm(), frontmatter(["yaml"])],
  htmlExtensions: [gfmHtml()],
};

// Compare the parsed page, retaining attributes and whitespace of literal nodes.
// The renderer never executes the input or resolves a link.
function page(html) {
  function project(node, literal = false) {
    if (node.nodeName === "#text")
      return literal ? node.value : node.value.replace(/[ \n\t\f\r]+/gu, " ");
    const preserve =
      literal ||
      ["code", "pre", "textarea", "script", "style"].includes(node.tagName);
    return [
      node.nodeName,
      node.namespaceURI,
      node.attrs,
      node.data,
      (node.content ?? node).childNodes?.map((child) =>
        project(child, preserve),
      ),
    ];
  }
  const fragment = parseFragment(html);
  // An optional final line ending after the last block is outside its content.
  // Retain every text node inside that block, including literal trailing spaces.
  const last = fragment.childNodes.at(-1);
  if (last?.nodeName === "#text" && /^[ \t\r\n\f]+$/u.test(last.value))
    fragment.childNodes.pop();
  return project(fragment);
}

// Markdig ships with PowerShell 7. Untrusted Markdown travels only on stdin.
function markdig(before, after) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$null=ConvertFrom-Markdown -InputObject '# probe'",
    "$b=[Markdig.MarkdownPipelineBuilder]::new()",
    "foreach($ext in 'UseAutoLinks','UsePipeTables','UseYamlFrontMatter','UseTaskLists','UseFootnotes','UseEmphasisExtras'){$null=[Markdig.MarkdownExtensions]::$ext($b)}",
    "$pipeline=$b.Build()",
    "$pair=ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd()) -DateKind String",
    "ConvertTo-Json -Compress -InputObject @($pair | ForEach-Object {[Markdig.Markdown]::ToHtml($_,$pipeline)})",
  ].join("\n");
  const result = spawnSync(
    "pwsh",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
    {
      input: JSON.stringify([before, after]),
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.status !== 0) throw new Error("Independent Markdig render failed");
  const pair = JSON.parse(result.stdout);
  if (
    !Array.isArray(pair) ||
    pair.length !== 2 ||
    pair.some((value) => typeof value !== "string")
  )
    throw new Error("Incomplete independent render");
  return pair;
}

export function comparePages(before, after, independent = markdig) {
  if (
    before === after ||
    isDeepStrictEqual(
      page(micromark(before, htmlOptions)),
      page(micromark(after, htmlOptions)),
    )
  )
    return "same";
  const [a, b] = independent(before, after);
  return isDeepStrictEqual(page(a), page(b)) ? "disputed" : "changed";
}

// Read paragraph prose in logical order. Container indentation, bullet changes
// and equivalent emphasis delimiters must not shift later comparisons.
function paragraphText(paragraph, originalMarkup) {
  const ranges = new Map();
  let text = "";
  // These delimiters align the projections. They do not contribute a
  // displayed character and must never be confused with authored text.
  function delimiter(value) {
    if (originalMarkup) ranges.set(text.length, text.length + value.length);
    text += value;
  }
  function append(node) {
    if (node.type === "text") text += node.value;
    else if (node.type === "inlineCode") {
      delimiter("\x60");
      text += node.value;
      delimiter("\x60");
    } else if (node.type === "html") {
      // Comments have always occupied zero units in the aligned paragraph.
      if (node.value.startsWith("<!--")) return;
      const { start, end } = node.position;
      if (originalMarkup?.().get(start.offset) === end.offset)
        ranges.set(text.length, text.length + node.value.length);
      text += node.value;
    } else if (node.type === "break") text += "\u2028";
    else if (!node.children) text += "\ufffc";
    else {
      delimiter("[");
      for (const child of node.children) append(child);
      delimiter("]");
    }
  }
  for (const child of paragraph.children) append(child);
  return { text, ranges };
}

export function prose(text, identifyMarkup = true) {
  // Tokenize at most once, before entities, escapes and container prefixes
  // lose their source spelling. Only the authored side needs the token map.
  let markup;
  const originalMarkup = identifyMarkup
    ? () => (markup ??= markupRanges(text, false))
    : undefined;
  return Array.from(paragraphs(parse(text)), ({ node }) =>
    paragraphText(node, originalMarkup),
  );
}

const config = { ...packageConfigurationDefaults, analyzerLimits: limits };
const runtime = createSentenceRuntime(resolveEngineTool(), config);
let pinned;
async function format(text, engine, observe) {
  return prepareFormattedDocument(
    text,
    { config },
    {
      admitsPrecheck: () => false,
      format: (...args) => engine.format(...args, observe),
    },
  );
}

// The corpus supplies isolated texts, with no target filesystem. Keep local
// fragment checks without resolving corpus links against the host checkout.
const linkContext = {
  config: { ...config, links: { ...config.links, checkLocalTargets: false } },
};

function documentDiagnostics(output, held, findings) {
  const memo = createDocumentMemo(config.syntax);
  try {
    const whitespace = heldDiagnostics(
      checkTrailingWhitespace(output, memo, limits),
      held,
    );
    const links = checkLinks(linkContext, output, undefined, memo);
    const rest = [
      ...holdNotices(held),
      ...lintDocument(output, memo.parse(output), config),
      ...links.diagnostics,
      ...checkQualityRules(output, config, memo),
    ];
    // The worker budgets these separately from raw prose. The operation
    // budgets their union with prose after applying the hold ranges.
    diagnosticBudget([...whitespace, ...rest], limits);
    const diagnostics = [
      ...whitespace,
      ...heldDiagnostics(findings, held),
      ...rest,
    ];
    diagnosticBudget(diagnostics, limits);
    return diagnostics;
  } finally {
    memo.dispose();
  }
}

/** Exercise the coordinator, the independent second call and the same grouped
 * prose recheck as the document worker. Keep benchmark refusals separate. */
export async function observeDocument(text) {
  const result = { wholeHold: false, events: [] };
  let output, held;
  try {
    let first = true;
    ({
      output,
      held,
      documentHeld: result.documentHeld = false,
    } = await format(text, runtime, ({ status }) => {
      if (first) result.wholeHold = status === "held";
      first = false;
    }));
    const second = await format(output, runtime);
    result.repeat = second.output !== output;
    result.heldBlocks = held?.length ?? 0;
    const findings = await checkProse(
      { checkGroup: (...args) => checkSentences(runtime, ...args) },
      output,
      config.syntax,
      limits,
    );
    diagnosticBudget(findings, limits);
    const diagnostics = documentDiagnostics(output, held, findings);
    result.errors =
      Number(result.repeat) +
      diagnostics.filter(
        (d) =>
          d.severity === "error" &&
          ["sentence", "formatter"].includes(d.source),
      ).length;
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    result.refusal = error.code;
    return result;
  }
  result.page = comparePages(text, output);
  // Both renderers read a formula, a box or a template command as plain text, so
  // check these apart.
  result.damagedFormulas = damagedFormulas(text, output).length;
  result.damagedBoxes = damagedBoxes(text, output).length;
  result.damagedCommands = damagedCommands(text, output).length;
  const reference = await (pinned ??= checkoutSnapperRuntime());
  let other;
  try {
    other = (await format(text, reference)).output;
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    result.referenceRefusal = error.code;
    return result;
  }
  const input = prose(text),
    snapper = prose(other, false),
    candidate = prose(output, false);
  if (input.length !== candidate.length || input.length !== snapper.length)
    throw new Error("Cannot align paragraph count");
  for (const [paragraph, source] of input.entries()) {
    if (snapper[paragraph].text === candidate[paragraph].text) continue;
    for (const event of compareBreaks(
      source.text,
      snapper[paragraph].text,
      candidate[paragraph].text,
      source.ranges,
    ))
      result.events.push({
        paragraph,
        ...nameSeparateLine(source.text, event),
      });
  }
  return result;
}

// Snapper joins the lines that another tool reads on their own to the text next
// to them. All of these differences have the same reason.
function nameSeparateLine(text, event) {
  if (event.kind !== "snapperJoin") return event;
  const row = text.slice(0, event.offset).split("\n").length - 1;
  for (const { first, last } of rowsReadAlone(text.split("\n")))
    if (first <= row + 1 && row < last)
      return { ...event, kind: "separateLine" };
  return event;
}

// Bottom-k SHA-256 priorities give a reproducible draw independent of scheduling.
const priority = (key) => digest("markdown-quality-5.0.0-sample-1/" + key);
export function sampleBreaks(entries) {
  const pool = [];
  for (const { id, events } of entries) {
    const choices = events.filter((event) => event.kind === "candidateSplit");
    if (!choices.length) continue;
    const index =
      Number.parseInt(priority("break/" + id).slice(0, 12), 16) %
      choices.length;
    pool.push({ rank: priority("path/" + id), id, ...choices[index] });
  }
  return pool
    .sort((a, b) => a.rank.localeCompare(b.rank))
    .slice(0, 300)
    .map(({ id, paragraph, offset }) => ({ id, paragraph, offset }));
}

const fixtures = new URL("../test/fixtures/real-documents/", import.meta.url);
const fixture = (name) =>
  JSON.parse(readFileSync(new URL(name + ".json", fixtures), "utf8"));
const sha256 = /^[0-9a-f]{64}$/u;

function archiveUrl(source) {
  if (
    source.repository &&
    /^[\w.-]+\/[\w.-]+$/u.test(source.repository) &&
    /^[a-f0-9]{40}$/u.test(source.commit)
  )
    return (
      "https://codeload.github.com/" +
      source.repository +
      "/tar.gz/" +
      source.commit
    );
  if (
    /^[a-z0-9-]+$/u.test(source.package) &&
    /^\d+\.\d+\.\d+$/u.test(source.version)
  )
    return (
      "https://registry.npmjs.org/" +
      source.package +
      "/-/" +
      source.package +
      "-" +
      source.version +
      ".tgz"
    );
  throw new Error("Unpinned archive");
}

/** Verify both cold downloads and warm cache hits before opening the tar stream. */
export async function archiveBytes(source, cache, download = fetch) {
  const url = archiveUrl(source);
  if (!sha256.test(source.sha256)) throw new Error("Invalid source digest");
  const file = join(cache, source.sha256 + ".tgz");
  const cold = !existsSync(file);
  let bytes;
  if (cold) {
    const response = await download(url, {
      redirect: "error",
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok)
      throw new Error("Archive unavailable: " + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
  } else bytes = readFileSync(file);
  if (digest(bytes) !== source.sha256)
    throw new Error("Archive digest mismatch");
  if (cold) writeFileSync(file, bytes, { flag: "wx" });
  return bytes;
}

// Stream verified bytes through the project's standard-library tar reader.
// No archive paths become filesystem paths, and no member is executed.
const readMembers = String.raw`
import sys,tarfile,json,base64
stream=sys.stdin.buffer
paths=json.loads(stream.readline())
wanted={path:i for i,path in enumerate(paths)}
if len(wanted)!=len(paths): raise ValueError()
with tarfile.open(fileobj=stream,mode="r|gz") as archive:
    for member in archive:
        path=member.name.partition("/")[2]
        if path not in wanted: continue
        if not member.isfile() or not 0<member.size<=2097152: raise ValueError()
        data=archive.extractfile(member).read()
        print(wanted[path],base64.b64encode(data).decode("ascii"))
`;

export function documents(source, bytes) {
  const input = Buffer.concat([
    Buffer.from(JSON.stringify(source.files.map((file) => file.path)) + "\n"),
    bytes,
  ]);
  const result = spawnSync(repositoryPython(), ["-I", "-c", readMembers], {
    input,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 128 * 1024 * 1024,
    timeout: 120000,
  });
  if (result.status !== 0) throw new Error("Cannot read pinned archive");
  const texts = new Map();
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  for (const record of result.stdout.trim().split(/\r?\n/u)) {
    const [index, content] = record.split(" ");
    const file = source.files[index];
    const data = Buffer.from(content ?? "", "base64");
    if (!file || texts.has(file) || digest(data) !== file.sha256)
      throw new Error("Document digest or membership mismatch");
    texts.set(file, utf8.decode(data));
  }
  if (texts.size !== source.files.length)
    throw new Error("Incomplete document inventory");
  return source.files.map((file) => ({ file, text: texts.get(file) }));
}

// These are lexical coverage indicators, not a math or price oracle.
function coverage(text) {
  return {
    math: Number(/\$\$[^$]+\$\$|\$[^\s$][^$\r\n]*\S\$|\\\(|\\\[/u.test(text)),
    prices: Number(
      /(?<![\w$\\])\$\d[\d,]*(?:\.\d+)?(?![\d\w$])(?=[ \t]*(?:[.,;:!?)\n]|$|[a-zA-Z]{2,}\b))/u.test(
        text,
      ),
    ),
    cjk: Number(
      (
        text.match(
          /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu,
        ) ?? []
      ).length >= 20,
    ),
    quotations: Number(
      (text.match(/"[^"\n]+"|“[^”\n]+”|「[^」\n]+」/gu) ?? []).length >= 5,
    ),
  };
}

function totals() {
  return {
    documents: 0,
    math: 0,
    prices: 0,
    cjk: 0,
    quotations: 0,
    refusals: 0,
    wholeHold: 0,
    documentHeld: 0,
    heldBlocks: 0,
    documentsWithHeldBlocks: 0,
    changed: 0,
    disputed: 0,
    damagedFormulas: 0,
    damagedBoxes: 0,
    damagedCommands: 0,
    repeat: 0,
    errors: 0,
    documentsWithErrors: 0,
    referenceRefusals: 0,
    incomplete: 0,
    snapperSplit: 0,
    snapperJoin: 0,
    separateLine: 0,
    authoredRemoval: 0,
    candidateSplit: 0,
  };
}

/** Strip every held-back identifier and event at the worker boundary. */
export async function recordObservation(file, observe, text = "") {
  const sealed = heldBack(file.path);
  const counts = { ...totals(), documents: 1, ...coverage(text) };
  let observation;
  try {
    observation = await observe(text);
  } catch (error) {
    counts.incomplete = 1;
    return sealed
      ? { counts }
      : {
          counts,
          id: file.sha256,
          events: [],
          failure: error.name + ": " + error.message,
        };
  }
  const { events, refusal, referenceRefusal, page, wholeHold, repeat, errors } =
    observation;
  counts.refusals = Number(Boolean(refusal));
  counts.referenceRefusals = Number(Boolean(referenceRefusal));
  counts.changed = Number(page === "changed");
  counts.disputed = Number(page === "disputed");
  counts.damagedFormulas = observation.damagedFormulas ?? 0;
  counts.damagedBoxes = observation.damagedBoxes ?? 0;
  counts.damagedCommands = observation.damagedCommands ?? 0;
  counts.wholeHold = Number(Boolean(wholeHold));
  counts.documentHeld = Number(Boolean(observation.documentHeld));
  counts.heldBlocks = observation.heldBlocks ?? 0;
  counts.documentsWithHeldBlocks = Number(counts.heldBlocks > 0);
  counts.repeat = Number(Boolean(repeat));
  counts.errors = errors ?? 0;
  counts.documentsWithErrors = Number(counts.errors > 0);
  for (const { kind } of events) counts[kind]++;
  return sealed
    ? { counts }
    : { counts, id: file.sha256, events, refusal, referenceRefusal };
}

function eventKey({ id, paragraph, offset, kind }) {
  return [id, paragraph, offset, kind].join("/");
}

export function summarize(records, accepted) {
  const open = totals(),
    sealed = totals(),
    visible = [],
    differences = [],
    failures = [];
  const reasons = new Map(
    accepted.differences.map((event) => [eventKey(event), event.reason]),
  );
  const labels = new Map(
    accepted.sample.map((event) => [eventKey(event), event]),
  );
  for (const record of records) {
    const { id, counts, events, failure, refusal, referenceRefusal } = record;
    const total = id ? open : sealed;
    for (const key of Object.keys(total)) total[key] += counts[key];
    if (!id) continue;
    visible.push(record);
    if (
      failure ||
      refusal ||
      referenceRefusal ||
      counts.changed ||
      counts.disputed ||
      counts.damagedFormulas ||
      counts.damagedBoxes ||
      counts.damagedCommands ||
      counts.repeat ||
      counts.errors
    )
      failures.push({
        id,
        failure,
        refusal,
        referenceRefusal,
        changed: counts.changed,
        disputed: counts.disputed,
        damagedFormulas: counts.damagedFormulas,
        damagedBoxes: counts.damagedBoxes,
        damagedCommands: counts.damagedCommands,
        repeat: counts.repeat,
        errors: counts.errors,
      });
    for (const event of events) {
      if (event.kind === "candidateSplit") continue;
      if (event.kind === "separateLine" && accepted.separateLine?.trim())
        continue;
      const item = { id, ...event };
      differences.push({ ...item, reason: reasons.get(eventKey(item)) });
    }
  }
  const sample = sampleBreaks(visible).map((event) => {
    const label = labels.get(eventKey(event));
    return { ...event, verdict: label?.verdict, reason: label?.reason };
  });
  const unaccepted = differences.filter((d) => !d.reason?.trim()).length;
  const unmarked = sample.filter(
    (d) =>
      !["right", "wrong", "taste"].includes(d.verdict) ||
      (d.verdict === "wrong" && !d.reason?.trim()),
  ).length;
  const passed =
    [open, sealed].every(
      (total) =>
        !total.incomplete &&
        !total.refusals &&
        !total.changed &&
        !total.damagedFormulas &&
        !total.damagedBoxes &&
        !total.damagedCommands &&
        !total.repeat &&
        !total.errors,
    ) &&
    !unaccepted &&
    sample.length === 300 &&
    !unmarked;
  return {
    passed,
    open,
    heldBack: sealed,
    unaccepted,
    unmarked,
    sample,
    differences,
    failures,
  };
}

async function runComparison() {
  const { sources } = fixture("manifest");
  const accepted = fixture("accepted-differences");
  const cache = join(
    process.env.LOCALAPPDATA || join(homedir(), ".cache"),
    "markdown-quality",
    "real-documents",
  );
  mkdirSync(cache, { recursive: true });
  const rel = relative(
    realpathSync(fileURLToPath(new URL("../", import.meta.url))),
    realpathSync(cache),
  );
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
    throw new Error("Cache must be outside the repository");
  const records = [];
  const workers = Array.from(
    { length: Math.min(3, availableParallelism()) },
    () =>
      new Worker(new URL(import.meta.url), {
        workerData: "real-documents",
        stdout: true,
        stderr: true,
      }),
  );
  try {
    for (const source of sources) {
      const tasks = documents(source, await archiveBytes(source, cache));
      let index = 0;
      const results = new Array(tasks.length);
      await Promise.all(
        workers.map(
          (worker) =>
            new Promise((resolve, reject) => {
              let current;
              function send() {
                if (index >= tasks.length) {
                  worker.off("message", receive);
                  worker.off("error", reject);
                  worker.off("exit", ended);
                  resolve();
                  return;
                }
                current = index++;
                worker.postMessage(tasks[current]);
              }
              function ended() {
                reject(new Error("Corpus worker exited early"));
              }
              function receive(result) {
                results[current] = result;
                if ((current + 1) % 250 === 0)
                  console.error(
                    "Assigned",
                    records.length + index,
                    "documents",
                  );
                send();
              }
              worker.on("message", receive);
              worker.once("error", reject);
              worker.once("exit", ended);
              send();
            }),
        ),
      );
      records.push(...results);
      console.error("Measured", records.length, "documents");
    }
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
  const report = summarize(records, accepted);
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

if (workerData === "real-documents")
  parentPort.on("message", async ({ file, text }) => {
    parentPort.postMessage(
      await recordObservation(file, observeDocument, text),
    );
  });
else if (import.meta.main) await runComparison();
