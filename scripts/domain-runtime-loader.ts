/**
 * @file Runtime-loader detection for the domain seam guard.
 *
 * Bun serves `require` inside ES modules, so ESM syntax alone does not stop a
 * domain file from pulling in a runtime dependency. Earlier revisions tried to
 * enumerate the shapes a loader could take and were bypassed one shape at a
 * time: parentheses, `as`, `satisfies`, non-null assertions, element access,
 * aliases. That is an unwinnable game, because a loader is only ever *called*.
 *
 * So the rule is now total rather than shape-based: a guarded file may not
 * evaluate a runtime loader at all. Either it calls one (rejected), or it
 * acquires one as a value (also rejected, because the call would then happen
 * somewhere the guard cannot see). The only exception is a *declaration* — a
 * property key or a type-member name that merely spells the word.
 *
 * @example
 * ```ts
 * isRuntimeLoaderCall(node) || isLoaderAcquisition(node); // true for any route
 * ```
 */

import ts from "typescript";

/** Names of the receivers that own a module-loading `require`. */
const LOADER_RECEIVER_NAMES = new Set(["import.meta", "module", "globalThis", "global"]);

/**
 * Strip wrappers TypeScript erases, so classification sees the real callee.
 *
 * Parentheses, `!`, `as`, and `satisfies` all disappear in the emitted code, so
 * every one of them is transparent here. Missing any single wrapper is exactly
 * the class of bug this function exists to prevent.
 *
 * @example
 * ```ts
 * // (require)("x")                    -> require
 * // (require satisfies Fn)("x")       -> require
 * // (import.meta as M).require        -> import.meta.require
 * ```
 */
function unwrap(expression: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    return unwrap(expression.expression);
  }

  if (ts.isPropertyAccessExpression(expression)) {
    return expression;
  }

  return expression;
}

/**
 * Return true when an expression evaluates a module loader.
 *
 * @example
 * ```ts
 * // import("./x")                    -> true
 * // require("./x")                   -> true
 * // import.meta.require("./x")       -> true
 * // import.meta["require"]("./x")    -> true
 * // module.require("./x")            -> true
 * // rules.require(true)              -> false
 * ```
 */
export function isRuntimeLoader(expression: ts.Expression): boolean {
  const callee = unwrap(expression);

  if (callee.kind === ts.SyntaxKind.ImportKeyword) {
    return true;
  }

  if (ts.isIdentifier(callee)) {
    return callee.text === "require";
  }

  if (ts.isPropertyAccessExpression(callee)) {
    return isRequireOnLoaderReceiver(callee.expression, callee.name.text);
  }

  if (ts.isElementAccessExpression(callee)) {
    const key = callee.argumentExpression;
    return ts.isStringLiteralLike(key) && isRequireOnLoaderReceiver(callee.expression, key.text);
  }

  return false;
}

/**
 * Return true when a node is a call to a module loader, whatever its shape.
 *
 * @example
 * ```ts
 * // require("x")                     -> true
 * // (require)("x")                   -> true
 * // require!("x")                    -> true
 * // loaders.load("x")                -> false  (alias; see isLoaderAcquisition)
 * ```
 */
export function isRuntimeLoaderCall(node: ts.Node): boolean {
  return ts.isCallExpression(node) && isRuntimeLoader(node.expression);
}

/**
 * Return true when a node references a loader without calling it there.
 *
 * Declarations that merely spell the word — a property key, a type-member name,
 * a method name — are not references. Everything else is, including members of
 * an object literal and an arrow body: those move the loader somewhere the
 * call rule cannot follow.
 *
 * @example
 * ```ts
 * // const load = import.meta.require        -> true
 * // ({ load: require })                     -> true
 * // () => require                           -> true
 * // const rules = { require: fn }           -> false  (property key)
 * // type R = { readonly require: boolean }  -> false  (type member)
 * ```
 */
