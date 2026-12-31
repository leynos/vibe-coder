# Vibe Coder — Developer's Guide

This guide covers the toolchain setup, directory layout, architectural
boundaries, and contribution conventions for the Vibe Coder codebase.

For the product thesis, simulation design, and domain model, see
`docs/vibe-coder-high-level-design.md`. For per-decision rationale, see the
ADRs in `docs/adr-*.md`. For the delivery roadmap, see `docs/roadmap.md`.

______________________________________________________________________

## Toolchain requirements

<!-- markdownlint-disable MD013 MD060 -->

| Tool              | Minimum version | Purpose                                              |
| ----------------- | --------------- | ---------------------------------------------------- |
| Bun               | 1.3.0           | Package runner, bundler, and test runner.            |
| Node.js           | 20 LTS          | Required by some build plugins.                      |
| Python 3 via `uv` | any             | Runs `semgrep` through `uvx semgrep`.                |
| `uv`              | 0.4+            | Python package runner; installs `semgrep` on demand. |

<!-- markdownlint-enable MD013 MD060 -->

Install `uv` from <https://docs.astral.sh/uv/>. All other dependencies are
managed by Bun.

```sh
# Install project dependencies
bun install

# Build the design-token pipeline (required before running the dev server)
bun tokens:build
```

The `tokens/dist/` directory is not tracked in git. Rebuild it whenever
`tokens/src/themes/*.json` changes.

ADR 001 records Bun as the accepted package runner and the Vite PWA plugin as
the initial service-worker strategy. Service-worker implementation work should
start from plugin-managed app-shell precaching, manifest integration,
installability checks, and standard update handling. Custom worker code is a
later extension only when required runtime behaviour cannot be expressed
through plugin configuration.

______________________________________________________________________

## Development workflow

### Starting the dev server

```sh
bun dev
```

### Running all commit gates

Gates must pass before every commit. Run them sequentially — the codebase uses
build caching that benefits from sequential execution.

```sh
make check-fmt   # Format check (Biome formatter)
make lint        # Biome lint + Oxlint (Unicorn and Deslop plugins)
make typecheck   # tsc --noEmit
make docs-check  # TypeDoc documentation gate
make test        # bun test (unit + component tests)
bun semantic     # Full semantic lint pass
```

`make lint` also runs `yamllint --strict` over every tracked YAML file and
`actionlint` over the workflows. Put yamllint 1.38.0
(`uv tool install 'yamllint==1.38.0'`) and actionlint 1.7.12 on `PATH`; CI
installs them with the shared `install-yaml-lint` action.

`make lint` runs Biome's CI check followed by Oxlint. Oxlint applies the pinned
Unicorn and Deslop plugins configured in `.oxlintrc.json`; ADR 012 records the
rule set and the decisions taken where a rule does not fit this repository. A
type assertion must carry a `SAFETY:` comment explaining the invariant that
makes it sound, and code should use `globalThis` rather than `window`.

### The documentation gate

`make docs-check` (equivalently `bun run docs:check`) runs TypeDoc over `src`
with `emit: "none"`, so it writes no documentation artefacts and exists only to
pass or fail. `typedoc.json` turns on every validation TypeDoc performs without
a renderer, and sets both `treatWarningsAsErrors` and
`treatValidationWarningsAsErrors`, so the gate has zero tolerance: one warning
of any kind exits non-zero and names the symbol that caused it.

The two switches are layered rather than duplicated.
`treatValidationWarningsAsErrors` covers the validation family alone;
`treatWarningsAsErrors` covers everything else TypeDoc warns about, including a
block tag it does not recognize. Relaxing the broader one would leave the
validation guarantee standing, which is why both are asserted.

What it checks:

- **Undocumented exports.** Every exported enum, enum member, variable,
  function, class, interface, property, method, accessor, and type alias needs
  a JSDoc comment. Unexported local helpers are not counted.
- **Types referenced but not exported.** A type that appears in an exported
  signature must itself be exported, so callers can name what they receive.
- **Broken references.** An `{@link}` that resolves to nothing fails the gate,
  as does a relative media or document path that is not a file. A link to a
  symbol outside the documented surface is caught by the preceding check.
- **Unused `@mergeModuleWith`.** A merge target that no longer exists fails
  the gate rather than being ignored.
- **Unknown block tags.** A tag TypeDoc does not recognize fails the gate.
  This is not a validation warning, so `treatWarningsAsErrors` is what catches
  it. It is also why `@file` has to be registered rather than tolerated.

`validation.rewrittenLink` is the one validation left off. TypeDoc emits it
from the HTML renderer while resolving page URLs, so under `emit: "none"` it
can never fire, and leaving it on would claim an enforcement the gate does not
perform. Enforcing it would mean rendering documentation on every run.

Generated declarations (`*.d.ts`, `*.gen.*`, `*.generated.*`,
`__generated__/`), tests, and fixtures are excluded. TypeDoc reads
`tsconfig.typedoc.json` rather than the root config because `check:types` passes
`--skipLibCheck` on the command line where TypeDoc cannot see it.

To document an export, put a JSDoc block immediately above the declaration,
above any decorators:

```ts
/** Name of a DaisyUI theme this application ships. */
export type ThemeName = (typeof AVAILABLE_THEMES)[number];

/**
 * Theme state and controls published by {@link ThemeProvider}.
 */
export interface ThemeContextValue {
  /** Theme currently applied to the document. */
  theme: ThemeName;
}
```

Interface and object-type members each need their own comment. A comment on the
interface alone does not cover them.

