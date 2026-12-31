/**
 * What of a hook an editor writes (COR-3421): the digest of the fields that decide what it does.
 *
 * @module hook-editor
 */

import { definitionDigest } from '../definition-editor';
import { isRunStarter, type RunStarter } from '../run-starter';
import type { HookRecord } from './hook-types';

/**
 * Whether each field of a hook's record decides what it does or when. A field added to the record
 * fails the type-check until it is classified, and one this table does not know is counted.
 */
const HOOK_FIELD_DECIDES = {
  action: true,
  events: true,
  scope: true,
  id: false,
  // Reassignment to another owner is not an edit, and neither is a label or turning it off and on.
  owner: false,
  workspaceAuthority: false,
  name: false,
  enabled: false,
  // A default hook's marks: what it does is its plugin's.
  declaredBy: false,
  createdAt: false,
  updatedAt: false,
  revision: false,
  version: false,
  // Counted, as by every release that does not know it, so each finds the same editor.
  lastWriter: true,
} as const satisfies Record<keyof HookRecord, boolean>;

export function hookDigest(record: HookRecord): string {
  const ignored: ReadonlySet<string> = new Set(
    Object.entries(HOOK_FIELD_DECIDES)
      .filter(([, decides]) => !decides)
      .map(([field]) => field),
  );
  return definitionDigest(
    Object.fromEntries(Object.entries(record).filter(([field]) => !ignored.has(field))),
  );
}

/** Whether two records of a hook do the same, whoever wrote each. */
export function hooksDoTheSame(one: HookRecord, other: HookRecord): boolean {
  return (
    hookDigest({ ...one, lastWriter: undefined }) ===
    hookDigest({ ...other, lastWriter: undefined })
  );
}

/**
 * What whoever last wrote the hook or switched it on counts as. Throws for a record that does not
 * say it in a way this release reads, which could be a key's.
 */
export function hookWriterOf({ lastWriter }: HookRecord): RunStarter | undefined {
  if (lastWriter === undefined) return undefined;
  // Read from the store as it is, so its type is not to be relied on.
  const stored: unknown = lastWriter;
  const startedBy: unknown =
    typeof stored === 'object' && stored !== null && Object.hasOwn(stored, 'startedBy')
      ? Reflect.get(stored, 'startedBy')
      : undefined;
  if (!isRunStarter(startedBy)) throw new Error('The hook’s last writer is not readable');
  return startedBy;
}
