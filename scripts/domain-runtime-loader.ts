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
  // `import.meta` itself is rejected wherever it appears. It is the root of the
  // `import.meta.require` loader, and any alias of it (`const r = import.meta`)
  // would let a load escape a purely syntactic guard. Pure domain code has no
  // legitimate use for it, so closing the root is both simpler and stronger
  // than chasing aliases.
  // The `require` name of `import.meta.require` belongs to the same
  // expression, reported once at the meta-property it hangs from.
  if (isNestedInMetaPropertyAccess(node)) {
    return false;
  }

  // `import.meta` itself is the root of the loader; rejecting it here also
  // closes every alias of it. The enclosing `import.meta.require` access is
  // covered by the meta-property node, so it must not report a second time.
  if (ts.isMetaProperty(node)) {
    return true;
  }

  // An access whose receiver is (or wraps) `import.meta` is reported at the
  // meta-property itself; reporting the access too would double-count one
  // expression.
  if (
    (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
    ts.isMetaProperty(unwrapExpression(node.expression))
  ) {
    return false;
  }

  // Destructuring a loader receiver — in a declaration, an assignment, or an
  // array pattern — extracts the loader under a key the identifier check
  // cannot see. Classifying the pattern is more robust than enumerating keys.
  // A pattern whose source is a meta-property is reported at the meta-property
  // itself, so the pattern would be a second report of one expression.
  if (
    (ts.isObjectBindingPattern(node) || ts.isArrayBindingPattern(node)) &&
    isLoaderReceiverSource(node) &&
    !isMetaPropertySource(node)
  ) {
    return true;
  }

  // The assignment form: `({ require: load } = import.meta)`. The left side is
  // an object literal, so there is no binding pattern to classify.
  if (
    ts.isObjectLiteralExpression(node) &&
    ts.isBinaryExpression(node.parent) &&
    node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    node.parent.left === node &&
    isLoaderReceiverExpression(node.parent.right) &&
    !ts.isMetaProperty(unwrapExpression(node.parent.right))
  ) {
    return true;
  }

  if (!isLoaderName(node)) {
    return false;
  }

  return !(isDeclarationName(node) || isTypePosition(node));
}

/**
 * Return true when a binding pattern's initializer is a meta-property.
 *
 * @example
 * ```ts
 * // const { require: l } = import.meta   -> true
 * // const { require: l } = module        -> false
 * ```
 */
function isMetaPropertySource(node: ts.Node): boolean {
  const parent: ts.Node = node.parent;
  return (
    ts.isVariableDeclaration(parent) &&
    parent.initializer !== undefined &&
    ts.isMetaProperty(unwrapExpression(parent.initializer))
  );
}

/**
 * Return true when a binding pattern destructures a loader receiver.
 *
 * @example
 * ```ts
 * // const { require: load } = import.meta   -> true
 * // const [load = require] = []             -> true  (the default references it)
 * // const { require: load } = config        -> false
 * ```
 */
function isLoaderReceiverSource(node: ts.Node): boolean {
  const parent: ts.Node = node.parent;
  return ts.isVariableDeclaration(parent) && isLoaderReceiverExpression(parent.initializer);
}

/**
 * Return true when an expression evaluates to a loader receiver.
 *
 * @example
 * ```ts
 * // import.meta        -> true
 * // module             -> true
 * // config             -> false
 * ```
 */
function isLoaderReceiverExpression(expression: ts.Expression | undefined): boolean {
  return expression !== undefined && LOADER_RECEIVER_NAMES.has(expressionText(expression));
}

/**
 * Strip wrappers TypeScript erases, so receiver checks see the real expression.
 *
 * @example
 * ```ts
 * // (import.meta)          -> import.meta
 * // (import.meta as M)     -> import.meta
 * ```
 */
function unwrapExpression(expression: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    return unwrapExpression(expression.expression);
  }

  return expression;
}

/**
 * Return true when a node is the `require` of `import.meta.require`, which is
 * already reported at its meta-property.
 *
 * @example
 * ```ts
 * // the `require` of `import.meta.require`  -> true
 * // a standalone `require`                  -> false
 * ```
 */
function isNestedInMetaPropertyAccess(node: ts.Node): boolean {
  // The SourceFile root has no parent, despite TypeScript's non-optional type.
  const parent: ts.Node | undefined = node.parent;
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- the root node has no parent
  if (parent === undefined || !ts.isPropertyAccessExpression(parent) || parent.name !== node) {
    return false;
  }

  return ts.isMetaProperty(parent.expression);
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
  const parent: ts.Node = node.parent;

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

  // A destructuring key or binding name is part of the pattern, which is
  // classified as a whole, so it must not also be reported on its own. A
  // default initializer (`{ load = require }`) is a value, not a name.
  if (ts.isBindingElement(parent)) {
    return parent.initializer !== node;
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
  // TypeScript types `parent` as always present, but it is absent on
  // synthesized nodes and on the root.
  let current: ts.Node | undefined = node.parent;

  // oxlint-disable-next-line typescript/no-unnecessary-condition -- runtime parent can be absent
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
