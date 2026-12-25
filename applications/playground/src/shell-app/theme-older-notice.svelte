<script lang="ts">
  /*
   * What the builder says about a theme made with an older Cinder. One that updated says so. One
   * that can't has a slim notice whose Review opens the changes in the way, with the choice: a
   * dialog, or a sheet on a phone, where the changes set out on the page pushed the whole builder
   * below the screen (owner decision, 2026-12-25).
   */
  import { Button, Callout, Modal } from '@lostgradient/cinder';
  import SlidersHorizontal from '@lucide/svelte/icons/sliders-horizontal';
  import SquareRoundCorner from '@lucide/svelte/icons/square-round-corner';
  import Timer from '@lucide/svelte/icons/timer';
  import Type from '@lucide/svelte/icons/type';
  import { tick } from 'svelte';

  import { applyIcon, deleteIcon, downloadIcon, reviewIcon } from './theme-action-icons.svelte';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import type { ThemePreviewContext } from './theme-preview-message.ts';
  import { describeUnfitChange } from './theme-unfit-change.ts';

  type Props = { controller: ThemeBuilderController; context: ThemePreviewContext };
  let { controller, context }: Props = $props();

  let reviewing = $state(false);
  let updating = $state(false);
  let updatedNotice = $state<HTMLElement | null>(null);

  const updated = $derived(
    controller.baseNotice?.kind === 'updated' &&
      controller.baseNotice.themeId === controller.library.activeId,
  );
  const envelope = $derived(controller.draft?.envelope);
  const blocked = $derived(controller.unfitChanges !== null);
  /** What Remove left behind, for the notice after it: null when the theme updated by itself. */
  let removedFrom = $state<string | null>(null);

  /** One reset by hand since the theme opened is in the way no longer. */
  const changes = $derived(
    envelope === undefined
      ? []
      : (controller.unfitChanges ?? [])
          .filter(({ path }) => controller.changedPaths.has(path))
          .map((change) => describeUnfitChange(envelope, change, context)),
  );
  const count = $derived(changes.length);
  const others = $derived(controller.changedPaths.size - count);
  const titleFor = (total: number): string =>
    total === 1
      ? '1 change doesn’t fit today’s Cinder'
      : `${total} changes don’t fit today’s Cinder`;
  const notice = $derived(count === 0 ? 'Your theme is ready to update' : titleFor(count));

  /** The dialog goes on showing what it asked about while it closes, when nothing is left of it. */
  let asked = { changes: [] as typeof changes, others: 0 };
  const review = $derived.by(() => {
    if (changes.length > 0) asked = { changes, others };
    return asked;
  });
  const explanation = $derived(
    [
      review.changes.length === 1
        ? 'Remove it to update your theme. Until then, you can’t export the theme or make palettes.'
        : 'Remove them to update your theme. Until then, you can’t export it or make palettes.',
      review.others === 1 && 'Your other change stays.',
      review.others > 1 && `Your other ${review.others} changes stay.`,
    ]
      .filter(Boolean)
      .join(' '),
  );
  const removeLabel = $derived(
    review.changes.length === 1
      ? 'Remove it'
      : review.changes.length === 2
        ? 'Remove both'
        : `Remove all ${review.changes.length}`,
  );
  const kept = $derived(
    removedFrom === null || removedFrom !== controller.library.activeId
      ? 'Your changes are kept. Everything you never changed now has Cinder’s current values.'
      : controller.changedPaths.size === 0
        ? 'Everything now has Cinder’s current values.'
        : 'Your other changes are kept. Everything else now has Cinder’s current values.',
  );

  // Another theme opened, or the last change went: there is nothing left to review.
  $effect(() => {
    if (count === 0) reviewing = false;
  });

  async function update(): Promise<void> {
    updating = true;
    if (count > 0) removedFrom = controller.library.activeId;
    try {
      await controller.dropUnfitChanges();
    } finally {
      updating = false;
    }
    if (reviewing) return;
    await tick();
    updatedNotice?.focus();
  }
</script>

