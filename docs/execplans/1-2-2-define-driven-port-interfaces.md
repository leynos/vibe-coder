# Define the driven-port interfaces (roadmap 1.2.2)

This ExecPlan (execution plan) is a living document. The sections `Constraints`,
`Tolerances`, `Risks`, `Progress`, `Surprises & Discoveries`, `Decision Log`,
and `Outcomes & Retrospective` must be kept up to date as work proceeds.

Status: COMPLETE

## Purpose / big picture

Vibe Coder has a compilable hexagonal source tree (roadmap 1.2.1) but no
contracts that connect the simulation core to the outside world. This plan
defines the six **driven ports** — the interfaces the domain requires from
infrastructure — so that every later task (in-memory stubs 1.2.3, the seeded
random source 1.3.3, the Dexie repository 1.4.x, the audio bus 7.2.x, the asset
loader 8.3.x, self-play telemetry) converges on one stable set of seams instead
of reworking interfaces repeatedly.

The six ports are `GameStateRepository`, `Clock`, `RandomSource`,
`AudioEventSink`, `AssetCatalogue`, and `TelemetrySink`. They live in
`src/domain/ports/` per HLD §"Module layout" and
`docs/adrs/adr-0002-adopt-hexagonal-architecture-for-domain-boundaries.md`
§"Decision outcome".

What an observer can verify after this change:

1. `bun check:types` compiles all six port files and their supporting value
   types under strict TypeScript.
2. `bun run lint:imports` reports no boundary violation, and a new guard proves
   no file under `src/domain/ports/` or `src/domain/model/` imports an adapter,
   an application module, or any third-party runtime package.
3. `bun test` passes a new suite that (a) proves each port is *implementable*
   (a trivial in-line fake satisfies it), (b) proves the barrel re-exports all
   six ports, (c) pins the strict-mode behaviours the ports depend on, and (d)
   proves the placeholder-honesty guard fires when a placeholder is made
   permissive or left behind.
4. `bun ff` (the full-fidelity gate: lint, types, unit, a11y, semantic lints,
   e2e) succeeds with no errors, failures, or violations.

This slice writes **no simulation equations and no runtime behaviour**. It is a
types-and-tooling change only.

## Constraints

Hard invariants. Violation requires escalation, not a workaround.

- **Boundary purity.** Files under `src/domain/ports/` and `src/domain/model/`
  must not import from `src/application/`, `src/adapters/`, `src/app/`, any
  browser API (React, React DOM, Dexie, Web Audio, IndexedDB, Canvas,
  service-worker APIs), or any third-party runtime package. Type-only imports
  must stay within `src/domain/`. Enforced by `bun run lint:imports` (extended)
  and Biome `noRestrictedImports`.
- **Ports contain only types.** Each port file contains only `interface`,
  `type`, and type-alias declarations — no classes, functions, constants, or
  runtime values. (Branded-type *constructors* are runtime helpers and belong in
  `src/domain/model/`, not in port files.)
- **No new dependencies.** Do not add `neverthrow`, `pure-rand`,
  `zod`/`valibot`, or any package. `pure-rand` is prior-art *inspiration* for
  the immutable RNG shape only; it must never be imported into domain code
  (ADR-005 §"Property-test separation").
- **Determinism contracts hold.** `RandomSource` must be a pure, immutable,
  snapshot-serializable contract consistent with the accepted sfc32 PRNG
  (ADR-005). `Clock` must not be reachable from the pure tick.
- **Roadmap placement is fixed.** All six interfaces live in
  `src/domain/ports/`, one file per port, per the explicit roadmap 1.2.2
  instruction and HLD §"Module layout".
- **Do not pre-empt task 1.3.1.** The rich domain aggregates (`RunState`,
  `Resources`, `TechDebtVector`, `AllocationPolicy`, `EthicsPolicy`,
  `AlignmentState`, `ProgressionState`, `UnlockLedger`, `ParameterPack`) are
  owned by roadmap 1.3.1 and its Valibot work. This plan introduces only
  *opaque, un-constructable placeholders* for the aggregates the ports must
  reference; it must not define their real shape.
- **`bun ff` must pass fully.** No errors, failures, or violations.
  Non-negotiable.

## Tolerances (exception triggers)

Stop and escalate when any of these is breached:

- **Scope.** If implementation requires touching more than ~20 files or more
  than ~700 net lines (production + tests + tooling), stop and escalate.
- **Dependencies.** If any task seems to require a new runtime or dev
  dependency, stop and escalate.
- **Interface conflict.** If a port signature cannot be expressed without either
  (a) importing an adapter/browser type, or (b) leaking a storage detail (Dexie
  compound keys, schema-version integers, IndexedDB cursors) into the domain,
  stop and escalate.
- **Aggregate ownership.** If compiling a port appears to require defining the
  *real* shape of a 1.3.1 aggregate (more than an opaque brand), stop and
  escalate — that is 1.3.1's work.
- **Iterations.** If `bun ff` still fails after 5 focused attempts on the same
  milestone, stop and escalate.
- **CodeRabbit.** If a CodeRabbit review raises a concern that cannot be
  resolved without exceeding another tolerance, stop and escalate.

## Risks

- Risk: A permissive placeholder aggregate (`type RunState = unknown` /
  `Record<string, unknown>` / `{}`) lets downstream code compile against a lie,
  detonating when 1.3.1 lands the real shape. Severity: high. Likelihood:
  medium. Mitigation: placeholders are **opaque branded dead-ends**
  (`{ readonly __placeholder: "RunState@1.3.1" }`); a new guard bans
  `any`/`unknown`/bare `Record<string, unknown>` as types in `domain/model` and
  `domain/ports`.
- Risk: Placeholders silently survive into production because `@placeholder`
  is just a comment that nothing enforces. Severity: high. Likelihood: medium.
  Mitigation: a marker-budget guard (`scripts/check-domain-placeholders.ts`)
  counts markers against a checked-in budget and validates their format; each
  downstream task must drive its markers to zero. A forward-reference is added
  to roadmap 1.3.1's success criteria.
- Risk: The import-boundary guard's package ban is an allow-list-by-omission, so
  a port could import an arbitrary npm package (e.g. `pure-rand`) and pass.
  Severity: high. Likelihood: low. Mitigation: extend the guard so
  `domain/ports` and `domain/model` permit no external-package imports at all.
- Risk: `GameStateRepository` is shaped from intuition rather than ADR-004,
  causing rework when the Dexie adapter (1.4.x) lands. Severity: medium.
  Likelihood: medium. Mitigation: shape it from ADR-004; segregate into
  `RunIndex` / `SnapshotStore` / `EventLog`; keep only domain concepts (run id,
  tick index, monotonic sequence, opaque snapshot, `since(sequence)` cursor);
  write a compile-only contract test proving "save snapshot → append events →
  load latest → replay since N" is expressible without storage vocabulary.
- Risk: Strict-mode flags (`verbatimModuleSyntax`, `isolatedModules`,
  `exactOptionalPropertyTypes`) break a "trivial" types-only file in
  non-obvious ways. Severity: low. Likelihood: medium. Mitigation: mandate
  `export type`/`import type` in all new files and barrels; add a test that pins
  `exactOptionalPropertyTypes` behaviour.
- Risk: A `ports → model → ports` import cycle if shared value types are placed
  in `ports/`. Severity: medium. Likelihood: low. Mitigation: branded
  primitives, `RandomSourceSnapshot`, `AudioEvent`, and all cross-cutting value
  types live in `domain/model/`; ports depend on model, never the reverse.

## Progress

- [x] M0. Tooling guardrails: placeholder-honesty guard + import-guard
  extension, with their own unit tests. (red → green)
- [x] M1. Domain model seam: branded primitives + constructors,
  `RandomSourceSnapshot`, `AudioEvent` tag union, opaque aggregate
  placeholders, model barrel. (red → green)
- [x] M2. The six port interfaces + `Flushable` capability + ports barrel, with
  implementability, barrel, and strict-mode tests. (red → green)
- [x] M3. Documentation: amend ADR-002 with resolved port-contract decisions;
  update `docs/developers-guide.md` port conventions; confirm
  `docs/users-guide.md` needs no change. Add forward-reference to roadmap 1.3.1.
- [x] M4. Full `bun ff` green; `coderabbit review --agent` clean; finalize plan
  status and outcomes.

(Timestamps to be filled in during execution.)

M0 evidence (2026-12-16):

- Red: `bun test tests/check-domain-placeholders.test.ts` failed with
  `Cannot find module '../scripts/check-domain-placeholders'` — the exact
  expected reason (guard absent).
- Green: 21 tests pass after adding `scripts/check-domain-placeholders.ts`.
- The guard is AST-based (TypeScript compiler API), so `unknown` in a comment
  or string does not trigger it.
