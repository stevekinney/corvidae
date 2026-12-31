<script lang="ts">
  /**
   * One question an agent asked, open: the question, the line that says who asked, and the answer in
   * the shape the question wants (`ChatQuestion`, the chat's own: choices as full-width options with
   * Something else…, a form for a structured answer, a text box when there is no schema). A choice
   * is also picked with the number keys (`choice-buttons.ts`). A question that was answered shows
   * that it was, never the answer.
   *
   * A choice is sent as it is picked and held for five seconds first, with Undo in one line inside
   * the question (`undoMilliseconds`). A structured answer (a form) is committed by "Send answer" in
   * the footer, beside what the agent does next: picking a value in the form sends nothing.
   */
  import { ApprovalCard, Button, Collapsible } from '@lostgradient/cinder';
  import { ChatQuestion, classifyQuestion } from '@lostgradient/chat';

  import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { useAgentDisplayName } from '~/src/lib/agent-display-name.svelte.ts';
  import { answerUndoMilliseconds } from '~/src/lib/answer-undo.ts';
  import { shorten } from '~/src/lib/tool-text.ts';
  import { uploadAsset } from '~/src/lib/bureau-assets.ts';
  import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';
  import IdentifierText from '~/src/lib/identifier-text.svelte';
  import { spellUnseen } from '~/src/lib/plain-text.ts';
  import { fileChangePlace, reviewKindLabel, reviewTitle } from './review-items.ts';
  import { choiceButtons } from './choice-buttons.ts';
  import type { ReviewOutcome } from './review-outcome.ts';
  import ReviewResolution from './review-resolution.svelte';
  import CodexFileChangePreview from './codex-file-change-preview.svelte';
  import ReviewSource from './review-source.svelte';

  interface QuestionPaneProps {
    readonly review: BureauHumanWait;
    saidOpen?: boolean;
    /** Whether an answer is being sent. */
    readonly answering: boolean;
    /** What became of the last answer, when it was not simply taken. */
    readonly outcome: ReviewOutcome | undefined;
    readonly onAnswer: (answer: unknown) => void;
    /** The page's clock, in epoch milliseconds. */
    readonly now: number;
  }

  let {
    review,
    answering,
    outcome,
    onAnswer,
    now,
    saidOpen = $bindable(false),
  }: QuestionPaneProps = $props();

  const waiting = $derived(review.status === 'pending');
  const codex = $derived(review.child?.protocol === 'codex' ? review.child : undefined);
  const displayName = useAgentDisplayName();
  /** Who asked, as the disclosure names them: the agent's display name. */
  const saidBy = $derived(
    review.agentName === undefined
      ? REVIEWS_COPY.unknownAgent
      : agentLabel(displayName(review.agentName), undefined),
  );
  /** What a question that declares no schema takes: free text. */
  const FREE_TEXT_SCHEMA = { type: 'string', title: REVIEWS_COPY.answerLabel } as const;
  const schema = $derived<Readonly<Record<string, unknown>>>(
    review.inputSchema ?? FREE_TEXT_SCHEMA,
  );

  /** Whether the answer is a form, which the footer's "Send answer" commits. */
  const structured = $derived(classifyQuestion(schema) === 'fields');
  /** Whether a picked answer is in its Undo window, which the footer must not send over. */
  let held = $state(false);

  let answerElement = $state<HTMLElement | undefined>();
  let pickCount = $state(0);
  // How many choices the question draws to pick, which the drawn buttons say (the number keys stop
  // at 9). It is read again for each review, because the pane stays mounted while the open review
  // changes.
  $effect(() => {
    void review.id;
    pickCount = Math.min(choiceButtons(answerElement).length, 9);
  });
</script>

