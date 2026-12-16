/**
 * @file Runtime-loader detection for the domain seam guard.
 *
 * Bun serves `require` inside ES modules, so ESM syntax alone does not stop a
 * domain file from pulling in a runtime dependency.
 *
 * Earlier revisions enumerated the *shapes* a loader could take — parentheses,
 * `as`, `satisfies`, `!`, element access, object initializers, arrow bodies,
 * class bases — and were bypassed one shape at a time, because there is no end
 * to the ways an expression can be wrapped or moved. So the rule is now a
 * single, total statement about the identifier itself:
 *
 *   **a guarded file may not reference a module loader in a value position.**
 *
 * Whether the reference is then called, bound, aliased, or passed around is
 * irrelevant: every one of those routes ends in a load the guard cannot follow.
 * The only exemptions are the positions where the word is a *name* rather than
 * a reference — an object key, a class member name, a type member — and type
 * positions such as `typeof require`, which are erased.
 *
 * @example
 * ```ts
 * isLoaderValueReference(node); // true for `require`, false for `rules.require`
 * ```
 */

import ts from "typescript";

/** Names of the expression receivers that own a module-loading `require`. */
const LOADER_RECEIVER_NAMES = new Set(["import.meta", "module", "globalThis", "global"]);

/**
 * Return true when a node references a module loader in a value position.
 *
 * A bare `require` counts wherever it appears, because every use of it is
 * either a load or a step towards one. `import.meta.require` and friends count
 * too; an unrelated `rules.require` does not.
 *
 * @example
 * ```ts
 * // require("x")                       -> true
 * // require["bind"](null)              -> true  (the identifier itself)
 * // const load = import.meta.require   -> true
 * // rules.require(true)                -> false
 * // const o = { require: 1 }            -> false  (a key, not a reference)
 * // type R = typeof require             -> false  (erased)
 * ```
 */
export function isLoaderValueReference(node: ts.Node): boolean {
  // Destructuring a loader receiver (`{ "require": load } = import.meta`)
  // extracts the loader under a key the per-identifier check cannot see.
  if (ts.isObjectBindingPattern(node) && isLoaderReceiverObject(node.parent)) {
    return true;
  }

  if (!isLoaderName(node)) {
    return false;
  }

  return !(isDeclarationName(node) || isTypePosition(node));
}

/**
 * Return true when a binding element destructures a loader receiver.
 *
 * @example
 * ```ts
 * // const { require: load } = import.meta   -> true
 * // const { require: load } = config        -> false
 * ```
 */
function isLoaderReceiverObject(node: ts.Node | undefined): boolean {
  if (node === undefined || !ts.isVariableDeclaration(node) || node.initializer === undefined) {
    return false;
  }

  return LOADER_RECEIVER_NAMES.has(expressionText(node.initializer));
}

/**
 * Return true when a node spells the name of a loader.
 *
 * @example
 * ```ts
 * // require                     -> true
 * // import.meta.require         -> true
 * // import.meta["require"]      -> true
 * // rules.require               -> false
 * ```
 */
function isLoaderName(node: ts.Node): boolean {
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
 * Return true when a node is a name being declared, not a reference.
 *
 * Covers object keys, class fields, accessors, methods, and type members, plus
 * the key half of a property or element access: `module.require` and
 * `import.meta["require"]` are classified as whole nodes, so their inner name
 * is not a separate reference.
 *
 * @example
 * ```ts
 * // { require: 1 }                       -> true
 * // class R { require = true }           -> true
 * // interface R { get require(): bool }  -> true
 * // const load = require                 -> false
 * ```
 */
function isDeclarationName(node: ts.Node): boolean {
  const parent = node.parent;

  if (parent === undefined) {
    return false;
  }

  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return true;
  }
  if (ts.isPropertySignature(parent) && parent.name === node) {
    return true;
  }
  if (ts.isPropertyDeclaration(parent) && parent.name === node) {
    return true;
  }
  if (ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent)) {
    return parent.name === node;
  }
  if (ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent)) {
    return parent.name === node;
  }
  if (ts.isEnumMember(parent)) {
    return parent.name === node;
  }

  // A destructuring key is part of the pattern, which is classified as a whole,
  // so it must not also be reported on its own.
  if (ts.isBindingElement(parent)) {
    return true;
  }

  // The `require` of `module.require` is the name half of an access that is
  // classified as a whole. An element access is different: its *key* is a
  // literal, but its *object* (`require` in `require["bind"]`) is a reference.
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return true;
  }
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) {
    return true;
  }

  return false;
}

/**
 * Return true when a node sits in a type position, where it is erased.
 *
 * `typeof require` names a type; it emits nothing. A class *base* expression
 * (`extends f()`) is a value even though TypeScript models the base as
 * `ExpressionWithTypeArguments`, so only the type arguments are exempt.
 *
 * @example
 * ```ts
 * // type R = typeof require     -> true
 * // const load = require        -> false
 * ```
 */
function isTypePosition(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;

  while (current !== undefined) {
    if (ts.isExpressionWithTypeArguments(current)) {
      // `extends f()` evaluates `f`; `extends Base<T>` only names a type.
      return ts.isTypeNode(current.expression) || ts.isTypeQueryNode(current.expression);
    }

    if (ts.isTypeQueryNode(current) || ts.isTypeNode(current)) {
      return true;
    }

    current = current.parent;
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
 * ```
 */
function isRequireOnLoaderReceiver(receiver: ts.Expression, name: string): boolean {
  return name === "require" && LOADER_RECEIVER_NAMES.has(expressionText(receiver));
}

/**
 * Return the dotted name of a simple property-access chain, or the empty string.
 *
 * Erased wrappers (`(…)`, `!`, `as`, `satisfies`) are transparent, because a
 * wrapper must not be able to hide the receiver.
 *
 * @example
 * ```ts
 * // expressionText(import.meta)          -> "import.meta"
 * // expressionText((import.meta as M))   -> "import.meta"
 * // expressionText(module)               -> "module"
 * // expressionText(getRules())           -> ""
 * ```
 */
function expressionText(expression: ts.Expression): string {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    return expressionText(expression.expression);
  }

  if (ts.isIdentifier(expression)) {
    return expression.text;
  }

  // `import.meta` is a MetaProperty node, not a property-access chain.
  if (ts.isMetaProperty(expression)) {
    const keyword = expression.keywordToken === ts.SyntaxKind.ImportKeyword ? "import" : "new";
    return `${keyword}.${expression.name.text}`;
  }

  if (ts.isPropertyAccessExpression(expression)) {
    const owner = expressionText(expression.expression);
    return owner === "" ? "" : `${owner}.${expression.name.text}`;
  }

  return "";
}
