<script lang="ts" module>
  import type { Snippet } from 'svelte';
  import type {
    ApprovalFact,
    ApprovalFailure,
    ApprovalResolution,
    ApprovalResolving,
    ApprovalState,
    ApprovalTool,
  } from './approval-card.types.ts';

  /** Props of the internal decision surface. Not part of the public API. */
  export type ApprovalCardDecisionProps = {
    /** Id of the root article; the surface derives the ids of its parts from it. */
    rootId: string;
    /** Tag of the action title. */
    titleTag: string;
    /** Id of the action title, which names the article. */
    titleId: string;
    /** The tool asking. */
    tool: ApprovalTool;
    /** The state the approver sees, after expiry is applied. */
    approvalState: ApprovalState;
    /** The action the approval asks about, such as "Refund order 4471 for $42.00?". */
    question: string;
    /** Host facts written after the tool, such as Target and Amount. */
    facts: ApprovalFact[];
    /** The command to run, always visible and monospaced, or `undefined` when the operation has none. */
    command: string | undefined;
    /** Why the agent wants to do this, offered as a disclosure. */
    why: string | undefined;
    /** The live countdown, such as "Expires in 4m 10s". */
    countdown: string | undefined;
    /** The countdown as a narrow card writes it, such as "Expires Nov 17". */
    countdownShort: string | undefined;
    /** What approving does; the warning glyph's tooltip says it when the action cannot be undone. */
    consequence: string | undefined;
    /** The checkbox's scope, or `undefined` when the tool never offers it. */
    rememberScope: string | undefined;
    /** The primary action's own words. */
    approveLabel: string | undefined;
    /** Why Deny and the primary action are off while the approval is pending. */
    disabledReason: string | undefined;
    /** Why an unavailable approval cannot be answered now. */
    unavailableReason: string | undefined;
    /** The answer on its way, or `undefined` when none is. */
    resolving: ApprovalResolving | undefined;
    /** Why the last answer did not go through. */
    failure: ApprovalFailure | undefined;
    /** A notice written beneath a read-only approval. */
    notice: string | undefined;
    /** What the approval led to. */
    result: string | undefined;
    /** A line written under the buttons while the approval is pending. */
    footnote: string | undefined;
    /** The word for what was decided, such as "Approved". */
    outcomeWord: string | undefined;
    /** Green for an approval, neutral for everything else. */
    outcomeTone: 'success' | 'neutral';
    /** Who decided, such as "Priya Raman". */
    decidedBy: string | undefined;
    /** Where it was decided when that was not here, such as "Reviews". */
    decidedIn: string | undefined;
    /** Where `decidedIn` leads. */
    decidedInHref: string | undefined;
    /** Time of the durable decision, formatted by the card. */
    decidedTime: string | undefined;
    /** Requests a fresh approval after expiration. */
    onAskAgain: (() => void) | undefined;
    /** The note the approver left with the decision. */
    decisionNote: string | undefined;
    /** The note's durable context, such as where a refusal was sent. */
    decisionNoteCaption: string | undefined;
    /** A line of context written above the action. */
    context: Snippet | undefined;
    /** Identity of the request; the note, the checkbox and an armed press reset when it changes. */
    requestKey: string;
    /** The patch and the touched files, shown in the open, or `undefined` when the operation carries neither. */
    operationBody: Snippet | undefined;
    /** The rows of the input, shown in the open while the approval waits. */
    inputRows: InputRow[];
    /** What the input is called. */
    inputLabel: string;
    /** Resolution sink; undefined when the host is not wired to answer, or the approval is not actionable. */
    resolve: ((resolution: ApprovalResolution) => void) | undefined;
    /** Optional host-owned review controls for an actionable decision card. */
    decisionReview:
      Snippet<[(decision: 'approve' | 'deny') => void, disabled: boolean]> | undefined;
    sourceText: string | undefined;
    requestedText: string | undefined;
    requestedIso: string | undefined;
  };
</script>