export function isLoaderAcquisition(node: ts.Node): boolean {
  if (!isLoaderReference(node)) {
    return false;
  }

  // `typeof require` names a type; it loads nothing.
  if (isInTypePosition(node)) {
    return false;
  }

  const parent = node.parent;

  if (parent === undefined) {
    return false;
  }

  // A callee is handled by the call rule; do not double-report it, however
  // many transparent wrappers sit between it and the call.
  if (isCalleeOfCall(node)) {
    return false;
  }

  // The `require` inside `module.require` is the name of the property access,
  // which is examined as a whole; on its own it is not a reference.
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return false;
  }

  // An element-access key is likewise part of the access, not a reference.
  if (ts.isElementAccessExpression(parent)) {
    return false;
  }

  // Declarations only spell the word.
  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return false;
  }
  if (ts.isPropertySignature(parent) && parent.name === node) {
    return false;
  }
  if (ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent)) {
    return parent.name !== node;
  }

  return true;
}

/**
 * Return true when a node climbs through wrappers to become a call's callee.
 *
 * @example
 * ```ts
 * // require("x")              -> true
 * // (require)("x")            -> true
 * // require!("x")             -> true
 * // const load = require      -> false
 * ```
 */
function isCalleeOfCall(node: ts.Node): boolean {
  let current: ts.Node = node;

  while (current.parent !== undefined) {
    const parent = current.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isTypeAssertionExpression(parent)
    ) {
      current = parent;
      continue;
    }

    return ts.isCallExpression(parent) && parent.expression === current;
  }

  return false;
}

/**
 * Return true when a node sits in a type position rather than a value one.
 *
 * @example
 * ```ts
 * // typeof require            -> true
 * // const load = require      -> false
 * ```
 */
function isInTypePosition(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;

  while (current !== undefined) {
    if (ts.isTypeQueryNode(current) || ts.isTypeNode(current)) {
      return true;
    }
    current = current.parent;
  }

  return false;
}

/**
 * Return true when a node names a module loader.
 *
 * @example
 * ```ts
 * // require                     -> true
 * // import.meta.require         -> true
 * // import.meta["require"]      -> true
 * // rules.require               -> false
 * ```
 */
function isLoaderReference(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) {
    return node.text === "require";
  }

  if (ts.isPropertyAccessExpression(node)) {
    return isRequireOnLoaderReceiver(node.expression, node.name.text);
  }

  if (ts.isElementAccessExpression(node)) {
    const key = node.argumentExpression;
    return ts.isStringLiteralLike(key) && isRequireOnLoaderReceiver(node.expression, key.text);
  }

  return false;
}

/**
 * Return true when `receiver.<name>` names a module loader.
 *
 * The receiver matters: `rules.require(value)` is an ordinary method call, and
 * treating every `require` property as a loader would reject real code.
 *
 * @example
 * ```ts
 * // isRequireOnLoaderReceiver(import.meta, "require") -> true
 * // isRequireOnLoaderReceiver(module, "require")      -> true
 * // isRequireOnLoaderReceiver(rules, "require")       -> false
 * // isRequireOnLoaderReceiver(import.meta, "resolve") -> false
 * ```
 */
function isRequireOnLoaderReceiver(receiver: ts.Expression, name: string): boolean {
  return name === "require" && LOADER_RECEIVER_NAMES.has(expressionText(receiver));
}

/**
 * Return the dotted name of a simple property-access chain, or the empty string.
 *
 * @example
 * ```ts
 * // expressionText(import.meta)              -> "import.meta"
 * // expressionText((import.meta as M))       -> "import.meta"
 * // expressionText(module)                   -> "module"
 * // expressionText(getRules())               -> ""
 * ```
 */
function expressionText(expression: ts.Expression): string {
  const target = unwrap(expression);

  if (ts.isIdentifier(target)) {
    return target.text;
  }

  // `import.meta` is a MetaProperty node, not a property-access chain.
  if (ts.isMetaProperty(target)) {
    return `${target.keywordToken === ts.SyntaxKind.ImportKeyword ? "import" : "new"}.${target.name.text}`;
  }

  if (ts.isPropertyAccessExpression(target)) {
    const owner = expressionText(target.expression);
    return owner === "" ? "" : `${owner}.${target.name.text}`;
  }

  return "";
}
