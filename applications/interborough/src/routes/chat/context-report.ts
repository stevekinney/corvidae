/**
 * What the shared context meter reads of a `bureau.contexts.window` report (COR-2726): the Bureau's
 * numbers, with each category named in the words the page uses, and the words the meter prints. The
 * meter itself, its bar and its breakdown are Chat's (`ChatContextMeter`).
 */
import type {
  ChatContextMeterLabels,
  ChatContextReport,
  ChatContextTotal,
} from '@lostgradient/chat';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import type { ContextWindow } from '~/src/lib/bureau-client.ts';
import {
  attemptsCost,
  formatAttemptsCost,
  tokenCountWords,
  type CostPart,
} from '~/src/lib/format/cost.ts';

const WINDOW = CHAT_COPY.contextWindow;
const SHORT = CHAT_COPY.contextMeter;

/** The words the meter prints, from the page's copy. */
export const CONTEXT_METER_LABELS: ChatContextMeterLabels = {
  window: WINDOW.label,
  trigger: WINDOW.trigger,
  summary: WINDOW.summary,
  estimate: WINDOW.estimate,
  reported: WINDOW.reported,
  notReported: WINDOW.notReported,
  breakdown: WINDOW.breakdown,
  free: WINDOW.free,
  category: WINDOW.category,
  barDescription: WINDOW.barDescription,
  share: WINDOW.share,
  total: WINDOW.total,
  unavailable: WINDOW.unavailable,
  barLabel: SHORT.label,
  reading: SHORT.reading,
  tooltip: SHORT.tooltip,
};

/**
 * What fills the window as the bar draws it: the Bureau's order, with the instructions and the
 * tools together as one part, where the instructions stood.
 */
function barCategories(report: ContextWindow): ChatContextReport['categories'] {
  const instructionsAndTools = report.categories
    .filter((category) => category.name === 'system' || category.name === 'tools')
    .reduce((sum, category) => sum + category.tokens, 0);
  const parts: { id: string; label: string; tokens: number }[] = [];
  for (const category of report.categories) {
    if (category.name === 'tools') continue;
    parts.push(
      category.name === 'system'
        ? {
            id: 'instructions-and-tools',
            label: WINDOW.categories.instructionsAndTools,
            tokens: instructionsAndTools,
          }
        : { id: category.name, label: WINDOW.categories[category.name], tokens: category.tokens },
    );
  }
  return parts;
}

/** What a chat's runs used, as far as the page can say: a task reads its own `usage`. */
export type ChatRunUsage = {
  readonly usage?:
    | (CostPart & { readonly totalTokens: number; readonly tokensUnstated?: boolean | undefined })
    | null
    | undefined;
};

/** The footer's figures, and whether a run's token count in them was not stated. */
export type ContextTotal = ChatContextTotal & { readonly tokensUnstated?: true };

/**
 * The footer's total over the chat's runs (`bureau.tasks.list` with the chat's `contextId`): the
 * tokens of every run that recorded usage, and their cost as the shared formatter says a total of
 * several runs (COR-3266), or `null` when no run was priced. `undefined` when no run recorded usage,
 * so a chat that has not run has no footer.
 */
export function contextTotalOf(tasks: readonly ChatRunUsage[]): ContextTotal | undefined {
  const used = tasks.flatMap((task) => (task.usage == null ? [] : [task.usage]));
  if (used.length === 0) return undefined;
  const cost = attemptsCost(used.map((usage) => ({ usage })));
  return {
    tokens: used.reduce((sum, usage) => sum + usage.totalTokens, 0),
    cost: cost === null || cost.costUsd === null ? null : formatAttemptsCost(cost, 'sentence')!,
    ...(used.some((usage) => usage.tokensUnstated === true) ? { tokensUnstated: true } : {}),
  };
}

/**
 * The meter's words for one total. Chat's footer is handed the token count already written, so a
 * count that was not stated is said here: a floor, or unknown where nothing was counted.
 */
export function contextMeterLabels(total: ContextTotal | undefined): ChatContextMeterLabels {
  if (total?.tokensUnstated !== true) return CONTEXT_METER_LABELS;
  return {
    ...CONTEXT_METER_LABELS,
    total: (tokens, cost) =>
      total.tokens === 0
        ? WINDOW.totalTokensUnknown(cost)
        : WINDOW.total(tokenCountWords(total.tokens, true, tokens, 'sentence'), cost),
  };
}

/**
 * The report the meter draws: the estimate over the window, what fills it, and the chat's total
 * when the runs have been read.
 */
export function contextReportOf(
  report: ContextWindow,
  total?: ChatContextTotal,
): ChatContextReport {
  return {
    usedTokens: report.usedEstimated,
    maxTokens: report.maxTokens,
    reportedTokens: report.usedReported,
    categories: barCategories(report),
    total,
  };
}
