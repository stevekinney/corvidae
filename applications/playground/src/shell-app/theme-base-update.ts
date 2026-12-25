/**
 * Moving an older theme onto the Cinder this build ships. A theme embeds the Cinder it was made
 * with, and only this build's own CSS formulas may run, so an older theme cannot be exported and
 * its calculated colors (hover, pressed) stand still when a palette changes. Its changes are kept
 * as they are and laid over the current base instead (owner decision, 2026-12-24: on open).
 *
 * The old base is replaced, never trusted. A change that no longer fits is named and nothing
 * moves: a token Cinder dropped, one that changed type, or a value the runtime refuses.
 */

import { cinderThemeBase } from './theme-builder-base.ts';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import {
  OVERRIDE_SCOPES,
  THEME_CONTEXT_IDS,
  type EditableState,
  type JsonObject,
  type JsonValue,
  type ThemeEnvelope,
} from './theme-draft-types.ts';
import { checkPublicTargetTypes, forEachToken, isRegistryPath } from './theme-import-safety.ts';
import { getNode, overriddenPaths, removeNode } from './theme-override-tree.ts';

/** What the builder says about an older theme it opened. */
export type BaseUpdateNotice =
  | { kind: 'updated'; themeId: string; previous: ThemeEnvelope }
  | { kind: 'blocked'; themeId: string; paths: readonly string[] };

export type BaseUpdate =
  { ok: true; envelope: ThemeEnvelope } | { ok: false; paths: readonly string[] };

const isObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Overridden tokens the theme's own Cinder had and this one does not. */
function droppedTokens(envelope: ThemeEnvelope): string[] {
  const had = new Set<string>();
  for (const document of Object.values(envelope.base.documents)) {
    if (isObject(document)) forEachToken(document, (path) => had.add(path));
  }
  return [...overriddenPaths(envelope)].filter(
    (path) =>
      !isRegistryPath(path) && (had.has(path) || Object.hasOwn(envelope.cssOverrides, path)),
  );
}

/** Overrides whose token is set differently now: another type, or CSS alone. */
function retypedTokens(envelope: ThemeEnvelope): string[] {
  return OVERRIDE_SCOPES.flatMap((scope) =>
    checkPublicTargetTypes(envelope.overrides[scope], '').map(({ path }) => path.slice(1)),
  );
}

/** The changes of `state` without the ones at `paths`. */
export function withoutChanges(state: EditableState, paths: readonly string[]): EditableState {
  const gone = new Set(paths);
  const overrides = { ...state.overrides };
  for (const scope of OVERRIDE_SCOPES) {
    for (const path of paths) {
      if (getNode(overrides[scope], path) !== undefined) {
        overrides[scope] = removeNode(overrides[scope], path);
      }
    }
  }
  const cssOverrides = Object.fromEntries(
    Object.entries(state.cssOverrides).filter(([path]) => !gone.has(path)),
  );
  return { ...state, overrides, cssOverrides };
}

/** `envelope`'s changes on this build's Cinder, checked in every context, or what does not fit. */
export async function updateToShippedBase(
  envelope: ThemeEnvelope,
  revision: number,
  evaluator: ThemeEvaluator,
): Promise<BaseUpdate> {
  const paths = new Set([...droppedTokens(envelope), ...retypedTokens(envelope)]);
  if (paths.size > 0) return { ok: false, paths: [...paths].toSorted() };
  const candidate: ThemeEnvelope = { ...envelope, base: cinderThemeBase() };
  const evaluations = await Promise.all(
    THEME_CONTEXT_IDS.map((context) => evaluator.evaluate(candidate, revision, context)),
  );
  const refused = evaluations.flatMap((each) => (each.ok ? [] : each.diagnostics));
  if (refused.length === 0) return { ok: true, envelope: candidate };
  return { ok: false, paths: [...new Set(refused.map(({ path }) => path))].toSorted() };
}
