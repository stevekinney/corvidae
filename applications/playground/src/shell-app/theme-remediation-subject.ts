/**
 * What the remediation control acts on (COR-487): one failing finding, or one invalid-source
 * diagnostic. A subject knows how to compute its proposal and how to recompute it at Apply
 * time; the control renders the same way for both.
 */

import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
import { describeContexts } from './theme-check-grouping.ts';
import type { ReportRecord } from './theme-check-types.ts';
import type { OutputGamut } from './theme-chroma-grid.ts';
import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
import { proposeForFinding, recomputeProposal } from './theme-remediation-apply.ts';
import { changedSinceStart, familyRepair } from './theme-remediation-family.ts';
import {
  contrastFixFor,
  failure,
  pairingOf,
  type RemediationProposal,
  type RemediationRequest,
  type RemediationResult,
} from './theme-remediation-proposal.ts';
import { proposeRestoreLastValid, type SourceDiagnostic } from './theme-remediation-restore.ts';

export type RemediationSubject = {
  /** Stable key for focus and tests. */
  id: string;
  /** The text the control's first button shows. */
  buttonLabel: string;
  /** The accessible name of that button, with the finding and context. */
  buttonName: string;
  /** False when nothing could be offered, so no button is drawn; omitted means it could. */
  available?: boolean;
  propose(): Promise<RemediationResult>;
  recompute(proposal: RemediationProposal): Promise<RemediationProposal | null>;
};

export function findingSubject(
  controller: ThemeBuilderController,
  record: ReportRecord,
  title: string,
  evaluator: ThemeEvaluator,
  gamut: OutputGamut,
): RemediationSubject {
  const request = (): RemediationRequest | null => {
    const draft = controller.draft;
    return draft === null ? null : { draft, record, evaluator, gamut };
  };
  const draft = controller.draft;
  const fix =
    draft !== null && record.outcome === 'fail' && pairingOf(record) !== undefined
      ? contrastFixFor(draft, record)
      : null;
  const detach = fix !== null && 'action' in fix && fix.action === 'detach-and-repair';
  const buttonLabel = detach ? 'Detach and repair' : 'Review a fix';
  // Known without searching: a color a fix may rewrite for a failed check, or a change of the
  // person's own that could be undone. A suggestion only ever has the second.
  const locked = controller.lockedPaths;
  const setByYou = changedSinceStart(controller);
  const available =
    (record.severity !== 'advisory' && fix !== null && 'action' in fix) ||
    record.tokenPaths.some((path) => setByYou(path) && !locked.has(path)) ||
    familyRepair(controller, record) !== undefined;
  return {
    id: record.id,
    available,
    buttonLabel,
    buttonName: `${buttonLabel}: ${title}, ${describeContexts([record.context])}`,
    async propose() {
      const next = request();
      if (next === null) return failure('No theme is open.');
      const result = await proposeForFinding(next);
      if (result.ok || result.restore !== null) return result;
      const family = familyRepair(controller, record);
      return family === undefined ? result : { ...result, family };
    },
    async recompute(proposal) {
      const next = request();
      return next === null ? null : recomputeProposal(next, proposal.action);
    },
  };
}

export function diagnosticSubject(
  controller: ThemeBuilderController,
  diagnostic: SourceDiagnostic,
  evaluator: ThemeEvaluator,
): RemediationSubject {
  const compute = async (): Promise<RemediationProposal | null> => {
    const draft = controller.draft;
    const history = controller.history;
    if (draft === null || history === null) return null;
    return proposeRestoreLastValid(draft, history, evaluator, diagnostic);
  };
  return {
    id: `source-validity:${diagnostic.path}:${diagnostic.context}`,
    buttonLabel: 'Restore last valid value',
    buttonName: `Restore last valid value: ${diagnostic.path}, ${describeContexts([diagnostic.context])}`,
    async propose() {
      const proposal = await compute();
      if (proposal !== null) return { ok: true, proposal };
      return failure('No earlier revision with a valid source restores this token.', {
        manual: `To fix it, change ${diagnostic.path} by hand for ${describeContexts([diagnostic.context])}. No alias target is guessed for you.`,
      });
    },
    recompute: () => compute(),
  };
}
