/**
 * @file Import-hygiene rejection fixtures for the domain seam guard.
 *
 * Each case pairs a guarded-file source with the diagnostic fragment a
 * violation must contain. The list grows with every route a dependency can
 * take, so keeping it here keeps the test file readable and under the size
 * limit.
 */

/** One rejection fixture: a guarded source and the text its violation names. */
export type ImportHygieneRejection = readonly [
  description: string,
  sourceText: string,
  expected: string,
];

/**
 * Sources that must each produce exactly one import-hygiene violation.
 *
 * @example
 * ```ts
 * importHygieneRejections[0][0]; // "a third-party type import"
 * ```
 */
export const importHygieneRejections: readonly ImportHygieneRejection[] = [
  ["a third-party type import", 'import type { RandomGenerator } from "pure-rand";', "pure-rand"],
  ["a node builtin import", 'import type { PathLike } from "node:fs";', "node:fs"],
  [
    "a value import even from the domain",
    'import { runId } from "@domain/model/branded";',
    "type-only",
  ],
  ["an import-type expression", 'export type External = typeof import("pure-rand");', "pure-rand"],
  [
    "a default value import even when named bindings are type-only",
    'import Default, { type Foo } from "@domain/model/placeholders";',
    "type-only",
  ],
  ["a value re-export", 'export { runId } from "./branded";', "type-only"],
  [
    "an inline type-specifier import, which still emits a runtime import",
    'import { type Seed } from "./branded";',
    "type-only",
  ],
  ["an inline type-specifier re-export", 'export { type Seed } from "./branded";', "type-only"],
  [
    "a type-only import-equals require of a third-party package",
    'import type TS = require("typescript");',
    "typescript",
  ],
  ["a runtime import() call", 'export const load = () => import("./branded");', "dynamic import"],
  [
    "a computed runtime import() call",
    "export const load = (p: string) => import(p);",
    "dynamic import",
  ],
  [
    "a runtime require() call, which Bun serves inside ESM",
    'export const d = require("pure-rand");',
    'runtime loader "require"',
  ],
  [
    "a parenthesized require() call",
    'export const d = (require)("dexie");',
    'runtime loader "require"',
  ],
  [
    "a parenthesized import.meta.require() call",
    'export const d = (import.meta.require)("dexie");',
    'runtime loader "require"',
  ],
  [
    "a module.require() call",
    'export const d = module.require("dexie");',
    'runtime loader "require"',
  ],
  [
    "a parenthesized import.meta receiver",
    'export const d = (import.meta).require("dexie");',
    'runtime loader "require"',
  ],
  [
    "a parenthesized module receiver",
    'export const d = (module).require("dexie");',
    'runtime loader "require"',
  ],
  [
    "a parenthesized globalThis element-access receiver",
    'export const d = (globalThis)["require"]("dexie");',
    'runtime loader "require"',
  ],
  [
    "a triple-slash types directive for an external package",
    '/// <reference types="react" />\nexport type X = string;',
    "triple-slash",
  ],
  [
    "a triple-slash path directive out of src/domain",
    '/// <reference path="../../scripts/x.d.ts" />\nexport type X = string;',
    "triple-slash",
  ],
  [
    "a runtime loader acquired as a value",
    'const load = import.meta.require;\nexport const d = load("dexie");',
    'runtime loader "require"',
  ],
  [
    "a bare require acquired as a value",
    'const load = require;\nexport const d = load("dexie");',
    'runtime loader "require"',
  ],
  [
    "a bracketed loader acquired as a value",
    'const load = import.meta["require"];\nexport const d = load("dexie");',
    'runtime loader "require"',
  ],
  [
    "a non-null-asserted require() call",
    'export const d = require!("dexie");',
    'runtime loader "require"',
  ],
  [
    "a require aliased into an object literal",
    'const loaders = { load: require };\nexport const d = loaders.load("dexie");',
    'runtime loader "require"',
  ],
  [
    "a require returned from an arrow",
    "export const load = () => require;",
    'runtime loader "require"',
  ],
  [
    "a loader reached through an as-cast receiver",
    'export const d = (import.meta as ImportMeta).require("dexie");',
    'runtime loader "require"',
  ],
  [
    "a loader called through a satisfies wrapper",
    'export const d = (require satisfies typeof require)("dexie");',
    'runtime loader "require"',
  ],
  [
    "a require rebound through its bind method",
    'const load = require["bind"](null);\nexport const d = load("dexie");',
    'runtime loader "require"',
  ],
  [
    "a parenthesized computed element key",
    'export const e = import.meta[("require")]("pure-rand");',
    'runtime loader "require"',
  ],
  [
    "a computed element key on a loader receiver",
    'export const e = import.meta[key]("pure-rand");',
    'runtime loader "require"',
  ],
  [
    "a require whose result is extended to form a class",
    'export class E extends (require.call(null, "x").EventEmitter) {}',
    'runtime loader "require"',
  ],
  [
    "a loader destructured in an assignment",
    'let load: typeof require;\n({ require: load } = import.meta);\nexport const d = load("x");',
    'runtime loader "require"',
  ],
  [
    "a require used as an object destructuring default",
    'const { load = require } = {};\nexport const d = load("x");',
    'runtime loader "require"',
  ],
  [
    "a require used as an array destructuring default",
    'const [load = require] = [];\nexport const d = load("x");',
    'runtime loader "require"',
  ],
];
