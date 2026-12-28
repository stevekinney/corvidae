/**
 * What a reply's details say (COR-1983), from the two sources that carry anything: the step
 * `bureau.tasks.inspect` records (why it ran on its model, what the model saw) and the run's terminal
 * event (the tokens the run used, and what it cost, COR-2525). A value neither source carries is
 * left out, never worked out: the effort and the time are not here, because no source gives them,
 * and a run the Bureau priced no request of has no cost, which is said by saying nothing. The
 * model's name comes from the model the Bureau recorded on the reply's row (`reply-model.ts`): the
 * reply's own line names it where there is room, and the details always do.
 */
import {
  formatTokens,
  type ChatReplyDetailsContent,
  type ChatReplyDetailsLabels,
} from '@lostgradient/chat';

import { CHAT_COPY } from '~/src/application/copy/chat.ts';
import { COST_COPY, USAGE_COPY } from '~/src/application/copy/cost.ts';
import type { TaskStep } from '~/src/lib/bureau-tasks.ts';
import { billingSourceWords, runCostText, tokenCountWords } from '~/src/lib/format/cost.ts';
import type { RunUsage } from './run-wiring.ts';

const COPY = CHAT_COPY.replyDetails;

/** The words the shared reply details print, from the page's copy. */
export const REPLY_DETAILS_LABELS: ChatReplyDetailsLabels = {
  action: COPY.action,
  loading: COPY.loading,
  failedTitle: COPY.failed.title,
  failedDescription: COPY.failed.description,
  retry: COPY.retry,
  emptyTitle: COPY.empty.title,
  emptyDescription: COPY.empty.description,
  model: COPY.model,
  why: COPY.why,
  passedOver: COPY.passedOver,
  saw: COPY.saw,
  truncated: COPY.truncated,
  sources: COPY.sources,
  usage: COPY.usage,
  usageNote: COPY.usageNote,
  cost: COST_COPY.label,
  billingSource: USAGE_COPY.billingSource,
};

/** The Bureau names the assistant row of a run's step `<runId>:step:<n>`. */
const STEP_ROW = /^(.+):step:(\d+)$/;

/** The run and step a transcript row is the reply of. */
export type ReplyStep = { readonly runId: string; readonly step: number };

/** The run and step a row is the reply of, or `undefined` for a row the Bureau did not name as one. */
export function replyStepOf(rowId: string): ReplyStep | undefined {
  const match = STEP_ROW.exec(rowId);
  if (match === null) return undefined;
  return { runId: match[1]!, step: Number(match[2]) };
}

/** The reply details of one step, in the words the popover prints. Every section may be absent. */
export type ReplyDetails = ChatReplyDetailsContent;

/** The tokens a run reported, one entry for each count it carried, in the order input, output, total. */
export function usageEntries(
  usage: RunUsage | undefined,
): readonly { readonly kind: string; readonly tokens: string }[] {
  if (usage === undefined) return [];
  const kinds = COPY.usageKinds;
  const words = (count: number): string =>
    tokenCountWords(count, usage.tokensUnstated === true, formatTokens(count));
  return [
    ...(usage.inputTokens === undefined
      ? []
      : [{ kind: kinds.input, tokens: words(usage.inputTokens) }]),
    ...(usage.outputTokens === undefined
      ? []
      : [{ kind: kinds.output, tokens: words(usage.outputTokens) }]),
    ...(usage.totalTokens === undefined
      ? []
      : [{ kind: kinds.total, tokens: words(usage.totalTokens) }]),
  ];
}

/**
 * The details to print for a step and its run's usage. `step` is `undefined` while the Bureau has
 * not answered and `null` when it answered that the run recorded none; the plan and the context are each left out when the step has none.
 * `model` is the reply's model by name, from its row, or `undefined` when the row records none.
 */
export function replyDetailsOf(
  step: TaskStep | null | undefined,
  usage: RunUsage | undefined,
  model?: string,
): ReplyDetails {
  const plan = step?.planReason ?? null;
  const context = step?.effectiveContext ?? null;
  return {
    model,
    why:
      plan === null
        ? undefined
        : {
            reason: COPY.planReasons[plan.code],
            detail: plan.detail,
            passedOver: plan.rejected.map((rejected) =>
              COPY.rejection(
                rejected.provider,
                rejected.model,
                COPY.passedOverReasons[rejected.code],
              ),
            ),
          },
    saw:
      context === null
        ? undefined
        : {
            messages: COPY.messages(context.messageCount),
            truncated: context.truncated,
            // A source absent by composition was never a candidate for this prompt, so it says nothing.
            sources: context.sources.flatMap((source) =>
              source.disposition === 'absent-by-composition'
                ? []
                : [
                    COPY.source(
                      source.sourceId,
                      COPY.dispositions[source.disposition],
                      source.reason,
                    ),
                  ],
            ),
          },
    usage: usageEntries(usage),
    cost: runCostText(usage),
    billingSources: billingSourceWords(usage?.billing),
  };
}