<div class="ib-review-detail" data-kind="human-wait" data-review={review.id}>
  {#if codex !== undefined && waiting}
    <ApprovalCard
      layout="detail"
      headingLevel={2}
      eyebrow={reviewKindLabel(review)}
      question={reviewTitle(review)}
      tool={{ name: spellUnseen(codex.cwd ?? 'the working folder'), risk: 'medium' }}
      toolPrefix={codex.action === 'command'
        ? 'It wants to run a command in'
        : fileChangePlace(codex)}
      operation={codex.action === 'command'
        ? {
            kind: 'command',
            command: codex.command ?? '',
            argsPreview: {
              Command: codex.command ?? '',
              ...(codex.cwd === undefined ? {} : { Folder: codex.cwd }),
            },
          }
        : { kind: 'other' }}
      policyVersion="codex"
      idempotencyKey={review.id}
      state="pending"
      noteInitiallyOpen
      {...answering ? { disabledReason: 'Saving your decision…' } : {}}
      {...outcome === undefined ? {} : { failure: { summary: outcome.message || outcome.title } }}
      onResolve={({ decision, reason }) => {
        if (decision === 'approve' || decision === 'deny') onAnswer({ decision, note: reason });
      }}
    >
      {#snippet context()}
        <ReviewSource {review} {waiting} {now} />
        {#if codex.reason !== undefined}
          <details>
            <summary>Why Codex wants to do this</summary>
            <p>{codex.reason}</p>
          </details>
        {/if}
      {/snippet}
      {#snippet detailPreview()}
        {#if codex.hostFolder !== undefined}
          <p class="ib-review-detail__host-folder">{REVIEWS_COPY.hostFolder(codex.hostFolder)}</p>
        {/if}
        {#if codex.action !== 'command'}
          <CodexFileChangePreview
            changes={codex.changes}
            fileCount={codex.fileCount}
            grantRoot={codex.grantRoot}
          />
        {/if}
      {/snippet}
    </ApprovalCard>
  {:else}
    <div class="ib-review-detail__content">
      <p class="ib-review-detail__eyebrow">
        {codex === undefined ? REVIEWS_COPY.questionEyebrow : reviewKindLabel(review)}
      </p>
      <h2 class="ib-review-detail__question" id={`review-${review.id}-question`}>
        <IdentifierText
          text={reviewTitle(review)}
          identifiers={review.agentName === undefined ? [] : [review.agentName]}
        />
      </h2>
      <ReviewSource {review} {waiting} {now} />
      {#if codex === undefined && review.said !== undefined && review.said !== review.prompt}
        <!-- COR-2426, row 25f: what the agent said when it asked, collapsed under its first words. -->
        <div class="ib-review-detail__said" data-testid="review-said">
          <Collapsible
            lazy
            bind:open={saidOpen}
            trigger={saidOpen
              ? REVIEWS_COPY.saidHeading(saidBy)
              : REVIEWS_COPY.said(saidBy, shorten(review.said))}
            variant="flat"
            framed={false}
          >
            <p class="ib-review-detail__said-text">{review.said}</p>
          </Collapsible>
        </div>
      {/if}
      {#if waiting}
        <div class="ib-review-detail__answer" bind:this={answerElement} data-question-answer-region>
          <ChatQuestion
            {...{ 'data-changes': true }}
            id={`review-${review.id}`}
            {schema}
            labels={{ chooseAnswerPlaceholder: REVIEWS_COPY.ownAnswerPlaceholder }}
            answerInComposer={false}
            busy={answering}
            issues={outcome?.issues ?? []}
            failed={outcome !== undefined && outcome.issues === undefined}
            uploadFile={async (file, signal) => (await uploadAsset(file, { signal })).assetId}
            undoMilliseconds={answerUndoMilliseconds()}
            externalSubmit={structured}
            onHoldChange={(isHeld) => (held = isHeld)}
            onSubmit={onAnswer}
          />
        </div>
        {#if outcome !== undefined && outcome.issues === undefined && outcome.message !== ''}
          <p class="ib-review-detail__note" role="alert">{outcome.message}</p>
        {/if}
        {#if pickCount > 0}
          <p class="ib-review-detail__note ib-review-detail__hint">
            {REVIEWS_COPY.pickHint(pickCount)}
          </p>
        {/if}
      {:else}
        <ReviewResolution {review} />
      {/if}
    </div>
    {#if waiting}
      <div class="ib-review-detail__footer">
        <p class="ib-review-detail__footer-note">{REVIEWS_COPY.answerHint}</p>
        {#if structured}
          <Button
            type="submit"
            form={`review-${review.id}-form`}
            variant="primary"
            disabled={answering || held}
            label={REVIEWS_COPY.sendAnswer}
          />
        {/if}
      </div>
    {/if}
  {/if}
</div>
