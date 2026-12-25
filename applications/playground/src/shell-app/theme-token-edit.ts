/**
 * The pure rules of the generic token value editor (COR-490, COR-261): which override scope an
 * edit targets, how the `$value` text becomes a DTCG source node, what the field shows for the
 * current override or the shipped literal, and how an alias or recipe is replaced with a
 * literal. The typed editors that replace the field per type (COR-489, COR-263, COR-488) reuse
 * these rules.
 */

import { AUTHORING_CATALOGUE, profileRangeViolation } from '@lostgradient/cinder/tokens/runtime';

import type { CatalogueRow } from './theme-builder-catalogue.ts';
import {
  contractFor,
  validateCssUserValue,
  type CssValueResult,
  type SupportsFunction,
} from './theme-css-value-grammar.ts';
import {
  contextId,
  type JsonObject,
  type JsonValue,
  type OverrideScope,
  type ThemeContextId,
  type ThemeEnvelope,
} from './theme-draft-types.ts';
import { contextsReachedBy, type DraftEdit, type ResetScope } from './theme-draft.ts';
import { getNode } from './theme-override-tree.ts';
import type { ThemePreviewContext } from './theme-preview-message.ts';
import { cssRecipeOf, trustedThemeSources } from './theme-recipe-trust.ts';

export type EditScope = 'palette' | 'shared' | 'color-mode' | 'motion-mode';

const SCOPE_LABELS: Record<EditScope, string> = {
  palette: 'Whole palette, both modes',
  shared: 'Shared (all modes)',
  'color-mode': 'Current color mode',
  'motion-mode': 'Current motion mode',
};

/** Theme-aware tokens default to the color mode; everything else is shared. */
export function defaultScope(row: CatalogueRow): EditScope {
  return row.themeAware ? 'color-mode' : 'shared';
}

/** The override document an edit scope writes in the given context, or `null`. */
export function overrideScopeFor(
  scope: EditScope,
  context: ThemePreviewContext,
): OverrideScope | null {
  if (scope === 'shared') return 'shared';
  // A palette writes each color mode's own document; the editor reads the one in view.
  if (scope === 'color-mode' || scope === 'palette') return context.colorMode;
  if (context.motion === 'reduced') return 'reduced';
  return context.motion === 'forced-reduced-motion' ? 'forcedReduced' : null;
}

/**
 * Every context a CSS value written for an edit scope must reach, and what to call them. CSS values
 * are stored per context, so a color mode is all of its motion settings and a motion setting is
 * both color modes: the same contexts the scope's Reset clears.
 */
export function cssOverrideReach(
  scope: EditScope,
  context: ThemePreviewContext,
): { contexts: readonly ThemeContextId[]; label: string } {
  if (scope === 'shared' || scope === 'palette') {
    return { contexts: contextsReachedBy(['shared']), label: 'all modes' };
  }
  const document = overrideScopeFor(scope, context);
  if (document === null)
    return { contexts: [contextId(context)], label: `${contextId(context)} only` };
  return {
    contexts: contextsReachedBy([document]),
    label:
      scope === 'color-mode'
        ? `${context.colorMode} mode, at every motion setting`
        : `${document === 'reduced' ? 'reduced motion' : 'always reduced motion'}, in light and dark mode`,
  };
}

const RESET_REACH: Record<OverrideScope, string> = {
  shared: '',
  light: ' in light mode',
  dark: ' in dark mode',
  reduced: ' for reduced motion',
  forcedReduced: ' for always reduced motion',
};

/**
 * What an editor's "Reset to Cinder's value" removes (UX audit A1): this token in the scope
 * "Apply to" names, never another mode behind the person's back. The shared scope reaches every
 * mode, so it resets everywhere, as before.
 */
export function fieldReset(
  envelope: ThemeEnvelope | null,
  path: string,
  scope: OverrideScope | null,
): { scope: ResetScope; label: string } {
  const source = envelope === null ? path : sourcePathOf(envelope, path);
  if (scope === null || scope === 'shared') {
    return { scope: { kind: 'field', path: source }, label: `Reset ${path}` };
  }
  return {
    scope: { kind: 'field', path: source, scopes: [scope] },
    label: `Reset ${path}${RESET_REACH[scope]}`,
  };
}

