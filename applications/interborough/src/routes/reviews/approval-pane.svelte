<script lang="ts">
  /**
   * One tool approval, open: the question the tool asks, the line that says who asked, what the
   * call was given (and, for a command or a patch, what it would run), and the decision: Approve,
   * Deny with an optional note the agent reads, and, in a chat, Allow for the rest of this chat.
   * A decided approval shows the same, with what became of it in place of the buttons.
   */
  import {
    Alert,
    humanizeIdentifier,
    type ApprovalOperation,
    type ApprovalResolution,
    type ApprovalState,
  } from '@lostgradient/cinder';
  import {
    ToolApprovalPart,
    type ToolApprovalAction,
    type ToolApprovalMessagePart,
  } from '@lostgradient/chat';
  import {
    ReviewApprovalButtons,
    type ToolApprovalActions,
  } from '@lostgradient/bureau-sdk/reviews/ui';
  import { createQuery } from '@tanstack/svelte-query';
  import type { Snippet } from 'svelte';

  import { getConnection } from '~/src/application/connection.svelte.ts';
  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
  import { getAgentCatalog } from '~/src/lib/agent-definitions.ts';
  import { approvalRisk, tierOfTool } from '~/src/lib/approval-risk.ts';
  import type { BureauToolApproval } from '~/src/lib/bureau-reviews.ts';
  import { sentenceTime } from '~/src/lib/format/clock.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { getPrincipalStore } from '~/src/lib/scopes.svelte.ts';
  import { approvalQuestion, argumentEntries, declaredSummary } from '~/src/lib/tool-text.ts';
  import { decidedByName, outsideAskerOf, stillWaits } from './review-items.ts';
  import ReviewSource from './review-source.svelte';
  import type { ReviewOutcome } from './review-outcome.ts';

  interface ApprovalPaneProps {
    readonly review: BureauToolApproval;
    /** The note sent with a denial. The page owns it, so the D key sends what is typed. */
    note: string;
    /** The decision being sent, which names and holds its matching button. */
    readonly deciding: 'approve' | 'deny' | undefined;
    /** What became of the last decision, when it was not simply recorded. */
    readonly outcome: ReviewOutcome | undefined;
    readonly onDecide: (resolution: ApprovalResolution) => void;
    readonly actions: ToolApprovalActions;
    /** The page's clock, in epoch milliseconds. */
    readonly now: number;
  }

  let {
    review,
    note = $bindable(''),
    deciding,
    outcome,
    onDecide,
    actions,
    now,
  }: ApprovalPaneProps = $props();

  const states = {
    pending: 'pending',
    approved: 'approved',
    denied: 'denied',
    rejected: 'denied',
    expired: 'expired',
    canceled: 'cancelled',
    revoked: 'unavailable',
    superseded: 'unavailable',
  } satisfies Record<BureauToolApproval['status'], ApprovalState>;
  const principalStore = getPrincipalStore();
  const connection = getConnection();
  const waiting = $derived(stillWaits(review, now));
  const toolLabel = $derived(humanizeIdentifier(review.approval.toolName, { casing: 'sentence' }));
  const question = $derived(
    approvalQuestion({
      toolName: toolLabel,
      arguments: review.approval.arguments,
      summary: declaredSummary(review.approval.action.message, review.approval.reason),
    }),
  );
  const action = $derived(
    review.approval.action.type === 'approval' ? review.approval.action : undefined,
  );
  // Which tier the tool has. A catalog that cannot be read leaves the approval's own risk.
  const catalog = createQuery(() => ({
    queryKey: queryKeys.agents.catalog(),
    queryFn: ({ signal }) => getAgentCatalog({ signal }),
    retry: false,
  }));
  const risk = $derived(
    approvalRisk(tierOfTool(review.approval.toolName, catalog.data?.tools), action?.risk ?? 'low'),
  );
  // A pre-approval record can predate the action detail. It is still an approval row; retain the
  // review's arguments and render the safe, neutral operation instead of dropping the record.
  const hasInput = $derived(argumentEntries(review.approval.arguments).length > 0);
  const operation = $derived.by((): ApprovalOperation => {
    const declared = action?.operation;
    const argsPreview = hasInput ? review.approval.arguments : undefined;
    if (declared === undefined) return { kind: 'other', argsPreview };
    if (declared.kind === 'file-write') {
      return { ...declared, filesTouched: [...declared.filesTouched], argsPreview };
    }
    const { filesTouched, ...operationFields } = declared;
    return {
      ...operationFields,
      ...(filesTouched === undefined ? {} : { filesTouched: [...filesTouched] }),
      argsPreview,
    };
  });
  const approvalAction = $derived<ToolApprovalAction>(
    // Reviews resolves the stored arguments exactly as Bureau gave them; it has no edits or
    // snapshot field on its wire operation, so build its Chat action from the supported fields.
    {
      type: 'approval',
      risk,
      // `appearance.operation` below is the Bureau operation with its read-only arguments.
      // This action never reaches the Reviews resolve wire.
      operation: { kind: 'other' },
      policyVersion: 'bureau-review',
      idempotencyKey: `${review.id}:${review.round}`,
      ...(action?.message === undefined ? {} : { message: action.message }),
      ...(action?.consequence === undefined ? {} : { consequence: action.consequence }),
      ...(action?.expiresAt === undefined ? {} : { expiresAt: action.expiresAt }),
      ...(action?.irreversible === undefined ? {} : { irreversible: action.irreversible }),
      ...(action?.why === undefined ? {} : { why: action.why }),
    },
  );
  const state = $derived(states[review.status]);
  // An expired approval that would have refunded money says so: the deadline passing is the one way
  // a refund never happens (row 25s).
  const refundEffect = $derived(
    /refund/i.test(
      `${review.approval.toolName} ${action?.message ?? ''} ${action?.consequence ?? ''}`,
    ),
  );
  const closedNotice = $derived(
    review.status === 'revoked' || review.status === 'superseded'
      ? REVIEWS_COPY.approvalClosed[review.status]
      : review.status === 'expired' && refundEffect
        ? REVIEWS_COPY.approvalClosed.expiredRefund
        : undefined,
  );
  const asker = $derived(outsideAskerOf(review));
  const noteWords = $derived(
    review.caller?.task === true
      ? REVIEWS_COPY.taskNote
      : { field: REVIEWS_COPY.remoteAgentNote, denied: REVIEWS_COPY.remoteAgentNote },
  );
  const earlier = $derived(waiting ? review.caller?.earlierDecision : undefined);
  const resolution = $derived(review.resolution);
  const appearance = $derived({
    headingLevel: 2 as const,
    idempotencyKey: `${review.id}:${review.round}`,
    operation,
    policyVersion: 'bureau-review',
    question,
    tool: {
      name: review.approval.toolName,
      label: toolLabel,
      risk,
      ...(action?.irreversible === undefined ? {} : { irreversible: action.irreversible }),
    },
    ...(action?.consequence === undefined ? {} : { consequence: action.consequence }),
    ...(action?.expiresAt === undefined ? {} : { expiresAt: action.expiresAt }),
    ...(asker === undefined ? {} : { eyebrow: REVIEWS_COPY.outside[asker].toolApproval }),
    // A chat's agent reads the note, so the card's own words for it hold there.
    ...(asker === 'remoteAgent'
      ? {
          noteDescription: noteWords.field,
          ...(state === 'denied' ? { decisionNoteCaption: noteWords.denied } : {}),
        }
      : {}),
    ...(actions.canRemember ? { rememberScope: CHAT_COPY.approval.rememberScope } : {}),
    ...(connection.unreachable ? { disabledReason: CHAT_COPY.approval.unreachable } : {}),
    ...(deciding === undefined ? {} : { resolving: deciding }),
    ...(outcome?.tone === 'danger'
      ? { failure: { summary: outcome.title, detail: outcome.message } }
      : {}),
    ...(resolution === undefined
      ? {}
      : {
          decidedBy: decidedByName(resolution, principalStore.principal?.subject ?? undefined),
          decidedAt: resolution.decidedAt,
          ...(resolution.reason === undefined ? {} : { decisionNote: resolution.reason }),
        }),
    ...(review.status === 'rejected' ? { outcomeLabel: REVIEWS_COPY.decided.rejected } : {}),
    ...(closedNotice === undefined ? {} : { notice: closedNotice }),
  });
  const part = $derived({
    type: 'tool-approval',
    key: review.id,
    toolCallId: review.approval.callId,
    toolName: review.approval.toolName,
    action: approvalAction,
    state,
    resolutionInFlight: deciding !== undefined,
  } satisfies ToolApprovalMessagePart);
