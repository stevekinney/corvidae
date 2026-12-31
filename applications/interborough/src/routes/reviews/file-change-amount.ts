import { countPatchChanges } from '@lostgradient/cinder';

import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';

type FileChanges = NonNullable<NonNullable<BureauHumanWait['child']>['changes']>;

/**
 * How much a change does to its files: "new" or "deleted" for one whole file, else the lines its
 * patches add and remove. `undefined` when no line changes, as in a move. Codex sends the content of
 * a new or deleted file in place of a patch, so its lines are not counted.
 */
export function fileChangeAmount(changes: FileChanges): string | undefined {
  const [first] = changes;
  if (changes.length === 1 && first?.kind === 'add') return 'new';
  if (changes.length === 1 && first?.kind === 'delete') return 'deleted';
  let added = 0;
  let removed = 0;
  for (const { diff, kind } of changes) {
    if (kind !== undefined) continue;
    const counts = countPatchChanges(diff);
    added += counts.added;
    removed += counts.removed;
  }
  return added + removed === 0 ? undefined : `${added} added, ${removed} removed`;
}
