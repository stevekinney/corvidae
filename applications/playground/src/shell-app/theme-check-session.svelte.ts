/**
 * Runs the accessibility report for the committed revision (COR-259). The session evaluates
 * all six contexts through the same gate pattern the draft uses, so a response that a newer
 * edit overtook is dropped. The report it holds is stamped with the revision it describes;
 * whether that is still the draft's revision is the caller's question (`isReportCurrent`),
 * which is what keeps a stale report from ever reading as a Pass.
 */

import { untrack } from 'svelte';

import {
  buildAccessibilityReport,
  exportReadiness,
  isReportCurrent,
  reportFindings,
} from './theme-check-engine.ts';
import { distinctOfSeverity, distinctOutstanding } from './theme-check-grouping.ts';
import type { AccessibilityReport, ExportReadiness } from './theme-check-types.ts';
import {
  EvaluationGate,
  type ThemeEvaluation,
  type ThemeEvaluator,
} from './theme-draft-evaluation.ts';
import {
  THEME_CONTEXT_IDS,
  type ThemeContextId,
  type ThemeDraft,
  type ThemeEnvelope,
} from './theme-draft-types.ts';

const sourceDiagnostics = (report: AccessibilityReport): number =>
  report.sourceValidity.status === 'invalid' ? report.sourceValidity.diagnostics.length : 0;

/** One sentence for a screen reader: the aggregate result, never a per-value readout. */
export function aggregateAnnouncement(report: AccessibilityReport): string {
  if (report.sourceValidity.status === 'invalid') {
    return `Checks for revision ${report.stamp.sourceRevision}: the theme source is invalid, so no contrast checks ran.`;
  }
  // The same numbers the badge and the summary show: each finding once, in the summary's words,
  // never once per context (UX audit C5: "12 accessibility errors" beside a badge of 4).
  const findings = reportFindings(report);
  const faint = distinctOfSeverity(findings, 'accessibility-error');
  const review = distinctOfSeverity(findings, 'needs-review');
  const suggestions = distinctOfSeverity(findings, 'advisory');
  const parts = [
    `${faint} too faint to read`,
    `${review} to review`,
    `${suggestions} ${suggestions === 1 ? 'suggestion' : 'suggestions'}`,
  ];
  return `Checks for revision ${report.stamp.sourceRevision}: ${parts.join(', ')}.`;
}

export class ThemeChecksSession {
  report = $state.raw<AccessibilityReport | null>(null);
  running = $state(false);
  /** The text for the panel's polite live region. */
  announcement = $state('');

  readonly #evaluator: ThemeEvaluator;
  readonly #gate = new EvaluationGate();
  #requested: { themeId: string; revision: number } | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(evaluator: ThemeEvaluator) {
    this.#evaluator = evaluator;
  }

  /**
   * Ask for a report of a committed revision. Repeat asks for the same revision are ignored;
   * a new revision replaces any run in flight. The run happens after a short delay so a burst
   * of commits checks only the last one.
   */
  schedule(envelope: ThemeEnvelope, revision: number, delayMs = 150): void {
    const previous = this.#requested;
    if (previous?.themeId === envelope.id && previous.revision === revision) return;
    const announce = previous !== null && previous.themeId === envelope.id;
    this.#requested = { themeId: envelope.id, revision };
    this.running = true;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.run(envelope, revision, announce), delayMs);
  }

  /** Evaluate all six contexts, then build the report. Resolves `null` when overtaken. */
  async run(
    envelope: ThemeEnvelope,
    revision: number,
    announce = false,
  ): Promise<AccessibilityReport | null> {
    const evaluations: Partial<Record<ThemeContextId, ThemeEvaluation>> = {};
    for (const context of THEME_CONTEXT_IDS) {
      const response = await this.#gate.request(
        this.#evaluator,
        envelope.id,
        envelope,
        revision,
        context,
      );
      if (response === null) return null;
      evaluations[context] = response;
    }
    const report = buildAccessibilityReport({
      themeId: envelope.id,
      sourceRevision: revision,
      evaluations,
    });
    const latest = this.#requested;
    if (latest !== null && (latest.themeId !== envelope.id || latest.revision !== revision)) {
      return null;
    }
    this.report = report;
    this.running = false;
    if (announce) this.announcement = aggregateAnnouncement(report);
    return report;
  }

  /** A theme switch or unmount: drop everything in flight. */
  stop(): void {
    clearTimeout(this.#timer);
    this.#gate.invalidate();
    this.#requested = null;
    this.running = false;
  }
}

type ChecksSummaryTarget = {
  findingsCount: number;
  setChecks(summary: { findings: number; readiness: ExportReadiness }): void;
};

/**
 * Keep a session checking the committed revision and mirror its outcome into the workbench's
 * findings count and export readiness. Call it while a component initialises: it registers
 * effects that live as long as that component, and stops the session when it unmounts. The
 * workbench runs it once for the whole page, so the count stays current while the checks
 * drawer is closed.
 */
export function runChecks(
  session: ThemeChecksSession,
  workbench: ChecksSummaryTarget,
  draft: () => ThemeDraft | null,
): void {
  $effect(() => {
    const value = draft();
    if (value === null) return;
    session.schedule(value.envelope, value.revision);
  });

  $effect(() => {
    const value = draft();
    const report = session.report;
    const current = isReportCurrent(report, value?.envelope.id ?? null, value?.revision ?? null);
    const readiness = exportReadiness(report, current, session.running);
    workbench.setChecks({
      findings:
        report === null || !current
          ? untrack(() => workbench.findingsCount)
          : // Source diagnostics have no records; findings count once across motion settings.
            sourceDiagnostics(report) + distinctOutstanding(reportFindings(report)),
      readiness,
    });
  });

  $effect(() => () => session.stop());
}
