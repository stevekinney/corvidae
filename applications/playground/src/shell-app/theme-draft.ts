/**
 * The theme draft model (COR-490): immutable embedded base, context-scoped override source
 * nodes, a monotonically increasing last-valid revision, and an input buffer that holds
 * partial text apart from that revision. Every function is pure and returns a new draft;
 * the base is never edited, and unknown source metadata (`$extends`, `$ref`, `$extensions`,
 * descriptions, deprecation, provenance, recipe inputs) rides along inside the nodes.
 */

import {
  checkCssOverrideLimits,
  checkDocumentLimits,
  type LimitViolation,
} from './theme-draft-limits.ts';
import {
  editableState,
  OVERRIDE_SCOPES,
  type CssOverrides,
  type EditableState,
  type InputBufferEntry,
  type JsonValue,
  type OverrideScope,
  type ThemeContextId,
  type ThemeDraft,
  type ThemeEnvelope,
  type ThemeOverrides,
} from './theme-draft-types.ts';
import { jsonEquals, removeNode, setNode } from './theme-override-tree.ts';

export function createDraft(
  envelope: ThemeEnvelope,
  savedRevision: number | null = null,
): ThemeDraft {
  return { envelope, revision: 1, savedRevision, inputBuffer: {}, unsavedInput: false };
}

/** A draft restored from storage: clean at the stored revision. */
export function restoreDraft(
  envelope: ThemeEnvelope,
  revision: number,
  inputBuffer: Record<string, InputBufferEntry> = {},
): ThemeDraft {
  return { envelope, revision, savedRevision: revision, inputBuffer, unsavedInput: false };
}

export type DraftEdit =
  | { kind: 'set-override'; scope: OverrideScope; path: string; node: JsonValue }
  | { kind: 'remove-override'; scope: OverrideScope; path: string }
  | { kind: 'set-css-override'; path: string; context: ThemeContextId; value: string }
  | { kind: 'remove-css-override'; path: string; context: ThemeContextId }
  | { kind: 'set-locked'; path: string; locked: boolean }
  /** Import and remediation replace the editable state in one transaction. */
  | { kind: 'replace'; state: EditableState };

export type EditResult =
  { ok: true; draft: ThemeDraft; changed: boolean } | { ok: false; violations: LimitViolation[] };

function nextState(state: EditableState, edit: DraftEdit): EditableState {
  switch (edit.kind) {
    case 'replace':
      return edit.state;
    case 'set-locked': {
      const rest = (state.locked ?? []).filter((path) => path !== edit.path);
      const locked = (edit.locked ? [...rest, edit.path] : rest).toSorted();
      const { locked: _previous, ...others } = state;
      return locked.length === 0 ? others : { ...others, locked };
    }
    case 'set-override':
      return {
        ...state,
        overrides: {
          ...state.overrides,
          [edit.scope]: setNode(state.overrides[edit.scope], edit.path, edit.node),
        },
      };
    case 'remove-override':
      return {
        ...state,
        overrides: {
          ...state.overrides,
          [edit.scope]: removeNode(state.overrides[edit.scope], edit.path),
        },
      };
    case 'set-css-override':
      return {
        ...state,
        cssOverrides: {
          ...state.cssOverrides,
          [edit.path]: { ...state.cssOverrides[edit.path], [edit.context]: edit.value },
        },
      };
    case 'remove-css-override':
      return { ...state, cssOverrides: withoutCss(state.cssOverrides, edit.path, [edit.context]) };
  }
}

function withoutCss(
  cssOverrides: CssOverrides,
  path: string,
  contexts: readonly ThemeContextId[],
): CssOverrides {
  const current = cssOverrides[path];
  if (current === undefined) return cssOverrides;
  const remaining = { ...current };
  for (const context of contexts) delete remaining[context];
  const next = { ...cssOverrides };
  if (Object.keys(remaining).length === 0) delete next[path];
  else next[path] = remaining;
  return next;
}

function statesEqual(left: EditableState, right: EditableState): boolean {
  return (
    jsonEquals(left.overrides, right.overrides) &&
    jsonEquals(left.cssOverrides, right.cssOverrides) &&
    jsonEquals([...(left.locked ?? [])], [...(right.locked ?? [])])
  );
}