Module headers keep the repository's `@file` tag. TypeDoc does not know that
tag, so `typedoc.json` registers it in `blockTags`; without that every header
warns. A barrel that TypeDoc documents as a module carries `@module` as well,
which is what makes its header the module's own documentation.

`tests/docs-gate.config.test.ts` asserts that the gate command is actually
invoked by the `test:all` aggregate, the `docs-check` Make target, and an
unconditional step in the `lint` job of `semantic-lint.yml`. It also compares
the validation and `requiredToBeDocumented` policies against whole expected
sets, so removing a key restores a TypeDoc default unnoticed. Deleting any of
those invocations fails that test.

`tests/docs-gate.behaviour.test.ts` covers the other half: it runs the real
TypeDoc binary under this repository's `typedoc.json`, pointed at a throwaway
project, and asserts that an undocumented export, an unexported referenced
type, an unresolvable `{@link}` and an unknown block tag each fail and name the
symbol, that a documented surface passes, and that no run leaves a file behind.
Because the fixture reads its policy from `typedoc.json` rather than restating
it, switching off `notDocumented`, `notExported`, `invalidLink` or
`treatWarningsAsErrors` there makes exactly one of those cases fail.

### What `bun semantic` does

`bun semantic` runs an eight-stage semantic lint pipeline:

1. **Biome CI** — enforces import ordering, unused-variable rules, and style.
2. **Import boundaries** — rejects cross-layer imports (see the ports
   section above).
3. **Domain placeholder guard** — enforces the port and placeholder rules
   (see the placeholder section above).
4. **Class list length check** — rejects Tailwind class stacks that are too
   long to maintain; extract these to a CSS component class instead.
5. **Near-duplicate class check** — detects Tailwind class stacks that appear
   in multiple files with only minor variation; these are candidates for shared
   CSS component classes.
6. **Hardcoded-string check** — flags user-visible string literals that should
   be internationalized via the i18n pipeline.
7. **Semgrep** — runs the custom rule set in `tools/semgrep-semantic.yml`
   against TypeScript source and test files. Requires `uvx` (provided by `uv`).
8. **Stylelint** — validates CSS files against `tools/stylelint.config.js`.

The three repository-specific checks (class-list length, near-duplicate class
lists, and hardcoded strings) share one configuration file,
`tools/semantic-lint.config.json`, loaded through
`scripts/semantic-lint-config.ts`. Each check reads only its own section, so a
threshold changes in one place and applies wherever the rule runs. Add narrow
project prefixes and suppression lists there rather than in the scripts.

______________________________________________________________________

## Structured logging

`src/app/observability/logger.ts` is the single entry point for application
logging. It exposes a closed data contract rather than a thin `console`
wrapper, so log payloads stay serializable and greppable.

### Value and context contracts

`LogValue` is the closed union of values a log entry may carry: `string`,
`number`, `boolean`, `null`, `Error`, arrays of `LogValue`, and plain objects
whose properties are `LogValue`. `undefined`, functions, class instances other
than `Error`, and `Date` are not assignable, which keeps every payload
representable in JSON and in a remote sink.

`LogContext` is `Readonly<Record<string, LogValue>>` — the per-entry detail
object. An empty context counts as absent and is omitted from the formatted
line.

### Normalizing caught values

`toError(cause: unknown): Error` returns the value unchanged when it is already
an `Error`. Values that fail `instanceof Error` but expose string `name` and
`message` fields — cross-realm errors, or plain objects thrown by third-party
code — are wrapped in a new `Error` that copies those fields, so callers can
still branch on names such as `AbortError`. Every other value is wrapped in
`new Error("Non-Error value thrown", { cause })`. Every `catch` binding is
`unknown` under the project's TypeScript settings, so callers must normalize
before logging or reporting:

```ts
try {
  await persist();
} catch (cause) {
  reportError(toError(cause), { operation: "persist" });
}
```

### Logging and reporting

`appLogger` provides four methods, each of which writes one formatted,
timestamped line to the matching console method:

- `appLogger.debug(message, context?)`
- `appLogger.info(message, context?)`
- `appLogger.warn(message, context?)`
- `appLogger.error(message, context?, error?)`

`reportError(error, context?)` is the reporting seam: it logs at error level
with the message `"Error reported"` and the error attached. Production code
should call `reportError` rather than `appLogger.error` when the intent is
error reporting, so that a remote telemetry sink can be added behind this one
function without touching call sites.

A context containing `Error` values serializes each one as
`{ name, message, stack }`, and circular references serialize to `"[Circular]"`
instead of throwing.

______________________________________________________________________

## Directory structure and boundary rules

### High-level layout

```text
src/
  app/           # React shell, routing, providers, layout (inbound adapter)
  domain/        # Domain model, pure simulation rules, driven-port interfaces
    model/
    services/
    rules/
    ports/
  application/   # XState machines, application services, selectors
    machines/
    commands/
    selectors/
  adapters/      # Concrete driven-adapter implementations
    persistence/
    rng/
    audio/
    render/
    assets/
  i18n.ts        # i18next initialization and locale loading
  global.d.ts    # Module augmentations (SVG, CSS, i18next namespace)
  index.css      # Root stylesheet (design tokens + Tailwind base)
  main.tsx       # Application entry point

tests/
  *.test.tsx     # Unit and component tests
  e2e/           # Playwright end-to-end tests
  utils/         # Shared test utilities
  support/       # Test environment helpers (i18n harness, etc.)
  setup-*.ts     # Bun test preload files

tokens/
  src/themes/    # Design-token source JSON (day and night themes)
  scripts/       # Token build scripts
  dist/          # Generated CSS and TS token output (not tracked in git)

tools/           # Semantic lint scripts, semgrep rules, stylelint config
docs/            # HLD, ADRs, roadmap, user and developer guides
public/          # Static assets: locale files, fonts, icons
```

