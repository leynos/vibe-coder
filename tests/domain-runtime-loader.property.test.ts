/**
 * @file Property tests for the runtime-loader guard.
 *
 * The guard's rule is stated over receiver, wrapper, access form, and value
 * position. The fixture tables pin examples; these properties generate the
 * combinations, so a rule that silently stopped covering one axis fails here.
 */

import { describe, expect, it } from "bun:test";
import fc from "fast-check";
import ts from "typescript";

import { isLoaderValueReference } from "../scripts/domain-runtime-loader";

/** Receivers that own a module-loading `require`. */
const LOADER_RECEIVERS = ["import.meta", "module", "globalThis", "global"] as const;

/** Access forms that reach a loader on a given receiver. */
const ACCESS_FORMS = [
  (receiver: string) => `${receiver}.require`,
  (receiver: string) => `${receiver}["require"]`,
] as const;

/** Wrappers TypeScript erases, including the identity. */
const WRAPPERS = [
  (value: string) => value,
  (value: string) => `(${value})`,
  (value: string) => `(${value} as unknown)`,
  (value: string) => `${value}!`,
] as const;

/**
 * Parse a one-expression source and return its root expression.
 *
 * @param sourceText - A single expression such as `require("x")`.
 * @returns The parsed expression node.
 *
 * @example
 * ```ts
 * parseExpression("require('x')").kind; // CallExpression
 * ```
 */
function parseExpression(sourceText: string): ts.Expression {
  const source = ts.createSourceFile(
    "probe.ts",
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const [statement] = source.statements;
  if (statement === undefined || !ts.isExpressionStatement(statement)) {
    throw new Error(`not an expression: ${sourceText}`);
  }
  return statement.expression;
}

/**
 * Return true when any node in a whole expression is reported as a loader.
 *
 * @param sourceText - A single expression to inspect in full.
 * @returns `true` when any node is reported.
 *
 * @example
 * ```ts
 * isReported('require("x")'); // true
 * ```
 */
function isReported(sourceText: string): boolean {
  const root = parseExpression(sourceText);
  let found = false;
  const visit = (node: ts.Node): void => {
    found ||= isLoaderValueReference(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

describe("runtime loader guard properties", () => {
  it("reports every value-position route to a loader, however it is wrapped", () => {
    const property = fc.property(
      fc.constantFrom(...LOADER_RECEIVERS),
      fc.constantFrom(...ACCESS_FORMS),
      fc.constantFrom(...WRAPPERS),
      (receiver, access, wrap) => {
        // Call the loader, wrapping the callee so the erased-wrapper path is
        // exercised alongside the access form.
        const callee = wrap(access(receiver));
        expect(isReported(`${callee}("x")`)).toBe(true);
      },
    );

    return fc.assert(property);
  });

  it("never reports a name-only or type-only position", () => {
    const property = fc.property(
      fc.constantFrom(
        // Object literal key, ordinary member read, and an unrelated function.
        "({ require: 1 })",
        "(rules.require)",
        "((r) => r)",
        "(({ require: r }) => r)",
      ),
      (source) => {
        expect(isReported(source)).toBe(false);
      },
    );

    return fc.assert(property);
  });
});
