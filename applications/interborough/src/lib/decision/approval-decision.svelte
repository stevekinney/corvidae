<script lang="ts">
  /**
   * One tool approval as a single row, 40px high: a mark, the question, a Show input icon button
   * when the call was given input, then Deny and Approve. The reply above it already explains the
   * request, so the row repeats nothing of it. It is the one decision control of the chat and of a
   * run's page, so both ask the same way. A host that can grant the tool for the rest of the chat
   * (`onAllowForChat`) adds that choice as a third button; the reviews inbox decides in its own
   * pane (`routes/reviews/approval-pane.svelte`), which also takes a note to the agent. The row is
   * focusable by script alone (`tabindex="-1"`): the chat page focuses it on opening, which reads the
   * question and leaves every choice to the person.
   */
  import { Button } from '@lostgradient/cinder';
  import { ShieldAlert, ShieldQuestion, SquareTerminal } from '@lucide/svelte';
  import type { Snippet } from 'svelte';

  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
  import IdentifierText from '../identifier-text.svelte';

  interface ApprovalDecisionProps {
    /** What is being asked, ending in a question mark. */
    question: string;
    /** The parts of the question that are identifiers (the tool's name), which are set in monospace. */
    identifiers: readonly string[];
    /** Whether a decision is being sent, which holds every button. */
    deciding: boolean;
    onDecide: (decision: 'approve' | 'deny') => void;
    /**
     * Approves and allows the tool for the rest of the chat. Omitted by a host that cannot, and the
     * button is not drawn then.
     */
    onAllowForChat?: (() => void) | undefined;
    /** What the call was given, as name and value pairs. With none, there is no Show input button. */
    input?: readonly (readonly [string, string])[] | undefined;
    /** Optional provenance, kept inside this one decision surface for a detailed phone presentation. */
    context?: Snippet | undefined;
    /** Optional declared tool and risk detail, placed after the question before the controls. */
    details?: Snippet | undefined;
    /** A declared high-risk request gives the existing glyph the warning tone. */
    tone?: 'warning' | undefined;
    id: string;
  }

  let {
    question,
    identifiers,
    deciding,
    onDecide,
    onAllowForChat,
    input = [],
    context,
    details,
    tone,
    id,
  }: ApprovalDecisionProps = $props();

  let inputOpen = $state(false);
</script>

<!-- The row is a group named by its question, and takes focus by script (never by Tab) so a page that
     opens on a pending approval can bring the person to it without answering it. -->
<div
  class="ib-decision"
  data-kind="approval"
  data-approval-decision
  data-tone={tone}
  data-details={details === undefined ? undefined : ''}
  role="group"
  aria-labelledby={`${id}-question`}
  tabindex="-1"
>
  {#if context !== undefined}<div class="ib-decision__context">{@render context()}</div>{/if}
  <div class="ib-decision__row">
    <span class="ib-decision__mark" aria-hidden="true"
      >{#if tone === 'warning'}<ShieldAlert size={16} />{:else}<ShieldQuestion
          size={16}
        />{/if}</span
    >
    <p class="ib-decision__question" id={`${id}-question`}>
      <IdentifierText text={question} {identifiers} />
    </p>
    {#if details !== undefined}<div class="ib-decision__details">{@render details()}</div>{/if}
    <div class="ib-decision__actions">
      {#if input.length > 0}
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          label={inputOpen ? CHAT_COPY.hideInput : CHAT_COPY.showInput}
          aria-expanded={inputOpen}
          aria-controls={`${id}-input`}
          onclick={() => (inputOpen = !inputOpen)}
        >
          <SquareTerminal aria-hidden="true" size={16} />
        </Button>
      {/if}
      {#if onAllowForChat !== undefined}
        <Button
          data-changes
          variant="ghost"
          size="sm"
          disabled={deciding}
          onclick={() => onAllowForChat()}>{REVIEWS_COPY.allowForChat}</Button
        >
      {/if}
      <Button
        data-changes
        variant="secondary"
        size="sm"
        disabled={deciding}
        onclick={() => onDecide('deny')}>{CHAT_COPY.deny}</Button
      >
      <Button
        data-changes
        variant="primary"
        size="sm"
        disabled={deciding}
        onclick={() => onDecide('approve')}>{CHAT_COPY.approve}</Button
      >
    </div>
  </div>
  {#if inputOpen && input.length > 0}
    <dl class="ib-decision__input" id={`${id}-input`}>
      {#each input as [key, value] (key)}
        <dt>{key}</dt>
        <dd>{value}</dd>
      {/each}
    </dl>
  {/if}
</div>
