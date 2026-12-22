/** The persistent save-state area: what the draft's persistence looks like to the user. */

import type { StorageAction, StorageFailure } from './theme-draft-storage.ts';
import { isDirty, type ThemeDraft } from './theme-draft-types.ts';

export type SaveIndicator = {
  /** The status-area label. Every failure reads as unsaved: the edits live only in memory. */
  label: 'Saved locally' | 'Unsaved locally';
  /** Actionable, non-silent copy for a failure; `null` when nothing is wrong. */
  notice: string | null;
  actions: readonly StorageAction[];
};

/**
 * `committing` is true while an edit, undo or redo is still being checked: the draft does not hold
 * it yet, so a clean draft is not the whole of what was asked for, and a reload would lose it.
 */
export function saveIndicator(
  draft: ThemeDraft,
  failure: StorageFailure | null,
  committing = false,
): SaveIndicator {
  if (failure !== null) {
    return { label: 'Unsaved locally', notice: failure.message, actions: failure.actions };
  }
  const unsaved = committing || isDirty(draft);
  return { label: unsaved ? 'Unsaved locally' : 'Saved locally', notice: null, actions: [] };
}
