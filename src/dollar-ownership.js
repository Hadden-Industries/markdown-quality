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
export const resultCaption = /^(?:result|answer)$/iu;
const handoffAction = /^(?:use|evaluate|compute|solve)$/iu;
const stop = /^(?:[.!?。！？]+|…)$/u;

export function handoffAt(tokens, clause) {
  const action = tokens.get(clause + 1);
  const operand = tokens.get(clause + 2);
  const argument =
    operand?.kind === "name" ? tokens.get(operand.next) : operand;
  return (
    handoffAction.test(action?.value ?? "") &&
    argument?.kind === "group" &&
    argument.next === tokens.length
  );
}

export function isChargeFrame(prefix) {
  return charged.test(prefix);
}

function openingAmount(tokens, price, readUnit, ambiguousNoteEvidence) {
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
  if (qualifier?.kind === "group" && qualifier.space) {
    if (
      (!price.qualified || price.stop !== qualifier.next) &&
      !(
        qualifier.valid &&
        stop.test(tokens.get(qualifier.next)?.value ?? "") &&
        ambiguousNoteEvidence(qualifier.next)
      )
    )
      return;
    end = qualifier.next;
  }
  if (
    price.stop >= end &&
    (price.monetaryTotal || (rate && price.kind === "rate"))
  )
    end = price.stop;
  if (stop.test(tokens.get(end)?.value ?? "")) return { amountEnd, end, rate };
}

export function terminalAmount(tokens, body, clause) {
  const last = tokens.length - 1;
  const amount = last - Number(signs.has(tokens.get(last - 1)?.value));
  if (tokens.get(last)?.kind !== "number" || amount <= clause + 1) return;
  const token = tokens.get(amount);
  if (!token.space && !signs.has(token.value)) return;
  const verb = body.slice(tokens.get(clause + 1).start, token.start).trim();
  if (chargeAction.test(verb) || labeledAmount.test(verb)) return token.start;
}

// A completed price clause may own a later labelled amount. Its outer
// qualifier corroborates a rate, total or measure; a textual note can
// establish an amount on its own. A note consumes its own arithmetic.
function labelledPriceAmount(
  tokens,
  head,
  {
    math,
    price,
    annotation,
    equationNote,
    exteriorAmountQualifier,
    readNote,
    monetaryNote,
  },
) {
  if (
    !head ||
    (equationNote && math.poweredOperand && !price.monetaryTotal) ||
    (price.kind !== "price" && price.kind !== "rate") ||
    !price.qualified ||
    !["reference", "reference-phrase"].includes(annotation) ||
    head.end !== price.stop ||
    price.stop !== math.end ||
    price.right !== tokens.length - 1
  )
    return;
  const number = tokens.get(price.right);
  if (number?.kind !== "number" || !number.space) return;
  if (exteriorAmountQualifier && (price.rateUnit || price.monetaryTotal))
    return { start: number.start };
  const group = tokens.get(head.amountEnd);
  if (
    price.end !== head.amountEnd ||
    math.operators !== 0 ||
    math.equated ||
    group?.kind !== "group" ||
    !group.space ||
    group.next !== head.end
  )
    return;
  const note = readNote(group);
  if (
    (note === "measured" && exteriorAmountQualifier) ||
    (note === "text" && monetaryNote(group.next))
  )
    return { start: number.start, detailEnd: group.next };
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
    isProse,
    fusedNoteProse,
  } = evidence;
  const mathFrame = calculation.test(prefix);
  const chargeFrame = charged.test(prefix);
  if (!mathFrame && !chargeFrame && !field) return;
  const amountHost = (chargeFrame || field) && !mathFrame;
  // An unresolved group does not make the following gap editable.
  // Expose an independently fused clause, or yield to a real competing formula.
  const head = openingAmount(
    tokens,
    price,
    readUnit,
    (end) =>
      amountHost && (fusedNoteProse(end) || (opens && handoffAt(tokens, end))),
  );
  const surcharge =
    amountHost &&
    price.kind === "price" &&
    price.stop === math.end &&
    price.right &&
    !math.symbolic &&
    !math.qualifiedOperand &&
    !math.equated &&
    math.operators > 0;
  if (!head && !mathFrame && !surcharge) return;

  // Only top-level stops delimit this clause. Both interpretations retain
  // the source extent of a quantity note or grouped operand.
  let clause = -1;
  if (head || surcharge) {
    for (let i = head?.end ?? price.stop; i < tokens.length;) {
      const current = tokens.get(i);
      if (stop.test(current.value) && tokens.get(i + 1)?.space) clause = i;
      i = current.next;
    }
  }
  const labelledAmount =
    chargeFrame && !mathFrame
      ? labelledPriceAmount(tokens, head, evidence)
      : undefined;
  const trailing =
    labelledAmount?.start ??
    (clause < 0 ? undefined : terminalAmount(tokens, body, clause));
  const reference =
    annotation &&
    (annotation !== "caption" ||
      resultCaption.test(tokens.get(math.end + 1)?.value ?? ""));
  const core = math.explicit && math.kind !== "partial" && !isProse(math.end);
  const formula = core && reference && labelledAmount === undefined;
  if (surcharge && trailing !== undefined)
    return {
      kind: "amounts",
      leading: [start, start + 1 + tokens.get(price.end - 1).end],
      terminal: [start + 1 + trailing, end],
    };

  // The next candidate may claim a dollar after a price and a complete
  // calculation prompt. Its admissibility belongs to the interval scanner.
  if (
    head &&
    opens &&
    trailing === undefined &&
    clause === head.end &&
    handoffAt(tokens, clause)
  )
    return { kind: "handoff" };

  if (mathFrame && formula && trailing === undefined)
    return { kind: "formula", start, end };
  // A complete intervening sentence ends any dispute over the first
  // boundary. A hold must survive the independent edit on the next pass.
  const sameClause = clause === head?.end;
  if (head && trailing !== undefined && !formula && (!mathFrame || !sameClause))
    return {
      kind: "amounts",
      leading: [start, start + 1 + tokens.get(head.amountEnd - 1).end],
      terminal: [start + 1 + trailing, end],
      detailEnd: labelledAmount?.detailEnd,
    };
  if (
    sameClause &&
    ((mathFrame && core && head && trailing !== undefined) ||
      (chargeFrame &&
        head &&
        formula &&
        !(evidence.equationNote && math.poweredOperand) &&
        (!head.rate || price.rateUnit)))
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
}
