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
const any = () => true;
const slash = (character) => character === "/";
const literal = (value) => ({ kind: "literal", value });
const textDelimiters = new Set("@![].,$*+?^{}()|\\/");

/** A plain member list also matches its authored bracket spelling. Ranges,
 * negation, and syntax-bearing classes match only as character classes. */
function bracket(source, start, range = false) {
  let end = start + 1;
  const loneExclamation =
    source[end] === "!" &&
    source[end + 1] === "]" &&
    source.lastIndexOf("]") === end + 1;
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
    const first = source[end++];
    const last = source[end + 1];
    if (source[end] === "-" && last && last !== "]") {
      if (first > last) return undefined;
      members.push((character) => first <= character && character <= last);
      end += 2;
    } else members.push((character) => character === first);
  }
  if (source[end] !== "]") return undefined;
  const contents = source.slice(start + 1, end);
  const matches = (character) =>
    (!negated || component(character)) &&
    members.some((member) => member(character)) !== negated;
  return {
    end,
    token: {
      kind: "class",
      matches,
      nestedClass: contents.includes("["),
      spelling:
        range || negated || /[-*+?.^${}(|)[\]]/u.test(contents)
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

function plainRepeatedArm(sequence) {
  while (
    sequence.length === 1 &&
    sequence[0].operator === "@" &&
    sequence[0].alternatives.length === 1
  )
    sequence = sequence[0].alternatives[0];
  if (sequence.some((token) => token.quoted)) return undefined;
  const value = literalValue(sequence)?.trim();
  return value && !/[?*+@!()[\]{}]/u.test(value) ? value : undefined;
}

function trimmedArm(sequence) {
  let start = 0;
  let end = sequence.length;
  const padding = (token) =>
    token.kind === "literal" && !token.quoted && !token.value.trim();
  while (start < end && padding(sequence[start])) start++;
  while (end > start && padding(sequence[end - 1])) end--;
  return start === 0 && end === sequence.length
    ? sequence
    : sequence.slice(start, end);
}

function canCollapseStarArm(sequence) {
  return sequence.every((token) => {
    if (token.kind === "star" || token.kind === "one") return true;
    if (token.kind === "class") return !token.nestedClass;
    if (token.kind === "literal")
      return token.quoted
        ? !token.value.includes("/")
        : !/[/(){}|!+@]/u.test(token.value);
    return (
      token.operator === "@" &&
      token.alternatives.length === 1 &&
      token.starCollapsible
    );
  });
}

/** Match the pinned selector's literal interpretation for ambiguous repeats.
 * The supported starred single-character arms still use the finite matcher. */
function literalRepeatedGroup(alternatives, hasOrdinaryStar, starCollapsible) {
  const arms = alternatives.map(trimmedArm);
  const plain = arms.map(plainRepeatedArm);
  if (arms.length > 1) {
    const characters = new Set();
    for (const [index, arm] of arms.entries()) {
      if (arm.every((token) => token.kind === "star" || token.kind === "one"))
        return true;
      const value = plain[index];
      const character = value?.[0];
      if (character && value === character.repeat(value.length)) {
        if (characters.has(character)) return true;
        characters.add(character);
      }
    }
  }
  const starredCharacters = arms.map(
    (arm) =>
      arm.length > 0 &&
      arm.every(
        (token) =>
          token.repeatedExtglob &&
          token.operator === "*" &&
          token.alternatives.length === 1 &&
          plainRepeatedArm(token.alternatives[0])?.length === 1,
      ),
  );
  if (starredCharacters.some(Boolean))
    return !starredCharacters.every(
      (starred, index) => starred || plain[index]?.length === 1,
    );
  if (arms.some((arm) => arm.length === 1 && arm[0].repeatedExtglob))
    return true;
  return arms.length === 1 && hasOrdinaryStar && !starCollapsible;
}

function closingToken(source, frame, end, terminal) {
  const { open, start, alternatives } = frame;
  const hasOrdinaryStar = alternatives.some((arm) =>
    arm.some((token) => token.kind === "star" || token.hasOrdinaryStar),
  );
  if (open === "{") {
    if (alternatives.length > 1)
      return {
        kind: "group",
        alternatives,
        brace: true,
        terminal,
        hasOrdinaryStar,
      };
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
      hasOrdinaryStar,
      literalBraces: true,
    };
  }
  const operator = open.length === 2 ? open[0] : undefined;
  const repeatedExtglob = operator === "+" || operator === "*";
  const starCollapsible =
    alternatives.length === 1 && canCollapseStarArm(alternatives[0]);
  if (
    repeatedExtglob &&
    literalRepeatedGroup(alternatives, hasOrdinaryStar, starCollapsible)
  )
    return {
      ...literal(source.slice(start, end + 1)),
      repeatedExtglob,
      hasOrdinaryStar,
    };
  const body = operator === "!" ? source.slice(start + open.length, end) : "";
  return {
    kind: "group",
    operator,
    alternatives,
    bodyHasSlash: body.includes("/"),
    bodyHasStar: body.includes("*"),
    terminal,
    repeatedExtglob,
    hasOrdinaryStar,
    starCollapsible,
  };
}

const quotedWidth = (character) =>
  character.length + Number(/[-*+?.^${}(|)[\]]/u.test(character));

/** Preserve the pinned double-star interaction around a quoted literal.
 * The old selector coalesced the two wildcard operators using the width of
 * its escaped wildcard (eight units on Windows, six elsewhere). Consequently
 * only a prefix of a long quoted payload survived. Represent the resulting
 * character tests directly, without interpreting a user-supplied expression.
 */
function quotedBetweenStars(sequence, value) {
  const wildcard = sequence.at(-1);
  if (sequence.length !== 1 && !isSlash(sequence.at(-2))) {
    sequence.push(literal(value));
    return;
  }
  const width = process.platform === "win32" ? 8 : 6;
  let encodedLength = 0;
  for (const character of value) encodedLength += quotedWidth(character);
  if (encodedLength > width) {
    let remaining = encodedLength - width,
      prefix = "";
    for (const character of value) {
      if (!remaining) break;
      remaining -= quotedWidth(character);
      if (remaining < 0) {
        // A dangling escape cannot match a canonical repository segment.
        sequence.push({ kind: "class", matches: () => false });
        return;
      }
      prefix += character;
    }
    sequence.push(literal(prefix), { kind: "star", count: 1 });
  } else if (encodedLength === width - 2) {
    sequence.splice(-1, 1, { kind: "one" }, wildcard);
  } else if (encodedLength && encodedLength < width - 2) {
    wildcard.accept = (character) =>
      component(character) &&
      (character === "[" || character === "^") === (encodedLength === 1);
  }
}

/** The stack represents open alternations. An unmatched delimiter keeps its
 * spelling while retaining any valid wildcard operators inside it. */
function tokenize(source, prefixed) {
  const root = { alternatives: [[]] };
  const stack = [root];
  const lastBracket = source.lastIndexOf("]");
  const rootPipe = prefixed || /^[*!]|[/()[\]{}"]/u.test(source);
  let terminalStart = source.length;
  while (source[terminalStart - 1] === ")") terminalStart--;
  for (let index = 0; index < source.length; index++) {
    const frame = stack.at(-1);
    const sequence = frame.alternatives.at(-1);
    const previous = sequence.at(-1);
    const character = source[index];
    const next = source[index + 1];
    const extglob =
      "@+*?!".includes(character) && next === "(" && source[index + 2] !== "?";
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
        .push(closingToken(source, frame, index, index + 1 >= terminalStart));
    } else if (
      (frame.open === "{" && character === ",") ||
      (character === "|" && (frame.open ? frame.open !== "{" : rootPipe))
    ) {
      frame.alternatives.push([]);
    } else if (character === "[" && index < lastBracket) {
      const parsed = bracket(source, index);
      if (parsed) {
        index = parsed.end;
        sequence.push(parsed.token);
      } else sequence.push(literal(character));
    } else if (
      character === "?" &&
      source[index - 1] === "(" &&
      frame.open === "("
    ) {
      sequence.push(literal("?"));
    } else if (
      (character === "?" &&
        source[index - 1] === ")" &&
        previous?.kind === "group" &&
        !previous.brace &&
        !previous.literalBraces) ||
      (character === "+" &&
        (previous?.kind === "class" ||
          (previous?.kind === "group" && !previous.literalBraces)))
    ) {
      // A lazy repeat still requires the preceding group's minimum count.
      if (character === "?" && previous.repeatedExtglob) continue;
      sequence[sequence.length - 1] = {
        kind: "group",
        operator: character,
        alternatives: [[previous]],
        terminal: index + 1 >= terminalStart,
        hasOrdinaryStar: previous.hasOrdinaryStar,
      };
    } else if (character === "*") {
      const start = index;
      while (source[index + 1] === "*" && source[index + 2] !== "(") index++;
      sequence.push({
        kind: "star",
        count: index - start + 1,
        beforePipe: source[index + 1] === "|",
        adjacentRepeat: source[index + 1] === "*",
        terminal: index + 1 >= terminalStart,
      });
    } else if (character === "?") sequence.push({ kind: "one" });
    else if (character === '"') {
      const close = source.indexOf('"', index + 1);
      const end = close === -1 ? source.length : close;
      const value = source.slice(index + 1, end);
      if (
        previous?.kind === "star" &&
        source[end + 1] === "*" &&
        source[end + 2] !== "("
      ) {
        quotedBetweenStars(sequence, value);
        index = end + 1;
      } else {
        sequence.push({ ...literal(value), quoted: true });
        index = end;
      }
    } else {
      const start = index;
      // Quoted sections are recognized at token boundaries. An ordinary text
      // run retains any double quotes reached inside that run as literal bytes.
      if (!textDelimiters.has(character))
        while (
          index + 1 < source.length &&
          !textDelimiters.has(source[index + 1])
        )
          index++;
      sequence.push(literal(source.slice(start, index + 1)));
    }
  }
  for (let index = 1; index < stack.length; index++) {
    const { alternatives, open } = stack[index];
    // A brace left open never introduces root alternatives. Preserve only
    // the exact-pattern shortcut, so a comma cannot widen selection.
    if (open === "{") return null;
    const outer = root.alternatives.at(-1);
    outer.push(literal(open));
    for (const token of alternatives[0]) outer.push(token);
    for (let arm = 1; arm < alternatives.length; arm++)
      root.alternatives.push(alternatives[arm]);
  }
  return root.alternatives.length === 1
    ? root.alternatives[0]
    : [
        {
          kind: "group",
          alternatives: root.alternatives,
          rootAlternatives: true,
        },
      ];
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
    !token.beforePipe &&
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
        const afterQuotedPrefix =
          sequence[index - 1]?.quoted && isSlash(sequence[index - 2]);
        const nonempty =
          token.requireNext ??
          (token.count === 1 &&
            !token.adjacentRepeat &&
            (startOfComponent || afterLeadingDot || afterQuotedPrefix));
        repeats(machine, from, next, token.accept ?? component, nonempty);
      } else if (token.operator === "!") {
        const extension = token.bodyHasStar
          ? extensionAfter(sequence, index + 1)
          : [];
        const guard = program(
          token.alternatives,
          extension.length > 0 || !(token.terminal || token.bodyHasSlash),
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
        for (const [arm, alternative] of alternatives.entries())
          pending.push({
            machine,
            from: entry,
            to: exit,
            sequence: alternative,
            outer: token.rootAlternatives && arm === 0,
            recursiveStart: arm === 0 || token.brace,
            terminal:
              (token.rootAlternatives || token.terminal) &&
              arm === alternatives.length - 1,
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
  const prefixed = start !== first;
  const negated = (start - first) % 2 !== 0;
  if (pattern.slice(start, start + 2) === "./") start += 2;
  const source = pattern.slice(start);
  const tokens = tokenize(source, prefixed);
  if (!tokens) return (path) => path === pattern;
  if (prefixed && !negated && tokens[0]?.kind === "star")
    tokens[0].requireNext = false;
  // The shorthand patterns *.* and */* attach their nonempty check to
  // the second wildcard, including with simple dotted extensions.
  if (!prefixed && /^(?:(?:\*\*\/)?\*\.\*|\*\/\*)(?:\.\w+)*$/u.test(source)) {
    const firstStar = source.startsWith("**/") ? 2 : 0;
    tokens[firstStar].requireNext = false;
    tokens[firstStar + 2].requireNext = true;
  }
  const exact = literalValue(tokens);
  const programs =
    exact === undefined
      ? buildPrograms(tokens, optionalSlash(tokens, source, prefixed))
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