The `src/adapters/` tree above lists the current 1.2.1 skeleton. The adapter
matrix below also names planned adapter families such as `clock/` and
`telemetry/`; add those directories when their corresponding ports are
implemented.

### Path aliases

Use repository-local aliases when adding new imports across package boundaries:

<!-- markdownlint-disable MD013 MD060 -->

| Alias            | Target              | Intended use                                  |
| ---------------- | ------------------- | --------------------------------------------- |
| `@domain/*`      | `src/domain/*`      | Domain model, rules, services, and ports      |
| `@application/*` | `src/application/*` | Application machines, commands, and selectors |
| `@adapters/*`    | `src/adapters/*`    | Concrete adapter implementations              |

<!-- markdownlint-enable MD013 MD060 -->

`tools/path-aliases.ts` is the source of truth for the alias tuple. The
TypeScript configuration, Vite resolver, custom import-boundary guard, and
Biome configuration tests all validate against that tuple. Do not add an alias
directly to only one consumer.

Existing relative imports were deliberately left in place when the aliases were
introduced. Migrate imports opportunistically with the feature work that
touches the files; avoid a standalone churn-only rewrite.

### The three domain layers

The codebase follows hexagonal architecture. Import direction is strictly
one-way:

```text
adapters  →  application  →  domain
                           ↑
                     (ports defined here)
```

<!-- markdownlint-disable MD013 MD060 -->

| Layer       | File path          | May import from     | Must not import from                                |
| ----------- | ------------------ | ------------------- | --------------------------------------------------- |
| Domain      | `src/domain/`      | nothing (pure)      | application, adapters, app, React, Dexie, Web Audio |
| Application | `src/application/` | domain only         | adapters, app, React DOM, Dexie                     |
| Adapters    | `src/adapters/`    | domain, application | React component tree (use ports instead)            |
| App shell   | `src/app/`         | all layers          | must not contain business rules                     |

<!-- markdownlint-enable MD013 MD060 -->

Boundary enforcement has two layers:

- Biome `noRestrictedImports` overrides provide fast feedback for literal
  alias, `src/`-relative, and bare layer-package imports in `src/domain/**` and
  `src/application/**`.
- The custom TypeScript import guard remains authoritative. It resolves
  relative imports, understands the path aliases, and runs through
  `bun run lint:imports` and `bun semantic`.

If Biome and the custom guard disagree, treat the Biome configuration as the
bug. The AST guard is the canonical boundary rule because it resolves the
actual import graph.

`src/app/` remains the inbound-adapter shell and may import every layer. It
must not accumulate business rules; that gap is tracked for later architecture
work rather than enforced by the 1.2.1 boundary skeleton.

### Domain layer contents

The domain layer contains:

- **Value types**: `RunState`, `Resources`, `TechDebtVector`,
  `AllocationPolicy`, `EthicsPolicy`, and the remaining aggregates from the HLD.
- **Pure simulation functions**: `simulateTick` and its constituent rule
  functions. These must not import React, Dexie, Web Audio, or any browser API.
- **Port interfaces**: The six driven ports —
  `GameStateRepository`, `Clock`, `RandomSource`, `AudioEventSink`,
  `AssetCatalogue`, and `TelemetrySink`. Interfaces live in `domain/ports/`.
  Adapters implement them in `src/adapters/`.

### Application layer contents

- **XState machines**: `app.machine`, `run.machine`, `policy.machine`,
  `event.machine`, `progression.machine`, and `audio.machine`. All machines
  live in `src/application/machines/`. ADR 003 accepts this centralized
  placement because these machines coordinate application workflows that cross
  feature UI boundaries.
- **Machine model tests**: the first machine harness uses XState v5 graph
  utilities from `xstate/graph` under Bun tests. Prefer graph-generated path
  coverage for reachability and impossible-state checks before wiring machines
  into React views. App machines may expose named XState action IDs for
  observability, but logging and metrics implementations must be provided at
  the app shell or adapter composition boundary, not imported into
  `src/application/machines/`.
- **Application services**: `startRun`, `applyPolicy`, `resolveEvent`, and
  similar use-case entry points. These orchestrate ports and machines but do
  not contain domain equations.
- **Selectors**: Read-only projections of `RunState` into UI-friendly shapes.

### Adapter layer contents

Concrete implementations of the driven ports:

<!-- markdownlint-disable MD013 MD060 -->

| Port                  | Adapter location                                 |
| --------------------- | ------------------------------------------------ |
| `GameStateRepository` | `adapters/persistence/dexie-*.ts`                |
| `Clock`               | `adapters/clock/browser-clock.ts`                |
| `RandomSource`        | `adapters/rng/sfc32.ts` (planned; roadmap 1.3.3) |
| `AudioEventSink`      | `adapters/audio/web-audio-engine.ts`             |
| `AssetCatalogue`      | `adapters/assets/manifest-loader.ts`             |
| `TelemetrySink`       | `adapters/telemetry/local-analytics.ts`          |

<!-- markdownlint-enable MD013 MD060 -->

Stub in-memory adapters (for tests) live alongside their real counterparts.

______________________________________________________________________