{#if updated}
  <div data-testid="base-updated-notice" tabindex="-1" bind:this={updatedNotice}>
    <Callout
      title="Updated to the current Cinder"
      actionLayout="stacked-start"
      onDismiss={() => controller.dismissBaseNotice()}
    >
      {kept}
      {#snippet action()}
        <Button
          label="Download the old version"
          leadingIcon={downloadIcon}
          variant="secondary"
          size="sm"
          onclick={() => controller.downloadPreviousVersion()}
        />
      {/snippet}
    </Callout>
  </div>
{:else if blocked}
  <div class="older" data-testid="base-blocked-notice">
    <!-- The button stays beside the words at every width; on a small phone they take two lines. -->
    <Callout variant="warning" actionLayout="beside" aria-label={notice}>
      <strong>{notice}</strong>
      {#snippet action()}
        {#if count === 0}
          <Button
            label="Update"
            leadingIcon={applyIcon}
            variant="secondary"
            size="sm"
            loading={updating}
            onclick={() => void update()}
          />
        {:else}
          <Button
            label="Review"
            leadingIcon={reviewIcon}
            variant="secondary"
            size="sm"
            aria-haspopup="dialog"
            onclick={() => (reviewing = true)}
          />
        {/if}
      {/snippet}
    </Callout>
  </div>
{/if}

<Modal
  bind:open={reviewing}
  title={titleFor(review.changes.length)}
  sheetBelow="768px"
  divided={false}
  class="older-theme-dialog"
  onExitComplete={() => updatedNotice?.focus()}
>
  <div class="review">
    <p>{explanation}</p>
    <ul>
      {#each review.changes as change (change.path)}
        <li>
          <span class="review__icon">
            {#if change.color !== undefined}
              <span class="review__swatch" style:--swatch={change.color} aria-hidden="true"></span>
            {:else if change.kind === 'radius'}
              <SquareRoundCorner size={20} strokeWidth={1.75} aria-hidden="true" />
            {:else if change.kind === 'text'}
              <Type size={20} strokeWidth={1.75} aria-hidden="true" />
            {:else if change.kind === 'motion'}
              <Timer size={20} strokeWidth={1.75} aria-hidden="true" />
            {:else}
              <SlidersHorizontal size={20} strokeWidth={1.75} aria-hidden="true" />
            {/if}
          </span>
          <span class="review__name">
            <strong>{change.name}</strong>
            <span>
              {change.reason === 'gone' ? 'No longer in Cinder' : 'Cinder can’t use this value now'}
            </span>
          </span>
          {#if change.value !== undefined}<code>{change.value}</code>{/if}
        </li>
      {/each}
    </ul>
  </div>
  {#snippet footer()}
    <div class="review__actions">
      <Button
        label={removeLabel}
        leadingIcon={deleteIcon}
        variant="danger"
        loading={updating}
        onclick={() => void update()}
      />
      <Button
        label="Download a copy"
        leadingIcon={downloadIcon}
        variant="secondary"
        onclick={() => controller.downloadActive()}
      />
    </div>
  {/snippet}
</Modal>

<style>
  .older strong {
    font-weight: var(--cinder-font-medium);
    text-wrap: balance;
  }
  .review {
    display: grid;
    gap: var(--cinder-space-4);
  }
  .review p {
    margin: 0;
    color: var(--cinder-text-muted);
  }
  .review ul {
    display: grid;
    gap: var(--cinder-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .review li {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-3);
    margin: 0;
    padding: var(--cinder-space-3) var(--cinder-space-4);
    border-radius: var(--cinder-radius-surface);
    background: var(--cinder-surface-inset);
  }
  .review__icon {
    display: grid;
    flex: none;
    place-items: center;
    inline-size: 1.5rem;
  }
  .review__swatch {
    inline-size: 1.25rem;
    block-size: 1.25rem;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-sm);
    background:
      linear-gradient(var(--swatch), var(--swatch)),
      repeating-conic-gradient(var(--cinder-checker-tile) 0 25%, var(--cinder-checker-base) 0 50%) 0
        0 / 8px 8px;
  }
  .review__name {
    display: grid;
    flex: 1 1 auto;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .review__name strong {
    font-weight: var(--cinder-font-semibold);
  }
  .review__name span {
    text-wrap: balance;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .review code {
    flex: 0 1 auto;
    max-inline-size: 45%;
    font-size: var(--cinder-text-sm);
    text-align: end;
    /* Not `anywhere`: that let a short value give up its own width and break in the middle. */
    overflow-wrap: break-word;
  }
  /* Two equal buttons on one row, and one above the other where their words do not fit. */
  .review__actions {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
    gap: var(--cinder-space-2);
    inline-size: 100%;
  }
</style>
