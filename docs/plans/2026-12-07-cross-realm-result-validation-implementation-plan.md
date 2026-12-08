# Fix cross-realm validation of Markdown Quality results

**Patch scope confirmed by the maintainer on 2026-12-07.**
The Jest producer fix and the cross-realm validator fix will ship together in one patch.
SLICE-001 lets a Jest caller pass the exact object returned by `runQuality` to `validateQualityResult`.
SLICE-002 lets the same validator accept a valid schema-6 report received from another JavaScript realm.

The inspected checkout was Markdown Quality 4.0.0 at `51f0c3b2d3fe24222b9ef7ef6a7ee480810232ad`.
The proposed HISEW route is **R2**.
The public validator helps decide which physical checks count as qualification evidence.
The Markdown Quality maintainer owns acceptance of the HISEW baseline before implementation.
An independent reviewer should verify that the fix admits valid reports and still rejects false evidence.

## What failed

On Windows x64, the public SDK checked `CODE_OF_CONDUCT.md` with a real document worker on Node 26.14.0.
The check completed with exit 0 and a completed document record in both plain Node and Jest 30.5.2.
The Jest probe used its Node test environment, native ES modules and the checkout’s public package entry point.
It called both SDK functions directly, with no serialization between them.

| Input to the checkout’s validator                                                            | Observed on the inspected revision                                                                                       |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Original report in plain Node                                                                | Returned the same object.                                                                                                |
| Original report in Jest                                                                      | Ajv rejected `/engine/build/cargoFeatures` at `const`. The SDK threw `INVALID_RESULT`.                                   |
| Same Jest report with only its engine copied into the test realm                             | Returned the supplied object. This isolates the reported incident.                                                       |
| Entire report parsed in a second `node:vm` context and passed directly to the host validator | Failed at the same schema constraint.                                                                                    |
| Engine objects from another realm with a validator-local feature array                       | Passed Ajv, then threw `RESULT_IDENTITY` with the correct installed digest values.                                       |
| Only `selection.files` or only `writtenPaths` allocated in another realm                     | Threw `INVALID_RESULT` for path order or write accounting. Foreign `expected.files` also failed in `admitCheckEvidence`. |