/** Commit a validated state as the next revision, or report that nothing changed. */
export function commitState(draft: ThemeDraft, state: EditableState): EditResult {
  const current = editableState(draft.envelope);
  if (statesEqual(current, state)) return { ok: true, draft, changed: false };
  const violations = [
    ...checkDocumentLimits({ ...state.overrides }),
    ...checkCssOverrideLimits(state.cssOverrides),
  ];
  if (violations.length > 0) return { ok: false, violations };
  const { locked: _previous, ...envelope } = draft.envelope;
  const locked = state.locked ?? [];
  return {
    ok: true,
    changed: true,
    draft: {
      ...draft,
      envelope: {
        ...envelope,
        overrides: state.overrides,
        cssOverrides: state.cssOverrides,
        ...(locked.length === 0 ? {} : { locked }),
      },
      revision: draft.revision + 1,
    },
  };
}

/** Apply one edit as a new revision. A no-op edit keeps the draft and its revision. */
export function applyEdit(draft: ThemeDraft, edit: DraftEdit): EditResult {
  return commitState(draft, nextState(editableState(draft.envelope), edit));
}

export type ResetScope =
  /**
   * One token. With `scopes`, only those override documents and the contexts they reach
   * (a light-mode reset leaves dark mode alone); without, every scope, as Cinder ships it.
   */
  | { kind: 'field'; path: string; scopes?: readonly OverrideScope[] }
  /** Several tokens in every scope at once, such as a palette family. */
  | { kind: 'fields'; paths: readonly string[] }
  | { kind: 'category'; prefix: string }
  | { kind: 'color-mode'; colorMode: 'light' | 'dark' }
  | { kind: 'theme' };

const MODE_SCOPES: Record<'light' | 'dark', readonly OverrideScope[]> = {
  light: ['light'],
  dark: ['dark'],
};

const inCategory = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(`${prefix}.`);

/** Remove overrides at one scope; the embedded base is never touched. */
export function resetState(state: EditableState, scope: ResetScope): EditableState {
  switch (scope.kind) {
    case 'theme':
      return { ...state, overrides: emptyScopes(), cssOverrides: {} };
    case 'color-mode': {
      const overrides: ThemeOverrides = { ...state.overrides };
      for (const name of MODE_SCOPES[scope.colorMode]) overrides[name] = {};
      const cssOverrides: CssOverrides = {};
      for (const [path, byContext] of Object.entries(state.cssOverrides)) {
        const kept = Object.fromEntries(
          Object.entries(byContext).filter(
            ([context]) => !context.startsWith(`${scope.colorMode}/`),
          ),
        );
        if (Object.keys(kept).length > 0) cssOverrides[path] = kept;
      }
      return { ...state, overrides, cssOverrides };
    }
    case 'field': {
      const scopes = scope.scopes ?? OVERRIDE_SCOPES;
      let overrides = state.overrides;
      for (const name of scopes) {
        overrides = { ...overrides, [name]: removeNode(overrides[name], scope.path) };
      }
      // A token that is also a group is authored at its `$root`; its CSS is kept by public path.
      const publicPath = scope.path.replace(/\.\$root$/, '');
      return {
        ...state,
        overrides,
        cssOverrides: withoutCss(state.cssOverrides, publicPath, contextsReachedBy(scopes)),
      };
    }
    case 'fields': {
      let next = state;
      for (const path of scope.paths) next = resetState(next, { kind: 'field', path });
      return next;
    }
    case 'category': {
      let overrides = state.overrides;
      for (const name of OVERRIDE_SCOPES) {
        overrides = { ...overrides, [name]: removeNode(overrides[name], scope.prefix) };
      }
      let cssOverrides = state.cssOverrides;
      for (const path of Object.keys(cssOverrides)) {
        if (inCategory(path, scope.prefix))
          cssOverrides = withoutCss(cssOverrides, path, ALL_CONTEXTS);
      }
      return { ...state, overrides, cssOverrides };
    }
  }
}

const ALL_CONTEXTS: readonly ThemeContextId[] = [
  'light/default',
  'light/reduced',
  'light/forced-reduced-motion',
  'dark/default',
  'dark/reduced',
  'dark/forced-reduced-motion',
];

