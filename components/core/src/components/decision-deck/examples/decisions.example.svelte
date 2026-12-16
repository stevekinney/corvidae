<script lang="ts" module>
  export const title = 'Reacting to decisions';
  export const description =
    'onDecision fires as soon as a decision is made, and onUndo when it is reversed, so the page can keep its own record in step with the deck.';
</script>

<script lang="ts">
  import { DecisionDeck, Text } from '@lostgradient/cinder';

  const items = [
    { id: 'one', title: 'Archive receipts' },
    { id: 'two', title: 'Label the weekly digest' },
  ];

  let log = $state<string[]>([]);
</script>

<div class="decisions-example">
  <DecisionDeck
    label="Review queue"
    {items}
    onDecision={({ item, outcome }) => {
      log.push(`${outcome}: ${item.title}`);
    }}
    onUndo={() => {
      log.pop();
    }}
  />
  <Text variant="caption" class="decisions-example__log">{log.length} decided</Text>
</div>

<style>
  .decisions-example {
    display: grid;
    gap: var(--cinder-space-4);
    max-inline-size: 26rem;
    margin-inline: auto;
  }

  .decisions-example :global(.decisions-example__log) {
    text-align: center;
    color: var(--cinder-text-muted);
  }
</style>
