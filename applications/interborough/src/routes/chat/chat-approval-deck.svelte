<script lang="ts">
  /**
   * "Review in deck" at the inline end of an approval card's decision controls (COR-2016): Chat
   * draws the card and puts this where its controls end. Chosen, it opens the call in Cinder's
   * decision deck in a modal, where the person picks Approve or Deny, reads the input once more and
   * confirms; the confirmation commits through the card's own decision, so a note, a grant and an
   * irreversible press are the card's.
   */
  import {
    Button,
    DecisionDeck,
    Modal,
    PayloadInspector,
    Text,
    type DecisionDeckOutcome,
  } from '@lostgradient/cinder';
  import { Layers } from '@lucide/svelte';
  import type { Snippet } from 'svelte';

  import { CHAT_COPY } from '~/src/application/copy/chat.ts';
  import type { ToolCallEntry } from './tool-activity.ts';

  interface ChatApprovalDeckProps {
    entry: ToolCallEntry;
    /** What the approval asks, ending in a question mark. */
    question: string;
    /** Who asked: the agent's name as a person reads it. */
    source: string;
    /** Whether the call is high risk, which the modal says. */
    dangerous: boolean;
    /** Whether the operation cannot be undone, which the modal says in place of `dangerous`. */
    irreversible: boolean;
    /** Sends the chosen decision through the card. */
    commit: (decision: 'approve' | 'deny') => void;
    /** Whether the card's decision controls are off. */
    disabled: boolean;
  }

  let {
    entry,
    question,
    source,
    dangerous,
    irreversible,
    commit,
    disabled,
  }: ChatApprovalDeckProps = $props();

  const copy = CHAT_COPY.approval;
  const requestKey = $derived(entry.approvalKey ?? entry.callId);
  let deckFor = $state<string | undefined>();
  let selectedDecision = $state<'approve' | 'deny' | undefined>();

  function closeDeck(): void {
    deckFor = undefined;
    selectedDecision = undefined;
  }

  function reviewOutcome(outcome: DecisionDeckOutcome): void {
    if (outcome === 'later') closeDeck();
    else selectedDecision = outcome === 'accept' ? 'approve' : 'deny';
  }
</script>

{#snippet reviewArguments()}
  <PayloadInspector value={entry.arguments} label="Arguments" bare />
{/snippet}

{#snippet reviewCard()}
  <Text variant="caption">{question}</Text>
  <Text variant="h4"><Text variant="code">{entry.name}</Text></Text>
  {@render reviewArguments()}
{/snippet}

<!-- Said in words, at the inline end of the decision controls: an icon alone left a button nobody
     could name without hovering it. -->
<Button
  type="button"
  variant="ghost"
  size="sm"
  class="weft-chat-approval__review"
  {disabled}
  onclick={() => {
    selectedDecision = undefined;
    deckFor = requestKey;
  }}
>
  {#snippet leadingIcon()}<Layers aria-hidden="true" />{/snippet}
  {copy.reviewDeck}
</Button>
{#if deckFor === requestKey && !disabled}
  <DecisionDeck
    items={[{ id: requestKey, title: entry.name, eyebrow: source }]}
    label={copy.deckTitle}
    acceptLabel="Approve"
    rejectLabel="Deny"
    emptyTitle={copy.selectedDecision}
    emptyDescription=""
    onDecision={({ outcome }) => reviewOutcome(outcome)}
    onUndo={() => (selectedDecision = undefined)}
    card={reviewCard}
  >
    {#snippet layout(content: Snippet, actions: Snippet)}
      <Modal open title={copy.deckTitle} onDismiss={closeDeck}>
        <div class="weft-chat-approval__deck-content">
          {@render content()}
          {#if selectedDecision !== undefined}
            <section aria-label={copy.selectedDecision}>
              <Text variant="code">{entry.name}</Text>
              {@render reviewArguments()}
            </section>
          {/if}
        </div>
        {#snippet footer()}
          <div class="weft-chat-approval__deck-footer">
            {#if irreversible}
              <Text variant="caption">{copy.irreversible}</Text>
            {:else if dangerous}
              <Text variant="caption">{copy.dangerous}</Text>
            {/if}
            {@render actions()}
            <div class="weft-chat-approval__deck-exits">
              <Button type="button" variant="secondary" onclick={closeDeck}>
                {copy.returnToApproval}
              </Button>
              {#if selectedDecision !== undefined}
                <Button
                  type="button"
                  variant="primary"
                  mutating
                  onclick={() => {
                    const decision = selectedDecision;
                    if (decision === undefined || deckFor !== requestKey || disabled) return;
                    closeDeck();
                    commit(decision);
                  }}
                >
                  {selectedDecision === 'approve' ? copy.confirmApproval : copy.confirmDenial}
                </Button>
              {/if}
            </div>
          </div>
        {/snippet}
      </Modal>
    {/snippet}
  </DecisionDeck>
{/if}

<style>
  /* The review control sits at the inline end of whatever it is in: a flex row of the decision
   * controls or the card's column. */
  :global(.weft-chat-approval__review) {
    margin-inline-start: auto;
  }

  .weft-chat-approval__deck-content,
  .weft-chat-approval__deck-footer {
    display: grid;
    gap: var(--cinder-space-4);
    max-inline-size: 26rem;
    margin-inline: auto;
  }

  .weft-chat-approval__deck-footer {
    inline-size: 100%;
  }

  .weft-chat-approval__deck-exits {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
  }

  .weft-chat-approval__deck-exits > :global(button) {
    flex: 1 1 auto;
  }
</style>
