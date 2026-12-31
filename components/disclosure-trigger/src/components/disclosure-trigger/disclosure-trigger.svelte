<script lang="ts" module>
  export type { DisclosureTriggerProps } from './disclosure-trigger.types.ts';
</script>

<script lang="ts">
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import {
    nativeDisclosure,
    servedDisclosureAttributes,
  } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { HTMLAttributes, HTMLButtonAttributes } from 'svelte/elements';
  import type { DisclosureTriggerProps } from './disclosure-trigger.types.ts';
  import './disclosure-trigger.css';

  let {
    open = $bindable(),
    controls,
    children,
    region,
    heading,
    class: className,
    ...rest
  }: DisclosureTriggerProps = $props();

  const buttonAttributes = $derived(rest as HTMLButtonAttributes);
  const summaryAttributes = $derived(rest as HTMLAttributes<HTMLElement>);

  const disclosure = nativeDisclosure({
    open: () => open === true,
    onBrowserToggle: (next) => (open = next),
  });

  /**
   * Hydrated, the state drives the element, so the browser's own toggle never runs. A caller's
   * `onclick` still runs, from the spread, and its `onclickcapture` from here.
   */
  function handleSummaryClick(event: MouseEvent & { currentTarget: EventTarget & HTMLElement }) {
    summaryAttributes.onclickcapture?.(event);
    event.preventDefault();
    open = open !== true;
  }
</script>

{#snippet face()}
  <ChevronRight class="cinder-disclosure-trigger__chevron" aria-hidden="true" />
  {#if heading}
    <svelte:element
      this={`h${heading.level}`}
      id={heading.id}
      class={classNames('cinder-disclosure-trigger__label', heading.class)}
      >{@render children()}</svelte:element
    >
  {:else}
    <span class="cinder-disclosure-trigger__label">{@render children()}</span>
  {/if}
{/snippet}

{#if region}
  <details
    class="cinder-disclosure-trigger__details"
    {...servedDisclosureAttributes(open === true)}
    {@attach disclosure}
  >
    <summary
      {...summaryAttributes}
      class={classNames('cinder-disclosure-trigger', className)}
      data-cinder-hit-target="overlay"
      onclickcapture={handleSummaryClick}
    >
      {@render face()}
    </summary>
    {@render region()}
  </details>
{:else}
  <button
    {...buttonAttributes}
    type="button"
    class={classNames('cinder-disclosure-trigger', className)}
    data-cinder-hit-target="overlay"
    aria-expanded={open}
    aria-controls={controls}
  >
    {@render face()}
  </button>
{/if}