- Import hygiene landed in the new guard rather than in
  `scripts/import-boundaries.ts`: the new script needs a "type-only" concept
  and a "stays inside `src/domain`" concept that the layer checker does not
  model, and the plan permits either home provided `bun ff` runs it.
- The marker budget starts at 0 and rises with M1's placeholders.

M1 evidence (2026-12-16):

- Red: `bun test tests/domain-model-seams.test.ts` failed with
  `Cannot find module '@domain/model/branded'`.
- Green: 11 tests pass; `bun check:types` is clean, which is the real
  assertion for the `@ts-expect-error` cases — a stale directive would be a
  compile error.
- The guard caught a `@placeholder:` word inside its own prose during M1 and
  failed; the prose was reworded rather than the guard loosened.
- Marker budget set to 6: five aggregate placeholders plus the `AudioEvent`
  payload marker.
- Deliberate-red check for acceptance: replacing the `RunState` placeholder with
  `unknown` made `bun run lint:domain-placeholders` exit 1; the file was then
  restored.

M2 evidence (2026-12-16):

- Red: `bun test tests/domain-ports.contract.test.ts` failed to resolve the
  barrel exports
  (`Module '"@domain/ports"' has no exported member 'AssetCatalogue'`, and the
  rest).
- Green: 14 contract tests pass; full suite is 163 tests across 22 files.
- `bun check:types` is clean, so the strict-mode pins hold: both
  `@ts-expect-error` directives in the "strict-mode pins" suite are live,
  meaning `exactOptionalPropertyTypes` and `strictFunctionTypes` contravariance
  are genuinely enforced.
- Acceptance check: appending `import type { RNG } from "pure-rand"` to
  `src/domain/ports/clock.ts` made `bun run lint:domain-placeholders` exit 1
  with `imports third-party package "pure-rand"`; appending
  `import { db } from "dexie"` made Biome's `noRestrictedImports` fail with
  `Domain must not import Dexie`. Both files were restored afterwards.
- Refactor: `scripts/check-domain-placeholders.ts` reached 429 lines, over the
  repository's 400-line limit, so the rules moved to
  `scripts/domain-placeholder-rules.ts` (314 lines). The CLI is now 117 lines
  and re-exports the rules for its tests.

M3 evidence (2026-12-16):

- `docs/adrs/adr-0002-...md` gained `## Resolved port-contract decisions`
  after the existing sketch; the sketch itself is untouched, and the
  no-`Result` divergence is called out as a divergence from it.
- `docs/developers-guide.md` §"Defining a port" now shows the segregated
  property-style `RunIndex` plus the intersection, with the
  `strictFunctionTypes` rationale, and the "A port must" list gained the
  no-third-party-runtime-import rule. A new
  `### Placeholder types and the 1.3.x seam` subsection follows the in-memory
  stubs subsection.
- `docs/users-guide.md` confirmed unchanged: it is entirely player-facing and
  names no port. Recorded in the Decision Log.
- `docs/roadmap.md` item 1.3.1 gained the forward-reference requiring zero
  `@placeholder:1.3.1` markers and a reduced `PLACEHOLDER_BUDGET`.

M4 evidence (2026-12-16):

- `bun ff` ran to completion with no `exited with code` failure: 163 unit tests
  pass, the a11y suite passes 2/2, semgrep reports 0 findings, Biome is clean,
  and `lint:imports` and `lint:domain-placeholders` both report 0 violations.
  Log: `/tmp/ff-vibe-coder-1-2-2-define-driven-port-interfaces.out`.
- E2E prerequisite on this Rocky host: `scripts/e2e.sh` dispatches to
  `scripts/e2e-container.sh`, which needs a dev server already listening on
  `http://localhost:5173` and does not start one. `bun ff` therefore fails at
  `test:e2e` unless a server is running. With `bun run dev -- --port 5173`
  running, the Playwright container passes.