/** The contexts an override document reaches: `shared` reaches all of them. */
export function contextsReachedBy(scopes: readonly OverrideScope[]): readonly ThemeContextId[] {
  return ALL_CONTEXTS.filter((context) => {
    const [colorMode, motion] = context.split('/');
    return scopes.some(
      (scope) =>
        scope === 'shared' ||
        scope === colorMode ||
        (scope === 'reduced' && motion === 'reduced') ||
        (scope === 'forcedReduced' && motion === 'forced-reduced-motion'),
    );
  });
}

function emptyScopes(): ThemeOverrides {
  return { shared: {}, light: {}, dark: {}, reduced: {}, forcedReduced: {} };
}

/** Restore a history state as a new revision (undo and redo never rewind the counter). */
export function restoreState(draft: ThemeDraft, state: EditableState): ThemeDraft {
  const result = commitState(draft, state);
  return result.ok ? result.draft : draft;
}

// --- invalid-input buffer -------------------------------------------------------------

/** Keep partial text. It does not create a revision; preview keeps reading the last-valid one. */
export function setInput(draft: ThemeDraft, key: string, entry: InputBufferEntry): ThemeDraft {
  const existing = draft.inputBuffer[key];
  if (existing?.text === entry.text && existing.error === entry.error) return draft;
  return { ...draft, inputBuffer: { ...draft.inputBuffer, [key]: entry }, unsavedInput: true };
}

export function clearInput(draft: ThemeDraft, key: string): ThemeDraft {
  if (!Object.hasOwn(draft.inputBuffer, key)) return draft;
  const inputBuffer = { ...draft.inputBuffer };
  delete inputBuffer[key];
  return { ...draft, inputBuffer, unsavedInput: true };
}

/** Commit an edit that completes a buffered field: one revision, and the buffer entry clears. */
export function commitInput(draft: ThemeDraft, key: string, edit: DraftEdit): EditResult {
  const result = applyEdit(draft, edit);
  if (!result.ok) return result;
  return { ...result, draft: clearInput(result.draft, key) };
}

/**
 * `applied` was built from `before` and then checked, which takes time. This lands it on
 * `current`, the draft as it is now: text typed or cleared during the check, a new name and
 * a finished save all stay. When another tab's saved version replaced the draft meanwhile,
 * `applied` lands as it was built, on the revision it was built from, so saving it reports the
 * conflict instead of overwriting that tab's work.
 */
export function landApplied(
  before: ThemeDraft,
  applied: ThemeDraft,
  current: ThemeDraft,
): ThemeDraft {
  const replaced =
    current.envelope.overrides !== before.envelope.overrides ||
    current.envelope.cssOverrides !== before.envelope.cssOverrides;
  if (current === before || replaced) return applied;
  const inputBuffer = { ...applied.inputBuffer };
  for (const key of new Set([
    ...Object.keys(before.inputBuffer),
    ...Object.keys(current.inputBuffer),
  ])) {
    const now = current.inputBuffer[key];
    if (now === before.inputBuffer[key]) continue;
    if (now === undefined) delete inputBuffer[key];
    else inputBuffer[key] = now;
  }
  return {
    envelope: { ...applied.envelope, name: current.envelope.name },
    revision: applied.revision + (current.revision - before.revision),
    savedRevision: current.savedRevision,
    inputBuffer,
    unsavedInput: applied.unsavedInput || current.unsavedInput,
  };
}

// --- rename and save bookkeeping -----------------------------------------------------

export function renameDraft(draft: ThemeDraft, name: string): ThemeDraft {
  if (draft.envelope.name === name) return draft;
  return { ...draft, envelope: { ...draft.envelope, name }, revision: draft.revision + 1 };
}

/**
 * Mark a successful save of `saved`. Edits made while the write was in flight stay dirty:
 * the revision comparison catches content, buffer identity catches partial input.
 */
export function markSaved(draft: ThemeDraft, saved: ThemeDraft): ThemeDraft {
  return {
    ...draft,
    savedRevision: saved.revision,
    unsavedInput: draft.inputBuffer === saved.inputBuffer ? false : draft.unsavedInput,
  };
}
