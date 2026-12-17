// SPDX-License-Identifier: AGPL-3.0-only
// Source segments and actions are authored independently of both readers.
// Offsets are UTF-16 indices, with the exclusive end past the closing sign.
function formula(id, before, literal, after, blocked) {
  const input = before + literal + after + "\n";
  return {
    id,
    input,
    target: input,
    blocked,
    spans: [[before.length, before.length + literal.length]],
  };
}

function price(id, source, replacement) {
  return {
    id,
    input: source + "\n",
    target: (replacement ?? source) + "\n",
    blocked: replacement === undefined,
    spans: [],
  };
}

// Public observations from the review of 2d7d0d0. A blocked edit
// must report the attached sentence on line one and leave all bytes alone.
export const dollarCases = [
  formula("01", "Compute ", "$2 + 3!  +  x^2. Case 2$", ".", false),
  formula("02a", "Compute ", "$2|x:(y+1)|  =  4. Case 2$", ".", false),
  formula("02b", "Compute ", "$2|a:b!|  ≡  1 mod 5$", ".", false),
  formula(
    "03",
    "Use ",
    "$2  +  ln x. See f(x)$",
    "m/s^2. Alpha!Beta. I paid 5$.",
    true,
  ),
  formula(
    "04",
    "It costs $10/month. Alpha!Beta. Solve (",
    "$sin  2x  =  0$",
    ").",
    true,
  ),
  formula(
    "05",
    "It costs $10/month. Alpha!Beta. Use (",
    "$f(x)→∞$",
    ").",
    true,
  ),
  formula(
    "06a",
    "It costs $10/month. Alpha!Beta. Use x=",
    "$a/b(x) = c mod 5$",
    ".",
    true,
  ),
  formula(
    "06b",
    "It costs $10/month. Alpha!Beta. Use x=",
    "$a / b mod 5$",
    ".",
    true,
  ),
  price("07a", "Price: $10 | Delivery: 3-5 days. Alpha!Beta. I paid 5$."),
  price("07b", "Price: $10 | Stock: <=5. Alpha!Beta. I paid 5$."),
  price("08", "Price: $10 (includes fee(s)). Alpha!Beta. I paid 5$."),
  price("09", "It costs $10/month. Alpha!Beta. 5$ per order."),
  price("10", "Price: $10 | Note: Alpha!Beta | Discount -5$."),
  price("11a", "Only $10/month! Save 5$.", "Only $10/month!\nSave 5$."),
  price("11b", "Price: $10k | Promo: Hurry!Sale ends today! Save 500$."),
];

export function* expressionDerivations() {
  for (const atom of ["x", "2x", "f(x)", "\\sqrt{3}"])
    for (const wrap of [
      (x) => x,
      (x) => "(" + x + " + 1)",
      (x) => "((" + x + " + 1)/2)",
    ])
      for (const postfix of ["", "!", "^2"]) {
        const term = wrap(atom) + postfix;
        for (const [family, body] of [
          ["addition", "2 + 3!  +  " + term + ". Case 2"],
          ["conditional", "2|r:" + term + "|  =  4. Case 2"],
          ["sine", "sin  " + term + "  =  0"],
          ["ratio", "a / " + term + "  ≡  1 mod 5"],
          ["limit", term + "→∞"],
        ])
          yield { family, expression: "$" + body + "$" };
      }
}

// Construct terms from supported operations. Every result has a known
// expression and an unrelated attached sentence outside that expression.
export function* expressionCases() {
  const contexts = [
    ["Rate $5/h. Alpha!Beta. Use (", ")."],
    ["Price $5 (tax included). Alpha!Beta. Solve x=", "."],
    ["Use ", "m/s^2. Alpha!Beta. Total: 5$."],
    ["Use ", "m/s² for .50$. Alpha!Beta."],
  ];
  let id = 0;
  for (const { expression } of expressionDerivations())
    for (const [before, after] of contexts)
      yield formula("term-" + id++, before, expression, after, true);
}
export function* monetaryCases() {
  let id = 0;
  for (const amount of ["$12", "$.50", "$-10.00", "$10k"])
    for (const detail of [
      "/month",
      " (includes fee(s))",
      " | Delivery: 3-5 days",
      " | Stock: <=5",
      " | Unit\tprice: 4",
      " (incl. tax)",
    ])
      for (const suffix of [
        "I paid 5$.",
        "Total: .50$.",
        "5$ per order.",
        "Save -5$.",
      ])
        yield price(
          "amount-" + id++,
          "Price: " + amount + detail + ". Alpha!Beta. " + suffix,
        );
}

// Independent mixed controls. Keep the fixture text and targets stable
// when changing the generated cross-product.
export const mixedCases = [
  formula(
    "dollar-mixed/compound",
    "Pay $10/day. Alpha!Beta. Use (",
    "$g(2x)^3  →  ∞$",
    ").",
    true,
  ),
  formula(
    "dollar-mixed/group",
    "Define ",
    "$2|x:(t+1)!|  =  4. Case 2$",
    "m/s^3. Alpha!Beta. I paid 5$.",
    true,
  ),
  formula(
    "dollar-mixed/application",
    "Rate $5/h. Alpha!Beta. Use ",
    "$a/f(2x)  ≡  c mod 5$",
    ".",
    true,
  ),
  formula(
    "dollar-mixed/coefficient",
    "Use ",
    "$sin  3y  =  0$",
    "m/s². Alpha!Beta. Total: 3$.",
    true,
  ),
  formula(
    "dollar-mixed/postfix",
    "Compute ",
    "$4 + n!  +  z^3. Case 4$",
    ".",
    false,
  ),
  price(
    "dollar-mixed/column",
    "Price: $5 | Stock: >=10. Alpha!Beta. Total: 3$.",
  ),
  price("dollar-mixed/discount", "Price: $15 | Note: Alpha!Beta | Rebate -2$."),
  price(
    "dollar-mixed/imperative",
    "Only $5/day! Save 2$.",
    "Only $5/day!\nSave 2$.",
  ),
];
