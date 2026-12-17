/**
 * @file Runtime-loader detection for the domain seam guard.
 *
 * Bun serves `require` inside ES modules, so ESM syntax alone does not stop a
 * domain file from pulling in a runtime dependency.
 *
 * Earlier revisions enumerated the *shapes* a loader could take — parentheses,
 * `as`, `satisfies`, `!`, element access, object initializers, arrow bodies,
 * class bases — and were bypassed one shape at a time, because there is no end
 * to the ways an expression can be wrapped or moved. So the rule is a single,
 * total statement about the identifier itself:
 *
 *   **a guarded file may not reference a module loader in a value position.**
 *
 * Whether the reference is then called, bound, aliased, or passed around is
 * irrelevant. The only exemptions are positions where the word is a *name*
 * rather than a reference — an object key, a class or type member — and type
 * positions such as `typeof require`, which are erased.
 *
 * LIMITATION: the rule is syntactic. A receiver that is itself an alias
 * (`const g = globalThis; g["require"]("x")`) is not followed, and neither is
 * a `require` reached through an arbitrary computed property. Closing that
 * needs resolved type information, which this guard does not use.
 * `import.meta` is the exception: it is rejected the moment it appears, so
 * aliasing it cannot help.
 *
 * The module is split into small, table-driven predicates so that adding a
 * declaration form is a new table entry rather than another branch.
 *
 * @example
 * ```ts
 * isLoaderValueReference(node); // true for `require`, false for `rules.require`
 * ```
 */

import ts from "typescript";

import { isDeclarationName, isTypePosition } from "./domain-declaration-position";
import { expressionText, isErasedWrapper, wrapUnwrap } from "./typescript-expression";

/** Receivers that own a module-loading `require`. */
const LOADER_RECEIVERS = new Set(["import.meta", "module", "globalThis", "global"]);

/**
 * Return true when a node references a module loader in a value position.
 *
 * @example
 * ```ts
 * // require("x")                       -> true
 * // const load = import.meta.require   -> true
 * // rules.require(true)                -> false
 * // const o = { require: 1 }            -> false  (a key, not a reference)
 * // type R = typeof require             -> false  (erased)
 * ```
 */
export function isLoaderValueReference(node: ts.Node): boolean {
  if (isStructuralLoaderUse(node)) {
    return true;
  }

  return isLoaderName(node) && !isNameOnlyPosition(node);
}

/**
 * Return true when a node uses a loader through a pattern or receiver.
 *
 * @example
 * ```ts
 * // ({ require: l } = import.meta)   -> true
 * // import.meta.require("x")         -> true
 * ```
 */
function isStructuralLoaderUse(node: ts.Node): boolean {
  return isMetaPropertyReference(node) || isReceiverPattern(node) || isReceiverAssignment(node);
}

/**
 * Return true when a loader name appears only as a declared name or a type.
 *
 * @example
 * ```ts
 * // const o = { require: 1 }   -> true
 * // type R = typeof require    -> true
 * // const l = require          -> false
 * ```
 */
function isNameOnlyPosition(node: ts.Node): boolean {
  return isDeclarationName(node) || isTypePosition(node);
}

/**
 * Return true when the node is the `import.meta` root itself.
 *
 * Rejecting the root closes every alias of it at once, which no amount of
 * pattern matching would. An access that wraps it is reported here instead.
 *
 * @example
 * ```ts
 * // import.meta          -> true
 * // import.meta.require  -> false  (reported at the meta-property)
 * ```
 */
function isMetaPropertyReference(node: ts.Node): boolean {
  // `ts.isMetaProperty` also matches `new.target`, which is not a loader.
  if (!ts.isMetaProperty(node) || node.keywordToken !== ts.SyntaxKind.ImportKeyword) {
    return false;
  }

  // `import.meta.require` is reported at the enclosing access, not twice.
  return !isMetaReceiverOfAccess(node);
}

/**
 * Return true when the node is a destructuring pattern over a loader receiver.
 *
 * @example
 * ```ts
 * // const { require: l } = import.meta   -> true
 * // const [l = require] = []             -> true
 * // const { require: l } = config        -> false
 * ```
 */
function isReceiverPattern(node: ts.Node): boolean {
  if (!ts.isObjectBindingPattern(node) && !ts.isArrayBindingPattern(node)) {
    return false;
  }

  const declaration = node.parent;
  if (!ts.isVariableDeclaration(declaration)) {
    return false;
  }

  // A meta-property source is reported at the meta-property itself.
  return (
    isLoaderReceiverExpression(declaration.initializer) &&
    !isMetaExpression(declaration.initializer)
  );
}

