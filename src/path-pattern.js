// SPDX-License-Identifier: AGPL-3.0-only
// The selector admits slash-separated patterns and subjects. Compile operators
// into a finite state graph, never a regular expression derived from user input.

import { fail } from "./contracts.js";

/** Discovery tests the file first, then its directory prefixes shallowest first. */
export function exclusionMatch(path, matches) {
  if (matches(path)) return path;
  for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
    const ancestor = path.slice(0, i + 1);
    if (matches(ancestor)) return ancestor;
  }
}

const posixClasses = {
  alnum: /[0-9A-Za-z]/u,
  alpha: /[A-Za-z]/u,
  ascii: /[\x00-\x7f]/u,
  blank: /[\t ]/u,
  cntrl: /[\x00-\x1f\x7f]/u,
  digit: /[0-9]/u,
  graph: /[\x21-\x7e]/u,
  lower: /[a-z]/u,
  print: /[\x20-\x7e]/u,
  punct: /[!-/:-@[-`{-~]/u,
  space: /[\t-\r ]/u,
  upper: /[A-Z]/u,
  word: /[0-9A-Z_a-z]/u,
  xdigit: /[0-9A-Fa-f]/u,
};
const component = (character) => character !== "/";
const lineTerminator = /[\n\r\u2028\u2029]/u;
const any = () => true;
const slash = (character) => character === "/";
const literal = (value) => ({ kind: "literal", value });

/** A plain member list also matches its authored bracket spelling. Ranges,
 * negation, and syntax-bearing classes match only as character classes. */
function bracket(source, start) {
  let end = start + 1;
  const loneExclamation =
    source[end] === "!" && source[end + 1] === "]" && source[end + 2] !== "]";
  const negated =
    source[end] === "^" || (source[end] === "!" && !loneExclamation);
  if (negated) end++;
  const members = [];
  while (end < source.length && (source[end] !== "]" || members.length === 0)) {
    if (source.startsWith("[:", end)) {
      const match = /^\[:([a-z]+):\]/u.exec(source.slice(end));
      if (match && Object.hasOwn(posixClasses, match[1])) {
        const expression = posixClasses[match[1]];
        members.push((character) => expression.test(character));
        end += match[0].length;
        continue;
      }
    }
    if (
      source[end] === "/" ||
      source.startsWith("[:", end) ||
      (source[end] === "[" && source[end + 1] !== "]")
    )
      return undefined;
    const first = source[end++];
    const last = source[end + 1];
    if (source[end] === "-" && last && last !== "]") {
      if (first > last || last === "/") return undefined;
      members.push((character) => first <= character && character <= last);
      end += 2;
    } else members.push((character) => character === first);
  }
  if (source[end] !== "]") return undefined;
  const contents = source.slice(start + 1, end);
  const matches = (character) =>
    component(character) &&
    members.some((member) => member(character)) !== negated;
  return {
    end,
    token: {
      kind: "class",
      matches,
      spelling:
        negated || /[-*+?.^${}(|)[\]]/u.test(contents)
          ? null
          : source.slice(start, end + 1),
    },
  };
}

function literalValue(sequence) {
  return sequence.every(({ kind }) => kind === "literal")
    ? sequence.map(({ value }) => value).join("")
    : undefined;
}

/** Follow each arm without expanding products of adjacent lists. Optional
 * groups also retain the input, and a repetition stops when its finite set of
 * structural outcomes can no longer grow. Nested groups are never admitted. */
function branchStates(token, initial, walk) {
  const result = new Set();
  if (token.operator === "?" || token.operator === "*")
    for (const state of initial) result.add(state);
  const repeat = token.operator === "+" || token.operator === "*";
  const sharedBoundary =
    token.brace && token.alternatives.every((arm) => isSlash(arm[0]));
  let frontier = initial;
  do {
    const next = new Set();
    for (const arm of token.alternatives)
      for (const state of walk(arm, frontier, !sharedBoundary))
        if (!result.has(state)) {
          result.add(state);
          next.add(state);
        }
    frontier = next;
  } while (repeat && frontier.size);
  return result;
}

/** Carry whole components through possible group joins, including the
 * zero-occurrence path, without treating a partial dot as a directory. */
function validateComponents(tokens, reject) {
  function walk(sequence, initial) {
    let states = initial;
    for (const token of sequence) {
      if (token.alternatives && token.operator !== "!") {
        states = branchStates(token, states, walk);
        continue;
      }
      const after = new Set();
      for (const state of states) {
        if (isSlash(token)) {
          if (state === "" || state === "." || state === "..")
            reject(
              "Use relative, nonempty directory components without traversal.",
            );
          after.add("");
        } else if (token.count === 2) {
          if (state !== "") reject("Use ** as a whole directory component.");
          after.add("**");
        } else {
          if (state === "**") reject("Use ** as a whole directory component.");
          if (token.value === ":")
            reject("Drive-qualified paths are unsupported.");
          after.add(
            token.value === "." && state.length < 2 ? state + "." : "name",
          );
        }
      }
      states = after;
    }
    return states;
  }
  const ends = walk(tokens, new Set([""]));
  if (ends.has(".") || ends.has(".."))
    reject("Use a relative path without traversal.");
}

/** Read the suffix backwards. A subsequent negative group may be part of
 * the basename but cannot form the extension of a wildcard negation. */
function validateExtensions(tokens, reject) {
  function walk(sequence, initial, insideExtension = false) {
    let suffixes = initial;
    for (let i = sequence.length - 1; i >= 0; i--) {
      const token = sequence[i];
      if (isSlash(token)) {
        // Only a slash shared by every arm can end the whole extension.
        // A mixed branch would leave the filename guard unbound.
        suffixes = new Set([insideExtension ? "unbound" : "empty"]);
      } else if (token.operator === "!") {
        if (token.bodyHasWildcard && suffixes.has("invalid"))
          reject(
            "A negated wildcard group allows one nonempty, unambiguous extension.",
          );
        // Basename groups do not count as dots, but cannot repair an
        // already-invalid extension to their right.
        suffixes = new Set([suffixes.has("invalid") ? "invalid" : "unbound"]);
      } else if (token.alternatives) {
        suffixes = branchStates(token, suffixes, walk);
      } else if (token.value === ".") {
        suffixes = new Set(
          Array.from(suffixes, (state) =>
            state === "name" ? "extension" : "invalid",
          ),
        );
      } else if (suffixes.has("empty")) {
        suffixes = new Set(suffixes);
        suffixes.delete("empty");
        suffixes.add("name");
      }
    }
    return suffixes;
  }
  walk(tokens, new Set(["empty"]));
}

/** Parse the same grammar for admission and matching. Never reinterpret
 * malformed input as a different pattern or a wider repair scope. */
function readPattern(pattern, label) {
  function reject(reason) {
    fail("INVALID_PATTERN", label + ": " + reason);
  }
  if (typeof pattern !== "string" || !pattern || /[\\\0]/u.test(pattern))
    reject("Expected a nonempty relative slash-separated pattern.");
  let source = pattern.startsWith("./") ? pattern.slice(2) : pattern;
  const negated = source.startsWith("!") && !source.startsWith("!(");
  if (negated) source = source.slice(source.startsWith("!./") ? 3 : 1);
  if (
    !source ||
    (negated && source[0] === "!") ||
    source.startsWith("/") ||
    source.includes("//") ||
    /^[a-z]:/iu.test(source) ||
    source.split("/").some((part) => part === "." || part === "..")
  )
    reject(
      "Use a relative path with at most one leading negation and no traversal.",
    );
  let cursor = 0;
  // Only a single level of alternatives is admitted. Braces may contain
  // relative paths. Extended groups stay inside a single path component.
  function group(operator) {
    const brace = operator === "{";
    const end = brace ? "}" : ")";
    const separator = brace ? "," : "|";
    const start = cursor;
    const alternatives = [];
    do {
      const arm = sequence(end, separator);
      if (!arm.length) reject("Empty alternatives are unsupported.");
      if (!brace && arm.some(isSlash))
        reject("An extended glob cannot span directories.");
      alternatives.push(arm);
      if (source[cursor] === end) break;
      if (source[cursor] !== separator) reject("Unclosed pattern group.");
      cursor++;
    } while (true);
    const body = source.slice(start, cursor++);
    if (brace && alternatives.length === 1) {
      const range = /^([a-zA-Z0-9])\.\.([a-zA-Z0-9])$/u.exec(body);
      if (
        !range ||
        range[1] > range[2] ||
        ![/^[0-9]$/u, /^[a-z]$/u, /^[A-Z]$/u].some(
          (re) => re.test(range[1]) && re.test(range[2]),
        )
      )
        reject("Use a brace list or a single ascending letter or digit range.");
      return {
        kind: "class",
        matches: (character) => character >= range[1] && character <= range[2],
      };
    }
    if (
      brace &&
      alternatives.some((arm) => /[^.]\.\.[^.]/u.test(literalValue(arm) ?? ""))
    )
      reject("Use ranges separately from brace lists.");
    const bodyHasStar = alternatives.some((arm) =>
      arm.some((t) => t.kind === "star"),
    );
    if (operator === "+" || operator === "*") {
      const repeated = new Set();
      for (const arm of alternatives) {
        if (
          arm.every((t) => t.kind === "star" || t.kind === "one") ||
          (alternatives.length === 1 && bodyHasStar)
        )
          reject("Ambiguous wildcard repetition.");
        const word = literalValue(arm);
        if (word && new Set(word).size === 1) {
          const point = word.codePointAt(0);
          if (repeated.has(point))
            reject("Overlapping repeated-character alternatives.");
          repeated.add(point);
        }
      }
    }
    return {
      kind: "group",
      operator: brace ? undefined : operator,
      brace,
      alternatives,
      bodyHasStar,
      bodyHasWildcard:
        bodyHasStar ||
        alternatives.some((arm) => arm.some((item) => item.kind === "one")),
      terminal: cursor === source.length,
    };
  }
  function sequence(end, separator) {
    const tokens = [];
    while (cursor < source.length) {
      const character = source[cursor];
      if (character === end || character === separator) break;
      const previous = tokens.at(-1);
      const next = source[cursor + 1];
      if (
        character === '"' ||
        character === "|" ||
        character === "(" ||
        character === ")" ||
        character === "}" ||
        character === "]"
      )
        reject(
          "Use balanced braces, bracket classes or extended glob groups. Quoted sections are unsupported.",
        );
      if (character === "[") {
        const parsed = bracket(source, cursor);
        if (!parsed) reject("Invalid or unclosed bracket class.");
        tokens.push(parsed.token);
        cursor = parsed.end + 1;
        continue;
      }
      const extglob = "@+*?!".includes(character) && next === "(";
      if (extglob || character === "{") {
        if (end) reject("Nested pattern groups are unsupported.");
        if (extglob && source[cursor + 2] === "?")
          reject("Question-led groups are unsupported.");
        cursor += extglob ? 2 : 1;
        tokens.push(group(character));
        continue;
      }
      if (
        (previous?.kind === "group" &&
          (character === "+" || character === "?")) ||
        (previous?.kind === "class" && character === "+")
      )
        reject("Postfix regular-expression operators are unsupported.");
      if (character === "*") {
        const double = next === "*";
        if (double) {
          const following = source[cursor + 2];
          if (
            (previous && !isSlash(previous)) ||
            (following !== undefined &&
              following !== "/" &&
              following !== end &&
              following !== separator) ||
            end === ")"
          )
            reject("Use ** as a whole directory component.");
          cursor++;
        }
        tokens.push({
          kind: "star",
          count: double ? 2 : 1,
          terminal: cursor + 1 === source.length,
        });
      } else if (character === "?") tokens.push({ kind: "one" });
      else tokens.push(literal(character));
      cursor++;
    }
    return tokens;
  }
  const tokens = sequence();
  validateComponents(tokens, reject);
  validateExtensions(tokens, reject);
  return { source, negated, tokens };
}

/** Check the complete configuration before discovery, including empty requests. */
export function validatePathPattern(pattern, label) {
  readPattern(pattern, label);
}

function state(program) {
  const id = program.states.length;
  program.states.push({ reading: [], epsilon: [] });
  return id;
}

function link(program, from, to, matches) {
  const target = program.states[to];
  if (matches) target.reading.push({ from, matches });
  else target.epsilon.push({ from });
}

function writeLiteral(program, from, to, value) {
  if (!value) link(program, from, to);
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    const next = index === value.length - 1 ? to : state(program);
    link(program, from, next, (input) => input === character);
    from = next;
  }
}

function repeats(program, from, to, matches, nonempty = false) {
  const repeat = state(program);
  program.states[repeat].epsilon.push({ from, nonempty });
  link(program, repeat, repeat, matches);
  link(program, repeat, to);
}

/** A globstar consumes complete directory components when followed by a slash.
 * A final slash-plus-globstar may also match the base without a slash. */
function globstar(program, from, to, followedBySlash) {
  if (!followedBySlash) {
    repeats(program, from, to, any);
    return;
  }
  const boundary = state(program);
  const name = state(program);
  link(program, from, boundary);
  link(program, boundary, to);
  link(program, boundary, name, component);
  link(program, name, name, component);
  link(program, name, boundary, slash);
}

/** Only the simple extension forms and fully parsed terminal wildcard or
 * bracket patterns take a directory slash. A plain name like "draft*" must
 * not omit an ancestor named "drafts/" during an explicit repair. */
function optionalSlash(tokens, source, prefixed) {
  const last = tokens.at(-1);
  if (source === ".*") return true;
  if (last?.kind === "class") return true;
  if (last?.kind === "star")
    return prefixed || source.startsWith("*") || /[\/()[\]{}"]/u.test(source);
  return (
    !prefixed &&
    /^(?:(?:\*\*\/)?(?:\.?\*|\*\.\*)|\*\/\*)(?:\.\w+)+$/u.test(source)
  );
}

function isSlash(token) {
  return token?.kind === "literal" && token.value === "/";
}

function isGlobstar(sequence, index) {
  const token = sequence[index];
  return (
    token?.kind === "star" &&
    token.count === 2 &&
    (index === sequence.length - 1 || isSlash(sequence[index + 1]))
  );
}

function lastGlobstar(sequence, index) {
  while (isSlash(sequence[index + 1]) && isGlobstar(sequence, index + 2))
    index += 2;
  return index;
}

/** Match the extension as part of the guard once, including character
 * classes, stars or alternative suffixes. A nested negation would copy its
 * own future guards, so the first group keeps its ordinary prefix test. */
function extensionAfter(sequence, index) {
  if (sequence[index]?.value !== ".") return [];
  const suffix = sequence.slice(index);
  const remaining = [suffix.slice(1)];
  while (remaining.length) {
    for (const token of remaining.pop()) {
      if (token.operator === "!" || /[./]/u.test(token.value ?? "")) return [];
      if (token.kind === "group")
        for (const alternative of token.alternatives)
          remaining.push(alternative);
    }
  }
  return suffix;
}

/** Compile complete matchers and their negation lookaheads using an explicit
 * work list. Nested alternatives share the continuation of their parent. */
function buildPrograms(tokens, trailingSlash) {
  const programs = [];
  const pending = [];
  function program(
    alternatives,
    prefix,
    trailingSlash = false,
    extension = [],
  ) {
    const index = programs.length;
    const machine = { states: [], prefix };
    const from = state(machine);
    const to = state(machine);
    const end = trailingSlash ? state(machine) : to;
    if (trailingSlash) {
      link(machine, end, to);
      link(machine, end, to, slash);
    }
    programs.push(machine);
    const alternativesEnd = extension.length ? state(machine) : end;
    if (extension.length)
      pending.push({
        machine,
        from: alternativesEnd,
        to: end,
        sequence: extension,
      });
    for (const [arm, sequence] of alternatives.entries())
      pending.push({
        machine,
        from,
        to: alternativesEnd,
        sequence,
        outer: index === 0,
        recursiveStart: arm === 0,
        terminal: index === 0,
      });
    return index;
  }
  program([tokens], false, trailingSlash);
  while (pending.length) {
    const task = pending.pop();
    const { machine, sequence, to, outer, recursiveStart, terminal } = task;
    let { from } = task;
    if (!sequence.length) link(machine, from, to);
    for (let index = 0; index < sequence.length; index++) {
      const token = sequence[index];
      const startOfComponent =
        (outer && index === 0) || isSlash(sequence[index - 1]);
      const groupedTree = index === 0 && !outer && recursiveStart;
      const globstarStart =
        (startOfComponent || groupedTree) && isGlobstar(sequence, index);
      const terminalTree =
        terminal &&
        isSlash(token) &&
        sequence.at(-1)?.terminal &&
        isGlobstar(sequence, index + 1) &&
        lastGlobstar(sequence, index + 1) === sequence.length - 1;

      if (terminalTree) {
        const afterSlash = state(machine);
        // A terminal slash and globstar can match the literal base (docs/**),
        // but docs/*/** requires one more separator after the wildcard.
        if (sequence[index - 1]?.kind !== "star") link(machine, from, to);
        link(machine, from, afterSlash, slash);
        globstar(machine, afterSlash, to, false);
        break;
      }
      if (globstarStart) {
        const last = lastGlobstar(sequence, index);
        // For a grouped **/** the middle separator is mandatory even
        // when there isn't a further path component in this alternative.
        if (!groupedTree || last !== sequence.length - 1) index = last;
        const followedBySlash = isSlash(sequence[index + 1]);
        // The slash following an arm-initial globstar is literal. In the
        // root expression **/ also matches an empty directory prefix.
        if (followedBySlash && !groupedTree) index++;
        const next = index === sequence.length - 1 ? to : state(machine);
        globstar(machine, from, next, followedBySlash && !groupedTree);
        from = next;
        continue;
      }

      const next = index === sequence.length - 1 ? to : state(machine);
      if (token.kind === "literal")
        writeLiteral(machine, from, next, token.value);
      else if (token.kind === "one") link(machine, from, next, component);
      else if (token.kind === "class") {
        link(machine, from, next, token.matches);
        if (token.spelling) writeLiteral(machine, from, next, token.spelling);
      } else if (token.kind === "star") {
        const afterLeadingDot =
          sequence[index - 1]?.value === "." &&
          ((outer && index === 1) || isSlash(sequence[index - 2]));
        // Check the next character without consuming it. The following
        // tokens may still match that character, including a leading dot.
        const nonempty =
          token.requireNext ?? (startOfComponent || afterLeadingDot);
        repeats(machine, from, next, component, nonempty);
      } else if (token.operator === "!") {
        const extension = token.bodyHasStar
          ? extensionAfter(sequence, index + 1)
          : [];
        const guard = program(
          token.alternatives,
          extension.length > 0 || !token.terminal,
          false,
          extension,
        );
        const allowed = state(machine);
        machine.states[allowed].epsilon.push({
          from,
          guard,
          nonempty: outer && index === 0,
        });
        repeats(machine, allowed, next, component);
      } else {
        const { alternatives, operator } = token;
        const repeated = operator === "*" || operator === "+";
        const entry = repeated ? state(machine) : from;
        const exit = repeated ? state(machine) : next;
        if (operator === "*" || operator === "?") link(machine, from, next);
        if (repeated) {
          link(machine, from, entry);
          link(machine, exit, entry);
          link(machine, exit, next);
        }
        for (const alternative of alternatives)
          pending.push({
            machine,
            from: entry,
            to: exit,
            sequence: alternative,
            recursiveStart: token.brace,
          });
      }
      from = next;
    }
  }
  return programs;
}

/** Walk the state graph backwards at each input offset. An epsilon cycle can
 * enqueue a state only once per offset. Negated groups consult a precomputed
 * lookahead table, so neither repeated choices nor nested lookaheads trigger
 * backtracking or recursive scans of the same input suffix. */
function evaluate({ states, prefix }, path, guards) {
  const start = 0;
  const accept = 1;
  let reading = [];
  let active = [];
  const seen = new Uint8Array(states.length);
  const matches = new Uint8Array(path.length + 1);
  for (let offset = path.length; offset >= 0; offset--) {
    if (prefix || offset === path.length) {
      active.push(accept);
      seen[accept] = 1;
    }
    const character = path[offset];
    for (const target of reading) {
      for (const { from, matches } of states[target].reading) {
        if (!seen[from] && matches(character)) {
          seen[from] = 1;
          active.push(from);
        }
      }
    }
    for (let index = 0; index < active.length; index++) {
      for (const { from, guard, nonempty } of states[active[index]].epsilon) {
        if (
          !seen[from] &&
          (!nonempty ||
            (character !== undefined && !lineTerminator.test(character))) &&
          (guard === undefined || !guards[guard][offset])
        ) {
          seen[from] = 1;
          active.push(from);
        }
      }
    }
    matches[offset] = seen[start];
    if (!active.length && !prefix) break;
    for (const id of active) seen[id] = 0;
    reading.length = 0;
    [reading, active] = [active, reading];
  }
  return matches;
}

/** Compile one admitted pattern for case-sensitive, dot-inclusive slash paths.
 * Subjects may have a trailing slash for ancestor decisions or a NUL in the
 * synthetic extension probe. The public path and pattern admission is upstream. */
export function compilePathPattern(pattern, label = "pattern") {
  const { source, negated, tokens } = readPattern(pattern, label);
  // The shorthand patterns *.* and */* attach their nonempty check to
  // the second wildcard, including with simple dotted extensions.
  if (!negated && /^(?:(?:\*\*\/)?\*\.\*|\*\/\*)(?:\.\w+)*$/u.test(source)) {
    const firstStar = source.startsWith("**/") ? 2 : 0;
    tokens[firstStar].requireNext = false;
    tokens[firstStar + 2].requireNext = true;
  }
  const exact = literalValue(tokens);
  const programs =
    exact === undefined
      ? buildPrograms(tokens, optionalSlash(tokens, source, negated))
      : [];
  return (path) => {
    if (!path) return false;
    if (path === pattern) return true;
    let matched = path === exact;
    if (programs.length) {
      const guards = [];
      for (let index = programs.length - 1; index >= 0; index--)
        guards[index] = evaluate(programs[index], path, guards);
      matched = guards[0][0] === 1;
    }
    return negated ? !matched && !lineTerminator.test(path) : matched;
  };
}