export function scopeOptions(
  context: ThemePreviewContext,
  paletteAnchor = false,
): Array<{ value: EditScope; label: string; disabled: boolean }> {
  const colorLabel = `${SCOPE_LABELS['color-mode']} (${context.colorMode})`;
  const motionLabel =
    context.motion === 'default'
      ? `${SCOPE_LABELS['motion-mode']} (default motion has no overrides)`
      : `${SCOPE_LABELS['motion-mode']} (${context.motion})`;
  return [
    ...(paletteAnchor
      ? [{ value: 'palette' as const, label: SCOPE_LABELS.palette, disabled: false }]
      : []),
    { value: 'shared', label: SCOPE_LABELS.shared, disabled: false },
    { value: 'color-mode', label: colorLabel, disabled: false },
    { value: 'motion-mode', label: motionLabel, disabled: context.motion === 'default' },
  ];
}

/**
 * The first sentence of a token's description. What follows it in the catalogue is maintainers'
 * notes, which are not for the person editing a theme. A period ends a sentence only before a
 * space or the end, and outside backticks and parentheses.
 */
export function firstSentence(description: string): string {
  let depth = 0;
  let code = false;
  for (let index = 0; index < description.length; index += 1) {
    const character = description[index];
    if (character === '`') code = !code;
    if (code) continue;
    if (character === '(') depth += 1;
    else if (character === ')') depth = Math.max(0, depth - 1);
    else if (character === '.' && depth === 0 && /^(\s|$)/.test(description.slice(index + 1))) {
      return description.slice(0, index + 1);
    }
  }
  return description;
}

/** Spread on every field a value is typed into: a phone keyboard must not rewrite it. */
export const VERBATIM_FIELD = {
  autocomplete: 'off',
  autocapitalize: 'off',
  autocorrect: 'off',
  spellcheck: false,
} as const;

// --- value text -------------------------------------------------------------------------