- CodeRabbit CLI review (9 findings, all verified against the code before
  acting; all valid, all fixed):
  1. `import-type` expressions (`typeof import("pure-rand")`) bypassed the
     import-hygiene rule. The visitor now also inspects `ImportTypeNode`.
  2. A default value import with type-only named bindings was treated as
     type-only. `isTypeOnlyImport` now checks `clause.name`.
  3. `VALID_MARKER` had no end boundary, so `@placeholder:1.3.1abc` matched its
     numeric prefix and was counted as valid. Added a `(?![\w.-])` lookahead.
  4. The placeholder header over-claimed: `{ __placeholder: "RunState@1.3.1" }`
     did compile. The marker key is now an unexported `unique symbol`, so no
     external object literal can forge a placeholder. The `keyof` assertion was
     replaced by a compile-fail literal test and a "no string keys" check.
  5. `game-state-repository.ts`'s example called `latest.sequence`, a field the
     contract does not have. The example now handles `undefined` and sources the
     cursor from the caller.
  6. `tests/domain-model-seams.test.ts` imported leaf modules, so a dropped
     barrel export went unnoticed. Seam types are now imported from
     `@domain/model`; removing the `RunState` re-export was confirmed to break
     the typecheck.
  7. Oxford spelling (`-ise` to `-ize`) in the ADR, the plan, and two port
     comments (covering the eighth finding's line range).
  8. Missing `@example` blocks on the rule helpers, against the project's
     documentation convention.
- Verified-and-rejected: none. Every finding reproduced against the code.
- CodeRabbit round 2 (6 findings, all reproduced, all fixed):
  1. Runtime `import()` calls escaped the import rule. `CallExpression` with an
     `ImportKeyword` callee is now rejected, including computed arguments.
  2. A `@domain/` alias could still traverse out (`@domain/../../scripts/x`).
     Alias specifiers now go through the same containment check as relative
     ones.
  3. Empty named clauses (`import {} from "x"`) passed as type-only because
     `every` is vacuously true; `verbatimModuleSyntax` keeps them at runtime.
     Both the import and export paths now require at least one specifier.
  4. `eventsSince` is inclusive but the docs said to resume from the last
     handled sequence, which would replay one event. The docs and example now
     use the next unprocessed sequence.
  5. The contravariance test used a local type, so method syntax on the real
     `AudioEventSink` would not have been caught. It now assigns against the
     exported port; switching `emit` to method syntax was confirmed to make the
     `@ts-expect-error` unused.
  6. Constructor tests only checked arity, so a constant-returning constructor
     passed. They are now a table asserting each returns its input; making
     `seed` return a constant was confirmed to fail.
- CodeRabbit round 3 (6 findings, all reproduced, all fixed):
  1. **Major, and a genuine contract gap.** `RunSnapshot` recorded no event
     sequence, so a caller that restarted could not tell how far the snapshot
     had replayed; replaying from zero would reapply events. `RunSnapshot` now
     carries `lastAppliedSequence`, making the cursor durable.
  2. Inline type specifiers (`import { type Seed }`) passed as type-only.
     Emitting with `verbatimModuleSyntax` was checked directly and produces
     `import {} from "./branded";`, so only the statement-level `import type` /
     `export type` is now accepted.
  3. `import type X = require("typescript")` bypassed every branch;
     `ImportEqualsDeclaration` is now inspected.
  4. The discovery glob covered only `.ts`, so a `.tsx`/`.mts`/`.cts` file could
     escape the rules. The glob now covers all four and a filesystem-discovery
     test asserts it.
  5. `domain-placeholder-rules.ts` had grown to 421 lines. Import hygiene moved
     to `scripts/domain-import-hygiene.ts`, and the shared finding type to
     `scripts/placeholder-violation.ts`; every module is now under 200 lines.
  6. The plan had an unwrapped architecture bullet and a `7-8.` list item that
     is not valid ordered-list syntax.
- `src/domain/ports/game-state-repository.ts` contract change is a deliberate
  widening of the seam before any adapter exists. Recorded in the Decision Log.
- CodeRabbit round 4 (7 findings, all reproduced, all fixed):
  1. `require("x")` and `import.meta.require("x")` bypassed the import rule;
     Bun serves `require` inside ESM, so that route was open. Both callee shapes
     are now rejected.
  2. A `.tsx` file was parsed with the TS grammar, producing recovery
     diagnostics; verified by parsing a JSX file both ways. The parser now uses
     the existing `getScriptKind` helper.
  3. The replay cursor contract did not say whether `sequence` is per-run or
     per-tick, nor what a fresh run stores. Both are now stated: run-unique and
     monotonic, `0` is the empty-log sentinel, the first event is `1`.
  4. The `exactOptionalPropertyTypes` pin implied the runtime assertions proved
     the flag; `bun test` does not type-check, so the comment now says
     `check:types` is the enforcement.
  5. The constructor table called every constructor through a union of function
     types, which intersects parameters and hides signature changes. Replaced
     with one direct test per constructor.
  6. A worktree path made a plan paragraph exceed 80 columns; moved to a code
     block.
  7. The contract test file is under the size limit now; noted for 1.2.3, when
     the stubs can share the fakes.
- CodeRabbit round 5 (6 findings, all reproduced, all fixed):
  1. `import.meta["require"]("x")` reached the final `false` branch, so the
     element-access form of the same loader was missed.
  2. The plan's own target-state examples still showed the old, constructable
     `__placeholder` string key and a `RunSnapshot` without
     `lastAppliedSequence`; both were brought in line with the implementation.
  3. The constructor tests compared `seed(42)` with a second `seed(42)` call,
     which passes for a constructor returning a constant. Each now unwraps the
     result and compares against the raw input.
  4. The repository contract test replayed from sequence 1 while the snapshot
     claimed `lastAppliedSequence: 5`, accepting an incorrect recovery cursor.
     Events now continue past 5 and the cursor is derived as
     `lastAppliedSequence + 1`.
  5. `tests/check-domain-placeholders.test.ts` reached 434 lines. The CLI and
     discovery suites moved to
     `tests/check-domain-placeholder-cli.test.ts`; both files are now under 400.
  6. (Same as 3; the review listed it once with a line range.)
- CodeRabbit round 6 (3 findings, all reproduced, all fixed):
  1. A parenthesized callee, `(require)("x")`, bypassed loader detection. The
     check now unwraps `ParenthesizedExpression`.
  2. Loader detection was receiver-blind, so an ordinary `rules.require(true)`
     was wrongly flagged. Only `require` on `import.meta`, `module`,
     `globalThis`, or `global` now counts. `import.meta` is a `MetaProperty`
     node rather than a property chain, which the receiver test had to handle.
  3. The replay fixture held no already-applied event, so replaying from
     `lastAppliedSequence` instead of `lastAppliedSequence + 1` still passed.
     Sequence 5 is now in the log; the off-by-one was confirmed to fail.
- CodeRabbit round 15 (4 findings, all fixed):
  1. Parameter destructuring (`function f({ require: g } = import.meta)`) and a
     receiver alias (`const r = import.meta; r.require(...)`) bypassed the
     guard. Rather than chase aliases syntactically — unbounded — the rule now
     rejects `import.meta` itself wherever it appears. Pure domain code has no
     legitimate use for it, and rejecting the root closes every alias at once.
  2. Overlapping rules reported one expression twice. Findings are deduplicated
     by path, line, column, and message, and the nested access is suppressed
     where the meta-property already reports it.
  3. The developer guide's `GameStateRepository` snippet referenced undefined
     `SnapshotStore`/`EventLog`; it now names their source and imports.
  4. `findImportHygieneViolations` was flagged for complexity; the route
     handling is documented per branch, and the loader logic it used to inline
     now lives in `domain-runtime-loader.ts`.
- Verified against 35 distinct loader routes in one pass after these changes:
  27 rejected, 8 accepted, all correct.
- CodeRabbit round 14 (2 findings, both fixed by closing the category):
  1. A destructuring default (`{ load = require }`, `[load = require]`) was
     exempted as a "name" because its parent is a `BindingElement`.
  2. Assignment destructuring (`({ require: load } = import.meta)`) was not
     covered, because its left side is an object literal, not a binding pattern.
  Both are the same category: extracting the loader through a pattern. Rather
  than add a third key shape, the rule now classifies the *pattern* against a
  loader receiver, for declaration and assignment forms alike, and exempts only
  a binding element's actual name or key. Verified across all seven
  destructuring routes.
- CodeRabbit round 13 (5 findings, all fixed):
  1. The scan omitted hidden files and directories, so `.hidden.ts` with
     `unknown` was skipped entirely. The glob now sets `dot: true`, with a
     discovery test for a hidden file and a hidden directory.
  2. Two directive branches used `as unknown as ts.Node` to fabricate a node for
     its position. A `recordAt(position)` helper replaced both casts.
  3. Destructuring a loader receiver (`{ "require": load } = import.meta`)
     bypassed the guard; the binding pattern is now classified as a whole, while
     destructuring a local object stays accepted.
  4. The plan's gate block ran with `pipefail` but not `errexit`, so a failed
     check could be followed by successful ones. `set -e` was added.
  5. Missing regression fixtures for bare imports, `export *`, and value
     `import =`: the guard already rejects them, so the fixtures now pin it.
- CodeRabbit round 12 (4 findings: `require["bind"]`, class-field and accessor
  names, and an evaluated class base). Rather than patch a twelfth shape, the
  loader rule was replaced outright with the total form recorded below. All
  four findings, plus the eleven rounds' worth of shapes, are now handled by
  one predicate. Verified against 27 distinct routes in a single pass: 18 must
  be rejected, 9 must be accepted, all correct.
- Decision: the **scope tolerance was breached** and the breach is recorded
  here rather than treated as if it had not happened. Rationale: the plan's
  Tolerances set "~20 files or ~700 net lines" before escalation. The delivered
  change is 29 non-plan files and roughly 3,400 net lines. Three causes, all
  recorded above: (a) the CodeRabbit review found a genuine, unbounded class of
  bypass in the placeholder guard across 15 rounds, and the total-rule rewrite
  plus its regression fixtures account for most of the tooling and test lines;
  (b) rebasing onto 321 commits of `main` required adapting to Oxlint (Unicorn
  and Deslop), TypeDoc's zero-tolerance gate, the spelling gate, and the ADR
  move to `docs/adrs/`, adding comment and doc lines to existing files; (c) the
  CodeScene remediation split three guard modules, adding file count without
  adding behaviour. The user's instruction was to continue to completion, so
  the work continued with the breach disclosed on the PR rather than a silent
  scope rewrite. The port and model production code itself stayed close to the
  planned ~700 lines; the overrun is concentrated in the guard's tooling, its
  tests, and rebase adaptation. Date/Author: 2026-12-17, implementation, in
  response to the ExecPlan completeness assessment.

- Decision: runtime-loader detection is **total**, not shape-enumerated.
  Rationale: rounds 4 to 11 each surfaced another AST shape that carried a
  loader past the guard — parentheses, `as`, `satisfies`, `!`, element access,
  object-literal initializers, arrow bodies — because the rule enumerated the
  shapes it knew. A loader is only ever *called*, so the rule now rejects any
  evaluation of a loader: a call, or an acquisition as a value (whose call the
  guard could not otherwise see). The only exemptions are declarations that
  merely spell the word (property keys, type members) and type positions
  (`typeof require`). Wrappers are stripped by one shared `unwrap`, so a new
  erased wrapper cannot reopen the gap. Verified against 19 routes at once.
  Date/Author: 2026-12-16, implementation.

- CodeRabbit round 11 (6 findings, all reproduced, all fixed):
  1. Object-literal initializers (`{ load: require }`) and expression-bodied
     arrows (`() => require`) bypassed the acquisition rule; both are now value
     positions, while a property *key* still is not.
  2. `(import.meta as ImportMeta).require("x")` and
     `(require satisfies typeof require)("x")` bypassed detection. `as` and
     `satisfies` are erased like parentheses, so both are unwrapped in the
     callee and receiver paths.
  3. The plan's gate snippets piped to `tee` without `pipefail`, so a failing
     gate could look successful. `set -o pipefail` was added.
  4. `recognised` to `recognized`.
  5. The inclusive-boundary probe used the same arguments as the derived-cursor
     call and proved nothing; it now queries from 5 and expects all three
     entries, so a dropped append would fail.
  6. `acceptPlaceholdersByCast` was a no-op. It is replaced by negative
     assertions that each placeholder is not assignable to another; collapsing
     `RunSummary` into `RunState` was confirmed to make them fail.
- The growing rejection table moved to `tests/import-hygiene-rejections.ts`,
  keeping the test file under the size limit.
- CodeRabbit round 10 (4 findings, all reproduced, all fixed):
  1. A type member (`{ readonly require: boolean }`) and an ordinary
     `rules.require` read were reported as loader acquisitions. Rather than
     adding further shape exclusions, the acquisition rule is now scoped to
     value positions (initializer, argument, assignment, array element, return,
     parenthesized), which fixes both and keeps property keys accepted.
  2. `require!("x")` bypassed the call rule because the callee was narrowed
     differently in two places. `isRuntimeLoader` now unwraps `NonNullExpression`
     and `as` as well as parentheses.
  3. `import.meta["require"]` acquired as a value was not recognized;
     `isLoaderReference` now handles element access.
  4. The constructor assertions wrapped results in `String()`/`Number()`, which
     hides a constructor that changes the primitive type. They now compare the
     raw value; making `seed` return `String(value)` was confirmed to fail.
- CodeRabbit round 9 (3 findings, all reproduced, all fixed):
  1. Triple-slash directives (`/// <reference types="react" />`) never reach the
     statement tree, so they bypassed the rule. `typeReferenceDirectives` and
     `referencedFiles` are now inspected.
  2. A loader acquired as a value (`const load = import.meta.require;`) escaped
     detection, which only looked at call expressions. Loader references outside
     a call position are now rejected; property declarations such as
     `{ require: fn }` stay accepted.
  3. `Parenthesised` to `Parenthesized`.
- The growing rule set pushed `domain-import-hygiene.ts` to 418 lines, so loader
  detection moved to `scripts/domain-runtime-loader.ts`. The largest guard
  module is now 247 lines.
- CodeRabbit round 8 (7 findings, all reproduced, all fixed):
  1. `Seed` was `Brand<number, "Seed">`, but ADR-005 requires accepting a
     32-bit integer *or* a short string. Widened to `number | string`, with
     `xmur3` hashing left to the adapter (1.3.3).
  2. The module header claimed inline `type` specifiers were accepted; the
     implementation rejects them. The header now states the actual rule.
  3. The marker-workaround note said "avoid the colon form"; a bare prefix is
     also flagged, so it now says the whole prefix must be avoided. Verified by
     probe.
  4. The repository example skipped persisted events when no snapshot existed;
     it now documents appending only after the initial snapshot exists.
  5. Missing `@example` blocks on three import-hygiene helpers.
  6. Two plan bullet continuations exceeded 80 columns.
  7. `Non-negotiable` was split across lines.
- CodeRabbit round 7 (6 findings, all reproduced, all fixed):
  1. A parenthesized *receiver*, `(import.meta).require("x")`, still bypassed
     detection; `expressionText` now unwraps `ParenthesizedExpression`.
  2. The plan's module example appended events *after* writing the snapshot, so
     a failure between the two could leave a durable cursor naming an event
     that was never stored. The example now appends first.
  3. `Flushable` presented `pagehide` as a reliable drain. It is now documented
     as best-effort, with `visibilitychange` as the real flush point, because a
     terminating document may discard pending asynchronous work.
  4. Article and spelling corrections in the plan (`a RunSnapshot`,
     `parenthesized`, `Non-negotiable`).
  5. The guard test file had grown past 400 lines again. The repeated
     rejection and acceptance cases are now tables; the file is 376 lines with
     no loss of coverage.
- `tokens/dist/` is gitignored build output. A fresh worktree has no
  `tokens/dist/tokens.css`, and the Vite dev server then serves a
  `vite-error-overlay` that fails the e2e a11y assertion. Running
  `bun run tokens:build` first fixes it. This is environmental, not a
  regression: the same failure reproduces on the unmodified base commit
  `367f595` in a clean worktree.

## Surprises & discoveries

- Observation: ADR-005 already fully specifies the `RandomSourceSnapshot`
  shape (`prngName`, `prngVariant`, `prngVersion`, `prngState: [a,b,c,d]`), and
  the HLD fixes the `AudioEvent` discriminant set. These are seam types this
  task can define *completely* now, not placeholders. Evidence:
  `docs/adrs/adr-0005-...md` §"Save-identity fields for the PRNG"; HLD
  §"Browser implementation". Impact: smaller placeholder surface than first
  assumed; lower churn into 1.3.1.
- Observation: the HLD/ADR-002 list a *seventh* outbound seam (an optimization /
  report sink for self-play). Task 1.2.2 deliberately scopes to six. Evidence:
  HLD §"Module layout" mentions optimization reports; ADR-002 §"Migration plan"
  item 3 lists "optimization reports". Impact: recorded as **deferred, not
  forgotten** (see Decision Log) so a later reader does not treat the boundary
  as incomplete.

- Observation: the marker-honesty guard flagged the `@placeholder` word inside
  its own documentation prose, because the marker scan is plain-text and not
  comment-aware. Evidence: M1 run of `bun run lint:domain-placeholders` reported
  `src/domain/model/placeholders.ts:10:9 malformed placeholder marker`.
  Impact: the prose was reworded rather than the guard loosened. The scan is a
  plain-text prefix search, so prose must avoid the whole prefix, not merely
  the colon form: even a bare occurrence is reported as malformed. Verified by
  probing a comment that contains the bare prefix unchanged.

- Observation: ADR numbers do not match the file names the plan cites. The
  plan refers to "ADR-009 semantic audio" and "ADR-008 assets"; the actual
  files are
  `adr-008-use-development-time-image-generation-with-asset-promotion.md` and
  `adr-009-use-semantic-audio-events-for-reactive-sound.md`. The port decisions
  are unaffected; only the citations in this plan are stale. Evidence:
  `ls docs/adrs/adr-*` at the time; `main` has since moved the ADRs from
  `docs/adr-*.md` to `docs/adrs/adr-*.md`. Impact: M3 cites ADRs by their real
  file names.

## Decision log

- Decision: Aggregates the ports reference are introduced as **opaque branded
  placeholders**, not minimal-structural or permissive types. Rationale:
  structural typing means any non-opaque placeholder becomes a de-facto
  published contract that downstream code couples to, producing a silent
  breakage cascade when 1.3.1 lands. An opaque dead-end makes premature field
  access a compile error and turns every premature dependency into a greppable
  `as` cast. (Panel consensus: Telefono, Pandalump, Wafflecat, Doggylump.)
  Date/Author: 2026-06-14, planning agent.

- Decision: Seam types the ports genuinely own (`RandomSourceSnapshot`,
  `AudioEvent` tag union, branded IDs, repository key tuples) are defined
  **fully now**; only the 1.3.1 aggregates are placeholders. Rationale:
  ADR-002/004/005/009 already paid the design cost for the seams; defining them
  minimally would force re-opening ports as each adapter lands. "ADR-complete
  seams, opaque aggregates" minimizes total churn across 1.2.2 → 1.3.1 → 1.3.3
  → 1.4.x. (Wafflecat.) Date/Author: 2026-06-14.

- Decision: Branded primitives and all cross-cutting value types live in
  `src/domain/model/`; ports import from model, never the reverse. Rationale:
  1.3.1 aggregates reference both the branded IDs and the RNG snapshot; placing
  those in `ports/` would create a `ports → model → ports` cycle. (Pandalump.)
  Date/Author: 2026-06-14.

- Decision: `GameStateRepository` is segregated into `RunIndex`,
  `SnapshotStore`, and `EventLog`, composed via
  `type GameStateRepository = RunIndex & SnapshotStore & EventLog`. Rationale:
  the three concerns have different access patterns and evolution rates
  (ADR-004). Interface segregation lets the event-log API evolve without
  forcing a version bump on run-index consumers; one Dexie adapter can still
  implement all three. (Telefono, Doggylump.) Date/Author: 2026-06-14.

- Decision: `RandomSource` is a pure, immutable port whose methods return
  `[value, nextRandomSource]`; the serializable `RandomSourceSnapshot` value
  (consumed by the pure tick) lives in `domain/model`. Seeding/rehydration is
  an adapter concern (1.3.3). The RNG shape is *inspired by* `pure-rand` but
  binds to the accepted sfc32 contract and imports nothing. Rationale:
  byte-identical replay (ADR-005/007) requires snapshotting and substreaming,
  which a mutating generator cannot provide. The HLD tick consumes the snapshot
  *value*, so the value lives in the model; the port covers stepping and
  forking. `pure-rand` must stay dev-only (fast-check). (Pandalump, Wafflecat,
  Telefono.) Date/Author: 2026-06-14.

- Decision: `RandomSource.fork` takes a branded `SubstreamLabel`, not a raw
  `string`; same label derives the same substream deterministically (ADR-005
  §"Substream derivation"). Rationale: a raw `string` lets a typo silently
  select a valid-but-wrong stream with no compile error. (Telefono.)
  Date/Author: 2026-06-14.

- Decision: `AudioEventSink.emit` and `TelemetrySink.record` return `void`
  (fire-and-forget); both carry the documented invariant **"a sink never
  throws"**; an optional `Flushable` capability interface is provided for PWA
  drain on `pagehide`/`visibilitychange`. Sinks are *defined* in
  `domain/ports/` per the roadmap, but are drained by the application layer
  from the arrays in `SimTickOutput`. Rationale: a throw inside the tick's
  event-drain loop would corrupt the tick; async sinks would leak backpressure
  into the domain; flush is a backward-compatible capability. (Telefono.)
  Date/Author: 2026-06-14.

- Decision: `AssetCatalogue` exposes only
  `get(id): Promise<LoadedAsset | undefined>`; the sync `has(id): boolean` is
  dropped. Rationale: a sync membership check bakes a sync-readable index
  assumption into the port; `get` already encodes absence via `undefined`.
  Re-add an async `has` only when a real call site needs it (YAGNI).
  (Telefono.) Date/Author: 2026-06-14.

- Decision: Ports use **property-style** members
  (`readonly save: (run: RunState) => Promise<void>`) uniformly, and the
  documented example in `docs/developers-guide.md` is updated to match.
  Rationale: property-typed function members are checked contravariantly in
  their parameters under `strictFunctionTypes`, catching unsound adapter
  overrides that method-style (bivariant) signatures would allow. (Telefono.)
  Date/Author: 2026-06-14.

- Decision: No `Result<T, E>` type at the port layer; `undefined` means
  *absence*, a rejected `Promise` means *I/O failure*. This is a deliberate
  divergence from the `Result<T>` sketch in ADR-002, and is noted in the port
  doc comments. Rationale: error *policy* belongs in the application layer;
  keeping ports dependency-free is the point of the hexagon. (Pandalump,
  Telefono, Wafflecat.) Date/Author: 2026-06-14.

- Decision: The seventh outbound seam (self-play optimization/report sink) is
  **deferred**, not part of 1.2.2, and recorded as such. Rationale: self-play
  telemetry arrives in phase 5; scoping to six matches the roadmap.
  (Pandalump.) Date/Author: 2026-06-14.

- Decision: `RunSnapshot` carries `lastAppliedSequence`, making the replay
  cursor durable rather than caller-owned. Rationale: a snapshot without the
  cursor is not a consistent cut. After a restart, a caller who has lost the
  in-memory sequence cannot tell which events the snapshot already contains,
  and replaying from zero reapplies them. The alternative — requiring every
  caller to persist its own cursor beside the snapshot — pushes a
  correctness-critical invariant onto each caller. Raising this from `minor` to
  a contract change is cheaper now, before any adapter or stub exists, than
  after the Dexie schema (1.4.1) fixes the row shape. Date/Author: 2026-12-16,
  implementation, in response to the CodeRabbit review.

- Decision: `Seed` is `Brand<number | string, "Seed">`, not a number.
  Rationale: ADR-005 §"Seeding strategy" explicitly accepts the user-facing
  seed as either a 32-bit unsigned integer or a short string. Typing it as a
  number would have forced a cast at the boundary or, worse, a string-seed
  feature added later against a hostile type. Hashing with `xmur3` stays in the
  adapter (1.3.3); the domain carries the user's input unchanged. Date/Author:
  2026-12-16, implementation, in response to the CodeRabbit review.

- Decision: `docs/users-guide.md` needs no change for this slice.
  Rationale: it is entirely player-facing prose about the core loop, policies,
  and starting ritual; it names no port, adapter, or interface, and this change
  alters no player-visible behaviour. Date/Author: 2026-12-16, implementation.

- Decision: Cross-cutting UI requirements (i18n/translatable strings, card-model
  data, WCAG 2.2, Playwright + css-view validation) are **not applicable** to
  this types-only slice, which renders no DOM and carries no user-visible
  strings. The existing a11y suite (`bun test:a11y`, part of `bun ff`) must
  still pass green to prove no regression. Rationale: port interfaces are
  internal type contracts; translatable strings and accessible markup live in
  React adapters, which this slice does not touch. This scoping is surfaced in
  the PR for the approver to confirm. Date/Author: 2026-06-14.

## Rebase onto main (2026-12-17)

`main` advanced 321 commits while this branch was in review. The rebase
required no change to the port design, but it did require adapting to `main`'s
new tooling, all of which now passes:

- ADRs moved from `docs/adr-*.md` to `docs/adrs/adr-*.md`; the plan's citations
  were updated and the M3 edit followed the rename.
- Oxlint (Unicorn, Deslop) was added. Its `no-unnecessary-condition` rule
  flagged two guards that are correct at runtime — a parsed node's `parent` is
  absent on the `SourceFile` root, and `import X = Y` carries no
  `reference.expression` — so both carry a narrowly scoped, justified
  suppression. Deslop's `require-safety-comment-for-type-assertion` required
  `SAFETY:` justifications on the test casts, and the brand constructors now
  document their phantom-type invariant. Double assertions used for comparison
  were replaced with a checked generic widening.
- TypeDoc's zero-tolerance `docs-check` gate required documentation on every
  port and model member, which had been implicit in prose.
- `make spelling` and `mdtablefix` required `Artefacts` and `handwritten`.
- The CLI no longer re-exports rule helpers; the tests import the real modules.

Post-rebase `bun ff` exits 0: 378 tests, a11y, e2e, docs, spelling, oxlint,
semantic lint.

## CodeScene remediation (2026-12-17)

The local `cs delta` initially scored `scripts/domain-runtime-loader.ts` at
6.58 with three complex methods, four complex conditionals, and a mean module
complexity of 6.91 against a threshold of 4. That is a real design signal: the
loader rule had accumulated branches as review found new shapes.

Remediation was refactoring, not suppression:

- The loader rules were split into small predicates — the meta-property,
  binding-pattern, assignment, name, and type-position checks — with a shared
  erased-wrapper unwrap and a table of named-declaration predicates, so each
  rule has one reason to exist and table entries carry the types without casts.
- The import visitor became one small function per route.
- The violation recorders, the guarded-file path, and the module specifier
  became typed values (`Rules`, `ImportSpecifier`, `RepoPath`,
  `ModuleSpecifier`) instead of positional strings.

`cs delta` now reports "No issues found in checked changes", and the loader
module rose from 6.58 to 9.9. `bun ff` still exits 0, and the 36-route loader
probe and all rejection fixtures still pass.

## Property-testing decision (2026-12-17)

The pre-merge assessment asked for property coverage of the invariants this
slice introduces. `tests/domain-ports.property.test.ts` uses `fast-check` (an
existing dev dependency) over an in-memory fake, covering:

- repository ordering: sequences are contiguous from 1 across arbitrary commit
  histories, checked after every transition by reading the persisted history
  back rather than the input;
- cursor integrity: the cursor names the last persisted event, and an interior
  gap fails;
- inclusive replay from arbitrary bounds, and tail replay after a snapshot;
- `RandomSource` immutability and one-word advance from generated four-word
  states, and deterministic substream derivation per label;
- every brand constructor returning its input unchanged.

Decision: property tests bind to the **port contract over a fake**, not to a
production adapter, because this slice deliberately ships no adapter.
`commitSnapshot` is therefore verified as a contract, not as durability: the
durability obligation is documented on the port for 1.4.x to implement and
prove. Each property was mutation-checked by breaking the fake or a constructor
and confirming the property fails, so none is vacuous.

## Hosted review record (2026-12-17)

The ExecPlan completeness assessment ran as a tagged issue-comment conversation
and returned "not complete" twice before clearing. Every finding was reproduced
against the code before acting. The substantive repairs it forced:

- a computed loader key (`import.meta[("require")]`, `import.meta[key]`) and a
  receiver alias that the rule did not cover;
- `.js`/`.jsx`/`.mjs`/`.cjs` files escaping the scan;
- the replay fixture passing three times while still violating the documented
  cursor contract (initial snapshot at cursor 0, sequences from 1, append
  before the covering snapshot, snapshot tick matching the event it covers);
- the `RunSnapshot` cursor, `commitSnapshot`, and the adapter obligation;
- property tests that compared values with a second call rather than the
  source, and that did not read persisted state back.

The first formal review then raised eleven inline findings, several of them
real defects rather than style: `new.target` was misreported as a loader, a
backslash path could defeat the containment check, and
`import posix from "node:path"` bound the platform module, which breaks on
Windows. All were fixed, and the guard's own property test now covers the
receiver/access/wrapper axes that fixtures alone had covered.

## Outcomes & retrospective

Implementation, documentation, and local validation are complete. The PR is
open for hosted review and merge.

Against the four observable outcomes in "Purpose / big picture":

1. **Compiles.** `bun check:types` is clean with all six ports, the three
   repository sub-interfaces, `Flushable`, and the model seam types present.
   Sixteen `@ts-expect-error` assertions are live, so the strict-mode
   behaviours the ports rely on are genuinely enforced rather than merely
   asserted.
2. **Boundary clean.** `bun run lint:imports` and
   `bun run lint:domain-placeholders` both report 0 violations. Deliberately
   adding `import type { RNG } from "pure-rand"` to a port made the latter exit
   1, and adding `import { db } from "dexie"` made Biome fail, both confirmed
   during M2.
3. **Honest placeholders.** Changing a placeholder to `unknown` made the guard
   exit 1. A placeholder can no longer be constructed from an object literal at
   all, because its key is an unexported `unique symbol`; an external literal
   was confirmed to fail compilation.
4. **Full gate.** `bun ff` exits 0: 391 unit tests, a11y 2/2, semgrep 0
   findings, and the Playwright e2e suite passing.

### What was awkward

- **The placeholder guard grew a second job.** It began as a marker/type check
  and became the enforcement point for the domain's import allow-list. Its
  runtime-loader rule was rewritten three times; see the Decision Log entry on
  total detection. A future improvement is to replace the handwritten AST rule
  with a resolved-module check, once a build step can resolve specifiers.
- **The replay cursor was a real contract gap, not a nit.** CodeRabbit's
  "major" finding on round 3 was correct: a snapshot without
  `lastAppliedSequence` is not a consistent cut, and every caller would have
  had to persist its own cursor. Adding the field now, before any adapter or
  Dexie schema exists, avoided a migration later.
- **`Seed` had to widen.** ADR-005 accepts a string seed; a `number`-only brand
  would have forced a cast or a hostile type at the boundary.

### Churn forced on later tasks

- **1.2.3 (in-memory stubs).** The stubs must populate `lastAppliedSequence`
  and use run-unique sequences starting at 1, per the now-explicit contract.
  They can reuse the `GameStateRepository` fake in
  `tests/domain-ports.contract.test.ts` as a starting point, but it is
  single-run only: it stores every save under a fixed run id, so a multi-run
  stub must key by the supplied run identity.
- **1.3.1 (aggregates).** Replacing the placeholders requires lowering
  `PLACEHOLDER_BUDGET` by one per retired marker; this is now a roadmap success
  criterion. The opaque `unique symbol` key means the replacement is a genuine
  type change, so every `as` cast to a placeholder is a greppable list of call
  sites to update.
- **1.4.x (Dexie).** The `runSnapshots` table needs a `lastAppliedSequence`
  column to honour the port.

## Context and orientation

Read these before starting:

- **Skills.** Load `leta` (semantic navigation; prefer `leta show`/`leta refs`
  over file reads), `hexagonal-architecture` (the dependency rule: domain
  defines ports, adapters implement them; domain stays pure), and `execplans`
  (this document's format and the approval gate).
- **Roadmap.** `docs/roadmap.md` item 1.2.2 (requires 1.2.1; success: "all six
  port types compile; no port file imports from an adapter module").
- **Architecture.**
  `docs/adrs/adr-0002-adopt-hexagonal-architecture-for-domain-boundaries.md`
  §"Decision outcome" (the `GamePorts` sketch and the source-tree decision); HLD
  `docs/vibe-coder-high-level-design.md` §"Module layout" (the `domain/ports/`
  file list) and §"Domain model".
- **Per-port source ADRs.** ADR-004 (persistence — `GameStateRepository`),
  ADR-005 (deterministic simulation/PRNG — `RandomSource` and the
  `RandomSourceSnapshot` shape; read §"Save-identity fields for the PRNG" and
  §"Substream derivation"), ADR-009 (semantic audio — `AudioEventSink`,
  `AudioEvent` union in HLD §"Browser implementation"), ADR-008 (assets —
  `AssetCatalogue`), ADR-006/ADR-007 (self-play and runtime authority —
  `TelemetrySink`), ADR-010 (fixed-tick outside React — `Clock`).
- **Developer conventions.** `docs/developers-guide.md` §"Domain layer
  contents", §"Ports and adapters — conventions" (the port/adapter/stub pattern
  and the current `GameStateRepository` example to be updated), and §"Test
  conventions".

Current state (after 1.2.1):

- Layers: `src/domain/` (pure), `src/application/`, `src/adapters/`, `src/app/`
  (inbound shell). `src/domain/ports/index.ts` and `src/domain/model/index.ts`
  exist as JSDoc-only barrels (no exports yet).
- Boundary enforcement: `scripts/import-boundaries.ts` (core logic),
  `scripts/import-boundary-paths.ts`, `scripts/lint-import-boundaries.ts`
  (CLI), run via `bun run lint:imports`; plus Biome `noRestrictedImports`
  overrides in `biome.jsonc`. Path aliases (`@domain`, `@application`,
  `@adapters`) derive from `tools/path-aliases.ts` (the single source of truth,
  which also demonstrates the branded-type convention
  `T & { readonly __brand: "Name" }` with a small branding constructor).
- TypeScript (`tsconfig.json`): `strict`, `exactOptionalPropertyTypes`,
  `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `isolatedModules`,
  `noPropertyAccessFromIndexSignature`. `check:types` runs
  `tsc --noEmit --skipLibCheck`.
- Tests: `bun:test`, files under `tests/` named `<subject>.test.ts(x)`. The
  established type-level test pattern uses `@ts-expect-error` plus
  helper-function assignment checks (see `tests/path-aliases.types.test.ts`).
  Existing custom guards (`scripts/check-fluent-vars.ts` and friends) are the
  template for the new placeholder guard.
- Commands: `make check-fmt`/`make typecheck`/`make lint`/`make test` map to
  `bun fmt`/`bun check:types`/`bun lint`/`bun test`; `bun ff` runs the full
  gate; `bun run semantic` runs the custom lint chain. Prefer Makefile targets;
  log long output via `tee` to `/tmp/$ACTION-...out`.

Definitions:

- **Driven (secondary) port.** An interface the domain *requires* from the
  outside world (storage, time, randomness, audio, assets, telemetry). Adapters
  implement it; the dependency points inward.
- **Seam type.** A value type that exists because a port exists (e.g.
  `RandomSourceSnapshot`). Owned here permanently; not a placeholder.
- **Opaque placeholder.** A nominal type with no usable structure, standing in
  for a 1.3.1 aggregate so ports compile, deliberately un-constructable.

## Interfaces and dependencies

Prescriptive target state at the end of M2. New files under `src/domain/`. All
members are property-style and `readonly`; all imports/exports are type-only
(`import type` / `export type`).

### `src/domain/model/` (seam values, branded primitives, placeholders)

`src/domain/model/branded.ts` — the shared brand helper, branded primitives,
and their constructors (constructors are the only runtime values introduced by
this plan, and they live in the model, not in ports):

```typescript
export type Brand<T, B extends string> = T & { readonly __brand: B };

export type RunId = Brand<string, "RunId">;
export type Seed = Brand<number | string, "Seed">;
export type TickIndex = Brand<number, "TickIndex">;
export type StageId = Brand<string, "StageId">;
export type AssetId = Brand<string, "AssetId">;
export type IsoTimestamp = Brand<string, "IsoTimestamp">;
export type MonotonicMillis = Brand<number, "MonotonicMillis">;
export type SubstreamLabel = Brand<string, "SubstreamLabel">;

export const runId = (value: string): RunId => value as RunId;
export const seed = (value: number | string): Seed => value as Seed;
export const tickIndex = (value: number): TickIndex => value as TickIndex;
export const stageId = (value: string): StageId => value as StageId;
export const assetId = (value: string): AssetId => value as AssetId;
export const isoTimestamp = (value: string): IsoTimestamp => value as IsoTimestamp;
export const monotonicMillis = (value: number): MonotonicMillis => value as MonotonicMillis;
export const substreamLabel = (value: string): SubstreamLabel => value as SubstreamLabel;
```

`src/domain/model/random-source-snapshot.ts` — fully specified now (ADR-005):

```typescript
/** Serializable sfc32 state plus PRNG identity (ADR-005). */
export type RandomSourceSnapshot = {
  readonly name: "sfc32";
  readonly variant: "bryc-2022";
  readonly version: 1;
  /** Four uint32 words: [a, b, c, d]. */
  readonly state: readonly [number, number, number, number];
};
```

`src/domain/model/audio-event.ts` — discriminant set fixed now (HLD); payloads
deferred:

```typescript
export type AudioEventTag =
  | "commit"
  | "incident"
  | "policyCommitted"
  | "alignmentWarning"
  | "stageUnlocked"
  | "powerShortage"
  | "endingTriggered";

/**
 * @placeholder:7.2.1 payload fields. The discriminant set is fixed by HLD
 * §"Browser implementation"; widen the union only via ADR. Adding a tag is a
 * backward-compatible widening that breaks consumer `switch` exhaustiveness
 * (the desired safety).
 */
export type AudioEvent = { readonly tag: AudioEventTag };
```

`src/domain/model/placeholders.ts` — opaque, un-constructable stand-ins for
later aggregates. The marker key is an unexported `unique symbol`, so no
external object literal can satisfy it, whatever the key is spelled. Each is a
nominal dead-end carrying a task-tagged marker:

```typescript
/** Declared here and never exported, so the key cannot be forged. */
declare const opaqueMarker: unique symbol;

/** @placeholder:1.3.1 Replace with the Valibot-backed aggregate. Dead end. */
export type RunState = { readonly [opaqueMarker]: "RunState@1.3.1" };
/** @placeholder:1.3.1 */
export type RunSummary = { readonly [opaqueMarker]: "RunSummary@1.3.1" };
/** @placeholder:2.1.1 Domain event emitted by simulateTick. */
export type DomainEvent = { readonly [opaqueMarker]: "DomainEvent@2.1.1" };
/** @placeholder:5.3.1 Per-run telemetry record drained to a TelemetrySink. */
export type TelemetryEvent = { readonly [opaqueMarker]: "TelemetryEvent@5.3.1" };
/** @placeholder:8.3.4 Runtime asset returned by the AssetCatalogue. */
export type LoadedAsset = { readonly [opaqueMarker]: "LoadedAsset@8.3.4" };
```

(Marker tags name the task that will replace each placeholder. The guard in M0
validates their format and budget. Do **not** define `RunState`'s real fields
here — that is 1.3.1's work; the Tolerances forbid it.)

`src/domain/model/index.ts` — extend the existing barrel with type-only
re-exports of the four new modules.

### `src/domain/ports/` (the six interfaces + one capability)

`src/domain/ports/clock.ts`:

```typescript
import type { IsoTimestamp, MonotonicMillis } from "@domain/model/branded";

/**
 * Time as a driven capability. The pure simulation tick must NOT read the
 * Clock; it receives `dtSeconds`. Scheduling (setInterval) belongs to the
 * TickService driving adapter, not this port. No Result type (ADR-002 divergence).
 */
export interface Clock {
  /** Wall-clock instant for stamping saves and events. */
  readonly now: () => IsoTimestamp;
  /** Monotonic reading for measuring durations; never goes backwards. */
  readonly monotonicMillis: () => MonotonicMillis;
}
```

`src/domain/ports/random-source.ts`:

```typescript
import type { RandomSourceSnapshot } from "@domain/model/random-source-snapshot";
import type { SubstreamLabel } from "@domain/model/branded";

/**
 * Pure, immutable, deterministic random source (sfc32; ADR-005). Each draw
 * returns a value and the NEXT source; the source is never mutated in place.
 * Seeding/rehydration from a seed or snapshot is an adapter concern (1.3.3).
 * Inspired by pure-rand's immutable generator, but imports nothing.
 */
export interface RandomSource {
  /** Draw a uint32 and the advanced source. */
  readonly nextUint32: () => readonly [value: number, next: RandomSource];
  /** Draw a float in [0, 1) and the advanced source. */
  readonly nextUnitInterval: () => readonly [value: number, next: RandomSource];
  /**
   * Derive an independent substream. The SAME label yields the SAME substream
   * deterministically (ADR-005 §"Substream derivation").
   */
  readonly fork: (label: SubstreamLabel) => RandomSource;
  /** Serialize the current state for persistence/replay. */
  readonly snapshot: () => RandomSourceSnapshot;
}
```

`src/domain/ports/audio-event-sink.ts`:

```typescript
import type { AudioEvent } from "@domain/model/audio-event";

/**
 * Outbound, one-way audio sink. INVARIANT: a sink never throws. Fire-and-forget;
 * rate-limiting/aggregation is the adapter's job. The application layer drains
 * `SimTickOutput.audioEvents` into this sink; the domain does not call it.
 */
export interface AudioEventSink {
  readonly emit: (event: AudioEvent) => void;
}
```

`src/domain/ports/telemetry-sink.ts`:

```typescript
import type { TelemetryEvent } from "@domain/model/placeholders";

/**
 * Outbound, one-way telemetry sink. INVARIANT: a sink never throws.
 * Best-effort; the domain cannot observe drops. No remote telemetry by default
 * (HLD §"Security and privacy").
 */
export interface TelemetrySink {
  readonly record: (event: TelemetryEvent) => void;
}
```

`src/domain/ports/asset-catalogue.ts`:

```typescript
import type { AssetId, LoadedAsset } from "@domain/model/...";

/**
 * Read-only runtime asset catalogue. `undefined` means "not in catalogue".
 * A rejected Promise means "load failed" (distinct concerns; see ADR-008,
 * 8.3.4 enforces approved-runtime status at load time).
 */
export interface AssetCatalogue {
  readonly get: (id: AssetId) => Promise<LoadedAsset | undefined>;
}
```

`src/domain/ports/game-state-repository.ts` — segregated, ADR-004-shaped,
domain concepts only:

```typescript
import type { IsoTimestamp, RunId, TickIndex } from "@domain/model/branded";
import type { DomainEvent, RunState, RunSummary } from "@domain/model/placeholders";

export type SnapshotKey = readonly [runId: RunId, tick: TickIndex];
export type EventLogKey = readonly [runId: RunId, tick: TickIndex, sequence: number];

export type RunSnapshot = {
  readonly runId: RunId;
  readonly tick: TickIndex;
  readonly createdAt: IsoTimestamp;
  /** Highest sequence already folded into `state`; the durable replay cursor. */
  readonly lastAppliedSequence: number;
  /** Opaque to the port until 1.3.1 defines RunState; persisted as a blob. */
  readonly state: RunState;
};

export type EventLogEntry = {
  readonly runId: RunId;
  readonly tick: TickIndex;
  readonly sequence: number;
  readonly event: DomainEvent;
};

/** Small, stable run index. */
export interface RunIndex {
  readonly save: (run: RunState) => Promise<void>;
  readonly load: (id: RunId) => Promise<RunState | undefined>;
  readonly list: () => Promise<readonly RunSummary[]>;
}

/** A batch of events plus the snapshot covering them, written as one unit. */
export type SnapshotCommit = {
  readonly events: readonly EventLogEntry[];
  readonly snapshot: RunSnapshot;
};

/** Point-read snapshot store keyed by [runId, tick]. */
export interface SnapshotStore {
  readonly commitSnapshot: (commit: SnapshotCommit) => Promise<void>;
  readonly putSnapshot: (snapshot: RunSnapshot) => Promise<void>;
  readonly latestSnapshot: (runId: RunId) => Promise<RunSnapshot | undefined>;
  readonly snapshotAt: (key: SnapshotKey) => Promise<RunSnapshot | undefined>;
}

/** Append-only event log; ordered by monotonic `sequence`. */
export interface EventLog {
  /** INVARIANT: append-only and monotonic in `sequence`. No update/delete. */
  readonly appendEvents: (entries: readonly EventLogEntry[]) => Promise<void>;
  readonly eventsSince: (
    runId: RunId,
    fromSequence: number,
  ) => Promise<readonly EventLogEntry[]>;
}

/** One adapter (e.g. the Dexie repository, 1.4.x) implements all three. */
export type GameStateRepository = RunIndex & SnapshotStore & EventLog;
```

`src/domain/ports/flushable.ts` — optional capability for shutdown/background
drain (composed by adapters that can flush, e.g. `AudioEventSink & Flushable`):

```typescript
/** Optional capability: drain buffered work (PWA pagehide/visibilitychange). */
export interface Flushable {
  readonly flush: () => Promise<void>;
}
```

`src/domain/ports/index.ts` — extend the existing barrel with type-only
re-exports of all six ports, the repository sub-interfaces and key/entry types,
and `Flushable`.

(Note: the exact import specifiers above — e.g. `@domain/model/...` for the
asset types — are finalized during implementation to match where each type
lands; the rule is fixed: ports import value/seam types from `@domain/model`,
never the reverse.)

### Tooling

`scripts/check-domain-placeholders.ts` (new, modelled on
`scripts/check-fluent-vars.ts`): scans `src/domain/model/**` and
`src/domain/ports/**` and fails (exit 1) if any of these hold:

1. A `@placeholder:` marker is malformed (must match
   `@placeholder:<dotted task id>`), or the total marker count differs from a
   checked-in budget constant (forcing a conscious update whenever placeholders
   are added or removed).
2. A file declares a type using `any`, `unknown`, or a bare
   `Record<string, unknown>` (the opaque-brand string literals are allowed).
3. (Import hygiene) any non-type import, or any import whose specifier is not
   relative or `@domain/...` — i.e. no third-party runtime package may enter
   `domain/ports` or `domain/model`. (If cleaner, add this third check to
   `scripts/import-boundaries.ts` instead; either home is acceptable provided
   `bun ff` runs it.)

Wire it into `package.json` as `lint:domain-placeholders` and add it to the
`semantic:lint` chain so it runs under `bun run semantic` and therefore
`bun ff`.

## Plan of work

Stage A is understanding (done in this draft). Stages B–D are executed **after
approval**, milestone by milestone, each ending with validation.

### M0 — Tooling guardrails (red → green)

1. Write `tests/check-domain-placeholders.test.ts` first: assert the guard
   flags a permissive type (`unknown`), a malformed marker, a budget mismatch,
   and a forbidden third-party import — using small in-memory fixtures or temp
   files. Run it; expect failure because the script does not yet exist (red).
2. Implement `scripts/check-domain-placeholders.ts` and the import-hygiene rule;
   wire `lint:domain-placeholders` into `semantic:lint`. Run the test (green).
3. Gate: `make typecheck`, `make lint`, `make test` for the new files; then
   `bun run lint:domain-placeholders` against the (still empty) domain — expect
   a clean pass with budget 0.

### M1 — Domain model seam (red → green)

1. Write `tests/domain-model-seams.test.ts` first: branded constructors produce
   values assignable to their brands; a raw `string`/`number` is **not**
   assignable to a branded type (`@ts-expect-error`); `RandomSourceSnapshot`
   has a 4-tuple `state` and the literal identity fields; opaque placeholders
   cannot be constructed from `{}` and their fields cannot be read
   (`@ts-expect-error`). Run; expect red (modules absent).
2. Add `branded.ts`, `random-source-snapshot.ts`, `audio-event.ts`,
   `placeholders.ts`, and extend `model/index.ts`. Run the test (green). Update
   the placeholder budget constant.
3. Gate: `make check-fmt`, `make typecheck`, `make lint`, `make test`,
   `bun run lint:imports`, `bun run lint:domain-placeholders`.

### M2 — The six ports (red → green)

1. Write `tests/domain-ports.contract.test.ts` first:
   - **Implementability:** a trivial in-line fake satisfies each of the six
     ports (and `Flushable`), using opaque casts for aggregate values. This
     compiles only if the interfaces are coherent.
   - **Repository segregation:** a compile-only assertion that the sequence
     "putSnapshot → appendEvents → latestSnapshot → eventsSince(n)" type-checks
     against `GameStateRepository` without any storage vocabulary.
   - **Barrel:** `import type` each of the six ports from `@domain/ports` and
     assert (via assignment helpers) they are all present.
   - **Strict-mode pin:** one test that fixes `exactOptionalPropertyTypes`
     behaviour for an optional member (so a future flag change is caught).
   Run; expect red.
2. Add the seven port files and extend `ports/index.ts`. Run the test (green).
3. Gate: full `make check-fmt`/`typecheck`/`lint`/`test`,
   `bun run lint:imports`, `bun run lint:domain-placeholders`.

### M3 — Documentation

1. Amend `docs/adrs/adr-0002-...md` with a short "Resolved port-contract
   decisions" subsection capturing: opaque-placeholder strategy, repository
   segregation, `RandomSource` purity + snapshot ownership, sink "never throws"
   invariant + `Flushable`, dropped `AssetCatalogue.has`, property-style
   members, the no-`Result` divergence from the ADR's own sketch, and the
   deferred seventh port.
2. Update `docs/developers-guide.md` §"Ports and adapters — conventions":
   replace the method-style `GameStateRepository` example with the segregated,
   property-style version; add a short "Placeholder types and the 1.3.x seam"
   note describing the opaque-brand convention and the
   `lint:domain-placeholders` guard.
3. Confirm `docs/users-guide.md` needs no change (no user-facing behaviour) and
   record that confirmation in the Decision Log.
4. Add a forward-reference to `docs/roadmap.md` item 1.3.1: a success criterion
   "zero `@placeholder:1.3.1` markers remain in `src/domain/model/`".

### M4 — Full gate, review, finalize

1. Run `bun ff` via `tee` to `/tmp/ff-vibe-coder-<branch>.out`; resolve every
   error/failure/violation. This includes `bun test:a11y` and `bun test:e2e`
   (must remain green — no regression).
2. Run `coderabbit review --agent`; clear all concerns. (Run all deterministic
   gates green *before* invoking CodeRabbit.)
3. Set this plan's Status to COMPLETE, fill `Outcomes & retrospective`, and tick
   `Progress`.

## Concrete steps

Work from the repository root. (This is the planning worktree; substitute the
checked-out worktree for the task.)

```text
/home/leynos/.lody/repos/github---leynos---vibe-coder/worktrees/33c9d4a7-4db5-44ae-b100-b77e6e17c23c
```

Branch: `1-2-2-define-driven-port-interfaces`. Commit after each milestone with
a gated commit (run the relevant `make` targets first). Capture long output via
`tee`, e.g.:

```sh
set -o pipefail
bun ff 2>&1 | tee "/tmp/ff-vibe-coder-$(git branch --show-current).out"
```

`pipefail` matters: without it the pipeline reports `tee`'s status, so a failed
gate would still look like a successful gated commit. Add `set -e` around a
sequence of gates so a failure stops the block instead of letting later
commands mask it.

Per-milestone gate (sequential — do not run gates in parallel; the build cache
rewards sequential runs):

```sh
set -e
set -o pipefail
make check-fmt 2>&1 | tee "/tmp/fmt-vibe-coder-$(git branch --show-current).out"
make typecheck 2>&1 | tee "/tmp/types-vibe-coder-$(git branch --show-current).out"
make lint      2>&1 | tee "/tmp/lint-vibe-coder-$(git branch --show-current).out"
make test      2>&1 | tee "/tmp/test-vibe-coder-$(git branch --show-current).out"
bun run lint:imports
bun run lint:domain-placeholders
```

Expected at M2 completion: `make typecheck` passes; `make test` reports the new
suites passing; `bun run lint:imports` and `bun run lint:domain-placeholders`
exit 0.

## Validation and acceptance

Acceptance is behaviour a reviewer can reproduce:

- **Compiles.** `make typecheck` passes with all six ports, the repository
  sub-interfaces, `Flushable`, and the model seam types present.
- **Boundary clean.** `bun run lint:imports` exits 0;
  `bun run lint:domain-placeholders` exits 0; deliberately adding
  `import { x } from "pure-rand"` to a port file makes one of them exit 1
  (demonstrable check).
- **Implementable.** `tests/domain-ports.contract.test.ts` passes: the in-line
  fakes satisfy every port; the repository sequence type-checks.
- **Honest placeholders.** Temporarily changing a placeholder to
  `type RunState = unknown` makes `bun run lint:domain-placeholders` exit 1;
  reading `run.tick` off a `RunState` placeholder is a compile error.
- **Full gate.** `bun ff` completes with no errors, failures, or violations,
  including `bun test:a11y` and `bun test:e2e`.

Red-Green-Refactor evidence to record at each milestone: the failing test
command and its expected reason (red), the minimal addition that makes it pass
(green), and the gate rerun after cleanup (refactor).

Quality criteria for "done":

- Tests: new unit/type suites pass under `bun test`; existing suites unaffected.
- Lint/typecheck: `make lint`, `make typecheck`, `bun run semantic` all clean.
- CodeRabbit: `coderabbit review --agent` reports no outstanding concern.

Not applicable to this slice (recorded in the Decision Log): translatable
strings / localization, card-model data, WCAG 2.2 markup, and Playwright +
css-view visual validation — there is no DOM or user-visible string in a
types-only change. The a11y suite within `bun ff` must still pass to prove no
regression.

## Idempotence and recovery

Every step is additive (new files, barrel re-exports, one new script,
documentation edits). Re-running gates is safe. Commit per milestone, then roll
back with `git revert <commit>`: this removes a milestone's *new* files as well
as restoring edited ones, which `git restore` cannot do for untracked
additions. Before any commit, `git restore` only reverts edits to tracked
files; delete new files explicitly (`git clean -f <path>` for untracked ones).
Nothing is destructive and no data migration is involved.

## Artefacts and notes

- The community-of-experts (Logisphere) design review that shaped this plan
  produced a ⚠️ "Proceed with conditions" verdict; every condition is reflected
  in the Decision Log and Interfaces sections (opaque placeholders, repository
  segregation, `RandomSource` purity, the placeholder-honesty guard, dropped
  `has`, sink invariants, property-style members).
- Prior art consulted: `pure-rand` (dubzzz) for the immutable
  `next(): [value, next]` generator shape — used as inspiration only; not a
  dependency. `neverthrow` was evaluated and rejected for the port layer.

## Revision note

Initial draft (2026-06-14): authored from the roadmap, HLD,
ADR-002/004/005/006/ 007/008/009/010, and the existing 1.2.1 tooling, then
revised after a focused four-lens Logisphere design review. The main changes
from the first sketch: aggregates became opaque branded placeholders (not
minimal-structural); `GameStateRepository` was segregated into
`RunIndex`/`SnapshotStore`/`EventLog`; `RandomSource` was reframed as a pure
immutable port with the snapshot value owned by the model; a
placeholder-honesty guard and an import-hygiene rule were added; sync
`AssetCatalogue.has` was dropped; sink "never throws" and an optional
`Flushable` were added; members became property-style; and the no-`Result`
divergence and deferred seventh port were documented. No implementation has
begun — this plan awaits approval per the execplans approval gate.
