import type { Expression, Pattern, Property, SpreadElement } from 'estree';
import { type AST, parse } from 'svelte/compiler';

export type RawPropEntry = {
  name: string;
  defaultProvenance: 'absent' | 'static' | 'raw-expression' | 'contextual' | 'bindable-empty';
  /**
   * The identifier the prop is destructured INTO, which is not always the prop
   * name: `role: _role` binds `role` to a local called `_role`. The underscore
   * is the codebase's marker for a prop the component deliberately accepts and
   * swallows (so a spread consumer can pass it without it reaching the DOM) —
   * internal plumbing, not public API. Recorded here so
   * the caller can keep those out of the manifest; the old code
   * discarded the binding name and shipped them as public required props.
   */
  localName: string | undefined;
  defaultValue?: unknown;
  defaultExpression?: string;
  bindable: boolean;
};

/**
 * Resolve the local binding identifier of a destructured property, unwrapping a
 * default (`role: _role = 'toolbar'` binds `_role`). Returns `undefined` for
 * nested destructuring patterns, which Svelte components don't use for props.
 */
function localBindingName(value: Pattern): string | undefined {
  const target = value.type === 'AssignmentPattern' ? value.left : value;
  return target.type === 'Identifier' ? target.name : undefined;
}

/**
 * Returns the literal value of an array element, or `undefined` for holes,
 * spreads, and any non-literal expression.
 */
function literalElementValue(element: Expression | SpreadElement | null): unknown {
  if (element !== null && element.type === 'Literal') return element.value;
  return undefined;
}

/**
 * Resolves the static name of an object-expression property key, restricted
 * to the shapes `parseDefaultExpression`'s `ObjectExpression` branch accepts:
 * a non-computed `Identifier` key or a string `Literal` key.
 */
function staticObjectExpressionKeyName(property: Property): string | undefined {
  if (property.computed) return undefined;
  const key = property.key;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return undefined;
}

/**
 * Parses the right-hand side of an AssignmentPattern (the default value expression)
 * and returns { defaultValue, bindable }. `source` is the original component source
 * text, used only by the `ObjectExpression` branch's source-text fallback.
 */
