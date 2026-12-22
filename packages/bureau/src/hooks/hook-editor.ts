/**
 * What of a hook an editor writes (COR-3421): the digest of the fields that decide what it does.
 *
 * @module hook-editor
 */

import { definitionDigest } from '../definition-editor';
import type { HookRecord } from './hook-types';

/**
 * Whether each field of a hook's record decides what it does or when. A field added to the record
 * fails the type-check until it is classified, and one this table does not know is counted.
 */
export const HOOK_FIELD_DECIDES = {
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
