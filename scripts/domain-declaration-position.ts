/**
 * @file Declaration-position rules for the domain seam guard.
 *
 * A loader name is harmless where it is only being *declared*: an object key, a
 * class or interface member, or a type. These predicates answer that half of the
 * question, so the loader module can ask "is this a name or a position?" without
 * carrying a dozen `ts.is*` branches itself.
 *
 * @example
 * ```ts
 * isDeclarationName(keyNode); // true inside `{ require: 1 }`
 * isTypePosition(node);       // true inside `typeof require`
 * ```
 */

import ts from "typescript";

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
export function isDeclarationName(node: ts.Node): boolean {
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
export function isNamedDeclaration(node: ts.Node, parent: ts.Node): boolean {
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
export function isTypePosition(node: ts.Node): boolean {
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
