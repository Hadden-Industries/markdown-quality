// SPDX-License-Identifier: AGPL-3.0-only
// Interpret the ends of one adjacent-dollar interval using its existing token
// table. These claims are local to the same Markdown text scope.
export const signs = new Set(["+", "-", "−"]);
export const amountScale = /^[kMB]$/u;

const calculation =
  /(?:^|[\s([{])(?:compute|calculate|evaluate|solve|derive|simplify)\s*[:：]?\s*$/iu;
const charged = /(?:^|[\s([{])(?:only|costs?|priced|paid|pays?)\s*[:：]?\s*$/iu;
const chargeAction =
  /^(?:(?:I|we|you|they)\s+)?(?:save|pay|paid|cost|costs|charge|charged)(?:\s+another)?$/iu;
const labeledAmount = /^(?:total|discount|rebate):$/iu;
const resultCaption = /^(?:result|answer)$/iu;
const handoffAction = /^(?:use|evaluate|compute|solve)$/iu;
const stop = /^(?:[.!?。！？]+|…)$/u;

function openingAmount(tokens, price, readUnit) {
  const first = Number(signs.has(tokens.get(0)?.value));
  if (tokens.get(first)?.kind !== "number") return;
  let amountEnd = first + 1;
  const scale = tokens.get(amountEnd);
  if (scale?.kind === "name" && !scale.space) {
    // An attached symbolic coefficient cannot start an amount.
    if (!amountScale.test(scale.value)) return;
    amountEnd++;
  }
  let end = amountEnd;
  const rate = tokens.get(end)?.value === "/";
  if (rate) {
    end = readUnit(end + 1);
    if (!end) return;
  }
  const qualifier = tokens.get(end);
  if (qualifier?.kind === "group" && qualifier.space) end = qualifier.next;
  if (rate && /^[,;]$/u.test(tokens.get(end)?.value ?? "")) {
    const count = tokens.get(end + 1);
    const operator = tokens.get(end + 2);
    const currency = tokens.get(end + 3);
    const charge = tokens.get(end + 4);
    const equality = tokens.get(end + 5);
    const totalCurrency = tokens.get(end + 6);
    const total = tokens.get(end + 7);
    // A rate's independently marked itemized total belongs to the price
    // clause, even when the denominator itself is an unlisted word.
    if (
      count?.kind === "number" &&
      /^[×*]$/u.test(operator?.value ?? "") &&
      currency?.value === "\\$" &&
      charge?.kind === "number" &&
      equality?.value === "=" &&
      totalCurrency?.value === "\\$" &&
      total?.kind === "number"
    )
      end += 8;
  }
  if (
    price.stop >= end &&
    (price.monetaryTotal || (rate && price.kind === "rate"))
  )
    end = price.stop;
  if (stop.test(tokens.get(end)?.value ?? "")) return { amountEnd, end, rate };
}

function terminalAmount(tokens, body, clause) {
  const last = tokens.length - 1;
  const amount = last - Number(signs.has(tokens.get(last - 1)?.value));
  if (tokens.get(last)?.kind !== "number" || amount <= clause + 1) return;
  const token = tokens.get(amount);
  if (!token.space && !signs.has(token.value)) return;
  const verb = body.slice(tokens.get(clause + 1).start, token.start).trim();
  if (chargeAction.test(verb) || labeledAmount.test(verb)) return token.start;
}

// A single balanced note may account for all the apparent arithmetic.
// In that case independent price evidence can assign the final numeral.
function terminalAfterPriceNote(
  tokens,
  head,
  { math, price, annotation, exteriorAmountQualifier, readNote, monetaryNote },
) {
  if (
    !head ||
    head.rate ||
    price.kind !== "price" ||
    !price.qualified ||
    price.end !== head.amountEnd ||
    annotation !== "reference" ||
    math.operators !== 0 ||
    math.equated ||
    head.end !== price.stop ||
    price.stop !== math.end ||
    price.right !== price.stop + 2 ||
    price.right !== tokens.length - 1
  )
    return;
  const group = tokens.get(head.amountEnd);
  const number = tokens.get(price.right);
  if (
    group?.kind !== "group" ||
    !group.space ||
    group.next !== head.end ||
    number?.kind !== "number" ||
    !number.space
  )
    return;
  const note = readNote(group);
  if (
    (note === "measured" && exteriorAmountQualifier) ||
    (note === "text" && monetaryNote(group.next))
  )
    return number.start;
}

/** Grant one scope its actual terminal. Keep the affected gap on a tie. */
export function deriveDollarRoles(tokens, evidence) {
  const {
    math,
    price,
    annotation,
    body,
    prefix,
    field,
    readUnit,
    start,
    end,
    opens,
  } = evidence;
  const mathFrame = calculation.test(prefix);
  const chargeFrame = charged.test(prefix);
  if (!mathFrame && !chargeFrame && !field) return;
  const head = openingAmount(tokens, price, readUnit);
  if (!head && !mathFrame) return;

  // Only top-level stops delimit this clause. Both interpretations retain
  // the source extent of a quantity note or grouped operand.
  let clause = -1;
  if (head) {
    for (let i = head.end; i < tokens.length;) {
      const current = tokens.get(i);
      if (stop.test(current.value) && tokens.get(i + 1)?.space) clause = i;
      i = current.next;
    }
  }
  const noteAmount =
    chargeFrame && !mathFrame
      ? terminalAfterPriceNote(tokens, head, evidence)
      : undefined;
  const trailing =
    noteAmount ??
    (clause < 0 ? undefined : terminalAmount(tokens, body, clause));
  const reference =
    annotation &&
    (annotation !== "caption" ||
      resultCaption.test(tokens.get(math.end + 1)?.value ?? ""));
  const core = math.explicit && math.kind !== "partial";
  const formula = core && reference && noteAmount === undefined;

  if (mathFrame && formula && trailing === undefined)
    return { kind: "formula", start, end };
  if (!mathFrame && !formula && head && trailing !== undefined)
    return {
      kind: "amounts",
      leading: [start, start + 1 + tokens.get(head.amountEnd - 1).end],
      terminal: [start + 1 + trailing, end],
    };

  if (
    (mathFrame && core && head && trailing !== undefined) ||
    (chargeFrame && head && formula)
  ) {
    const boundary = mathFrame ? clause : math.end;
    const before = tokens.get(boundary);
    const after = tokens.get(boundary + 1);
    if (
      before &&
      after &&
      /^[ \t]+$/u.test(body.slice(before.end, after.start))
    )
      return {
        kind: "unresolved",
        start: start + 1 + before.end,
        end: start + 1 + after.start,
      };
  }

  // A scoped price can hand its next dollar to an independent formula.
  // The interval scanner must still observe a credible neighbor there.
  if (
    !mathFrame &&
    head &&
    opens &&
    trailing === undefined &&
    clause === head.end
  ) {
    const action = tokens.get(clause + 1);
    const argument = tokens.get(clause + 2);
    if (
      handoffAction.test(action?.value ?? "") &&
      argument?.kind === "group" &&
      argument.next === tokens.length
    )
      return { kind: "handoff" };
  }
}
