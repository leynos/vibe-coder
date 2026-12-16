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
 * irrelevant: every route ends in a load the guard cannot follow. The only
 * exemptions are positions where the word is a *name* rather than a reference —
 * an object key, a class or type member — and type positions such as
 * `typeof require`, which are erased.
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

/** Receivers that own a module-loading `require`. */
const LOADER_RECEIVERS = new Set(["import.meta", "module", "globalThis", "global"]);

/** Wrappers TypeScript erases, so classification sees the real expression. */
const ERASED_WRAPPERS = [
  ts.isParenthesizedExpression,
  ts.isNonNullExpression,
  ts.isAsExpression,
  ts.isSatisfiesExpression,
  ts.isTypeAssertionExpression,
] as const;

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
  if (!ts.isMetaProperty(node)) {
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
 * Return true when an expression is one of the wrappers `wrapUnwrap` removes.
 *
 * @example
 * ```ts
 * // (import.meta as M)  -> true
 * // import.meta         -> false
 * ```
 */
function isErasedWrapper(expression: ts.Expression): boolean {
  return ERASED_WRAPPERS.some((isWrapper) => isWrapper(expression));
}

/**
 * Return true when a node is an erased wrapper, inferred from its expression
 * shape rather than asserted.
 *
 * @example
 * ```ts
 * // (import.meta)       -> true
 * // import.meta         -> false
 * ```
 */
function isWrapperNode(node: ts.Node): boolean {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node)
  );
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
  return expression !== undefined && ts.isMetaProperty(wrapUnwrap(expression));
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
 * Strip the wrappers TypeScript erases, so checks see the real expression.
 *
 * @example
 * ```ts
 * // (import.meta)        -> import.meta
 * // (import.meta as M)   -> import.meta
 * ```
 */
function wrapUnwrap(expression: ts.Expression): ts.Expression {
  for (const isWrapper of ERASED_WRAPPERS) {
    if (isWrapper(expression)) {
      return wrapUnwrap(expression.expression);
    }
  }

  return expression;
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
    return isRequireOnLoaderReceiver(node.expression, elementKeyText(node));
  }

  return false;
}

/**
 * Return the string key of an element access, or the empty string.
 *
 * @example
 * ```ts
 * // obj["require"]   -> "require"
 * // obj[key]         -> ""
 * ```
 */
function elementKeyText(node: ts.ElementAccessExpression): string {
  const key = node.argumentExpression;
  return ts.isStringLiteralLike(key) ? key.text : "";
}

/**
 * Return true when a node is a name being declared, not a reference.
 *
 * The checks are a small table of declaration kinds whose `name` is not a
 * reference, plus two access rules whose inner name belongs to the enclosing
 * node.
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

  if (isNamedDeclaration(node, parent)) {
    return true;
  }
  if (ts.isBindingElement(parent)) {
    // A default initializer (`{ load = require }`) is a value, not a name.
    return parent.initializer !== node;
  }
  if (ts.isPropertyAccessExpression(parent)) {
    return parent.name === node;
  }
  if (ts.isElementAccessExpression(parent)) {
    return parent.argumentExpression === node;
  }

  return false;
}

/**
 * Declaration kinds that carry a name, paired with whether `node` is their
 * name. Each entry narrows through TypeScript's own guards, so the table keeps
 * its types without a cast.
 *
 * @example
 * ```ts
 * isNamedKind(propertyAssignment); // true
 * ```
 */
const NAMED_DECLARATIONS = [
  (node: ts.Node, name: ts.Node): boolean => ts.isPropertyAssignment(node) && node.name === name,
  (node: ts.Node, name: ts.Node): boolean => ts.isPropertySignature(node) && node.name === name,
  (node: ts.Node, name: ts.Node): boolean => ts.isPropertyDeclaration(node) && node.name === name,
  (node: ts.Node, name: ts.Node): boolean => ts.isMethodDeclaration(node) && node.name === name,
  (node: ts.Node, name: ts.Node): boolean => ts.isMethodSignature(node) && node.name === name,
  (node: ts.Node, name: ts.Node): boolean =>
    ts.isGetAccessorDeclaration(node) && node.name === name,
  (node: ts.Node, name: ts.Node): boolean =>
    ts.isSetAccessorDeclaration(node) && node.name === name,
  (node: ts.Node, name: ts.Node): boolean => ts.isEnumMember(node) && node.name === name,
] as const;

/**
 * Return true when `node` is the `name` of a declaration-shaped parent.
 *
 * @example
 * ```ts
 * // { require: 1 }   -> true  (the key)
 * // const l = require -> false
 * ```
 */
function isNamedDeclaration(node: ts.Node, parent: ts.Node): boolean {
  return NAMED_DECLARATIONS.some((matches) => matches(parent, node));
}

/**
 * Return true when a node sits in a type position, where it is erased.
 *
 * `typeof require` names a type. A class *base* expression is a value even
 * though TypeScript models the base as `ExpressionWithTypeArguments`, so only
 * the type arguments are exempt.
 *
 * @example
 * ```ts
 * // type R = typeof require     -> true
 * // const load = require        -> false
 * ```
 */
function isTypePosition(node: ts.Node): boolean {
  // TypeScript types `parent` as always present, but it is absent on the root.
  let current: ts.Node | undefined = node.parent;

  // oxlint-disable-next-line typescript/no-unnecessary-condition -- the root node has no parent
  while (current !== undefined) {
    if (ts.isExpressionWithTypeArguments(current)) {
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
function expressionText(expression: ts.Expression): string {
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