## Ports and adapters — conventions

### Defining a port

Ports are TypeScript interfaces in `src/domain/ports/`. They describe what the
application needs from infrastructure — not how that infrastructure works.

```typescript
// src/domain/ports/game-state-repository.ts
import type { IsoTimestamp, RunId, TickIndex } from "@domain/model/branded";
import type { DomainEvent, RunState, RunSummary } from "@domain/model/placeholders";

// The value types the interfaces below exchange; all are declared in full in
// the real file, with doc comments omitted here for brevity.
export type RunSnapshot = {
  readonly runId: RunId;
  readonly tick: TickIndex;
  readonly createdAt: IsoTimestamp;
  readonly lastAppliedSequence: number;
  readonly state: RunState;
};
export type EventLogEntry = {
  readonly runId: RunId;
  readonly tick: TickIndex;
  readonly sequence: number;
  readonly event: DomainEvent;
};
export type SnapshotCommit = {
  readonly events: readonly EventLogEntry[];
  readonly snapshot: RunSnapshot;
};
export type SnapshotKey = readonly [runId: RunId, tick: TickIndex];

export interface RunIndex {
  readonly save: (run: RunState) => Promise<void>;
  readonly load: (id: RunId) => Promise<RunState | undefined>;
  readonly list: () => Promise<readonly RunSummary[]>;
}

// SnapshotStore covers atomic commits and point reads by [runId, tick].
export interface SnapshotStore {
  readonly commitSnapshot: (commit: SnapshotCommit) => Promise<void>;
  readonly putSnapshot: (snapshot: RunSnapshot) => Promise<void>;
  readonly latestSnapshot: (runId: RunId) => Promise<RunSnapshot | undefined>;
  readonly snapshotAt: (key: SnapshotKey) => Promise<RunSnapshot | undefined>;
}

// EventLog covers the append-only, ordered event stream.
export interface EventLog {
  readonly appendEvents: (entries: readonly EventLogEntry[]) => Promise<void>;
  readonly eventsSince: (runId: RunId, fromSequence: number) => Promise<readonly EventLogEntry[]>;
}

// One adapter implements all three.
export type GameStateRepository = RunIndex & SnapshotStore & EventLog;
```

Members are property-style rather than methods so that `strictFunctionTypes`
checks adapter parameters contravariantly, catching an adapter that narrows a
port's parameter type.

The six driven ports and their contracts:

| Port                  | Methods                                                                                                                | Notes                                                                                                                                                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GameStateRepository` | `save`, `load`, `list`; `commitSnapshot`, `putSnapshot`, `latestSnapshot`, `snapshotAt`; `appendEvents`, `eventsSince` | Segregated into `RunIndex`, `SnapshotStore`, `EventLog`. `RunSnapshot.lastAppliedSequence` is the durable replay cursor; `eventsSince` is inclusive. Prefer `commitSnapshot`, which writes a batch and its snapshot atomically. |
| `Clock`               | `now`, `monotonicMillis`                                                                                               | Never read by the pure tick, which receives `dtSeconds`.                                                                                                                                                                        |
| `RandomSource`        | `nextUint32`, `nextUnitInterval`, `fork`, `snapshot`                                                                   | Pure and immutable: each draw returns `[value, next]`. `fork` takes a branded `SubstreamLabel`.                                                                                                                                 |
| `AudioEventSink`      | `emit`                                                                                                                 | Fire-and-forget. A sink never throws: a throw would corrupt the tick.                                                                                                                                                           |
| `TelemetrySink`       | `record`                                                                                                               | Fire-and-forget; same never-throws invariant.                                                                                                                                                                                   |
| `AssetCatalogue`      | `get`                                                                                                                  | `undefined` means absent; a rejected Promise means the load failed.                                                                                                                                                             |

Adapters that buffer work may also implement the optional `Flushable` capability
(`flush`), composed as `AudioEventSink & Flushable`. Flush on
`visibilitychange` while the page can still run; `pagehide` is a best-effort
fallback, not a completion guarantee.

`bun run lint:domain-placeholders` enforces the port rules mechanically: it
rejects `any` and `unknown`, validates `@placeholder:` markers against a
checked-in budget, and refuses any import that leaves `src/domain` or pulls in
a runtime package, including `require`, `import()`, and `import X = require()`.

The loader rule is syntactic, so it catches a `require` written where it is
used, but not one reached through an alias
(`const g = globalThis; g["require"]("x")`) or an arbitrary computed property.
Closing that needs resolved type information the guard does not use. Treat the
rule as a strong tripwire, not a sealed boundary.

A port must:

- Contain only types, interfaces, and type aliases.
- Not import from `adapters/`, `application/`, or any browser API.
- Use async return types only when the operation genuinely requires I/O.
- Not import any third-party runtime package.

### Domain model seam types

`src/domain/model/` holds the value types the ports exchange. They live in the
model, not in `ports/`, so a port never depends on another port.

**Branded primitives** (`branded.ts`). Each is its underlying primitive plus a
phantom tag, and its constructor performs no validation beyond returning the
input unchanged:

| Brand             | Underlying         | Constructor       | Use                                           |
| ----------------- | ------------------ | ----------------- | --------------------------------------------- |
| `RunId`           | `string`           | `runId`           | Identifier of one playthrough.                |
| `Seed`            | `number \| string` | `seed`            | User seed; strings are hashed by the adapter. |
| `TickIndex`       | `number`           | `tickIndex`       | Zero-based simulation tick.                   |
| `StageId`         | `string`           | `stageId`         | Progression stage in the content packs.       |
| `AssetId`         | `string`           | `assetId`         | Runtime asset in the manifest.                |
| `IsoTimestamp`    | `string`           | `isoTimestamp`    | Wall-clock instant from the `Clock`.          |
| `MonotonicMillis` | `number`           | `monotonicMillis` | Monotonic reading; never goes backwards.      |
| `SubstreamLabel`  | `string`           | `substreamLabel`  | Selects a deterministic random substream.     |

**Other seam types.** `RandomSourceSnapshot` is the serializable sfc32 state
and identity (`name`, `variant`, `version`, `state`) that the pure tick
consumes. `AudioEventTag` is the closed set of semantic audio tags, and
`AudioEvent` carries one as `tag`, with payloads arriving in 7.2.1. The
repository value types `RunSnapshot`, `EventLogEntry`, `SnapshotCommit`, and
`SnapshotKey` are declared in `src/domain/ports/game-state-repository.ts`.

### Implementing an adapter

Adapters implement port interfaces and live in `src/adapters/`.

```typescript
// src/adapters/persistence/dexie-game-state-repository.ts
import type { GameStateRepository } from "../../domain/ports/game-state-repository";