function parseDefaultExpression(
  rhs: Expression,
  source: string,
): { defaultValue?: unknown; bindable: boolean } {
  if (rhs.type === 'Literal') {
    return { defaultValue: rhs.value, bindable: false };
  }

  if (rhs.type === 'ArrayExpression') {
    const elements = rhs.elements;
    if (elements.length === 0) return { defaultValue: [], bindable: false };
    const allLiterals = elements.every((el) => el !== null && el.type === 'Literal');
    if (allLiterals) {
      return { defaultValue: elements.map(literalElementValue), bindable: false };
    }
    return { defaultValue: undefined, bindable: false };
  }

  // A negative numeric literal (e.g. `count = -1`) parses as a UnaryExpression
  // wrapping a Literal, not a Literal itself.
  if (rhs.type === 'UnaryExpression' && rhs.operator === '-') {
    const argument = rhs.argument;
    if (argument.type === 'Literal' && typeof argument.value === 'number') {
      return { defaultValue: -argument.value, bindable: false };
    }
    return { defaultValue: undefined, bindable: false };
  }

  // A static template literal (no interpolated expressions) used purely for
  // its escaping, e.g. `` label = `Untitled` ``. Templates with interpolated
  // expressions are not statically resolvable and fall through below.
  if (rhs.type === 'TemplateLiteral' && rhs.expressions.length === 0) {
    return { defaultValue: rhs.quasis[0]?.value.cooked ?? undefined, bindable: false };
  }

  if (rhs.type === 'ObjectExpression') {
    const entries: [string, string | number | boolean][] = [];
    let allLiterals = true;
    for (const property of rhs.properties) {
      if (property.type !== 'Property') {
        allLiterals = false;
        break;
      }
      const keyName = staticObjectExpressionKeyName(property);
      const value = property.value;
      const isLiteralValue =
        value.type === 'Literal' &&
        (typeof value.value === 'string' ||
          typeof value.value === 'number' ||
          typeof value.value === 'boolean');
      if (keyName === undefined || !isLiteralValue) {
        allLiterals = false;
        break;
      }
      entries.push([keyName, value.value as string | number | boolean]);
    }
    if (allLiterals) {
      return { defaultValue: Object.fromEntries(entries), bindable: false };
    }
    // Not every property is a plain literal (a nested object, an array, an
    // identifier reference, a computed key, a function) — fall back to the
    // raw source text of the whole ObjectExpression initializer. Svelte's
    // compiler AST nodes carry numeric start/end character offsets at
    // runtime that the `Expression` type imported from `estree` doesn't
    // declare, so read them via a narrow local cast rather than widening
    // the whole function's types.
    const { start, end } = rhs as Expression & { start: number; end: number };
    return { defaultValue: source.slice(start, end), bindable: false };
  }

  if (rhs.type === 'CallExpression') {
    const callee = rhs.callee;
    if (callee.type === 'Identifier' && callee.name === '$bindable') {
      const args = rhs.arguments;
      if (args.length === 0) return { defaultValue: undefined, bindable: true };
      const firstArg = args[0];
      if (firstArg === undefined || firstArg.type === 'SpreadElement') {
        return { defaultValue: undefined, bindable: true };
      }
      if (firstArg.type === 'Literal') return { defaultValue: firstArg.value, bindable: true };
      // ArrayExpression default with $bindable (e.g. $bindable([]))
      if (firstArg.type === 'ArrayExpression') {
        return { defaultValue: firstArg.elements.map(literalElementValue), bindable: true };
      }
      return { defaultValue: undefined, bindable: true };
    }
  }

  return { defaultValue: undefined, bindable: false };
}

function defaultProvenance(
  expression: Expression,
  parsed: { defaultValue?: unknown; bindable: boolean },
): RawPropEntry['defaultProvenance'] {
  if (parsed.bindable && expression.type === 'CallExpression') {
    const argument = expression.arguments[0];
    if (!argument) {
      return 'bindable-empty';
    }
    if (argument.type === 'SpreadElement') return 'contextual';
    if (argument.type === 'ArrayExpression') {
      return argument.elements.every((element) => element !== null && element.type === 'Literal')
        ? 'static'
        : 'raw-expression';
    }
    return argument.type === 'Literal' ? 'static' : 'contextual';
  }
  if (expression.type === 'ObjectExpression' && typeof parsed.defaultValue === 'string') {
    return 'raw-expression';
  }
  if (parsed.defaultValue !== undefined) return 'static';
  return expression.type === 'Identifier' || expression.type === 'CallExpression'
    ? 'contextual'
    : 'raw-expression';
}

/**
 * Resolves the static name of an object-pattern property key. Returns
 * `undefined` for keys that don't have a usable static name (e.g. a numeric
 * `Literal` key on a destructured prop, which Svelte components never use).
 */
function staticPropertyKeyName(key: Property['key']): string | undefined {
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value;
  return undefined;
}

type ForwardedProps = { source: string; overridden: Set<string> };

