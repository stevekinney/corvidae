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
import { attemptsCost, formatCost } from '~/src/lib/format/cost.ts';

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
    { readonly totalTokens: number; readonly costUsd: number | null } | null | undefined;
};

/**
 * The footer's total over the chat's runs (`bureau.tasks.list` with the chat's `contextId`): the
 * tokens of every run that recorded usage, and the cost of those the Bureau priced, said as a floor
 * when some run had none and as `null` when none did. `undefined` when no run recorded usage, so a
 * chat that has not run has no footer.
 */
export function contextTotalOf(tasks: readonly ChatRunUsage[]): ChatContextTotal | undefined {
  const used = tasks.flatMap((task) => (task.usage == null ? [] : [task.usage]));
  if (used.length === 0) return undefined;
  const priced = attemptsCost(used.map((usage) => ({ usage })));
  const amount = priced === null ? undefined : formatCost(priced.costUsd);
  return {
    tokens: used.reduce((sum, usage) => sum + usage.totalTokens, 0),
    cost:
      amount === undefined ? null : priced?.partial === true ? WINDOW.costAtLeast(amount) : amount,
  };
}

/**
 * The report the meter draws: the estimate over the window, what fills it, and the chat's total
 * when the runs have been read.
 */
export function contextReportOf(
  report: ContextWindow,
  total?: ChatContextTotal | undefined,
): ChatContextReport {
  return {
    usedTokens: report.usedEstimated,
    maxTokens: report.maxTokens,
    reportedTokens: report.usedReported,
    categories: barCategories(report),
    total,
  };
}