const ALIAS_TEXT = /^\{[^{}"]+\}$/;

export const isAliasValue = (value: JsonValue | undefined): value is string =>
  typeof value === 'string' && ALIAS_TEXT.test(value);

/** The field text for a `$value`: strings verbatim, structures as compact JSON. */
export function valueToText(value: JsonValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export type ParsedValue = { ok: true; value: JsonValue } | { ok: false; message: string };

/**
 * Field text to a `$value`. An alias (`{a.b}`) is a string; text that starts like JSON
 * (`{`, `[`, `"`) must parse; a number or boolean parses as itself; anything else is a
 * string, such as a color name.
 */
export function parseValueText(text: string): ParsedValue {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, message: 'Enter a value.' };
  if (ALIAS_TEXT.test(trimmed)) return { ok: true, value: trimmed };
  if (/^[{["]/.test(trimmed)) {
    try {
      return { ok: true, value: JSON.parse(trimmed) as JsonValue };
    } catch {
      return {
        ok: false,
        message: 'Not valid JSON. Write the value as DTCG, for example {"value": 4, "unit": "px"}.',
      };
    }
  }
  if (/^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)$/.test(trimmed)) {
    return { ok: true, value: JSON.parse(trimmed) as JsonValue };
  }
  return { ok: true, value: trimmed };
}

// --- where a token's source node lives -----------------------------------------------------

const isGroupWithRoot = (node: JsonValue | undefined): boolean =>
  typeof node === 'object' &&
  node !== null &&
  !Array.isArray(node) &&
  '$root' in node &&
  !('$value' in node);

/**
 * The path of the DTCG node that holds a token's value. Most tokens are their own node; a
 * token that is also a group (`accent.solid` has children such as `accent.solid.active`) keeps
 * its value in the group's `$root`, so edits and resets must address `<path>.$root`.
 */
export function sourcePathOf(envelope: ThemeEnvelope, path: string): string {
  for (const document of Object.values(envelope.base.documents)) {
    if (isGroupWithRoot(getNode(document as JsonObject, path))) return `${path}.$root`;
  }
  return path;
}

// --- reading the current literal ----------------------------------------------------------

type ResolverShape = {
  sets: Record<string, { sources: Array<{ $ref: string }> }>;
  modifiers: Record<string, { contexts: Record<string, Array<{ $ref: string }>> }>;
  resolutionOrder: Array<{ $ref: string }>;
};

const layerCache = new WeakMap<ThemeEnvelope, Map<string, JsonObject[]>>();

/**
 * The documents of one context, lowest precedence first. An envelope is immutable (every
 * commit makes a new one), so the layers are remembered per envelope and context.
 */
function layerDocuments(envelope: ThemeEnvelope, context: ThemePreviewContext): JsonObject[] {
  const key = contextId(context);
  const byContext = layerCache.get(envelope) ?? new Map<string, JsonObject[]>();
  layerCache.set(envelope, byContext);
  const remembered = byContext.get(key);
  if (remembered !== undefined) return remembered;
  const layers = collectLayerDocuments(envelope, context);
  byContext.set(key, layers);
  return layers;
}

function collectLayerDocuments(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
): JsonObject[] {
  const sources = trustedThemeSources(envelope, 0);
  const resolver = sources.resolver as ResolverShape;
  const values: Record<string, string> = { theme: context.colorMode, motion: context.motion };
  const documents = sources.documents as Record<string, JsonObject>;
  const refs: string[] = [];
  for (const { $ref } of resolver.resolutionOrder) {
    const [, kind, name] = $ref.split('/');
    if (name === undefined) continue;
    const list =
      kind === 'sets'
        ? resolver.sets[name]?.sources
        : resolver.modifiers[name]?.contexts[values[name] ?? ''];
    for (const source of list ?? []) refs.push(source.$ref);
  }
  return refs.flatMap((ref) => (documents[ref] === undefined ? [] : [documents[ref]]));
}

/** The node of a token's winning layer in a context: its value, and any formula beside it. */
function authoredNodeOf(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  path: string,
): JsonObject | undefined {
  const sourcePath = sourcePathOf(envelope, path);
  let winner: JsonObject | undefined;
  for (const document of layerDocuments(envelope, context)) {
    const node = getNode(document, sourcePath);
    if (typeof node === 'object' && node !== null && !Array.isArray(node) && '$value' in node) {
      winner = node;
    }
  }
  return winner;
}

/** The `$value` a token's winning layer declares in a context, without following aliases. */
export function authoredValueOf(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  path: string,
): JsonValue | undefined {
  return authoredNodeOf(envelope, context, path)?.['$value'];
}

/**
 * Whether a CSS formula generates the token in a context. Its `$value` is then only a fallback,
 * and a literal with the same value is still a change: it is what turns the formula off.
 */
export function followsFormula(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  path: string,
): boolean {
  const node = authoredNodeOf(envelope, context, path);
  return node !== undefined && cssRecipeOf(node) !== undefined;
}

/**
 * The literal `$value` a token resolves to in a context, following alias chains through the
 * merged documents. Used to seed "Replace with literal" and to show the shipped literal.
 */
export function literalValueOf(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  path: string,
): JsonValue | undefined {
  const documents = layerDocuments(envelope, context);
  let current = path;
  for (let hops = 0; hops < 12; hops += 1) {
    let value: JsonValue | undefined;
    const sourcePath = sourcePathOf(envelope, current);
    for (const document of documents) {
      const node = getNode(document, sourcePath);
      if (typeof node === 'object' && node !== null && !Array.isArray(node) && '$value' in node) {
        value = node['$value'];
      }
    }
    if (!isAliasValue(value)) return value;
    current = value.slice(1, -1);
  }
  return undefined;
}

/**
 * A token's value with every nested `{reference}` replaced by what it resolves to, so a
 * composite that reads other tokens through its members compares by effect, not by text.
 */
export function resolvedValueOf(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  path: string,
  depth = 0,
): JsonValue | undefined {
  const literal = literalValueOf(envelope, context, path);
  return literal === undefined ? undefined : resolveNested(envelope, context, literal, depth);
}

function resolveNested(
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  value: JsonValue,
  depth: number,
): JsonValue {
  if (depth > 12) return value;
  if (isAliasValue(value)) {
    return resolvedValueOf(envelope, context, value.slice(1, -1), depth + 1) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => resolveNested(envelope, context, entry, depth + 1));
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        resolveNested(envelope, context, entry, depth + 1),
      ]),
    );
  }
  return value;
}

/** The `$value` text the field starts with for one scope of one token. */
export function initialValueText(
  row: CatalogueRow,
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  scope: OverrideScope | null,
): string {
  if (row.edit === 'css-only') {
    return envelope.cssOverrides[row.path]?.[contextId(context)] ?? row.shippedCssValue ?? '';
  }
  const overridden = scope === null ? undefined : overrideValue(envelope, scope, row.path);
  if (overridden !== undefined) return valueToText(overridden);
  const literal = literalValueOf(envelope, context, row.path);
  return literal === undefined ? '' : valueToText(literal);
}