// Only a direct spread on a single, locally imported child gives us an unambiguous
// source for forwarded defaults. An explicit attribute after the spread wins.
function forwardedProps(ast: AST.Root, rest: string): ForwardedProps | undefined {
  const roots = ast.fragment.nodes.filter(
    (node) => node.type !== 'Comment' && (node.type !== 'Text' || node.data.trim() !== ''),
  );
  const [child] = roots;
  if (roots.length !== 1 || child?.type !== 'Component') return;
  const spreads = child.attributes.filter((attribute) => attribute.type === 'SpreadAttribute');
  const [spread] = spreads;
  if (
    spreads.length !== 1 ||
    spread?.expression.type !== 'Identifier' ||
    spread.expression.name !== rest
  )
    return;
  for (const node of ast.instance?.content.body ?? []) {
    if (node.type !== 'ImportDeclaration') continue;
    if (
      !node.specifiers.some(
        (specifier) =>
          specifier.type === 'ImportDefaultSpecifier' && specifier.local.name === child.name,
      )
    )
      continue;
    const source = node.source.value;
    if (typeof source !== 'string' || !/^\.\/[^/]+\.svelte$/.test(source)) return;
    const overridden = new Set<string>();
    for (const attribute of child.attributes.slice(child.attributes.indexOf(spread) + 1)) {
      if (attribute.type === 'Attribute' || attribute.type === 'BindDirective')
        overridden.add(attribute.name);
    }
    return { source, overridden };
  }
  return;
}

/**
 * Extracts prop entries from the ObjectPattern of a $props() destructuring.
 * Returns no bindings if the component does not use destructuring (e.g.
 * `const props: Props = $props()`).
 */
export function extractPropsFromSvelteAst(source: string): {
  bindings: RawPropEntry[];
  forwarded?: ForwardedProps;
} {
  const ast: AST.Root = parse(source, { filename: '__analyze__.svelte', modern: true });
  const instanceScript = ast.instance;

  // `AST.Root.instance` is typed `Script | null`, but `parse(..., { modern: true })`
  // returns `undefined` (not `null`) when a component has no instance `<script>`
  // block — e.g. markup-only components, or ones with only a `<script module>`.
  // A strict `=== null` check misses that case and falls through to
  // `instanceScript.content`, throwing a TypeError. Use a nullish check so both
  // `null` and `undefined` short-circuit to "no destructured props".
  if (!instanceScript) return { bindings: [] };

  const body = instanceScript.content.body;

  for (const node of body) {
    if (node.type !== 'VariableDeclaration') continue;

    for (const declarator of node.declarations) {
      const init = declarator.init;
      if (init === undefined || init === null) continue;

      // Look for `$props()` as the initializer expression.
      const isPropsCall =
        init.type === 'CallExpression' &&
        init.callee.type === 'Identifier' &&
        init.callee.name === '$props';

      if (!isPropsCall) continue;

      const id: Pattern = declarator.id;
      if (id.type !== 'ObjectPattern') {
        // `const props: Type = $props()` — no destructuring, skip
        return { bindings: [] };
      }

      const entries: RawPropEntry[] = [];
      let forwarded: ForwardedProps | undefined;

      for (const property of id.properties) {
        if (property.type === 'RestElement') {
          if (property.argument.type === 'Identifier')
            forwarded = forwardedProps(ast, property.argument.name);
          continue;
        }

        // Computed properties (e.g. [Symbol.iterator]) — skip
        if (property.computed) continue;

        const rawName = staticPropertyKeyName(property.key);
        if (rawName === undefined) continue;

        // class, aria-* and other non-standard names — will be filtered later
        const value = property.value;
        const localName = localBindingName(value);

        if (value.type === 'AssignmentPattern') {
          const parsed = parseDefaultExpression(value.right, source);
          const provenance = defaultProvenance(value.right, parsed);
          const { start, end } = value.right as Expression & { start: number; end: number };
          entries.push({
            name: rawName,
            localName,
            bindable: parsed.bindable,
            defaultValue:
              provenance === 'static' || provenance === 'bindable-empty'
                ? parsed.defaultValue
                : undefined,
            ...(provenance === 'raw-expression' || provenance === 'contextual'
              ? { defaultExpression: source.slice(start, end) }
              : {}),
            defaultProvenance: provenance,
          });
        } else {
          // No default value
          entries.push({
            name: rawName,
            localName,
            defaultValue: undefined,
            bindable: false,
            defaultProvenance: 'absent',
          });
        }
      }

      return { bindings: entries, ...(forwarded && { forwarded }) };
    }
  }

  return { bindings: [] };
}
