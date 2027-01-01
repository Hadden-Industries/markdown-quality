// SPDX-License-Identifier: AGPL-3.0-only
// Format generated documents and report each harm that a reader could notice.
// npm test repeats a small fixed sample. The long search runs on its own:
//   node scripts/search-pages.mjs <documents of each kind> <seed>
import { defaultAnalyzerLimits as analyzerLimits } from "../src/analyzer-limits.js";
import { digest, OperationError } from "../src/contracts.js";
import { resolveEngineTool } from "../src/engine-identity.js";
import {
  heldDiagnostics,
  prepareFormattedDocument,
} from "../src/formatting.js";
import { packageConfigurationDefaults } from "../src/preset.js";
import { checkProse } from "../src/prose-diagnostics.js";
import { checkSentences } from "../src/sentence-checks.js";
import { createSentenceRuntime } from "../src/sentence-runtime.js";
import {
  damagedBoxes,
  damagedCommands,
  damagedFormulas,
  showsSamePage,
} from "../test/page-check.js";
import * as fc from "fast-check";
import { availableParallelism } from "node:os";
import { Worker, parentPort, workerData } from "node:worker_threads";

const fragments = (list) => list.split("¦");
const awkwardHtml = fragments(
  "<pre>¦</pre>¦<code>¦</code>¦<textarea>¦</textarea>¦<div>¦</div>¦<b>¦</b>¦" +
    '<br>¦<a title=¦<a title="¦<a title="x">¦</a>¦<span>¦</span>¦<svg>¦' +
    "</svg>¦<foreignObject>¦</foreignObject>¦<table><tr><td>¦" +
    "</td></tr></table>¦<!-- x -->¦<!--¦-->¦<!x¦<!x y>¦<![CDATA[¦]]>¦<?x¦?>¦" +
    '">¦>¦<script>¦</script>¦<style>¦</style>¦<p>¦</p>¦<pre/>¦<code/>¦' +
    "<template>¦</template>¦<object>¦</object>¦<math>¦</math>¦<details>¦" +
    "</details>¦<title>¦</title>¦<plaintext>¦</plaintext>¦<xmp>¦</xmp>¦" +
    "<noscript>¦</noscript>¦<iframe>¦</iframe>¦" +
    '<p style="white-space:pre">¦<select>¦</select>¦<option>¦' +
    '<script><pre></script>¦<?x > <pre> ?>¦<a title="</pre>">¦' +
    '<code class="a">¦<CODE>¦</Code >¦<![CDATA[> </svg></pre>]]>¦' +
    '<p style="white\\2d space:pre">',
);
const commonHtml = fragments(
  '<pre>¦</pre>¦<code>¦</code>¦<div>¦</div>¦<b>¦</b>¦<br>¦<a href="x">¦</a>¦' +
    "<span>¦</span>¦<!-- x -->¦<p>¦</p>¦<details>¦</details>¦<summary>¦" +
    '</summary>¦<table><tr><td>¦</td></tr></table>¦<img src="x">¦<kbd>¦' +
    "</kbd>¦<sub>¦</sub>¦<em>¦</em>",
);
const prose = fragments(
  "one¦two¦Three¦four.¦Five!¦six¦seven¦`x`¦*e*¦**s**¦[l](u)¦[^1]",
);
// A repeated entry is that much more likely.
const structure = fragments(
  "\n¦\n¦\n¦\n¦\n\n¦\n\n¦\n\n¦\n> ¦> ¦- ¦\n- ¦\n  ¦\n\n  ¦\n\n[^1]: ¦\n- [^1]: ¦\n\n    ",
);
const formulaProse = fragments(
  "$a$¦$¦$¦$x_{1}$¦$\\{a\\}¦_{k=1}^n$¦}_{i}$¦(b)_i¦_j$¦$c*d¦*e$¦**f$¦" +
    "$[u^k](\\s_f)$¦[l](u)¦`$`¦`x$y`¦<b>¦</b>¦![i](u$v)¦~~g$¦$h~~¦\\$¦$5¦7$¦" +
    "one¦two.¦Three¦*four*¦_five_¦**six**¦https://a.b/$c¦[^1]¦文。¦$$¦$$a¦" +
    "\u00a0¦\u3000¦\\\\$$¦\\\\\\$$",
);
const formulaStructure = fragments(
  "\n¦\n¦\n¦\n\n¦\n\n¦\n- ¦\n> ¦\n  ¦\n1. ¦\n# ¦\n$$\n¦\n$$\na\n=\nb\n$$\n¦" +
    "\n$$\na\n---\nb\n$$\n¦\n$$\na\n- b\n+ c\n$$\n¦\n$$\na\n>\nb\n=\nc\n$$\n¦\n>\n¦" +
    "\n  $$\n  a\n  =\n  b\n  $$\n¦\n$$\n1. a\n4. b\n$$\n¦\n- [ ] ¦\n- [x]   ¦" +
    "\n- [ ] \r\n  ¦\n    ¦\n- [l]:\n$$\n¦ | ¦" +
    "\n| a | b |\n| - | - |\n| ¦\r\n",
);
const markdownProse = fragments(
  'one¦two¦Three¦four.¦Five!¦six?¦Seven¦8¦9.¦(ten¦eleven)¦"twelve¦' +
    "thirteen.\"¦“a¦b.”¦``c¦d.''¦e.g.¦Dr.¦...¦…¦`x`¦`y\nz`¦``p ` q``¦*e*¦" +
    "**s**¦~~d~~¦*open¦close*¦**open¦close**¦_u_¦[l](u)¦[l]¦[l][]¦[t][l]¦" +
    "![i](u)¦[^1]¦$x + y$¦$a¦b$¦$5¦$$¦\\$¦&amp;¦&nbsp;¦\\*¦<br>¦<u@v.w>¦" +
    "https://a.b/c.¦-¦+¦1.¦#¦=¦:¦·¦\u00a0¦文。¦文¦\t¦  ¦~~~¦```¦|¦>¦<!-- c -->",
);
const markdownStructure = fragments(
  "\n¦\n¦\n¦\n\n¦\n\n¦\n> ¦\n>¦\n- ¦\n* ¦\n1. ¦\n2. ¦\n10) ¦\n  ¦\n    ¦\n\t¦" +
    "\n        ¦\n\n    ¦\n\n  ¦\n# ¦\n---\n¦\n===\n¦\n```\n¦\n~~~\n¦\n$$\n¦" +
    "\n| a | b |\n| - | - |\n| ¦ | ¦\n[^1]: ¦\n[l]: u\n¦\\\n¦  \n¦\r\n¦\n- [ ] ¦" +
    "\n- [x] ¦\n+ ",
);