<script lang="ts">
  import { untrack } from 'svelte';

  import Button from '@lostgradient/button/components/button/button.svelte';
  import Checkbox from '@lostgradient/checkbox/components/checkbox/checkbox.svelte';
  import CodeBlock from '@lostgradient/code-block/components/code-block/code-block.svelte';
  import Link from '@lostgradient/link/components/link/link.svelte';
  import InlineConfirm from '@lostgradient/inline-confirm/components/inline-confirm/inline-confirm.svelte';
  import Textarea from '@lostgradient/textarea/components/textarea/textarea.svelte';
  import DisclosureTrigger from '@lostgradient/disclosure-trigger/components/disclosure-trigger/disclosure-trigger.svelte';
  import ApprovalCardSettled from './approval-card-settled.svelte';
  import ApprovalCardFactsLine from './approval-card-facts-line.svelte';
  import { fitNoteLabel } from './approval-card-note-fit.ts';
  import ApprovalCardNoteToggle from './approval-card-note-toggle.svelte';
  import ApprovalCardFailure from './approval-card-failure.svelte';
  import {
    armedFaceOf,
    describeDecidedAction,
    needsSecondPress,
    RISK_WORDS,
    STATE_LABELS,
    UNDECIDED_PREFIX,
  } from './approval-card-state.ts';
  import ApprovalCardInputRows from './approval-card-input-rows.svelte';
  import type { InputRow } from './approval-card-state.ts';

  let {
    rootId,
    titleTag,
    titleId,
    tool,
    approvalState,
    question,
    facts,
    command,
    why,
    countdown,
    countdownShort,
    consequence,
    rememberScope,
    approveLabel,
    disabledReason,
    unavailableReason,
    resolving,
    failure,
    notice,
    result,
    footnote,
    outcomeWord,
    outcomeTone,
    decidedBy,
    decidedIn,
    decidedInHref,
    decidedTime,
    onAskAgain,
    decisionNote,
    decisionNoteCaption,
    context,
    requestKey,
    operationBody,
    inputRows,
    inputLabel,
    resolve,
    decisionReview,
    sourceText,
    requestedText,
    requestedIso,
  }: ApprovalCardDecisionProps = $props();

  const inputId = $derived(`${rootId}-input`);
  const noteId = $derived(`${rootId}-note`);
  const whyId = $derived(`${rootId}-why`);
  const detailsId = $derived(`${rootId}-receipt-details`);
  const hintId = $derived(`${rootId}-arm-hint`);
  const disabledReasonId = $derived(`${rootId}-disabled-reason`);

  let whyOpen = $state(false);
  let detailsOpen = $state(false);
  let noteOpen = $state(false);
  let note = $state('');
  let remember = $state(false);
  let armed = $state(false);

  // The note, the checkbox and an armed press belong to one request. A different request must
  // never inherit what the approver typed or armed for the last one, so the reset compares the
  // previous key by hand: a `$derived` would also re-run on unrelated host updates.
  let previousRequestKey = untrack(() => requestKey);
  $effect(() => {
    if (requestKey === previousRequestKey) return;
    previousRequestKey = requestKey;
    note = '';
    remember = false;
    noteOpen = false;
  });

  const isPending = $derived(approvalState === 'pending');
  const isUnavailable = $derived(approvalState === 'unavailable');
  const isReceipt = $derived(
    approvalState === 'approved' ||
      approvalState === 'approved_with_edits' ||
      approvalState === 'denied',
  );
  const canAnswer = $derived(isPending && resolve !== undefined);
  const isBusy = $derived(resolving !== undefined);
  const actionsOff = $derived(disabledReason !== undefined || isBusy);
  const irreversible = $derived(tool.irreversible === true);
  const riskWord = $derived(RISK_WORDS[tool.risk]);
  // "Dangerous" is said whether or not the operation can be undone: the two are separate facts.
  const showRisk = $derived(
    isPending && (tool.risk === 'high' || (tool.risk === 'medium' && tool.irreversible === false)),
  );
  const primaryLabel = $derived(approveLabel ?? 'Approve');
  const armedLabel = $derived(
    `Press again to ${primaryLabel.charAt(0).toLowerCase()}${primaryLabel.slice(1)}`,
  );
  const isToolFact = (fact: ApprovalFact): boolean => fact.label.trim().toLowerCase() === 'tool';
  const explicitTool = $derived(facts.find(isToolFact));
  const factRows = $derived.by(() => {
    // A wide card lists the tool, then what the host says of the call, then the command: the tool
    // is the card's own to say when the host's facts leave it out, and a narrow card drops it
    // (COR-2327), so the facts and the command keep the room. A host's own Tool fact is kept.
    const toolRow: ApprovalFact[] =
      (facts.length > 0 || command !== undefined) && explicitTool === undefined
        ? [
            {
              label: 'Tool',
              value: tool.label ?? tool.name,
              ...(tool.label === undefined ? { monospace: true } : {}),
            },
          ]
        : [];
    const rows: ApprovalFact[] = [...toolRow, ...facts];
    // The irreversible fact states reversibility once; a second "Reversible" row never joins it.
    if (tool.irreversible === false && !irreversible)
      rows.push({ label: 'Reversible', value: 'Yes' });
    return rows;
  });

  // A decided card says what was decided, in the action's own words, instead of repeating the
  // question it asked: "Refund $42.00, order 4471" beside the Approved badge.
  const decidedAction = $derived(describeDecidedAction(approveLabel, tool, facts, question));
  const undecidedPrefix = $derived(UNDECIDED_PREFIX[approvalState]);

  const hasWho = $derived(decidedBy !== undefined || decidedIn !== undefined);
  // The status line reads "Approved by Priya Raman in Reviews": the place is the only link. When it
  // was decided is the host's to say under the card, as it says an expired card's.
  const byText = $derived(decidedBy === undefined ? '' : `by ${decidedBy}`);
  const inText = $derived(decidedIn === undefined ? '' : decidedBy === undefined ? 'in ' : ' in ');
  // The note, the result and the command are what a receipt has beyond its one line, in one
  // disclosure.
  const hasNote = $derived(decisionNote !== undefined && decisionNote !== '');
  // A denial's reason is the receipt's point, so it is quoted in the body, once, and Details holds
  // only what the body does not say. An approval's note stays one disclosure away.
  const quotesReason = $derived(hasNote && approvalState === 'denied');
  const hasDetailsNote = $derived(hasNote && !quotesReason);
  // A refused action's known result is the receipt's immediate outcome. It must be readable with
  // the decision rather than hidden behind Details; completed approvals retain their compact
  // disclosure, which can contain a result, note and command together.
  const hasVisibleResult = $derived(
    approvalState === 'denied' &&
      result !== undefined &&
      !(quotesReason && result === decisionNote),
  );
  const hasDetailsResult = $derived(
    result !== undefined && !hasVisibleResult && !(quotesReason && result === decisionNote),
  );
  const hasReceiptDetails = $derived(hasDetailsNote || hasDetailsResult || command !== undefined);

  function decide(decision: 'approve' | 'deny'): void {
    if (!canAnswer || actionsOff) return;
    const trimmedNote = note.trim();
    const resolution: ApprovalResolution = { decision, remember };
    if (trimmedNote) resolution.reason = trimmedNote;
    resolve?.(resolution);
  }

  function pressDeny(): void {
    armed = false;
    decide('deny');
  }