export class DexieGameStateRepository implements GameStateRepository {
  // ...
}
```

An adapter:

- Must implement one port interface per class.
- May import from domain and application layers.
- Must not contain domain rules or business logic.
- Must be independently testable against its port contract using the in-memory
  stub as the reference implementation.

### In-memory stubs

Every port must have an in-memory stub alongside the real adapter. Stubs are
used in unit tests and in the self-play runner (which runs without a browser).

Name the stub `<port-name>-stub.ts` and place it adjacent to the real adapter.

### Placeholder types and the 1.3.x seam

Aggregates that later roadmap tasks own do not exist yet, but the ports must
name them. They live in `src/domain/model/placeholders.ts` as opaque nominal
dead ends: no usable structure, so reading a field that does not exist is a
compile error and a premature dependency becomes a greppable `as` cast rather
than a silent break.

Each placeholder carries a `@placeholder:<task id>` marker naming the roadmap
task that replaces it. `bun run lint:domain-placeholders` validates the marker
format, enforces a checked-in budget of markers, and bans `any` and `unknown`
in the guarded subtree. The budget constant lives in
`scripts/check-domain-placeholders.ts`, and a downstream task reduces it as it
retires placeholders; real aggregates arrive with roadmap 1.3.1.

______________________________________________________________________

## Test conventions

### Unit and component tests

Tests live in `tests/`. The file convention is `<subject>.test.tsx` or
`<subject>.test.ts`.

All tests use `bun:test`. The test runner preloads `tests/setup-happy-dom.ts`,
which:

- Sets up a happy-dom window environment.
- Stubs asset imports (PNG, SVG, etc.) so component tests do not require a
  bundler.
- Initializes i18next via `tests/support/i18n-test-runtime.ts` so components
  that use `useTranslation` work without network access.

The `renderWithProviders` helper in `tests/utils/render-with-providers.tsx`
wraps the component under test in `DisplayModeProvider` and `ThemeProvider`.
Use it for any component that reads theme or display-mode context.

### Snapshot tests

Snapshot files are stored next to the test in a `__snapshots__/` directory
managed by Bun. Snapshot strings (e.g., `main.innerHTML`) are preferred over
DOM element snapshots.

Run `bun test --update-snapshots` to regenerate stale snapshots after an
intentional DOM change.

### End-to-end tests

Playwright tests live in `tests/e2e/`. Run them with:

```sh
bun test:e2e            # launches or reuses a dev server on supported hosts
bun test:e2e:container  # requires a dev server that is already running
```

`scripts/e2e.sh` dispatches on the host identifier: `ubuntu`, `debian`,
`linuxmint`, and `pop` run Playwright directly, so `bun test:e2e` launches or
reuses the dev server through the configuration described below. Other hosts
delegate to `scripts/e2e-container.sh`, which runs Playwright inside the
container image and expects a dev server to be reachable already; it performs a
pre-flight check and exits rather than starting one. Start a server before
using the container route, or point `PLAYWRIGHT_BASE_URL` at an existing one.

`playwright.config.ts` derives the base URL from `PLAYWRIGHT_BASE_URL`, which
defaults to `http://localhost:5173`. `resolvePort` fills in the protocol
default when the URL omits a port, and the tests pin that behaviour, so an
explicit port is never silently replaced.

Configuration probes the base URL before launching anything. If something
already accepts connections there, Playwright reuses it (`reuseExistingServer`)
and does not spawn a second dev server; a dev server started from another
checkout on port 5173 answers that probe, so the suite would run against that
checkout instead of this one. The fallback applies to the other failure mode:
when nothing answers the probe, but the preferred port still cannot be bound
because another process holds it on a specific address, `findAvailablePort`
binds an OS-assigned port and writes it back into the base URL. Set
`PLAYWRIGHT_SKIP_WEBSERVER=1` to skip both the probe and the launch when a
server is managed outside Playwright; the flag is read from the environment,
and tests that evaluate the configuration in a child process strip inherited
values first, so each case controls its own settings.

### Accessibility tests

Component accessibility checks use `@axe-core/playwright`. The
`tests/setup-vitest-a11y.ts` file registers the axe runner. Run:

```sh
bun test:a11y
```

______________________________________________________________________

## i18n conventions

User-visible strings must not be hardcoded in source files. The `bun semantic`
hardcoded-string check enforces this.

