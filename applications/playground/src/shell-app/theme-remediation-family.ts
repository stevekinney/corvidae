/**
 * The plain repair for a contrast finding no fix can be computed for (UX audit A2): when the
 * finding sits in a palette family you changed, Cinder's family back, whose colors are drawn
 * together and pass.
 */

import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import type { ReportRecord } from './theme-check-types.ts';
import { familyMembers, paletteFamilyOf } from './theme-palette-proposal.ts';

/** The family to reset for a finding, with its changed and unlocked tokens, if any. */
export function familyRepair(
  controller: ThemeBuilderController,
  record: ReportRecord,
): { name: string; paths: readonly string[] } | undefined {
  const name = record.tokenPaths.map(paletteFamilyOf).find((family) => family !== undefined);
  if (name === undefined) return undefined;
  // The family, and the finding's own tokens: a label the palette's contrast fit wrote, such as
  // accent.contrast, is not a family member but goes with it.
  const candidates = new Set([
    ...familyMembers(name).map((member) => member.path),
    ...record.tokenPaths,
  ]);
  const paths = [...candidates].filter(
    (path) => controller.changedPaths.has(path) && !controller.lockedPaths.has(path),
  );
  return paths.length === 0 ? undefined : { name, paths };
}
