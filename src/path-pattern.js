// SPDX-License-Identifier: AGPL-3.0-only
// The selector admits slash-separated patterns and subjects. Compile operators
// into a finite state graph, never a regular expression derived from user input.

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
const componentStart = (character) =>
  component(character) && !lineTerminator.test(character);
const any = () => true;
const slash = (character) => character === "/";
const literal = (value) => ({ kind: "literal", value });

/** Read one bracket expression. Its literal spelling is also an alternative,
 * except for the caret form and named POSIX classes. */
function bracket(source, start, range = false) {
  let end = start + 1;
  const negated = source[end] === "!" || source[end] === "^";
  if (negated) end++;
  const members = [];
  let named = false;
  while (end < source.length && (source[end] !== "]" || members.length === 0)) {
    if (source.startsWith("[:", end)) {
      const match = /^\[:([a-z]+):\]/u.exec(source.slice(end));
      if (match && Object.hasOwn(posixClasses, match[1])) {
        const expression = posixClasses[match[1]];
        members.push((character) => expression.test(character));
        named = true;
        end += match[0].length;
        continue;
      }
    }
    const first = source[end++];
    const last = source[end + 1];
    if (source[end] === "-" && last && last !== "]") {
      if (first > last) return undefined;
      members.push((character) => first <= character && character <= last);
      end += 2;
    } else members.push((character) => character === first);
  }
  if (source[end] !== "]") return undefined;
  const matches = (character) =>
    (!negated || component(character)) &&
    members.some((member) => member(character)) !== negated;
  return {
    end,
    token: {
      kind: "class",
      matches,
      spelling:
        range || named || source[start + 1] === "^"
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

/** The incumbent falls back to literal spelling when one repeated alternative
 * is a prefix of another. A trie detects overlaps without comparing every pair. */
function hasOverlappingPrefixes(alternatives) {
  const root = new Map();
  for (const alternative of alternatives) {
    const value = literalValue(alternative);
    if (!value) continue;
    let node = root;
    for (const character of value) {
      if (node.has(null)) return true;
      if (!node.has(character)) node.set(character, new Map());
      node = node.get(character);
    }
    if (node.size) return true;
    node.set(null, true);
  }
  return false;
}

function closingToken(source, frame, end) {
  const { open, start, alternatives } = frame;
  if (open === "{") {
    if (alternatives.length > 1) return { kind: "group", alternatives };
    const contents = literalValue(alternatives[0]);
    if (contents?.includes("..")) {
      const endpoints = contents.split("..");
      if (endpoints.every((endpoint) => endpoint.length > 0)) {
        const parsed = bracket(`[${endpoints.sort().join("-")}]`, 0, true);
        if (parsed) return parsed.token;
      }
    }
    return {
      kind: "group",
      alternatives: [
        [literal("{"), { kind: "group", alternatives }, literal("}")],
      ],
    };
  }
  if ((open === "+(" || open === "*(") && hasOverlappingPrefixes(alternatives))
    return literal(source.slice(start, end + 1));
  const operator = open.length === 2 ? open[0] : undefined;
  const body = operator === "!" ? source.slice(start + open.length, end) : "";
  return {
    kind: "group",
    operator,
    alternatives,
    bodyHasSlash: body.includes("/"),
    bodyHasStar: body.includes("*"),
    terminal: operator === "!" && /^\)*$/u.test(source.slice(end + 1)),
  };
}

/** The stack represents open alternations. An unmatched delimiter keeps its
 * spelling while retaining any valid wildcard operators inside it. */
function tokenize(source) {
  const root = { alternatives: [[]] };
  const stack = [root];
  const lastBracket = source.lastIndexOf("]");
  for (let index = 0; index < source.length; index++) {
    const frame = stack.at(-1);
    const sequence = frame.alternatives.at(-1);
    const character = source[index];
    const next = source[index + 1];
    const extglob = "@+*?!".includes(character) && next === "(";
    if (extglob || character === "{" || character === "(") {
      stack.push({
        open: extglob ? character + next : character,
        start: index,
        alternatives: [[]],
      });
      if (extglob) index++;
    } else if (
      frame.open &&
      (frame.open === "{" ? character === "}" : character === ")")
    ) {
      stack.pop();
      stack
        .at(-1)
        .alternatives.at(-1)
        .push(closingToken(source, frame, index));
    } else if (
      frame.open &&
      (frame.open === "{" ? character === "," : character === "|")
    ) {
      frame.alternatives.push([]);
    } else if (character === "[" && index < lastBracket) {
      const parsed = bracket(source, index);
      if (parsed) {
        index = parsed.end;
        sequence.push(parsed.token);
      } else sequence.push(literal(character));
    } else if (character === "*") {
      const start = index;
      while (source[index + 1] === "*" && source[index + 2] !== "(") index++;
      sequence.push({ kind: "star", count: index - start + 1 });
    } else if (character === "?") sequence.push({ kind: "one" });
    else if (character === '"' && index === 0) {
      const close = source.indexOf('"', index + 1);
      const end = close === -1 ? source.length : close;
      sequence.push(literal(source.slice(index + 1, end)));
      index = end;
    } else sequence.push(literal(character));
  }
  if (stack.length > 1)
    root.alternatives[0].push(literal(source.slice(stack[1].start)));
  return root.alternatives[0];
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

function repeats(program, from, to, matches, first) {
  const repeat = state(program);
  link(program, from, repeat, first);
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

function optionalSlash(tokens, source) {
  const last = tokens.at(-1);
  if (last?.kind === "star" || last?.kind === "class") return true;
  // The incumbent's common extension shortcuts also admit a trailing slash.
  return /^(?:\*\*\/)?(?:\*\.)+[\w]+$/u.test(source);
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

/** A wildcard inside a negated group can share a single extension lookahead.
 * A continuation containing another operator is handled by the ordinary
 * prefix guard and is never copied into nested guard programs. */
function extensionAfter(sequence, index) {
  if (sequence[index]?.value !== ".") return [];
  for (let cursor = index + 1; cursor < sequence.length; cursor++) {
    const token = sequence[cursor];
    if (token.kind === "literal" && /^[\w-]+$/u.test(token.value)) continue;
    if (
      cursor === sequence.length - 1 &&
      token.kind === "group" &&
      !token.operator &&
      token.alternatives.every((alternative) =>
        /^[\w-]+$/u.test(literalValue(alternative) ?? ""),
      )
    )
      continue;
    return [];
  }
  return sequence.slice(index);
}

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
    for (const sequence of alternatives)
      pending.push({
        machine,
        from,
        to: alternativesEnd,
        sequence,
        outer: index === 0,
      });
    return index;
  }
  program([tokens], false, trailingSlash);
  while (pending.length) {
    const task = pending.pop();
    const { machine, sequence, to, outer } = task;
    let { from } = task;
    if (!sequence.length) link(machine, from, to);
    for (let index = 0; index < sequence.length; index++) {
      const token = sequence[index];
      const startOfComponent =
        (outer && index === 0) || isSlash(sequence[index - 1]);
      const globstarStart = startOfComponent && isGlobstar(sequence, index);
      const terminalTree =
        outer &&
        isSlash(token) &&
        isGlobstar(sequence, index + 1) &&
        lastGlobstar(sequence, index + 1) === sequence.length - 1;

      if (terminalTree) {
        const afterSlash = state(machine);
        link(machine, from, to);
        link(machine, from, afterSlash, slash);
        globstar(machine, afterSlash, to, false);
        break;
      }
      if (globstarStart) {
        index = lastGlobstar(sequence, index);
        const followedBySlash = isSlash(sequence[index + 1]);
        if (followedBySlash) index++;
        const next = index === sequence.length - 1 ? to : state(machine);
        globstar(machine, from, next, followedBySlash);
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
        const endOfComponent =
          index === sequence.length - 1 || isSlash(sequence[index + 1]);
        const first =
          token.count === 1 &&
          endOfComponent &&
          (startOfComponent || afterLeadingDot)
            ? componentStart
            : undefined;
        repeats(machine, from, next, component, first);
      } else if (token.operator === "!") {
        const extension = token.bodyHasStar
          ? extensionAfter(sequence, index + 1)
          : [];
        const guard = program(
          token.alternatives,
          !(token.terminal || token.bodyHasSlash),
          false,
          extension,
        );
        const allowed = state(machine);
        machine.states[allowed].epsilon.push({
          from,
          guard,
          nonempty: outer && index === 0,
        });
        const matches = token.bodyHasSlash ? any : component;
        repeats(machine, allowed, next, matches);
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
export function compilePathPattern(pattern) {
  let start = pattern.startsWith("./") ? 2 : 0;
  const first = start;
  while (pattern[start] === "!" && pattern[start + 1] !== "(") start++;
  const negated = (start - first) % 2 !== 0;
  if (pattern.slice(start, start + 2) === "./") start += 2;
  const source = pattern.slice(start);
  const tokens = tokenize(source);
  const exact = literalValue(tokens);
  const programs =
    exact === undefined
      ? buildPrograms(tokens, optionalSlash(tokens, source))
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