</script>

{#if context !== undefined || ((isPending || isUnavailable) && (sourceText !== undefined || requestedText !== undefined))}
  <div class="cinder-approval-card__context">
    {#if context !== undefined}{@render context()}{/if}
    {#if (isPending || isUnavailable) && (sourceText !== undefined || requestedText !== undefined)}
      <p
        class="cinder-approval-card__asker"
        data-cinder-after-context={context !== undefined || undefined}
      >
        {#if sourceText !== undefined}<span class="cinder-approval-card__asker-source"
            >{sourceText}</span
          >{/if}
        {#if requestedText !== undefined}<time
            class="cinder-approval-card__asker-time"
            datetime={requestedIso}>{requestedText}</time
          >{/if}
      </p>
    {/if}
  </div>
{/if}

{#if approvalState === 'expired'}
  <ApprovalCardSettled
    {titleTag}
    {titleId}
    title={question}
    stateName="Expired before a decision"
    {onAskAgain}
    titleClass="cinder-approval-card__decision-title"
  >
    {#snippet status()}Expired before a decision{/snippet}
  </ApprovalCardSettled>
{:else if isReceipt}
  <div class="cinder-approval-card__receipt" data-cinder-tone={outcomeTone}>
    <!-- The durable receipt owns its decision time; expiry remains a host message-time below its card. -->
    <ApprovalCardSettled
      {titleTag}
      {titleId}
      title={decidedAction}
      stateName={outcomeWord ?? STATE_LABELS[approvalState]}
      tone={outcomeTone}
      titleClass="cinder-approval-card__decision-title"
    >
      {#snippet status()}
        {outcomeWord ??
          STATE_LABELS[
            approvalState
          ]}{#if hasWho}{' '}{byText}{inText}{#if decidedIn !== undefined}{#if decidedInHref !== undefined}<Link
                href={decidedInHref}>{decidedIn}</Link
              >{:else}{decidedIn}{/if}{/if}{/if}{#if decidedTime !== undefined}, {decidedTime}{/if}
      {/snippet}
    </ApprovalCardSettled>
    {#if quotesReason}
      <!-- The person's own words are a denial's reason: quoted once, in the body, where the
           decision is read, never behind Details. -->
      <blockquote class="cinder-approval-card__decision-quote" dir="auto">
        <p>
          <span class="cinder-approval-card__decision-note-label">Your note:</span>
          {decisionNote}
          {#if decisionNoteCaption !== undefined}
            <span class="cinder-approval-card__decision-note-caption">{decisionNoteCaption}</span>
          {/if}
        </p>
      </blockquote>
    {/if}
    {#if hasVisibleResult}
      <p class="cinder-approval-card__result">
        <span class="cinder-approval-card__result-label">Result:</span>
        {result}
      </p>
    {/if}
    {#if hasReceiptDetails}
      <div class="cinder-approval-card__input">
        <DisclosureTrigger
          class="cinder-approval-card__input-toggle"
          open={detailsOpen}
          controls={detailsId}
          onclick={() => (detailsOpen = !detailsOpen)}
        >
          <span class="cinder-approval-card__input-word">Details</span>
        </DisclosureTrigger>
        <dl id={detailsId} class="cinder-approval-card__receipt-details" hidden={!detailsOpen}>
          {#if hasDetailsNote}
            <div class="cinder-approval-card__decision-note">
              <dt>Your note</dt>
              <dd dir="auto">{decisionNote}</dd>
            </div>
          {/if}
          {#if hasDetailsResult}
            <div class="cinder-approval-card__result">
              <dt>Result</dt>
              <dd>{result}</dd>
            </div>
          {/if}
          {#if command !== undefined}
            <div class="cinder-approval-card__command">
              <dt>Command</dt>
              <dd>
                <CodeBlock
                  code={command}
                  language="shell"
                  languageLabelVisible={false}
                  copyable={false}
                  wrap
                />
              </dd>
            </div>
          {/if}
        </dl>
      </div>
    {/if}
    {#if notice !== undefined}
      <p
        class="cinder-approval-card__readonly-summary"
        data-cinder-state={approvalState}
        dir="auto"
      >
        {notice}
      </p>
    {/if}
  </div>
{:else}
  <div class="cinder-approval-card__decision-head">
    <svelte:element
      this={titleTag}
      id={titleId}
      class="cinder-approval-card__decision-title"
      dir="auto"
    >
      {#if undecidedPrefix !== undefined}{undecidedPrefix}: {decidedAction}{:else}{question}{/if}
    </svelte:element>
    {#if undecidedPrefix === undefined}
      <ApprovalCardFactsLine
        countdown={isPending ? countdown : undefined}
        countdownShort={isPending ? countdownShort : undefined}
        {irreversible}
        undoneExplanation={consequence ?? 'Can’t be undone'}
      />
    {/if}
    {#if !isPending && undecidedPrefix === undefined}
      <span class="cinder-approval-card__state-word" data-cinder-state-word>
        {STATE_LABELS[approvalState]}
      </span>
    {/if}
  </div>
  {#if showRisk}
    <p class="cinder-approval-card__decision-risk">
      <span class="cinder-approval-card__risk-word">{riskWord}</span>
    </p>
  {/if}
  <!-- Drawn only with something in it: an empty list would stand a second stack gap under the title. -->
  {#if factRows.length > 0 || command !== undefined}
    <dl class="cinder-approval-card__facts">
      {#each factRows as fact, index (index)}
        <div
          class="cinder-approval-card__fact"
          data-cinder-fact={isToolFact(fact) ? 'tool' : undefined}
          data-cinder-auto-fact={isToolFact(fact) && fact !== explicitTool ? '' : undefined}
        >
          <dt dir="auto">{fact.label}</dt>
          <dd data-cinder-monospace={fact.monospace || undefined} dir="auto">{fact.value}</dd>
        </div>
      {/each}
      {#if command !== undefined}
        <div class="cinder-approval-card__fact cinder-approval-card__fact--command">
          <dt class="cinder-sr-only">Command</dt>
          <dd class="cinder-approval-card__command-value" dir="auto">
            <div class="cinder-approval-card__command">
              <CodeBlock
                code={command}
                language="shell"
                languageLabelVisible={false}
                copyable={false}
                wrap
              />
            </div>
          </dd>
        </div>
      {/if}
    </dl>
  {/if}
  {#if isPending}
    {#if why !== undefined}
      <div class="cinder-approval-card__input cinder-approval-card__why">
        <DisclosureTrigger
          class="cinder-approval-card__input-toggle"
          open={whyOpen}
          controls={whyId}
          onclick={() => (whyOpen = !whyOpen)}
        >
          <span class="cinder-approval-card__input-word">Why the agent wants to do this</span>
        </DisclosureTrigger>
        <p id={whyId} class="cinder-approval-card__why-body" hidden={!whyOpen} dir="auto">{why}</p>
      </div>
    {/if}
    {@render operationBody?.()}
    {#if inputRows.length > 0}
      <ApprovalCardInputRows id={inputId} label={inputLabel} rows={inputRows} {requestKey} />
    {/if}
    {#if canAnswer && failure !== undefined}
      <ApprovalCardFailure {failure} />
    {/if}
    {#if disabledReason !== undefined}
      <p id={disabledReasonId} class="cinder-approval-card__reason" dir="auto">{disabledReason}</p>
    {/if}
    {#if canAnswer && rememberScope !== undefined}
      <div class="cinder-approval-card__remember">
        <Checkbox
          bind:checked={remember}
          label={`Allow ${tool.label ?? tool.name} for ${rememberScope}`}
          disabled={isBusy}
          mutating
        />
      </div>
    {/if}
    {#if canAnswer && noteOpen}
      <div class="cinder-approval-card__note">
        <Textarea
          id={noteId}
          bind:value={note}
          label="Note"
          description="Saved with your decision. If you deny, the agent reads it as the reason."
          placeholder="Add a note"
          rows={2}
          size="sm"
          disabled={isBusy}
        />
      </div>
    {/if}
    {#if canAnswer}
      <div
        class="cinder-approval-card__row-actions"
        role="group"
        aria-label="Approval actions"
        {@attach fitNoteLabel}
      >
        {#if !noteOpen}
          <ApprovalCardNoteToggle
            disabled={isBusy}
            fieldId={noteId}
            onOpen={() => (noteOpen = true)}
          />
        {/if}
        {#if decisionReview !== undefined}
          <!-- The host's review control. In a card wide enough it stands on this row at the leading
               side, after "Add note"; in a narrow card the stylesheet puts it on a row of its own
               under the buttons at the inline end. -->
          <div class="cinder-approval-card__review-slot">
            {@render decisionReview(decide, isBusy || disabledReason !== undefined)}
          </div>
        {/if}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          mutating
          disabled={isBusy && resolving !== 'deny'}
          aria-disabled={disabledReason === undefined ? undefined : 'true'}
          loading={resolving === 'deny'}
          loadingStatus="Denying…"
          aria-describedby={disabledReason === undefined ? undefined : disabledReasonId}
          onclick={pressDeny}
        >
          {resolving === 'deny' ? 'Denying…' : 'Deny'}
        </Button>
        <InlineConfirm
          presentation="two-press"
          destructive={irreversible || tool.risk === 'high'}
          bind:armed
          confirmLabel={primaryLabel}
          {armedLabel}
          armedFace={armedFaceOf(primaryLabel)}
          armedFaceNarrow="Press again"
          armedHint="Reverts in 3 seconds."
          armedEscapeHint="Escape cancels."
          {requestKey}
          requiresSecondPress={needsSecondPress(tool)}
          mutating
          disabled={isBusy}
          blocked={disabledReason !== undefined}
          ariaDisabled={disabledReason !== undefined}
          loading={resolving === 'approve'}
          loadingLabel="Approving…"
          ariaDescribedBy={disabledReason === undefined ? hintId : disabledReasonId}
          hintClass="cinder-approval-card__arm-hint"
          {hintId}
          onConfirm={() => decide('approve')}
        />
      </div>
      {#if footnote !== undefined}
        <p class="cinder-approval-card__footnote" dir="auto">{footnote}</p>
      {/if}
    {/if}
  {:else if isUnavailable && unavailableReason !== undefined}
    {#if inputRows.length > 0}
      <ApprovalCardInputRows id={inputId} label={inputLabel} rows={inputRows} {requestKey} />
    {/if}
    <p class="cinder-approval-card__reason" dir="auto">{unavailableReason}</p>
  {/if}
  {#if !isPending && notice !== undefined}
    <p class="cinder-approval-card__readonly-summary" data-cinder-state={approvalState} dir="auto">
      {notice}
    </p>
  {/if}
{/if}
