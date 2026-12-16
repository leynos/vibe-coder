/**
 * @file Runtime-loader detection for the domain seam guard.
 *
 * Bun serves `require` inside ES modules, so ESM syntax alone does not stop a
 * domain file from pulling in a runtime dependency. This module answers one
 * question — "is this expression a module loader?" — for every shape that can
 * ask it: `import()`, `require`, `import.meta.require`, element access, and a
 * loader acquired as a value.
 *
 * @example
 * ```ts
 * isRuntimeLoader(node.expression); // true for a runtime `import()` call
 * ```
 */

import ts from "typescript";

/**
 * Return true for the callees that load a module at runtime.
 *
 * The `require` property is only a loader on a receiver that owns one:
 * `import.meta`, `module`, or the global object. Matching the bare property
 * name would reject an ordinary `rules.require(value)` call, and ignoring the
 * receiver would open a bypass. Parenthesized callees are unwrapped first,
 * because `(require)("x")` is the same call.
 *
 * @example
 * ```ts
 * // import("./x")                    -> true
 * // require("./x")                   -> true
 * // import.meta.require("./x")       -> true
 * // import.meta["require"]("./x")    -> true
 * // module.require("./x")            -> true
 * // rules.require(true)              -> false
 * // (require)("./x")                 -> true  (parentheses unwrapped)
 * ```
 */
export function isRuntimeLoader(expression: ts.Expression): boolean {
  if (expression.kind === ts.SyntaxKind.ImportKeyword) {
    return true;
  }

  // Parentheses, non-null assertions, and `as` casts are all erased, so they
  // cannot change which loader is being called.
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  ) {
    return isRuntimeLoader(expression.expression);
  }

  if (ts.isIdentifier(expression)) {
    return expression.text === "require";
  }

  if (ts.isPropertyAccessExpression(expression)) {
    return isRequireOnLoaderReceiver(expression.expression, expression.name.text);
  }

  // `import.meta["require"](...)` is the same loader as the dotted form.
  if (ts.isElementAccessExpression(expression)) {
    const key = expression.argumentExpression;
    return (
      ts.isStringLiteralLike(key) && isRequireOnLoaderReceiver(expression.expression, key.text)
    );
  }

  return false;
}

/**
 * Return true when a node is a reference to a runtime loader.
 *
 * @example
 * ```ts
 * // require                     -> true
 * // import.meta.require         -> true
 * // import.meta["require"]      -> true
 * // rules.require               -> false
 * ```
 */
export function isLoaderReference(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) {
    return node.text === "require";
  }

  if (ts.isPropertyAccessExpression(node)) {
    return isRequireOnLoaderReceiver(node.expression, node.name.text);
  }

  // `import.meta["require"]` is the same loader as the dotted form.
  if (ts.isElementAccessExpression(node)) {
    const key = node.argumentExpression;
    return ts.isStringLiteralLike(key) && isRequireOnLoaderReceiver(node.expression, key.text);
  }

  return false;
}

/**
 * Return true when a node acquires a loader as a value rather than calling it.
 *
 * @example
 * ```ts
 * // const load = import.meta.require        -> true
 * // call(import.meta.require, "x")          -> true
 * // import.meta.require("x")                -> false  (handled as a call)
 * // const rules = { require: fn }           -> false
 * // type R = { readonly require: boolean }  -> false
 * // const r = rules.require                 -> false  (not a loader receiver)
 * ```
 */
export function isLoaderAcquisition(node: ts.Node): boolean {
  if (!isLoaderReference(node) || isDirectCallee(node)) {
    return false;
  }

  const parent = node.parent;

  // A property key or a type-member name declares a shape; it loads nothing.
  // The *initializer* is a value position, so `{ load: require }` does.
  if (ts.isPropertyAssignment(parent)) {
    return parent.initializer === node;
  }
  if (ts.isPropertySignature(parent) && parent.name === node) {
    return false;
  }

  // Only a value position counts. Initializers, arguments, array elements,
  // return values, and assignments are the routes that move a loader around.
  return (
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isBinaryExpression(parent) ||
    ts.isCallExpression(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isReturnStatement(parent) ||
    ts.isParenthesizedExpression(parent) ||
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isArrowFunction(parent)
  );
}

/**
 * Return true when a node declares a property rather than reading one.
 *
 * `const rules = { require: … }` names a property; it does not acquire a
 * loader.
 *
 * @example
 * ```ts
 * // `require` in `{ require: fn }`             -> true
 * // `require` in `{ ["require"]: fn }`         -> true
 * // `require` in `obj.require`                 -> false
 * ```
 */
export function isPropertyName(node: ts.Node): boolean {
  if (ts.isPropertyAssignment(node.parent) && node.parent.name === node) {
    return true;
  }

  return ts.isStringLiteralLike(node) && ts.isPropertyAssignment(node.parent);
}

/**
 * Return true when a node is the *name* of a callee, as in `rules.require(…)`.
 *
 * Such a name is part of a call expression that the call rule already handles,
 * so treating it as an acquired value would double-report.
 */
export function isCalleeName(node: ts.Node): boolean {
  const parent = node.parent;
  return ts.isPropertyAccessExpression(parent) && parent.name === node && isDirectCallee(parent);
}

/**
 * Return true when a node is the callee of a call, ignoring parentheses.
 *
 * @example
 * ```ts
 * // callee of require("x")     -> true
 * // callee of (require)("x")   -> true
 * // `require` used as a value  -> false
 * ```
 */
export function isDirectCallee(node: ts.Node): boolean {
  let current: ts.Node = node;
  while (
    current.parent !== undefined &&
    (ts.isParenthesizedExpression(current.parent) ||
      ts.isNonNullExpression(current.parent) ||
      ts.isAsExpression(current.parent))
  ) {
    current = current.parent;
  }

  return ts.isCallExpression(current.parent) && current.parent.expression === current;
}

/** Names of the receivers that own a module-loading `require`. */
const LOADER_RECEIVER_NAMES = new Set(["import.meta", "module", "globalThis", "global"]);

/**
 * Return true when `receiver.<name>` names a module loader.
 *
 * @example
 * ```ts
 * // isRequireOnLoaderReceiver(import.meta, "require") -> true
 * // isRequireOnLoaderReceiver(module, "require")      -> true
 * // isRequireOnLoaderReceiver(rules, "require")       -> false
 * // isRequireOnLoaderReceiver(import.meta, "resolve") -> false
 * ```
 */
export function isRequireOnLoaderReceiver(receiver: ts.Expression, name: string): boolean {
  return name === "require" && LOADER_RECEIVER_NAMES.has(expressionText(receiver));
}

/**
 * Return the dotted name of a simple property-access chain, or the empty string.
 *
 * @example
 * ```ts
 * // expressionText(import.meta)              -> "import.meta"
 * // expressionText((import.meta))            -> "import.meta"
 * // expressionText(module)                   -> "module"
 * // expressionText(getRules())               -> ""
 * ```
 */
export function expressionText(expression: ts.Expression): string {
  // `(import.meta).require(…)` is the same receiver as the bare form.
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  ) {
    return expressionText(expression.expression);
  }

  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  // `import.meta` is a MetaProperty node, not a property-access chain.
  if (ts.isMetaProperty(expression)) {
    return `${expression.keywordToken === ts.SyntaxKind.ImportKeyword ? "import" : "new"}.${expression.name.text}`;
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const owner = expressionText(expression.expression);
    return owner === "" ? "" : `${owner}.${expression.name.text}`;
  }

  return "";
}
