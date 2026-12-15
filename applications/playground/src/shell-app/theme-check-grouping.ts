/**
 * Findings that differ only by motion setting, shown once. Contrast and the other measured rules
 * do not depend on motion, so a failing accent in light mode fails identically in the default,
 * reduced and forced-reduced motion contexts: three records, one problem. The report keeps every
 * record (export and counts are unchanged); the panel and the app bar's issue count read these
 * groups so the author sees each problem once, with the contexts it holds in.
 */

import type { ReportRecord, Severity } from './theme-check-types.ts';
import type { ThemeContextId } from './theme-draft-types.ts';

export type FindingGroup = {
  /** The record shown and acted on: the first of the group, in report order. */
  record: ReportRecord;
  /** Every context the same finding holds in, in report order. */
  contexts: readonly ThemeContextId[];
};

const colorModeOf = (context: ThemeContextId): string => context.split('/')[0]!;

function groupKey(record: ReportRecord): string {
  return JSON.stringify([
    record.severity,
    record.ruleId,
    colorModeOf(record.context),
    record.message,
    record.measured,
    record.required,
    record.tokenPaths,
  ]);
}

/** Group findings that are the same in every respect but the motion setting of their context. */
export function groupAcrossMotion(records: readonly ReportRecord[]): FindingGroup[] {
  const groups = new Map<string, { record: ReportRecord; contexts: ThemeContextId[] }>();
  for (const record of records) {
    const key = groupKey(record);
    const existing = groups.get(key);
    if (existing === undefined) groups.set(key, { record, contexts: [record.context] });
    else existing.contexts.push(record.context);
  }
  return [...groups.values()];
}

const OUTSTANDING: ReadonlySet<Severity | null> = new Set([
  'invalid-source',
  'accessibility-error',
  'needs-review',
]);

/** Distinct outstanding findings: what the app bar's issue count shows. */
export function distinctOutstanding(records: readonly ReportRecord[]): number {
  return groupAcrossMotion(records.filter((record) => OUTSTANDING.has(record.severity))).length;
}

/*
 * Only items that need review hold an export until acknowledged; advisories are listed in Checks
 * but never hold back a file (owner decision, 2026-12-15: the untouched default theme carries
 * advisories, and a first-time user could not get its CSS without ticking a box for them).
 */
const ACKNOWLEDGEABLE: ReadonlySet<Severity | null> = new Set(['needs-review']);

/** Distinct findings export asks the author to acknowledge, counted as the checks list shows them. */
export function distinctAcknowledgeable(records: readonly ReportRecord[]): number {
  return groupAcrossMotion(records.filter((record) => ACKNOWLEDGEABLE.has(record.severity))).length;
}

const MOTION_LABELS: Record<string, string> = {
  default: 'default motion',
  reduced: 'reduced motion',
  'forced-reduced-motion': 'forced reduced motion',
};

/** "light mode, every motion setting" or "dark mode, reduced motion". */
export function describeContexts(contexts: readonly ThemeContextId[]): string {
  const modes = [...new Set(contexts.map(colorModeOf))];
  const motions = [...new Set(contexts.map((context) => context.split('/')[1]!))];
  const motion =
    motions.length === Object.keys(MOTION_LABELS).length
      ? 'every motion setting'
      : motions.map((entry) => MOTION_LABELS[entry] ?? entry).join(', ');
  return `${modes.join(' and ')} mode, ${motion}`;
}
