// SPDX-License-Identifier: AGPL-3.0-only
// Discovery and syntactic admission deliberately depend only on Node builtins.
import {
  groupFlags,
  scalarFlags,
  controlHelp,
  readControls,
} from "./cli-controls.js";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defaultExecutionLimits } from "./execution-defaults.js";
import {
  isCanonicalRelativePath,
  hasUnsupportedDialect,
} from "./canonical-path.js";

export class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
export function isEntrypoint(url) {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}
export function packageVersion() {
  const metadata = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  if (typeof metadata.version !== "string" || !metadata.version.length)
    throw new CliError(
      "PACKAGE_METADATA",
      "Installed package version is unavailable.",
    );
  return metadata.version + "\n";
}
export const commands = [
  "check",
  "format",
  "normalize",
  "inspect",
  "inspect-profile",
];
const identities = [
  "candidate-root",
  "trusted-root",
  "candidate-commit-id",
  "trusted-commit-id",
];
// JSON Quality v2.0.0 qualification-cli.js uses the four identity inputs
// to distinguish discovery from an incomplete operational invocation.
const identityEnvironment = (name) =>
  "MARKDOWN_QUALITY_" + name.replaceAll("-", "_").toUpperCase();
const obsolete = ["candidate-sha", "trusted-sha"];
export const qualificationFlags = [
  ...identities,
  "profile",
  "producer-commit-id",
  "core-archive-sha256",
  "workflow-commit-id",
  "git-executable-path",
  "python-executable-path",
  "output-root",
];
/** Pure projection for errors before operational metadata can be imported. */
export function cliFailureControls(invocation = {}) {
  return Object.fromEntries(
    ["cleanupTimeoutMs", "maxOutputBytes"].map((key) => [
      key,
      Object.hasOwn(invocation.executionLimits ?? {}, key)
        ? invocation.executionLimits[key]
        : defaultExecutionLimits[key],
    ]),
  );
}
const isRepair = (command) => ["format", "normalize"].includes(command);
export function usage(command, qualification = false) {
  if (qualification)
    return `Usage: markdown-quality-qualify-git ${qualificationFlags.map((flag) => (flag === "profile" ? "[--profile VALUE]" : `--${flag} ${flag.endsWith("sha256") ? "HEX" : "VALUE"}`)).join(" ")}\nDiscovery: --help, -h, --version, -v. Operations emit NDJSON. Use --request-id ID for correlation. Flags override ${identities.map(identityEnvironment).join(", ")}.\n${controlHelp(true)}\nRepeatedly checks immutable Git Markdown under trusted policy. Caller resource overrides apply before trusted profile reads and remain bound through staging and observation. Use markdown-quality inspect-profile for profile inspection.\n`;
  // Adapted from JSON Quality v2.0.0 src/commands.js (usage and commandHelp).
  // Discovery and rejection share the same synopsis without reading project state.
  const selected = commands.includes(command) ? command : undefined;
  const operation = selected ?? "<" + commands.join("|") + ">";
  const repair = !selected || isRepair(selected);
  const check = !selected || selected === "check";
  const normalize = !selected || selected === "normalize";
  const profile = selected === "inspect-profile";
  const synopsis = profile
    ? " [options]"
    : selected && repair
      ? " (--write | --dry-run) [options] (--all | [--preflight=repository] [--] FILE ...)\n       markdown-quality " +
        selected +
        " --stdin [--stdin-filepath A.md] [--raw]"
      : " [options] [--all | [--] FILE ..." + (check ? " | --stdin" : "") + "]";
  return (
    [
      "Usage: markdown-quality " + operation + synopsis,
      "Discovery accepts --help (-h), COMMAND --help or --version (-v) alone.",
      "Root defaults to cwd. Use --root PATH for another directory.",
      ...(!profile
        ? [
            "Use --config PATH for a policy override. Options may precede the command or appear among root-relative literal names. Use -- before a leading hyphen. Supply at least one name after --.",
            "Full discovery requires the Git worktree root and uses include (.md by default). MDX is unsupported. Selected success is not complete-repository acceptance.",
            "Use --concurrency N for a positive worker count. --strict makes warnings block. --quiet suppresses routine success summaries. --diagnostic-display-level info|warning|error filters human presentation. Both display flags conflict with --ndjson.",
          ]
        : []),
      ...(!selected || selected === "inspect" || selected === "check"
        ? [
            "With no names, " +
              (selected ?? "check and inspect") +
              " defaults to --all. Named reads may include ordinary exclusions.",
            "Example: markdown-quality " +
              (selected ?? "check") +
              ' --root . -- "docs/my file.md"',
          ]
        : []),
      ...(check
        ? [
            "Physical check allows hard-linked reads by default. Use --reject-hard-linked-document-reads to require single-link documents or --allow-hard-linked-document-reads to explicitly retain the default.",
          ]
        : []),
      ...(repair
        ? [
            "Filesystem transforms require --write or --dry-run and exactly one selection, literal files or --all. Preview prepares real candidates without writes. Run check for the policy verdict.",
            "Repairs require .md or a specific root opt-in and permission under root and override policies. Named repairs in Git require the worktree root and refuse ignored untracked files.",
            "--preflight=repository checks all discovered peers against proposed changes. Only named files may change. Otherwise only selected files and necessary dependencies are read.",
            "Example: markdown-quality " +
              (selected ?? "format") +
              " --dry-run -- docs/a.md",
          ]
        : []),
      ...(normalize
        ? [
            "normalize --update-links also searches local backlinks when anchors change. Raw input rejects --update-links.",
          ]
        : []),
      ...(check || repair
        ? [
            "Pipe or redirect UTF-8 to --stdin [--stdin-filepath docs/a.md]. A named input uses project policy. With no name or with --raw, only intrinsic GFM checks apply.",
            '--raw accepts --contract \'{"path":"a.md","format":"gfm"}\' and rejects project options.',
            ...(repair
              ? [
                  "Stream transforms emit only source on stdout, reject --ndjson and repair modes, and never write checkout files.",
                ]
              : []),
            ...(check ? ["Stream check supports --ndjson."] : []),
          ]
        : []),
      ...(!selected || profile
        ? [
            "inspect-profile reports profile facts without analysis or file selection.",
          ]
        : []),
      "--ndjson emits versioned events on stdout. Supply --request-id ID for correlation (default ceiling 1024 Unicode code points). Require the decisive record, EOF and producer exit. Human findings and summaries use stderr.",
      "Use --execution-profile PATH to override .markdown-quality-execution.json at the root. " +
        controlHelp(false, repair),
      "Caller overrides also govern early failure delivery. Limits include JSON/base64 framing and complete result bytes. Unlimited removes package ceilings, not OS/runtime limits.",
      "Exit 0 means completion. Exit 1 means policy failure or refused repair. Exit 2 means invalid input, incomplete operation, cleanup or delivery failure. Discard partial stdout after failure.",
    ].join("\n") + "\n"
  );
}
const strings = [
  "request-id",
  "preflight",
  "root",
  "config",
  "concurrency",
  "diagnostic-display-level",
  "execution-profile",
  ...scalarFlags(false),
  "transform-controls",
  "stdin-filepath",
  "contract",
];
const booleans = [
  "all",
  "allow-hard-linked-document-reads",
  "reject-hard-linked-document-reads",
  "ndjson",
  "strict",
  ...groupFlags,
  "raw",
  "stdin",
  "dry-run",
  "write",
  "update-links",
  "quiet",
];
const helpFlags = ["--help", "-h"];
const versionFlags = ["--version", "-v"];
function optionDefinitions(qualification) {
  return Object.fromEntries([
    ...(qualification
      ? [...qualificationFlags, "request-id", ...scalarFlags(true)]
      : strings
    ).map((name) => [name, { type: "string" }]),
    ...(qualification ? groupFlags : booleans).map((name) => [
      name,
      { type: "boolean" },
    ]),
  ]);
}