const boxProse = fragments(
  '!!! note¦!!! tip "One. Two"¦??? note "One"¦???+ a b¦??? "One. Two"¦=== "C++"¦' +
    '===+ "One. Two"¦:::note¦::: tip One. Two¦:::note[a  b]¦:::{.a}¦:::¦:::¦:::¦::::¦!!!¦???¦' +
    "one¦two.¦Three¦four.¦Five!¦`x`¦*six*¦**s**¦[l](u)¦$a$¦<b>¦| a |",
);
// Most rows of a box are indented by four columns, and blank rows separate them.
const boxStructure = fragments(
  "\n¦\n¦\n\n¦\n\n¦\n    ¦\n    ¦\n    ¦\n\n    ¦\n\n    ¦\n\n        ¦\n\t¦\n  ¦" +
    "\n- ¦\n1. ¦\n    - ¦\n      ¦\n> ¦\n>     ¦\n# ¦\n    ```\n    a\n\n    b\n    ```\n¦" +
    "\n```\n¦\n| - |\n¦\\\n¦\r\n",
);

const templateProse = fragments(
  "{% include a.md %}¦{% include a.md %}¦{{ b }}¦{{ b }}¦{%- if c -%}¦{% endif %}¦" +
    '{% d "E. F" %}¦{% g _h_ %}¦{% i\n  j="k" %}¦{{ l | m }}¦{{ n[0] }}¦{{< o >}}¦' +
    '{{% p %}}¦{# q #}¦{:.r}¦{:.r}¦{: .s  #t}¦{:toc}¦[u v]: https://w.x/¦[y]: z "A. B"¦' +
    '{% r "s  t" %}¦{% u\n\nv="_w_\nx" %}¦{{ y\n- z }}¦[a]:\nhttps://b.c/¦"D. E"¦' +
    "{% highlight f %}¦{% endhighlight %}¦" +
    '[x5](https://y.z/&#123;&#123;a&#125;&#125;)¦[b6](https://c.d "&#123;% e %&#125;")¦' +
    "\x60{{ '\x60¦\x60{{<\x60¦{{< s5 t=\x60u {{v}}¦- __w__\x60 >}}¦" +
    '{% i5 "#}¦#}¦{{< j5 k=\x60l\\\x60 m=\x60{{n}}\x60\n>}}¦{: o="{"}¦~~~\n{{ p\nq }}\n_r_\n~~~¦' +
    '{{ "g\n}} h" }}¦{{ "¦" }}¦{{/* i }}¦*/}}¦[k]: <l  m>¦[n]: o "P¦Q"¦' +
    "[c]:¦[d]: {{ e }}/f¦[{{ g }}](h)¦[i]({{ j }})¦`{{`¦`}}`¦`{% k %}`¦{{¦%}¦{%¦" +
    '<!-- l -->¦<!-- m\nn -->¦<br>¦<a href="{{ o }}">¦</a>¦<https://p.q>¦:::note¦:::¦' +
    "one¦two.¦Three¦four.¦Five!¦`x`¦*six*¦_seven¦eight_¦**s**¦[l](u)¦$a$¦| a |¦\\",
);
const templateStructure = fragments(
  "\n¦\n¦\n¦\n¦\n¦\n\n¦\n\n¦\n- ¦\n-   ¦\n* ¦\n1. ¦\n10. ¦\n- [ ] ¦\n  ¦\n   ¦\n    ¦" +
    "\n  - ¦\n\n  ¦\n> ¦\n>¦\n> - ¦\n[^1]: ¦\n\n[^1]: ¦\n# ¦\n---\n¦\n***\n¦\n===\n¦" +
    "\n| - |\n¦\\\n¦  \n¦\r\n¦\n```\n¦\n$$\n",
);

