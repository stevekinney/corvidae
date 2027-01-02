<script lang="ts" module>
  export type {
    PasskeyListProps,
    PasskeyListSchemaProps,
    PasskeySummary,
    WayIn,
  } from './passkey-list.types.ts';
</script>

<script lang="ts">
  import Plus from '@lucide/svelte/icons/plus';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import X from '@lucide/svelte/icons/x';

  import Alert from '@lostgradient/alert/components/alert/alert.svelte';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import Button from '@lostgradient/button/components/button/button.svelte';
  import '@lostgradient/button/components/button/button.css';
  import DataList from '@lostgradient/data-list/components/data-list/data-list.svelte';
  import EmptyState from '@lostgradient/empty-state/components/empty-state/empty-state.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { createFormSubmission } from '@lostgradient/foundation/utilities/form-submission.svelte.ts';
  import RelativeTime from '@lostgradient/relative-time/components/relative-time/relative-time.svelte';

  import type { PasskeyListProps, PasskeySummary, WayIn } from './passkey-list.types.ts';
  import './passkey-list.css';

  let {
    passkeys,
    waysIn,
    onAdd,
    removeAction,
    returnTo,
    error,
    status,
    label = 'Passkeys',
    syncedLabel = 'Synced',
    notSyncedLabel = 'Not synced',
    addedLabel = 'Added',
    lastUsedLabel = 'Last used',
    addLabel = 'Add a passkey',
    removeLabel = (name: string) => `Remove passkey ${name}`,
    closeConfirmLabel = (name: string) => `Close the removal confirmation for ${name}`,
    confirmQuestion = 'Remove this passkey?',
    remainingLabel = 'You can still sign in with:',
    confirmLabel = 'Remove passkey',
    lastWayInReason = 'This is your only way to sign in. Add another before removing it.',
    emptyTitle = 'No passkeys yet',
    emptyDescription = 'A passkey signs you in with your fingerprint, face or screen lock.',
    loadingStatus = 'Working',
    class: customClassName,
    ...rest
  }: PasskeyListProps = $props();

  const id = $props.id();
  const submission = createFormSubmission();

  // False in server HTML and until mount.
  let mounted = $state(false);
  $effect(() => {
    mounted = true;
  });

  let adding = $state(false);
  async function add(): Promise<void> {
    if (!onAdd || adding) return;
    const result = onAdd();
    if (!(result instanceof Promise)) return;
    adding = true;
    try {
      await result;
    } finally {
      adding = false;
    }
  }

  /** The ways in that would be left once this passkey is gone. */
  const remaining = (passkey: PasskeySummary): WayIn[] =>
    waysIn.filter((way) => way.kind !== 'passkey' || way.id !== passkey.id);
</script>

<svelte:window onpageshow={submission.onpageshow} />

{#snippet addButton()}
  <Button
    variant="secondary"
    class="cinder-passkey-list__add"
    label={addLabel}
    disabled={!mounted || !onAdd}
    loading={adding}
    {loadingStatus}
    onclick={add}
  >
    {#snippet leadingIcon()}
      <Plus size={16} />
    {/snippet}
  </Button>
{/snippet}

<div {...rest} class={classNames('cinder-passkey-list', customClassName)}>
  {#if error}
    <Alert variant="danger">{error}</Alert>
  {/if}
  <!-- Always in the page, so what is written into it later is announced. -->
  <p class={classNames('cinder-passkey-list__status', !status && 'cinder-sr-only')} role="status">
    {status}
  </p>

  {#if passkeys.length === 0}
    <EmptyState title={emptyTitle} description={emptyDescription}>
      {#snippet action()}
        {@render addButton()}
      {/snippet}
    </EmptyState>
  {:else}
    <DataList items={passkeys} key={(passkey) => passkey.id} aria-label={label}>
      {#snippet children(passkey)}
        {const ways = $derived(remaining(passkey))}
        {const reasonId = $derived(`${id}-${passkey.id}-reason`)}
        <li class="cinder-passkey-list__row">
          <div class="cinder-passkey-list__text">
            <span class="cinder-passkey-list__name">{passkey.name}</span>
            <span class="cinder-passkey-list__facts">
              <Badge size="sm" variant={passkey.synced ? 'info' : 'neutral'}>
                {passkey.synced ? syncedLabel : notSyncedLabel}
              </Badge>
              <span>
                {addedLabel}
                <RelativeTime date={passkey.createdAt} inSentence />
              </span>
              <span>
                {lastUsedLabel}
                {#if passkey.lastUsedAt}
                  <RelativeTime date={passkey.lastUsedAt} inSentence />
                {:else}
                  never
                {/if}
              </span>
            </span>
          </div>
          {#if ways.length === 0}
            <Button
              iconOnly
              variant="ghost-danger"
              class="cinder-passkey-list__remove"
              disabled
              aria-label={removeLabel(passkey.name)}
              aria-describedby={reasonId}
              data-cinder-hit-target="44"
            >
              <Trash2 size={16} />
            </Button>
            <p id={reasonId} class="cinder-passkey-list__reason">{lastWayInReason}</p>
          {:else}
            <!-- A native disclosure, so the confirmation opens in the page with no script. -->
            <details class="cinder-passkey-list__confirm">
              <!-- Named by its content, so the name follows the disclosure's state with no script:
                   the stylesheet shows one of the two. -->
              <summary
                class="cinder-button button-variant-ghost-danger button-size-medium cinder-passkey-list__remove"
                data-cinder-icon-only
                data-cinder-hit-target="44"
              >
                <span class="cinder-passkey-list__when-closed" title={removeLabel(passkey.name)}>
                  <Trash2 size={16} aria-hidden="true" />
                  <span class="cinder-sr-only">{removeLabel(passkey.name)}</span>
                </span>
                <span
                  class="cinder-passkey-list__when-open"
                  title={closeConfirmLabel(passkey.name)}
                >
                  <X size={16} aria-hidden="true" />
                  <span class="cinder-sr-only">{closeConfirmLabel(passkey.name)}</span>
                </span>
              </summary>
              <div class="cinder-passkey-list__panel">
                <p class="cinder-passkey-list__question">{confirmQuestion}</p>
                <p class="cinder-passkey-list__remaining-label">{remainingLabel}</p>
                <ul class="cinder-passkey-list__remaining">
                  {#each ways as way (`${way.kind}:${way.id}`)}
                    <li>{way.label}</li>
                  {/each}
                </ul>
                <form
                  class="cinder-passkey-list__confirm-form"
                  method="post"
                  action={removeAction}
                  onsubmit={submission.onsubmit(passkey.id)}
                >
                  <input type="hidden" name="id" value={passkey.id} />
                  {#if returnTo !== undefined}
                    <input type="hidden" name="returnTo" value={returnTo} />
                  {/if}
                  <Button
                    type="submit"
                    variant="danger"
                    label={confirmLabel}
                    loading={submission.isPending(passkey.id)}
                    {loadingStatus}
                  />
                </form>
              </div>
            </details>
          {/if}
        </li>
      {/snippet}
    </DataList>
    <div class="cinder-passkey-list__actions">
      {@render addButton()}
    </div>
  {/if}
</div>
