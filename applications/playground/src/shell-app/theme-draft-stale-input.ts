/**
 * An unapplied draft (an input buffer entry) is typed against the value its token had at the
 * time. When a transaction changes that value underneath it (a palette, an undo, a reset), the
 * draft no longer says what the person meant, so it goes: otherwise it resurfaces later with
 * Apply lit and overwrites the new value (UX audit A4).
 *
 * A draft is keyed `<path>@<context>`, or `<path>@source` for the shared scope. It is stale when
 * the token's source node changes in a scope that reaches its context: a light-mode change
 * leaves a dark-mode draft alone.
 */

import {
  OVERRIDE_SCOPES,
  type OverrideScope,
  type ThemeContextId,
  type ThemeDraft,
  type ThemeEnvelope,
} from './theme-draft-types.ts';
import { clearInput } from './theme-draft.ts';
import { getNode } from './theme-override-tree.ts';
import { sourcePathOf } from './theme-token-edit.ts';

/** The override scopes whose documents reach one context, or every scope for `source`. */
function scopesReaching(context: string): readonly OverrideScope[] {
  if (context === 'source') return OVERRIDE_SCOPES;
  const [colorMode, motion] = context.split('/');
  const scopes: OverrideScope[] = ['shared'];
  if (colorMode === 'light' || colorMode === 'dark') scopes.push(colorMode);
  if (motion === 'reduced') scopes.push('reduced');
  if (motion === 'forced-reduced-motion') scopes.push('forcedReduced');
  return scopes;
}

/** What a draft in `context` was typed against: the token's nodes and CSS in that reach. */
function valueUnder(envelope: ThemeEnvelope, path: string, context: string): string {
  const source = sourcePathOf(envelope, path);
  const nodes = scopesReaching(context).map(
    (scope) => getNode(envelope.overrides[scope], source) ?? null,
  );
  const css = envelope.cssOverrides[path] ?? envelope.cssOverrides[source] ?? {};
  const cssHere = context === 'source' ? css : (css[context as ThemeContextId] ?? null);
  return JSON.stringify([nodes, cssHere]);
}

/** `draft` without the buffered input whose token changed between `before` and the draft. */
export function withoutStaleInput(before: ThemeEnvelope, draft: ThemeDraft): ThemeDraft {
  let next = draft;
  for (const key of Object.keys(draft.inputBuffer)) {
    const at = key.lastIndexOf('@');
    if (at <= 0) continue;
    const path = key.slice(0, at);
    const context = key.slice(at + 1);
    if (valueUnder(before, path, context) !== valueUnder(draft.envelope, path, context)) {
      next = clearInput(next, key);
    }
  }
  return next;
}