/** Reopen recorded option names without reading caller controls or identities. */
export function cliOptionNames(qualification) {
  return new Set([
    ...helpFlags,
    ...versionFlags,
    ...Object.keys(optionDefinitions(qualification)).map((name) => "--" + name),
  ]);
}

// Keep token boundaries on malformed commands so a consumed option value
// or literal filename cannot select a reporting channel.
function tokenize(args, qualification) {
  const options = optionDefinitions(qualification);
  return {
    ...parseArgs({
      args,
      options,
      allowPositionals: true,
      strict: false,
      tokens: true,
    }),
    options,
  };
}

/** Normalize only CLI spellings. Do not resolve away parent or dot segments. */
function literalPath(input) {
  let path = process.platform === "win32" ? input.replaceAll("\\", "/") : input;
  if (path.startsWith("./")) path = path.slice(2);
  if (
    !isCanonicalRelativePath(path) ||
    !path.isWellFormed() ||
    /\p{Cc}/u.test(path)
  )
    throw new CliError(
      "CLI_INPUT",
      "Supply literal root-relative file paths without empty, dot or parent segments.",
    );
  return path;
}

/** Admit scope and effects before loading any project inputs. */
export function admitCli(args, qualification = false, delivery = {}) {
  const ambientIdentity =
    qualification &&
    [...identities, ...obsolete].some(
      (name) => process.env[identityEnvironment(name)] !== undefined,
    );
  if (
    (!args.length && !ambientIdentity) ||
    (args.length === 1 && helpFlags.includes(args[0]))
  )
    return { discovery: usage(null, qualification) };
  if (args.length === 1 && versionFlags.includes(args[0]))
    return { version: true };
  if (
    !qualification &&
    commands.includes(args[0]) &&
    args.length === 2 &&
    helpFlags.includes(args[1])
  )
    return { discovery: usage(args[0]) };
  const bad = (message) => {
    throw new CliError("CLI_INPUT", message);
  };
  const parsed = tokenize(args, qualification);
  const { values, tokens, options } = parsed;
  // Only the first positional before -- can identify the failing command.
  const first = tokens.find((token) => token.kind !== "option");
  const command =
    !qualification && first?.kind === "positional" ? first.value : null;
  delivery.onTokens?.(tokens, command);
  const { invocation, transformControls, controlOrigins, admission } =
    readControls(parsed, command, qualification, delivery, bad);
  const terminator = tokens.find((t) => t.kind === "option-terminator");
  const seen = new Set();
  for (const token of tokens.filter((t) => t.kind === "option")) {
    const { name, value, rawName } = token;
    if (!qualification && name === "no-limits")
      bad(
        "--no-limits was removed; use --no-capacity-limits and --no-runtime-controls.",
      );
    if (qualification && name === "native-archive-sha256")
      bad(
        "--native-archive-sha256 was removed. Use the core archive and its trusted first-party engine profile.",
      );
    if (!Object.hasOwn(options, name))
      bad(`Unknown option ${rawName}. Use --help for supported options.`);
    if (seen.has(name)) bad(`Repeated --${name}. Supply it once.`);
    seen.add(name);
    if (options[name].type === "boolean") {
      if (value !== undefined) bad(`Unexpected value for ${rawName}.`);
    } else if (
      !value ||
      !value.isWellFormed() ||
      (!token.inlineValue && value.startsWith("-") && value !== "-")
    )
      bad(`Supply a value for ${rawName}. Use = for a leading hyphen.`);
  }
  if (Object.hasOwn(values, "request-id") && !values["request-id"].trim())
    bad("Supply a nonblank request ID.");
  if (qualification) {
    if (parsed.positionals.length || terminator)
      bad(
        "markdown-quality-qualify-git accepts flags only; the consumer token was removed.",
      );
    if (
      obsolete.some(
        (name) => process.env[identityEnvironment(name)] !== undefined,
      )
    )
      bad(
        "Use MARKDOWN_QUALITY_TRUSTED_COMMIT_ID and MARKDOWN_QUALITY_CANDIDATE_COMMIT_ID.",
      );
    for (const name of identities)
      values[name] ??= process.env[identityEnvironment(name)];
    for (const name of qualificationFlags) {
      if (name === "profile" && values.profile === undefined) continue;
      if (!values[name]?.trim() || !values[name].isWellFormed())
        bad("Supply --" + name + ".");
    }
    for (const name of [
      "candidate-commit-id",
      "trusted-commit-id",
      "workflow-commit-id",
      "producer-commit-id",
      "core-archive-sha256",
    ]) {
      const pattern =
        name === "core-archive-sha256"
          ? /^[a-f0-9]{64}$/u
          : identities.includes(name)
            ? /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u
            : /^[a-f0-9]{40}$/u;
      if (!pattern.test(values[name])) bad("Invalid --" + name + ".");
    }
    return {
      command: "qualify-git",
      values,
      invocation,
      controlOrigins,
      admission,
    };
  }
  const positionals = parsed.positionals.slice(1);
  if (!commands.includes(command))
    bad("Choose a command before --. Use --help.");
  if (terminator?.index === args.length - 1)
    bad("Supply literal files after --.");
  if (values.root !== undefined && !values.root.trim())
    bad("Supply a nonblank root.");
  if (values.all && positionals.length)
    bad("Choose either --all or named files.");
  if (
    values["allow-hard-linked-document-reads"] ||
    values["reject-hard-linked-document-reads"]
  ) {
    if (command !== "check" || values.stdin)
      bad("Hard-linked document read flags require a physical check.");
    if (
      values["allow-hard-linked-document-reads"] &&
      values["reject-hard-linked-document-reads"]
    )
      bad("Specify only one hard-linked document read flag.");
  }
  const repair = isRepair(command);
  const stdin = values.stdin === true;
  let inputPath = values["stdin-filepath"];
  const raw = stdin && (values.raw === true || inputPath === undefined);
  const has = (key) => Object.hasOwn(values, key);
  if (
    has("preflight") &&
    (values.preflight !== "repository" ||
      !repair ||
      stdin ||
      !positionals.length)
  )
    bad("--preflight=repository requires a named filesystem repair.");
  if (
    command === "inspect-profile" &&
    (positionals.length ||
      Object.keys(values).some(
        (key) =>
          ![
            "root",
            "execution-profile",
            ...groupFlags,
            ...scalarFlags(false),
            "ndjson",
            "request-id",
          ].includes(key),
      ))
  )
    bad(
      "inspect-profile accepts only root, execution-profile, resource controls, request-id and ndjson.",
    );
  if (values.ndjson && (values.quiet || has("diagnostic-display-level")))
    bad("Human display options conflict with --ndjson.");
  if (!repair && (has("write") || has("dry-run")))
    bad("--write and --dry-run apply only to format or normalize.");
  if (has("update-links") && command !== "normalize")
    bad("--update-links applies only to normalize.");
  if (!stdin && (has("stdin-filepath") || has("raw") || has("contract")))
    bad("Stream options require --stdin.");
  if (stdin) {
    if (
      (!repair && command !== "check") ||
      has("write") ||
      has("dry-run") ||
      positionals.length ||
      values.all ||
      terminator
    )
      bad(
        "Use --stdin with check, format or normalize and no filesystem selection or repair mode.",
      );
    if (repair && values.ndjson)
      bad("Stream transforms emit source. Remove --ndjson.");
    if (
      raw &&
      ["root", "config", "execution-profile", "update-links"].some(has)
    )
      bad("Raw stdin cannot use project options or --update-links.");
    if (has("contract")) {
      if (!values.raw) bad("--contract requires explicit --raw.");
      let contract;
      try {
        contract = JSON.parse(values.contract);
      } catch {
        bad("Expected Markdown source contract JSON.");
      }
      // Discovery and unrelated grammar errors must not load operational schemas.
      const { compileSchema } = createRequire(import.meta.url)(
        "./schema-validation.js",
      );
      const validateContract = compileSchema(
        JSON.parse(
          readFileSync(
            new URL("../schemas/raw-contract.schema.json", import.meta.url),
            "utf8",
          ),
        ),
      );
      if (
        !validateContract(contract) ||
        (contract.path !== undefined &&
          inputPath !== undefined &&
          contract.path !== inputPath)
      )
        bad("Use a GFM source contract matching the supplied virtual name.");
      inputPath ??= contract.path;
    }
    if (
      inputPath !== undefined &&
      (!isCanonicalRelativePath(inputPath) ||
        !inputPath.isWellFormed() ||
        /\p{Cc}/u.test(inputPath) ||
        hasUnsupportedDialect(inputPath))
    )
      bad("Supply a canonical root-relative GFM name.");
  }
  if (repair && !stdin && Boolean(values.write) === Boolean(values["dry-run"]))
    bad("Filesystem repairs require exactly one of --write or --dry-run.");
  if (repair && !stdin && !values.all && !positionals.length)
    bad("Filesystem repairs require named files or --all.");
  const files = positionals.length ? positionals.map(literalPath) : undefined;
  if (files && new Set(files).size !== files.length)
    bad("Duplicate literal file path.");
  if (
    has("diagnostic-display-level") &&
    !["info", "warning", "error"].includes(values["diagnostic-display-level"])
  )
    bad("Diagnostic display level must be info, warning, or error.");
  if (
    has("concurrency") &&
    (!/^[1-9][0-9]*$/u.test(values.concurrency) ||
      !Number.isSafeInteger(Number(values.concurrency)))
  )
    bad("--concurrency requires a positive safe integer.");
  return {
    command,
    values,
    files,
    raw,
    stdin,
    inputPath,
    invocation,
    transformControls,
    controlOrigins,
    admission,
  };
}