/**
 * Return true for the assignment form `({ require: load } = import.meta)`.
 *
 * @example
 * ```ts
 * // ({ require: l } = import.meta)   -> true
 * // ({ require: l } = config)        -> false
 * ```
 */
function isReceiverAssignment(node: ts.Node): boolean {
  const parent = node.parent;
  if (!ts.isObjectLiteralExpression(node) || !ts.isBinaryExpression(parent)) {
    return false;
  }

  const isAssignToThisNode =
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === node;

  return (
    isAssignToThisNode &&
    isLoaderReceiverExpression(parent.right) &&
    !isMetaExpression(parent.right)
  );
}

/**
 * Return true when a meta-property is the receiver of an access, as in
 * `import.meta.require` or `(import.meta as M).require`.
 *
 * @example
 * ```ts
 * // the `import.meta` of `import.meta.require`    -> true
 * // a standalone `import.meta`                    -> false
 * ```
 */
function isMetaReceiverOfAccess(node: ts.Node): boolean {
  return isNestedInMetaAccess(node) || isNestedInWrappedMetaAccess(node);
}

/**
 * Return true when the node is the receiver of a direct access.
 *
 * @example
 * ```ts
 * // import.meta in `import.meta.require`   -> true
 * ```
 */
function isNestedInMetaAccess(node: ts.Node): boolean {
  const parent = node.parent;
  return isAccessExpression(parent) && parent.expression === node;
}

/**
 * Return true when the node is wrapped and the wrapper is an access receiver.
 *
 * @example
 * ```ts
 * // import.meta in `(import.meta as M).require`   -> true
 * ```
 */
function isWrapperNode(node: ts.Node): boolean {
  if (
    !ts.isParenthesizedExpression(node) &&
    !ts.isNonNullExpression(node) &&
    !ts.isAsExpression(node) &&
    !ts.isSatisfiesExpression(node) &&
    !ts.isTypeAssertionExpression(node)
  ) {
    return false;
  }

  // Each branch above narrows `node` to a wrapper expression.
  return isErasedWrapper(node);
}

function isNestedInWrappedMetaAccess(node: ts.Node): boolean {
  let current: ts.Node = node;

  while (isWrapperNode(current.parent)) {
    current = current.parent;
  }

  const parent = current.parent;
  return isAccessExpression(parent) && parent.expression === current;
}

/** Return true when a node is a property or element access. */
function isAccessExpression(
  node: ts.Node,
): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  return ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
}

/**
 * Return true when an expression is a bare `import.meta`.
 *
 * @example
 * ```ts
 * // import.meta         -> true
 * // (import.meta as M)  -> true
 * ```
 */
function isMetaExpression(expression: ts.Expression | undefined): boolean {
  if (expression === undefined) {
    return false;
  }

  const unwrapped = wrapUnwrap(expression);
  return ts.isMetaProperty(unwrapped) && unwrapped.keywordToken === ts.SyntaxKind.ImportKeyword;
}

/**
 * Return true when an expression evaluates to a loader receiver.
 *
 * @example
 * ```ts
 * // import.meta   -> true
 * // module        -> true
 * // config        -> false
 * ```
 */
function isLoaderReceiverExpression(expression: ts.Expression | undefined): boolean {
  return expression !== undefined && LOADER_RECEIVERS.has(expressionText(expression));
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
    const key = elementKeyText(node);
    // A computed key cannot be read statically, so it cannot be cleared; treat
    // it as a loader receiver whenever the object is one.
    return key === null
      ? isLoaderReceiverExpression(node.expression)
      : isRequireOnLoaderReceiver(node.expression, key);
  }

  return false;
}

/**
 * Return the static string key of an element access, or `null` when computed.
 *
 * Erased wrappers are seen through, so `obj[("require")]` reads the same as
 * `obj["require"]`.
 *
 * @example
 * ```ts
 * // obj["require"]     -> "require"
 * // obj[("require")]   -> "require"
 * // obj[key]           -> null
 * ```
 */
function elementKeyText(node: ts.ElementAccessExpression): string | null {
  const key = wrapUnwrap(node.argumentExpression);
  return ts.isStringLiteralLike(key) ? key.text : null;
}

/**
 * Return true when `receiver.<name>` names a module loader.
 *
 * The receiver matters: `rules.require(value)` is an ordinary method call.
 *
 * @example
 * ```ts
 * // (import.meta, "require") -> true
 * // (module, "require")      -> true
 * // (rules, "require")       -> false
 * ```
 */
function isRequireOnLoaderReceiver(receiver: ts.Expression, name: string): boolean {
  return name === "require" && LOADER_RECEIVERS.has(expressionText(receiver));
}
