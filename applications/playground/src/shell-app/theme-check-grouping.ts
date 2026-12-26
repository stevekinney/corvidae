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

/**
 * A finding's identity in every motion setting: its stable id with the context's motion part
 * dropped. Counting by it agrees with the checks list, so "3 resolved" means three of the items
 * the author can see, not one item counted once per motion setting.
 */
export function acrossMotionKey(record: ReportRecord): string {
  const suffix = `:${record.context}`;
  const base = record.id.endsWith(suffix) ? record.id.slice(0, -suffix.length) : record.id;
  return `${base}:${colorModeOf(record.context)}|${record.severity ?? 'advisory'}`;
}

/** Distinct passes or exemptions, counted once across motion settings as the findings are. */
export function distinctOutcome(
  records: readonly ReportRecord[],
  outcome: ReportRecord['outcome'],
): number {
  return new Set(
    records
      .filter((record) => record.severity === null && record.outcome === outcome)
      .map(acrossMotionKey),
  ).size;
}

/** Distinct findings of one severity, counted as the checks list shows them. */
export function distinctOfSeverity(records: readonly ReportRecord[], severity: Severity): number {
  return groupAcrossMotion(records.filter((record) => record.severity === severity)).length;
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

export type FindingCluster = {
  /** The finding shown in full and fixed: the first of the cluster, in report order. */
  lead: FindingGroup;
  /** The same token failing the same rule against other colors; one fix covers them all. */
  others: readonly FindingGroup[];
};

/**
 * Findings one fix answers, shown as one. A text color that is too faint fails on the canvas, on a
 * surface and on a raised surface at once: three pairs to count, one color to change. A cluster
 * shares its rule, its color mode and motion settings, and the token a fix would edit.
 */
export function clusterByToken(items: readonly FindingGroup[]): FindingCluster[] {
  const clusters = new Map<string, { lead: FindingGroup; others: FindingGroup[] }>();
  for (const item of items) {
    const { record } = item;
    const key = JSON.stringify([
      record.severity,
      record.ruleId,
      record.tokenPaths[0] ?? record.id,
      item.contexts,
    ]);
    const existing = clusters.get(key);
    if (existing === undefined) clusters.set(key, { lead: item, others: [] });
    else existing.others.push(item);
  }
  return [...clusters.values()];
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
  'forced-reduced-motion': 'always reduced motion',
};

/**
 * "light mode" or "dark mode, reduced motion". A finding that holds in every motion setting, as
 * nearly all do, names only its color mode: the checks' scope line already says every motion
 * setting was checked, and repeating it on each finding buried the part that differs (UX audit C5).
 */
export function describeContexts(contexts: readonly ThemeContextId[]): string {
  const modes = [...new Set(contexts.map(colorModeOf))];
  const motions = [...new Set(contexts.map((context) => context.split('/')[1]!))];
  const mode = `${modes.join(' and ')} mode`;
  if (motions.length === Object.keys(MOTION_LABELS).length) return mode;
  return `${mode}, ${motions.map((entry) => MOTION_LABELS[entry] ?? entry).join(', ')}`;
}

/**
 * Any set of contexts in words, one color mode at a time: "light mode, every motion setting; dark
 * mode, reduced motion". `describeContexts` names a set as modes times motions, which is exact
 * only when every mode has the same motions; one mode at a time it always is.
 */
export function describeContextsByMode(contexts: readonly ThemeContextId[]): string {
  const byMode = new Map<string, ThemeContextId[]>();
  for (const context of contexts) {
    const mode = colorModeOf(context);
    byMode.set(mode, [...(byMode.get(mode) ?? []), context]);
  }
  return [...byMode.values()].map((group) => describeContexts(group)).join('; ');
}