// Keep a fragment that completes a tag next to the text it belongs to.
function compose(parts) {
  let text = "";
  for (const part of parts) {
    const joined = /(?:^|[\s=<"])$/u.test(text) || /^[\s<\]?">-]/u.test(part);
    text += (joined ? "" : " ") + part;
  }
  return text + "\n";
}

// Without fast-check's bias towards short lists, every length is as likely.
const documentsFrom = (...sources) =>
  fc
    .noBias(
      fc.array(
        fc.oneof(
          ...sources.map(([weight, list]) => ({
            weight,
            arbitrary: fc.constantFrom(...list),
          })),
        ),
        { minLength: 4, maxLength: 15 },
      ),
    )
    .map(compose);

/** Generators of whole documents by kind. A page changes where prose meets raw
 * HTML, dollar signs or block markers, so each kind mixes one of these with
 * words and line structure. */
export const generatedDocuments = {
  "awkward HTML": documentsFrom(
    [36, awkwardHtml],
    [34, prose],
    [30, structure],
  ),
  "common HTML": documentsFrom([30, commonHtml], [40, prose], [30, structure]),
  formulas: documentsFrom([68, formulaProse], [32, formulaStructure]),
  "other Markdown": documentsFrom([60, markdownProse], [40, markdownStructure]),
  boxes: documentsFrom([50, boxProse], [50, boxStructure]),
  templates: documentsFrom([50, templateProse], [50, templateStructure]),
};

const config = { ...packageConfigurationDefaults, analyzerLimits };
const runtime = createSentenceRuntime(resolveEngineTool(), config);
const engine = {
  admitsPrecheck: () => false,
  format: (...args) => runtime.format(...args),
};

// Does a check still report a sentence error where the formatter kept nothing?
async function leavesFinding(output, held) {
  const findings = await checkProse(
    { checkGroup: (...args) => checkSentences(runtime, ...args) },
    output,
    config.syntax,
    analyzerLimits,
  );
  return heldDiagnostics(findings, held).some(
    ({ severity }) => severity === "error",
  );
}

/** Name the first harm that formatting does to a document. The result is
 * undefined for a document that a reader and a second format both see
 * unchanged. */
export async function firstHarm(source) {
  let output, held, again;
  try {
    ({ output, held } = await prepareFormattedDocument(
      source,
      { config },
      engine,
    ));
    if (await leavesFinding(output, held)) return "remaining finding";
    if (output === source) return;
    again = await prepareFormattedDocument(output, { config }, engine);
  } catch (error) {
    return error instanceof OperationError ? "refusal" : "crash";
  }
  if (!showsSamePage(source, output)) return "changed page";
  if (damagedFormulas(source, output).length) return "damaged formula";
  if (damagedBoxes(source, output).length) return "damaged box";
  if (damagedCommands(source, output).length) return "damaged command";
  if (again.output !== output) return "unstable format";
}

// fast-check shrinks the first harm and stops, so resume behind each one.
async function searchChunk({ kind, seed, count }) {
  const unharmed = fc.property(
    generatedDocuments[kind],
    async (source) => (await firstHarm(source)) === undefined,
  );
  const harms = [];
  let documents = 0;
  while (documents < count) {
    let run;
    await fc.assert(unharmed, {
      seed: seed + documents,
      numRuns: count - documents,
      noDefaultPlugins: true,
      plugins: [
        () => ({ onAllRunsComplete: (details) => void (run = details) }),
      ],
    });
    documents += run.numRuns;
    if (!run.failed) break;
    const [source] = run.counterexample;
    harms.push({ harm: await firstHarm(source), source });
  }
  return { kind, documents, harms };
}

async function searchPages(count, seed) {
  // The chunks and their seeds do not depend on the number of threads.
  const size = 5000;
  const kinds = Object.keys(generatedDocuments);
  const chunks = kinds.flatMap((kind) =>
    Array.from({ length: Math.ceil(count / size) }, (_, index) => ({
      kind,
      seed: Number.parseInt(
        digest([seed, kind, index].join("/")).slice(0, 7),
        16,
      ),
      count: Math.min(size, count - index * size),
    })),
  );
  const report = Object.fromEntries(
    kinds.map((kind) => [kind, { documents: 0, harms: {}, examples: [] }]),
  );
  await Promise.all(
    Array.from(
      // Leave a thread for everything else on the computer.
      { length: Math.max(1, availableParallelism() - 1) },
      () =>
        new Promise((resolve, reject) => {
          const worker = new Worker(new URL(import.meta.url), {
            workerData: "search-pages",
          });
          function next() {
            const chunk = chunks.shift();
            if (chunk) worker.postMessage(chunk);
            else worker.terminate().then(resolve, reject);
          }
          worker.on("message", ({ kind, documents, harms }) => {
            const total = report[kind];
            total.documents += documents;
            total.examples.push(...harms);
            for (const { harm } of harms)
              total.harms[harm] = (total.harms[harm] ?? 0) + 1;
            next();
          });
          worker.once("error", reject);
          next();
        }),
    ),
  );
  for (const total of Object.values(report))
    total.examples = total.examples
      .sort((a, b) => a.source.length - b.source.length)
      .slice(0, 20);
  return report;
}

if (workerData === "search-pages")
  parentPort.on("message", async (chunk) => {
    parentPort.postMessage(await searchChunk(chunk));
  });
else if (import.meta.main) {
  const [count, seed] = process.argv.slice(2).map(Number);
  if (!(Number.isSafeInteger(count) && count > 0 && Number.isSafeInteger(seed)))
    throw new Error("Give a number of documents and an integer seed");
  const report = await searchPages(count, seed);
  console.log(JSON.stringify({ seed, ...report }, null, 2));
  if (Object.values(report).some(({ examples }) => examples.length))
    process.exitCode = 1;
}