export function overrideValue(
  envelope: ThemeEnvelope,
  scope: OverrideScope,
  path: string,
): JsonValue | undefined {
  const node = getNode(envelope.overrides[scope], sourcePathOf(envelope, path));
  return typeof node === 'object' && node !== null && !Array.isArray(node)
    ? node['$value']
    : undefined;
}

export type EditorMode = 'literal' | 'alias' | 'recipe' | 'css-only';

/** What kind of value the token has in the draft, which decides how it is edited. */
export function editorMode(
  row: CatalogueRow,
  envelope: ThemeEnvelope,
  scope: OverrideScope | null,
): EditorMode {
  if (row.edit === 'css-only') return 'css-only';
  const overridden = scope === null ? undefined : overrideValue(envelope, scope, row.path);
  if (overridden !== undefined) return isAliasValue(overridden) ? 'alias' : 'literal';
  if (row.aliases.length > 0) return 'alias';
  return row.edit === 'recipe' ? 'recipe' : 'literal';
}

// --- building the edit --------------------------------------------------------------------

/** The usage contract's numeric range for a literal, or `undefined` when it holds. */
export function usageViolation(row: CatalogueRow, value: JsonValue): string | undefined {
  const range = row.profile?.range;
  if (row.profile === undefined || range === undefined || isAliasValue(value)) return undefined;
  const part =
    range.part === 'dimension.value' || range.part === 'duration.value'
      ? typeof value === 'object' && value !== null && !Array.isArray(value)
        ? value['value']
        : undefined
      : value;
  if (typeof part !== 'number' && typeof part !== 'string') return undefined;
  const problem = profileRangeViolation(row.profile, part);
  return problem === undefined
    ? undefined
    : `This value ${problem.replace('>=', 'at least').replace('<=', 'at most').replace('>', 'more than')}.`;
}

const profileByProperty = new Map(
  AUTHORING_CATALOGUE.records.map((record) => [record.cssProperty, record.profile] as const),
);

/**
 * Validate a CSS-only value for a token against its usage contract (COR-488). Every
 * `cssOverrides` write goes through here: a CSS-only token and a recipe's complete override.
 * `supports` stands in for `CSS.supports`; it defaults to the platform's.
 */
export function validateCssForRow(
  row: Pick<CatalogueRow, 'type' | 'profile'>,
  text: string,
  supports?: SupportsFunction | null,
): CssValueResult {
  return validateCssUserValue(text, contractFor(row.type, row.profile), {
    ...(supports === undefined ? {} : { supports }),
    profileOfProperty: (property) => profileByProperty.get(property),
  });
}

export type BuiltEdit = { ok: true; edit: DraftEdit } | { ok: false; message: string };

/**
 * The draft edit for `text` applied to a token. A literal keeps the metadata of the override
 * already there and always states its `$type`, so an override does not depend on the type
 * another document supplies. A CSS-only token edits `cssOverrides` and never a fake `$value`.
 */
export function buildEdit(
  row: CatalogueRow,
  envelope: ThemeEnvelope,
  context: ThemePreviewContext,
  scope: OverrideScope | null,
  text: string,
): BuiltEdit {
  if (row.edit === 'css-only') {
    const checked = validateCssForRow(row, text);
    if (!checked.ok) return { ok: false, message: checked.message };
    return {
      ok: true,
      edit: {
        kind: 'set-css-override',
        path: row.path,
        context: contextId(context),
        value: checked.value,
      },
    };
  }
  if (scope === null) return { ok: false, message: 'Default motion has no overrides to edit.' };
  const parsed = parseValueText(text);
  if (!parsed.ok) return parsed;
  const violation = usageViolation(row, parsed.value);
  if (violation !== undefined) return { ok: false, message: violation };
  const sourcePath = sourcePathOf(envelope, row.path);
  const existing = getNode(envelope.overrides[scope], sourcePath);
  const base: JsonObject =
    typeof existing === 'object' && existing !== null && !Array.isArray(existing) ? existing : {};
  const node: JsonObject = {
    ...base,
    ...(row.type === 'unknown' || '$type' in base ? {} : { $type: row.type }),
    $value: parsed.value,
  };
  return { ok: true, edit: { kind: 'set-override', scope, path: sourcePath, node } };
}

/**
 * A refused commit, in words. A sentence never starts with a token path, so when another token is
 * the one at fault it is named after the reason.
 */
export function refusalMessage(
  outcome: { message: string; path?: string | null | undefined },
  own: string,
): string {
  const { message, path } = outcome;
  return path === undefined || path === null || path === own ? message : `${message} (${path})`;
}
