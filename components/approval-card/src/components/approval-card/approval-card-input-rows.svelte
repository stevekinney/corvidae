<script lang="ts">
  import { untrack } from 'svelte';

  import DescriptionList from '@lostgradient/description-list/components/description-list/description-list.svelte';
  import type { DescriptionListItem } from '@lostgradient/description-list/components/description-list/description-list.types.ts';
  import DisclosureTrigger from '@lostgradient/disclosure-trigger/components/disclosure-trigger/disclosure-trigger.svelte';
  import { INPUT_SUMMARY_ROWS, INPUT_WIDE_CHARACTERS } from './approval-card-state.ts';
  import type { InputRow } from './approval-card-state.ts';

  type ApprovalCardInputRowsProps = {
    /** Id of the group; the rows past the summary take `<id>-rest`. */
    id: string;
    /** What the input is called, which names the group: "Input", or the host's own words. */
    label: string;
    /** Every row of the input, in order. */
    rows: readonly InputRow[];
    /** Identity of the approval whose input is being disclosed. */
    requestKey: string;
  };

  let { id, label, rows, requestKey }: ApprovalCardInputRowsProps = $props();

  let open = $state(false);
  let showAll = $state(false);
  // Folding the rows past the summary needs a script, so it starts at mount, and only while the
  // input is closed: every row is in the server HTML, and one opened before mount stays unfolded.
  let folding = $state(false);
  const restId = $derived(`${id}-rest`);
  let previousRequestKey = untrack(() => requestKey);

  $effect(() => {
    if (!open) folding = true;
  });

  // A replacement approval is a fresh decision: its input starts closed rather than inheriting an
  // earlier request's disclosure or expanded long-input rows.
  $effect(() => {
    if (requestKey === previousRequestKey) return;
    previousRequestKey = requestKey;
    open = false;
    showAll = false;
  });

  /** One pair as a DescriptionList item: a long, multi-line or structured value takes the row. */
  function toItem(row: InputRow): DescriptionListItem {
    return {
      id: row.key,
      term: row.label,
      definition: row.muted
        ? { type: 'empty', label: row.text }
        : row.structured
          ? { type: 'code', value: row.text }
          : row.text,
      wide: row.structured || row.text.includes('\n') || row.text.length > INPUT_WIDE_CHARACTERS,
    };
  }

  const summaryItems = $derived(rows.slice(0, INPUT_SUMMARY_ROWS).map(toItem));
  const restItems = $derived(rows.slice(INPUT_SUMMARY_ROWS).map(toItem));
</script>

<!-- Input begins closed so the action's title, risk and consequence remain the first decision
     facts. The disclosure contains the same labelled grid: short facts stay legible once opened,
     and longer input can still reveal its remaining rows in place. -->
<div class="cinder-approval-card__input">
  <DisclosureTrigger class="cinder-approval-card__input-toggle" bind:open>
    <span class="cinder-approval-card__input-word">{label}</span>
    {#snippet region()}
      <div {id} class="cinder-approval-card__input-list" role="group" aria-label={label}>
        <DescriptionList
          items={summaryItems}
          variant="grid"
          class="cinder-approval-card__input-rows"
        />
        {#if restItems.length > 0}
          <DescriptionList
            id={restId}
            items={restItems}
            variant="grid"
            class="cinder-approval-card__input-rows"
            hidden={folding && !showAll}
          />
          {#if folding}
            <button
              type="button"
              class="cinder-approval-card__show-all"
              aria-expanded={showAll}
              aria-controls={restId}
              onclick={() => (showAll = !showAll)}
            >
              {showAll ? 'Show less' : `Show all ${rows.length}`}
            </button>
          {/if}
        {/if}
      </div>
    {/snippet}
  </DisclosureTrigger>
</div>
