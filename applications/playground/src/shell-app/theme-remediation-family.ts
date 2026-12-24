/**
 * The plain repair for a contrast finding no fix can be computed for (UX audit A2): when the
 * finding sits in a palette family you changed, Cinder's family back, whose colors are drawn
 * together and pass.
 */

import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import type { ReportRecord } from './theme-check-types.ts';
import { jsonEquals } from './theme-override-tree.ts';
import { familyMembers, paletteFamilyOf } from './theme-palette-proposal.ts';
import { authoredValueOf } from './theme-token-edit.ts';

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
  const setByYou = changedSinceStart(controller);
  const paths = [...candidates].filter(
    (path) => setByYou(path) && !controller.lockedPaths.has(path),
  );
  return paths.length === 0 ? undefined : { name, paths };
}

/**
 * Whether the person changed a token since the theme got its starting colors. A ready-made,
 * imported or duplicated theme arrives with overrides of its own, which are not the person's:
 * they are compared with its latest ready-made or import transaction, or else with what its
 * history began from.
 */
export function changedSinceStart(controller: ThemeBuilderController): (path: string) => boolean {
  const history = controller.history;
  const envelope = controller.draft?.envelope;
  const start = history?.entries
    .slice(0, history.cursor)
    .findLast((entry) => entry.kind === 'import' || entry.label.startsWith('Start from '));
  if (envelope === undefined || history === null) {
    return (path) => controller.changedPaths.has(path);
  }
  const before = { ...envelope, ...(start?.state ?? history.baseline) };
  return (path) =>
    controller.changedPaths.has(path) &&
    (['light', 'dark'] as const).some((colorMode) => {
      const context = { colorMode, motion: 'default' } as const;
      return !jsonEquals(
        authoredValueOf(envelope, context, path),
        authoredValueOf(before, context, path),
      );
    });
}