`analyzeOperation` constructs the result envelope before starting document analysis.
`createInitialQualityResult` clones the frozen engine identity there.
In Jest the feature list was a genuine array with a different prototype from the test realm’s array prototype.
This identifies a coordinator-side defect even when a worker completes successfully.
[Operation entry](../../src/operation.js) · [Result construction](../../src/result-construction.js) · [Jest realm issue](https://github.com/jestjs/jest/issues/2549)

The shipped schema uses draft 7, which compares arrays by position and objects by their members regardless of key order.
The installed Ajv 8.20.0 implements a composite `const` with fast-deep-equal 3.1.3, which checks constructors first.
The SDK then uses Node’s prototype-sensitive `isDeepStrictEqual`.
The option to skip prototypes arrived in Node 24.9.0, above the package floor of 22.13.0.
[Draft 7 instance equality, §4.2.3](https://json-schema.org/draft-07/draft-handrews-json-schema-01) · [Ajv constant validation](https://github.com/ajv-validator/ajv/blob/v8.20.0/lib/vocabularies/validation/const.ts) · [Equality implementation](https://github.com/epoberezkin/fast-deep-equal/blob/v3.1.3/src/index.jst) · [Node equality semantics](https://nodejs.org/api/util.html#utilisdeepstrictequalval1-val2-options) · [Runtime policy](../../assets/node-support.json)

## Contract for the repair

- **REQ-01.**
  A worker check validates directly in Jest.
  Each result owns its engine data and feature array.
- **REQ-02.**
  The schema and SDK accept JSON records and arrays from any realm.
  The SDK returns its original argument.
- **REQ-03.**
  Enforce the schema, installed identity, request, ordered paths and write evidence with existing error codes.

The CLI validates the in-memory report before writing JSON.
`executeQualityRequest` validates the report it parsed from child output.
The qualification runner passes the result to `admitCheckEvidence` before accepting it as a physical check.
[CLI](../../src/cli.js) · [Bounded execution](../../src/execution.js) · [Qualification runner](../../src/qualification-runner.js)

Validate the raw input before inspecting semantic relationships.
An observed counterexample rules out stringifying the caller’s report as a validation strategy.
An unexpected enumerable property with the value `undefined` produced `INVALID_RESULT`.
A JSON round trip dropped the property and the copy passed.
The same distinction matters when a caller supplies a `toJSON` method.
OwlAPI’s existing round trip exercises the serialized consumer contract and can stay.
[Public SDK contract](../consumer-guide.md) · [Evidence admission contract](../centralized-contracts.md) · [JSON serialization behavior](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify)

## SLICE-001. Return a result that validates directly in Jest

**DEC-01** uses the frozen, manifest-derived `snapperEngineIdentity` as the sole source of values.
Encode that small trusted value once when the module loads.
Parse it with the producer’s `JSON.parse` for each new report.
This gives each report fresh objects and a fresh array while keeping one manifest field list.
The copy has fixed cost per report, independent of document count or content size.
The predicted edits are `src/result-construction.js` and `test/result-validation.test.js`.
[Manifest projection and freeze](../../src/snapper-tool.js) · [Existing result tests](../../test/result-validation.test.js)

**AC-01 covers REQ-01 in the Jest host environment.**
Use an ESM Jest consumer with the Node test environment and Node’s `--experimental-vm-modules` flag.
Import both functions from the package root and put one clean, selected file at `a.md` in the fixture root.

```js
const raw = await runQuality({ root, mode: "check", files: ["a.md"] });
assert.equal(raw.exitCode, 0);
assert.equal(raw.documentResults[0].analysisStatus, "completed");
assert.strictEqual(validateQualityResult(raw), raw);
```

In an isolated Node test, model the runner’s clone by allocating the trusted identity in a second `node:vm` realm.
Delegate other clone calls to Node and run the real worker and validator.
Verify that this test fails on the original revision.
Replay the direct call in Jest using its real host clone.
Mutating one returned engine’s feature list must leave a second result and the installed identity intact.
Functions imported from the host still execute in their original realm when a VM calls them.
Prove that the fixture crosses realms by checking the prototype of a control array.

## SLICE-002. Validate foreign reports by their JSON values

**DEC-02** expresses the existing feature rule with draft-7 array keywords.
Set `type` to `array`, both length bounds to one, and `items.const` to the string `wasm`.
A strict Ajv probe with foreign inputs accepted `["wasm"]` and rejected an empty array, two entries, `["native"]` and the scalar `"wasm"`.
This is the same draft-7 wire contract.
[Draft 7 array and constant constraints](https://json-schema.org/draft-07/draft-handrews-json-schema-validation-01)

Change the owning declaration in `src/snapper-tool.js`.
Run `node scripts/generate-schemas.js --write` to regenerate `schemas/result.schema.json` and `schemas/execution.schema.json`.
The execution generator embeds the declaration in both `engine` and `trustedProducer.engine`.
Update `scripts/ci-consumer.js` in the same slice.
Its dependency-free reader handles constants and patterned strings, then assumes an object schema.
Add the emitted array keywords and keep its refusal of unexpected keywords.
Exercise the consumer-evidence check with valid and malformed feature lists.
This keeps the standalone schema export, SDK and release reader in agreement.
[Schema generator](../../scripts/generate-schemas.js) · [CI consumer](../../scripts/ci-consumer.js) · [CI consumer regressions](../../test/ci-lane.test.js)

**DEC-03** retains strict Ajv validation of the original report as the first gate.
In `src/result-validation.js`, walk the small, trusted installed identity to compare the admitted engine.
Require the same own keys, exact scalar values and ordered array entries at each level.
Use `Array.isArray`, length and indexed equality for ordered lists.
Preserve refusal of unexpected enumerable members on compared arrays.
Cover logical selection, document-result order and confirmed writes.
In `admitCheckEvidence`, also require an array for `expected.files` when supplied and compare it in order.
Keep the existing selection indexes and linear path comparisons.
The repository’s `canonicalJson` serves a different contract and rejects foreign object prototypes.
[Result and evidence validators](../../src/result-validation.js) · [Identity encoding](../../src/contracts.js)

**AC-02 and AC-03 cover REQ-02 and REQ-03.**
Extend `test/result-validation.test.js` and the existing schema or CI tests at their owning boundaries.

| Case                                                                                                                                                                                    | Required observation                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parse a real check report with the VM’s own `JSON.parse`. Keep that object in its originating realm and pass it directly to the host. Also transplant just one path array at a time.    | Prove different array prototypes with `Array.isArray` true. Strict Ajv compiled independently from the exported schema accepts the report. The SDK returns the exact input object. |
| Reorder engine object keys, then separately change a validly formed WASM digest or the expected logical request ID.                                                                     | Key order passes. A different digest or admitted request ID throws `RESULT_IDENTITY`. An early failure before document admission retains its original error.                       |
| Supply empty, extra or wrong features, a missing engine field, an unexpected enumerable key valued `undefined`, or an invalid report with a `toJSON` method that would hide the defect. | The original is refused with `INVALID_RESULT`. Validation never relies on the serialization hook.                                                                                  |
| Vary document order, written paths and the expected physical selection independently. Include a valid logical report and a valid physical repair.                                       | Equal ordered arrays pass across realms. A real order, selection or write mismatch throws `INVALID_RESULT`. Repair and logical reports still fail check-evidence admission.        |

Use the installed manifest, fixture file paths, known writes and draft-7 rules as independent expectations.
Also add an enumerable named property to an otherwise correct feature array.
The installed Ajv accepts its indexed contents, but the SDK must still reject the extra member with `RESULT_IDENTITY`.
Keep the shared schema, its projections and the dependency-free reader in one change.
Apply this slice after SLICE-001 because both use the same result regression suite.

## Verification, delivery and recovery

The first command covers SLICE-001.
Run all four against the candidate containing both slices.
Use that same candidate for the existing source and qualification lanes.
These commands are planned implementation checks.
The observations above came from separate planning probes.

```sh
node --test test/result-validation.test.js test/snapper-wasm-v4.test.js
node scripts/generate-schemas.js --check
node --test test/generated-contracts.test.js test/ci-lane.test.js
node --test test/execution.test.js test/report-comparison.test.js
```

The independent reviewer should replay the raw Jest call against the candidate package.
Verify the returned reference and the refusal of a schema-valid altered digest.
Use the existing Node 22, 24 and 26 Windows/Linux qualification policy for release evidence.
The existing large-report test covers late path contradictions at 3,000, 6,000 and 12,000 entries.
The design adds no report-sized serialization or production telemetry.
[Runtime qualification](../support-and-release.md) · [Test and release checks](../../CONTRIBUTING.md)

The release policy permits compatible repairs in a patch.
The patch uses result schema 6 and execution schema 3.
Existing serialized reports and OwlAPI’s consumer test need no migration or backfill.
Historical report comparison continues to use the schema supplied with each capture.
[Public contract and versioning policy](../support-and-release.md#compatibility-and-versioning)

Hold the candidate if a valid report fails, a false identity passes or the offline reader disagrees with the schema.
Before publication the maintainer can withdraw the combined candidate and revert both slices together.
Include the generated schemas and their CI reader in that rollback.
After publication consumers can restore their previous package and lock while the maintainer prepares a corrected patch.
OwlAPI’s existing test still works with its previous pin.
Revisit the affected slice if the base changes the shared schema, engine field types, validator or Node floor.
