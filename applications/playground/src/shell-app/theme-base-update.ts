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

/**
 * A change that cannot move to this build's Cinder: its token is `gone`, or the token is still here
 * and Cinder takes no such `value` for it now.
 */
export type UnfitChange = { path: string; reason: 'gone' | 'value' };

/** What the builder says about an older theme it opened. */
export type BaseUpdateNotice =
  | { kind: 'updated'; themeId: string; previous: ThemeEnvelope }
  | { kind: 'blocked'; themeId: string; changes: readonly UnfitChange[] };

export type BaseUpdate =
  { ok: true; envelope: ThemeEnvelope } | { ok: false; changes: readonly UnfitChange[] };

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

/**
 * Where a tree holds the change to the token at `path`. A token that is also a group keeps its
 * value in `$root`, and removing the group would take the changes beneath it too.
 */
function changedNodePath(tree: JsonObject, path: string): string | undefined {
  const node = getNode(tree, path);
  if (node === undefined) return undefined;
  return isObject(node) && Object.hasOwn(node, '$root') ? `${path}.$root` : path;
}

/** The changes of `state` without the ones at `paths`. */
export function withoutChanges(state: EditableState, paths: readonly string[]): EditableState {
  const gone = new Set(paths);
  const overrides = { ...state.overrides };
  for (const scope of OVERRIDE_SCOPES) {
    for (const path of paths) {
      const changed = changedNodePath(overrides[scope], path);
      if (changed !== undefined) overrides[scope] = removeNode(overrides[scope], changed);
    }
  }
  const cssOverrides = Object.fromEntries(
    Object.entries(state.cssOverrides).filter(([path]) => !gone.has(path)),
  );
  return { ...state, overrides, cssOverrides };
}

/**
 * The changes the runtime refuses. Its diagnostics name a reference, a document or the whole
 * input as often as the change at fault, so each change is judged by whether the theme still
 * evaluates with it, a half at a time. The search sets changes aside, which can fail one that only
 * works beside another, so every change it refuses is then tried again with the good ones back.
 */
async function refusedChanges(
  envelope: ThemeEnvelope,
  evaluates: (candidate: ThemeEnvelope) => Promise<boolean>,
): Promise<string[]> {
  const refused: string[] = [];
  const judge = async (group: readonly string[], waiting: readonly string[]): Promise<void> => {
    if (await evaluates({ ...envelope, ...withoutChanges(envelope, [...refused, ...waiting]) })) {
      return;
    }
    if (group.length === 1) {
      refused.push(...group);
      return;
    }
    const half = Math.ceil(group.length / 2);
    const later = group.slice(half);
    await judge(group.slice(0, half), [...later, ...waiting]);
    await judge(later, waiting);
  };
  const changes = [...overriddenPaths(envelope)];
  if (changes.length > 0) await judge(changes, []);
  // One restored change can be what another was waiting for, so go round until none comes back.
  for (let before = -1; before !== refused.length;) {
    before = refused.length;
    for (const path of refused.slice()) {
      const others = refused.filter((other) => other !== path);
      if (await evaluates({ ...envelope, ...withoutChanges(envelope, others) })) {
        refused.splice(refused.indexOf(path), 1);
      }
    }
  }
  return refused;
}

/** `envelope`'s changes on this build's Cinder, checked in every context, or what does not fit. */
export async function updateToShippedBase(
  envelope: ThemeEnvelope,
  revision: number,
  evaluator: ThemeEvaluator,
): Promise<BaseUpdate> {
  const evaluates = async (candidate: ThemeEnvelope) => {
    const evaluations = await Promise.all(
      THEME_CONTEXT_IDS.map((context) => evaluator.evaluate(candidate, revision, context)),
    );
    return evaluations.every(({ ok }) => ok);
  };
  const gone = new Set(droppedTokens(envelope));
  const unfit = [...new Set([...gone, ...retypedTokens(envelope)])];
  const candidate: ThemeEnvelope = {
    ...envelope,
    ...withoutChanges(envelope, unfit),
    base: cinderThemeBase(),
  };
  unfit.push(...(await refusedChanges(candidate, evaluates)));
  if (unfit.length === 0) return { ok: true, envelope: candidate };
  return {
    ok: false,
    changes: unfit
      .toSorted()
      .map((path) => ({ path, reason: gone.has(path) ? 'gone' : 'value' }) as const),
  };
}
