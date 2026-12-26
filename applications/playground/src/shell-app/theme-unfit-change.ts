/**
 * How the builder describes a change that keeps an older theme from updating: its name in words, and
 * the value the person set, read from the theme itself because Cinder may no longer have the token.
 */

import type { UnfitChange } from './theme-base-update.ts';
import { catalogueRowByPath, describeValue, friendlyName } from './theme-builder-catalogue.ts';
import { authoredText, displayText, readDtcgColor } from './theme-color-model.ts';
import { shadowCss } from './theme-composite-values.ts';
import {
  contextId,
  OVERRIDE_SCOPES,
  type JsonValue,
  type OverrideScope,
  type ThemeEnvelope,
} from './theme-draft-types.ts';
import { getNode } from './theme-override-tree.ts';
import type { ThemePreviewContext } from './theme-preview-message.ts';
import { isAliasValue } from './theme-token-edit.ts';

export type DescribedChange = UnfitChange & {
  name: string;
  /** What draws the icon: a swatch of `color`, or a picture of the kind of token. */
  kind: 'color' | 'radius' | 'text' | 'motion' | 'other';
  /** A CSS color for the swatch, when the change is one. */
  color?: string;
  /** Absent for a value with too many parts to say in a few words. */
  value?: string;
};

const isObject = (value: JsonValue | undefined): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The scopes that apply in a context, the winning one first; then the rest, so a change is found. */
function scopesFor(context: ThemePreviewContext): OverrideScope[] {
  const motion = context.motion === 'default' ? [] : (['forcedReduced', 'reduced'] as const);
  return [...new Set<OverrideScope>([...motion, context.colorMode, 'shared', ...OVERRIDE_SCOPES])];
}

/** The change as the theme holds it, preferring the one the preview's context shows. */
function changedNode(envelope: ThemeEnvelope, path: string, context: ThemePreviewContext) {
  for (const scope of scopesFor(context)) {
    const node = getNode(envelope.overrides[scope], path);
    const own = isObject(node) && isObject(node['$root']) ? node['$root'] : node;
    if (isObject(own) && Object.hasOwn(own, '$value')) return own;
  }
  return undefined;
}

function valueText(value: JsonValue): string | undefined {
  if (isAliasValue(value)) return `same as ${value.slice(1, -1)}`;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    return value.every((part) => typeof part === 'string')
      ? value.join(', ')
      : (shadowCss(value) ?? undefined);
  }
  if (!isObject(value)) return undefined;
  const color = readDtcgColor(value);
  if (color !== null) return displayText(color);
  const { value: amount, unit } = value;
  if (typeof amount === 'number' && typeof unit === 'string') return `${amount}${unit}`;
  return shadowCss(value) ?? undefined;
}

function kindOf(path: string, type: string): DescribedChange['kind'] {
  if (type === 'color') return 'color';
  if (/(^|[.-])radius([.-]|$)/.test(path)) return 'radius';
  if (/^(font|typography)/.test(type) || /^(text|font|leading|tracking)\b/.test(path))
    return 'text';
  return /^(duration|cubicBezier|transition)$/.test(type) ? 'motion' : 'other';
}

export function describeUnfitChange(
  envelope: ThemeEnvelope,
  change: UnfitChange,
  context: ThemePreviewContext,
): DescribedChange {
  const { path } = change;
  const row = catalogueRowByPath(path);
  const name = row?.name ?? friendlyName(path);
  const css = envelope.cssOverrides[path];
  const node = changedNode(envelope, path, context);
  const type = typeof node?.['$type'] === 'string' ? node['$type'] : (row?.type ?? '');
  const kind = kindOf(path, type);
  if (node === undefined) {
    const written = css?.[contextId(context)] ?? Object.values(css ?? {})[0];
    return { ...change, name, kind, ...(written && { value: describeValue(written) }) };
  }
  const value = valueText(node['$value']!);
  const color = readDtcgColor(node['$value']);
  return {
    ...change,
    name,
    kind,
    ...(value !== undefined && { value }),
    ...(color !== null && { color: authoredText(color) }),
  };
}