Translation keys follow kebab-case and are namespaced by feature:

```typescript
const { t } = useTranslation();
t("home-title");   // correct
t("homeTitle");    // avoid camelCase keys
```

Locale files are Fluent (`.ftl`) files in `public/locales/<locale>/`. The
default locale is `en-GB`. Add new locales by adding a directory and
registering the locale in `src/app/i18n/supported-locales.ts`.

### Locale metadata lookups

`src/app/i18n/supported-locales.ts` exposes three query helpers. Each accepts
an optional BCP 47 code and never throws for an unknown input:

| Helper               | Returns           | Behaviour                                        |
| :------------------- | :---------------- | :----------------------------------------------- |
| `getLocaleMetadata`  | `SupportedLocale` | Full code, then language-only, then the default. |
| `getLocaleDirection` | `TextDirection`   | The metadata direction, defaulting to `ltr`.     |
| `isRtlLocale`        | `boolean`         | `true` when the resolved direction is `rtl`.     |

The fallback ladder for `getLocaleMetadata("en")` is: no exact `en` entry, so
the language-only prefix resolves to the first English variant (`en-GB`). A
code with no language match (`"zz"`) or no argument at all resolves to
`DEFAULT_LOCALE`. `getLocaleDirection("ar")` returns `rtl`; an unknown code
returns `ltr`.

### Applying locale metadata to the document

`applyDocumentLocale(messageLanguage?, directionLanguage?)` in `src/i18n.ts`
writes `lang`, `dir`, and `data-direction` to `<html>` and mirrors them to
`<body>` when the body element exists. The two arguments can name different
languages:

- `lang` is the language of the messages actually rendered, taken from
  `messageLanguage` and defaulting to `DEFAULT_LOCALE`.
- `dir` and `data-direction` come from `directionLanguage`, the language the
  user selected, and default to `messageLanguage`.

The split matters when a selected bundle fails to load. i18next then renders
the fallback locale's messages while `i18n.language` still names the selection,
so the page language must identify the text on screen while the direction still
follows the user's choice: English fallback text under Arabic is `lang="en-GB"`
with `dir="rtl"`. The function is registered on two i18next events, and both
pass the two values separately:

- `initialized` applies `i18n.resolvedLanguage ?? i18n.language` as the
  message language and `i18n.language` as the direction language. i18next
  resolves `resolvedLanguage` before this event, so it already names the bundle
  that supplied the messages; the fallback covers the state where nothing has
  resolved.
- `languageChanged` applies `i18n.resolvedLanguage ?? nextLanguage` and
  `nextLanguage`. i18next recomputes `resolvedLanguage` before emitting the
  event, so the handler sees the bundle that will render the new language.

Both listeners are registered before `i18nReady` is created, so an
`initialized` event emitted during a synchronous init is not missed. The
handlers run instead of awaiting `i18nReady` at module scope, which keeps
module evaluation non-blocking while the first locale bundle is fetched.

`i18nReady` is the promise returned by the i18next `init` chain. React
components await it indirectly through `useTranslation` and Suspense; direct
consumers can `await i18nReady` before reading locale-dependent state outside
React:

```typescript
import { i18nReady } from "./i18n";

await i18nReady;
// i18n.hasLoadedNamespace("common") === true when the fetch succeeded
```

