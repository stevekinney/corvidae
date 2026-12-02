/**
 * What the shared context meter reads of a `bureau.contexts.window` report (COR-2726): the Bureau's
 * numbers, with each category named in the words the page uses, and the words the meter prints. The
 * meter itself, its bar and its breakdown are Chat's (`ChatContextMeter`).
 */
import type { ChatContextMeterLabels, ChatContextReport } from '@lostgradient/chat';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import type { ContextWindow } from '~/src/lib/bureau-client.ts';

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
  category: WINDOW.category,
  unavailable: WINDOW.unavailable,
  barLabel: SHORT.label,
  reading: SHORT.reading,
  tooltip: SHORT.tooltip,
};

/** The report the meter draws: the estimate over the window, and what fills it in the Bureau's order. */
export function contextReportOf(report: ContextWindow): ChatContextReport {
  return {
    usedTokens: report.usedEstimated,
    maxTokens: report.maxTokens,
    reportedTokens: report.usedReported,
    categories: report.categories.map((category) => ({
      id: category.name,
      label: WINDOW.categories[category.name],
      tokens: category.tokens,
    })),
  };
}