</script>

<div data-kind="tool-approval" data-review={review.id}>
  {#snippet actionRenderer(controls: Snippet)}
    <ReviewApprovalButtons {actions} label={question} {controls} />
  {/snippet}
  {#snippet source()}
    <ReviewSource {review} {waiting} {now} />
    {#if earlier !== undefined}
      <p data-testid="review-asked-again">
        {REVIEWS_COPY.askedAgain(
          earlier.decision === 'approve' ? 'approved' : 'denied',
          sentenceTime(earlier.decidedAt, now),
        )}
      </p>
    {/if}
    {#if review.effect?.kind === 'refund'}
      <p>
        {new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: review.effect.currency,
        }).format(review.effect.cents / 100)}
        for order {review.effect.orderId}.
        {review.effect.status === 'succeeded'
          ? 'Refunded'
          : review.effect.status === 'needs-reconciliation'
            ? 'Needs reconciliation'
            : review.effect.status === 'provider-pending'
              ? 'Refund pending'
              : review.effect.status === 'failed'
                ? 'Refund failed'
                : review.status === 'approved'
                  ? 'Approved'
                  : 'Awaiting approval'}
      </p>
    {/if}
    {#if !hasInput}
      <p>{REVIEWS_COPY.noInput}</p>
    {/if}
  {/snippet}
  <ToolApprovalPart
    {part}
    layout="detail"
    context={source}
    bind:reason={note}
    appearance={{ ...appearance, noteInitiallyOpen: true, actionRenderer }}
    onApprovalResolve={(_, resolution) => onDecide(resolution)}
  />
  {#if outcome !== undefined && outcome.tone !== 'danger'}
    <Alert variant={outcome.tone}>
      <p class="ib-decision__failure">
        {outcome.title}{outcome.message === '' ? '' : `: ${outcome.message}`}
      </p>
    </Alert>
  {/if}
</div>
