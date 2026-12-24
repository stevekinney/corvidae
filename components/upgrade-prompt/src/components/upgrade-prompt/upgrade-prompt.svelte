<script lang="ts" module>
  export type { UpgradePromptLayout, UpgradePromptProps } from './upgrade-prompt.types.ts';
</script>

<script lang="ts">
  import Button from '@lostgradient/button/components/button/button.svelte';
  import Card from '@lostgradient/card/components/card/card.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { createFormSubmission } from '@lostgradient/foundation/utilities/form-submission.svelte.ts';
  import { splitPrice } from '@lostgradient/foundation/utilities/split-price.ts';

  import type { UpgradePromptProps } from './upgrade-prompt.types.ts';
  import './upgrade-prompt.css';

  let {
    title,
    reason,
    planName,
    price,
    href,
    formAction,
    headingLevel = 3,
    layout = 'block',
    planLabel = 'Included in',
    callToActionLabel = 'Upgrade',
    loadingStatus = 'Submitting…',
    class: customClassName,
    ...rest
  }: UpgradePromptProps = $props();

  const submission = createFormSubmission();
  const priceParts = $derived(splitPrice(price));

  // Only 2 to 6 are typed; an untyped caller's other value falls back to 3, never <h0> or <h9>.
  const level = $derived(
    Number.isInteger(headingLevel) && headingLevel >= 2 && headingLevel <= 6 ? headingLevel : 3,
  );
</script>

{#snippet offer()}
  <div class="cinder-upgrade-prompt__offer">
    <p class="cinder-upgrade-prompt__plan">
      <span>{planLabel}</span>
      <span class="cinder-upgrade-prompt__plan-name">{planName}</span>
    </p>
    <p class="cinder-upgrade-prompt__price">
      {priceParts.amount}{#if priceParts.unit}<span
          class="cinder-upgrade-prompt__period"
          data-cinder-separate={/^\s/.test(priceParts.unit) ? undefined : ''}
          >{priceParts.unit}</span
        >{/if}
    </p>
  </div>
{/snippet}

{#snippet action()}
  {#if formAction !== undefined}
    <form method="post" action={formAction.action} onsubmit={submission.onsubmit()}>
      {#each Object.entries(formAction.fields ?? {}) as [name, value] (name)}
        <input type="hidden" {name} {value} />
      {/each}
      <Button
        type="submit"
        variant="primary"
        label={callToActionLabel}
        loading={submission.isPending()}
        {loadingStatus}
      />
    </form>
  {:else if href !== undefined}
    <Button variant="primary" label={callToActionLabel} {href} />
  {/if}
{/snippet}

<svelte:window onpageshow={submission.onpageshow} />

{#if layout === 'row'}
  <div
    {...rest}
    class={classNames('cinder-upgrade-prompt', customClassName)}
    data-cinder-layout="row"
  >
    <div class="cinder-upgrade-prompt__text">
      <svelte:element this={`h${level}`} class="cinder-upgrade-prompt__title"
        >{title}</svelte:element
      >
      <p class="cinder-upgrade-prompt__reason">{reason}</p>
    </div>
    {@render offer()}
    <div class="cinder-upgrade-prompt__action">{@render action()}</div>
  </div>
{:else}
  <div
    {...rest}
    class={classNames('cinder-upgrade-prompt', customClassName)}
    data-cinder-layout="block"
  >
    <Card
      {title}
      headingLevel={level}
      description={reason}
      {...formAction !== undefined || href !== undefined ? { footer: action } : {}}
    >
      {@render offer()}
    </Card>
  </div>
{/if}