`applyDocumentLocale` is safe to call where there is no `document`. It also
tolerates a document that is still being parsed: when the root element is
missing it reports `operation: "i18n.applyDocumentLocale"` and
`reason: "missing-document-element"` through `appLogger` and returns without
throwing, and when only `<body>` is missing it updates `<html>` and skips the
mirrored body attributes. See
[DOM access at module scope](#dom-access-at-module-scope).

### Validating Fluent placeholders

`bun run lint:ftl-vars` runs `scripts/check-fluent-vars.ts`, which compares
every locale against the base locale named by `FTL_BASE_LOCALE` (default
`en-GB`). It fails when:

- a translation is missing a `$variable` the base locale uses, or adds one the
  base locale does not;
- a `.ftl` file cannot be parsed, reporting the parser message and line;
- a locale path cannot be read, reporting the path and the operating-system
  error.

The walk covers `public/locales/<locale>/` recursively, so nested namespaces
are included. A message or term that legitimately diverges from the base locale
opts out with a `# vars: ignore-mismatch` comment. The checker runs as part of
`bun run test:all`.

The module splits queries from the CLI boundary. `parseResource` takes the
contents of one `.ftl` file and returns a `ParseOutcome`;
`readLocalePlaceholders` takes a locale and returns a `LocaleReadResult`
holding both the placeholders and any `LocaleFailure` entries, so neither
function logs, throws, or changes the exit status. Only
`readLocalePlaceholders` accepts an optional `LocaleFileSystem`, which the unit
tests replace to exercise the unreadable-path branches without depending on
real permissions. The CLI boundary alone reports the collected failures and
sets the exit status.

______________________________________________________________________

## DOM access at module scope

Module evaluation can run before the parser has created `<body>` or `<html>`.
`lib.dom` types both as non-null, so code that trusts the types can throw an
opaque `TypeError` from a property assignment. Import the accessors in
`src/app/dom/document-body.ts` instead of touching `document.body` or
`document.documentElement` directly:

| Helper               | Returns                 | Use when                                        |
| :------------------- | :---------------------- | :---------------------------------------------- |
| `getAmbientDocument` | `Document \| undefined` | Reading the global once at an application edge. |
| `getDocumentBody`    | `HTMLElement \| null`   | Writing body-level attributes or mounting.      |
| `getDocumentElement` | `HTMLElement \| null`   | Writing document-level `lang` or `dir`.         |
| `isTestEnvironment`  | `boolean`               | Skipping browser bootstrap under tests.         |

`getAmbientDocument` is the sole ambient-document boundary: it is the only
place in the module tree that reads the global `document`. Every other consumer
takes a `Document | undefined` argument, so it stays testable with a stub and
the absent-document case is visible in the type. Application edges such as
`src/main.tsx`, `src/i18n.ts`, and the theme provider call the accessor once
per operation and pass its result to `getDocumentBody` or `getDocumentElement`,
which return `null` for a missing document, root element, or body.

`src/app/dom/runtime-environment.ts` exposes `isTestEnvironment`, which probes
both `process` and `process.env` before reading `NODE_ENV`. The browser bundle
has no `process` at all, and some bundlers install a shim without `env`, so the
probe takes an injectable host object and never mutates the global one. A
missing document root is reported through `appLogger` with a stable `operation`
and `reason`; it is not silently ignored, because the user-visible effect is
that locale or theme attributes keep their previous values.

______________________________________________________________________

## Theme and token conventions

### Theme identifiers

The two built-in themes are `vibe-coder-night` and `vibe-coder-day`. Do not use
the legacy `vibecoder-*` form.

### localStorage key

The active theme is persisted under the key `vibe-coder.theme`. The provider
performs a one-time migration from the legacy `vibecoder.theme` key on mount.

### Provider APIs

Both shell providers publish their context type, so a caller can name what the
hook returns rather than inferring it.

`src/app/providers/theme-provider.tsx` exports:

| Export              | Purpose                                                         |
| :------------------ | :-------------------------------------------------------------- |
| `ThemeProvider`     | Applies the active theme to the document and persists it.       |
| `useTheme`          | Returns `ThemeContextValue`; throws outside a `ThemeProvider`.  |
| `ThemeContextValue` | `theme`, the readonly `themes` list, and `setTheme`.            |
| `ThemeName`         | Union derived from `AVAILABLE_THEMES`, not written out by hand. |
| `AVAILABLE_THEMES`  | The shipped themes in selection order.                          |

Read `AVAILABLE_THEMES` rather than hard-coding theme identifiers: it is the
single source both for the union and for anything that has to offer a choice.
An unrecognized stored value is discarded and the default reapplied, and the
legacy key migration described above happens once on mount.

`src/app/providers/display-mode-provider.tsx` exports:

| Export                    | Purpose                                                                                    |
| :------------------------ | :----------------------------------------------------------------------------------------- |
| `DisplayModeProvider`     | Resolves the layout mode and publishes it.                                                 |
| `useDisplayMode`          | Returns `DisplayModeContextValue`; throws outside a provider.                              |
| `DisplayModeContextValue` | The mode, its two predicates, and the four controls.                                       |
| `DisplayMode`             | `"hosted"` frames the shell in a fixed mobile viewport; `"full-browser"` fills the window. |

The mode is resolved in order. A value stored under `vibecoder.displayMode`
wins; otherwise a viewport narrower than 768 pixels defaults to
`"full-browser"` and anything wider to `"hosted"`. Until a mode is chosen
explicitly the provider keeps following the viewport, so `hasUserPreference` is
what distinguishes an inferred mode from a chosen one.

`setMode` records the choice and stops the viewport from overriding it;
`setHosted` and `setFullBrowser` are shorthands for it. `resetToSystemDefault`
clears the stored preference and hands control back to the viewport. Every
storage failure is logged through `appLogger` and swallowed, so a browser with
storage disabled degrades to viewport-driven behaviour rather than failing.

### Rebuilding tokens

Token source files live in `tokens/src/themes/`. After editing them, rebuild:

```sh
bun tokens:build
```

This generates CSS custom properties and TypeScript token exports in
`tokens/dist/`. The output directory is not tracked in git.

The build runs two stages. Style Dictionary reads `tokens/src/tokens.json` and
emits `dist/css/variables.css`; then `tokens/build/style-dictionary.js`
resolves every `{path.to.token}` reference, derives per-theme core and alias
custom properties, and writes the Tailwind preset, daisyUI theme plugin blocks,
and TypeScript exports beside it. The pure transformers live in
`tokens/build/token-resolve.js`, which sorts keys with a numeric-aware collator
so the generated artefacts are byte-for-byte stable across machines.

A reference is resolved only when it occupies the whole value:
`{path.to.token}` is replaced, while an embedded reference such as
`solid {missing}` is copied through unchanged and is not validated during the
build. A circular or unknown whole-value reference fails the build rather than
emitting an empty value.

### Tailwind and PostCSS

`postcss.config.js` runs Tailwind CSS v4 and then Autoprefixer. A small local
plugin then removes daisyUI's `@property --radialprogress` declaration, which
Lightning CSS otherwise warns about on every production build. The property is
no longer load-bearing once Tailwind has inlined the utilities that use it, so
removing it keeps builds quiet without changing rendered output.

### Visual design references

The [in-game design system](in-game-design-system.html) documents the component
palette, colour grammar, and layer composition that inform interface
implementation. The [game HUD mockup](vibe-coder-game-hud-mockup.html) is an
example of the in-game visuals showing the main dashboard layout and player
controls; treat it as the primary visual reference for run-screen
implementation.

______________________________________________________________________

## Determinism, randomness, and parameter packs

The simulation is deterministic. Given the same seed, parameter pack, command
sequence, and tick ordering, a run must reproduce. Two engineering rules follow
from this contract:

- The seeded pseudo-random number generator is **sfc32** (Chris
  Doty-Humphrey, in the bryc-2022 JavaScript reference port). Seeds are hashed
  with `xmur3` when supplied as strings, expanded to the 128-bit sfc32 state
  via four `SplitMix32` steps, and warmed with 12 discarded outputs.
  Independent substreams derive per feature; sfc32 has no jump-ahead by design.
  See ADR 005 for the rationale, the runner-up algorithm (`xoshiro128++`), and
  the golden-vector test discipline.
- Domain and application code must obtain randomness through the
  `RandomSource` port (introduced in roadmap item 1.2.2 and implemented in
  1.3.3). Direct calls to `Math.random`, `crypto.getRandomValues`,
  `crypto.randomUUID`, and `Date.now` are forbidden in those layers; the
  import-boundary linter will be tightened to enforce this when the port and
  adapter land. The property-test framework's own random number generator (RNG),
  `pure-rand` via `fast-check`, is intentionally decoupled from the game
  stream.

Every saved run carries pinned parameter-pack identity (`id`, `version`,
`contentHash`) and PRNG identity (`prngName`, `prngVariant`, `prngVersion`,
`prngState`) alongside the schema version, simulation-tick contract version,
seed, and event-log tail digest. The migration policy refuses silent
advancement: PATCH-only metadata edits may rebind silently when the
canonicalized numeric subset is byte-identical, MINOR bumps require an explicit
player-initiated upgrade prompt, and MAJOR bumps quarantine existing runs as
read-only and archive-only. Any PRNG change forces a parameter-pack MAJOR bump.
JSON exports embed the full pack body so that imports on another machine can
validate the hash. See ADR 005 for the full policy.

______________________________________________________________________

## CI pipeline

The CI workflow runs the same gate sequence as local development:

```text
check-fmt → lint → typecheck → test → spelling → docs:check → bun semantic
```

The semantic lint job (`semantic-lint.yml`) uses `astral-sh/setup-uv` to install
`uv`. It runs `make spelling` before the existing `bun semantic` gate, without
requiring a separate persistent Python environment. The same job runs
`bun run docs:check` unconditionally, so the documentation gate fails CI in its
own right rather than only through the `test:all` aggregate.

That job also runs Oxlint as its own unconditional step after `bun semantic`.
`bun semantic` covers Biome but not Oxlint, and no other CI job runs
`make lint`, so without the separate step the Unicorn and Deslop rules in
`.oxlintrc.json` would only ever run on a developer's machine. The step invokes
the committed `bun run oxlint` script, so it applies the same rule set that
`make lint` applies locally after Biome; ADR 012 records the decision.
`tests/workflow-runners.config.test.ts` asserts the step exists and carries no
`if:` condition, and `tests/oxlint.config.test.ts` asserts `make lint` runs
Biome before Oxlint.

The same workflow's `build-test` job builds the site and runs the test suite on
every pull request and on pushes to `main`: `bun install --frozen-lockfile`,
`bun run tokens:build`, `bun run build` and `bun run test`. It is not a matrix,
so it reports under the single context `build-test`, which is a required check
beside `lint`. Without it, no pull-request job built the site or ran the suite,
so automerge could land a Dependabot bump that broke either.
`tests/workflow-build-test.config.test.ts` holds the job's triggers, its four
commands and the absence of any `if:` or matrix. The `lint` job runs that file
as well, so deleting `build-test` still fails a check that runs.

The semantic-lint, build-test, and Pages build and deployment jobs run on the
GitHub-hosted `ubuntu-latest` runner. `tests/workflow-runners.config.test.ts`
parses every workflow and fails if any job names another runner, so a
self-hosted label cannot return unnoticed. The repository therefore declares no
self-hosted labels and carries no `.github/actionlint.yaml`.

______________________________________________________________________

## ADR index

| ADR | Decision                                                    |
| --- | ----------------------------------------------------------- |
| 001 | Build an offline-first React PWA.                           |
| 002 | Adopt hexagonal architecture for domain boundaries.         |
| 003 | Use XState for workflow orchestration.                      |
| 004 | Persist runs with Dexie snapshots and event logs.           |
| 005 | Use deterministic simulation and parameter packs.           |
| 006 | Use adversarial self-play for parameter tuning.             |
| 007 | Keep the runtime interface authoritative and deterministic. |
| 008 | Use development-time image generation with asset promotion. |
| 009 | Use semantic audio events for reactive sound.               |
| 010 | Run fixed-tick simulation outside React rendering.          |
| 011 | Use TLA+ for self-play promotion safety.                    |
| 012 | Adopt Oxlint with the Unicorn and Deslop plugins.           |

______________________________________________________________________

## Spelling conventions

The project uses Oxford -ize throughout:

- civilization
- visualization
- quantization
- optimization

Run `make spelling` to regenerate `typos.toml` from the shared estate
dictionary and `typos.local.toml` overlay and scan tracked Markdown. It runs
the pinned `typos-config-builder gate`, which also checks the shared phrase
corrections and refreshes its untracked cache only when the remote authority is
newer. Commit the regenerated file and never edit it by hand. Bump the pin by
changing `TYPOS_CONFIG_BUILDER_VERSION` in the `Makefile`.

Design documents must use neutral phrasing — avoid first-person pronouns (`we`,
`our`, `I`, `us`).
