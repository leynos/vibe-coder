/**
 * @file TypeScript expression helpers shared by the domain seam guards.
 *
 * The loader rules and the import-hygiene rules both need to see through
 * TypeScript's erased wrappers (`(…)`, `!`, `as`, `satisfies`, `<T>x`) and to
 * read the dotted name of a simple access chain. Keeping that in one place
 * means a new wrapper is handled once, not in every rule.
 *
 * @example
 * ```ts
 * wrapUnwrap(importMetaAsExpression); // the inner import.meta
 * expressionText(importMeta);         // "import.meta"
 * ```
 */

import ts from "typescript";

/** Wrappers TypeScript erases, so classification sees the real expression. */
const ERASED_WRAPPERS = [
  ts.isParenthesizedExpression,
  ts.isNonNullExpression,
  ts.isAsExpression,
  ts.isSatisfiesExpression,
  ts.isTypeAssertionExpression,
] as const;

/**
 * Strip the wrappers TypeScript erases, so checks see the real expression.
 *
 * @example
 * ```ts
 * // (import.meta)        -> import.meta
 * // (import.meta as M)   -> import.meta
 * ```
 */
export function isErasedWrapper(expression: ts.Expression): boolean {
  return ERASED_WRAPPERS.some((isWrapper) => isWrapper(expression));
}

export function wrapUnwrap(expression: ts.Expression): ts.Expression {
  for (const isWrapper of ERASED_WRAPPERS) {
    if (isWrapper(expression)) {
      return wrapUnwrap(expression.expression);
    }
  }

  return expression;
}

/**
 * Return the dotted name of a simple property-access chain, or the empty string.
 *
 * @example
 * ```ts
 * // import.meta          -> "import.meta"
 * // (import.meta as M)   -> "import.meta"
 * // getRules()           -> ""
 * ```
 */
export function expressionText(expression: ts.Expression): string {
  const target = wrapUnwrap(expression);
  return dottedName(target);
}

/**
 * Return the dotted name of an unwrapped expression, or the empty string.
 *
 * @example
 * ```ts
 * // module            -> "module"
 * // import.meta       -> "import.meta"
 * // getRules()        -> ""
 * ```
 */
function dottedName(expression: ts.Expression): string {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  if (ts.isMetaProperty(expression)) {
    const keyword = expression.keywordToken === ts.SyntaxKind.ImportKeyword ? "import" : "new";
    return `${keyword}.${expression.name.text}`;
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const owner = dottedName(expression.expression);
    return owner === "" ? "" : `${owner}.${expression.name.text}`;
  }

  return "";
}
