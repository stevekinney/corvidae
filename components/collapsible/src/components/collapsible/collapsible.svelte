<script lang="ts" module>
  export type {
    CollapsibleProps,
    CollapsibleTriggerState,
    CollapsibleVariant,
  } from './collapsible.types.ts';
</script>

<script lang="ts">
  import { slide } from 'svelte/transition';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { useReducedMotion } from '@lostgradient/foundation/utilities/use-reduced-motion.svelte.ts';
  import {
    getCollapsibleNestingContext,
    setCollapsibleNestingContext,
  } from '@lostgradient/foundation/_internal/collapsible-nesting-context.ts';
  import {
    hydratedExpandedAttribute,
    nativeDisclosure,
    servedDisclosureAttributes,
  } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';

  import type { CollapsibleProps } from './collapsible.types.ts';
  import '@lostgradient/foundation/components/_label-value.css';
  import './collapsible.css';

  let {
    trigger,
    leadingIcon,
    children,
    open = $bindable(false),
    onOpenChange,
    disabled = false,
    triggerAriaLabel,
    triggerClass,
    labelClass,
    variant = 'default',
    framed = false,
    animated = true,
    lazy = false,
    chevron = 'end',
    idBase,
    class: className,
    ...rest
  }: CollapsibleProps = $props();

  // A Collapsible inside another's panel is flat unless it opts into its frame with `framed`, so a
  // disclosure never draws a box inside the box of the one that holds it.
  const nested = getCollapsibleNestingContext() === true;
  setCollapsibleNestingContext();
  const flat = $derived(variant === 'flat' || variant === 'disclosure' || (nested && !framed));

  // Slide duration mirrors --cinder-duration-base (200ms); collapse to 0 when the
  // user prefers reduced motion.
  const SLIDE_MS = 200;
  const motion = useReducedMotion();
  const slideMs = $derived(motion.current ? 0 : SLIDE_MS);

  const autoId = $props.id();
  const baseId = $derived(idBase ?? autoId);
  const headerId = $derived(`${baseId}-header`);
  const labelId = $derived(`${baseId}-label`);
  const panelId = $derived(`${baseId}-panel`);
  const computedTriggerAriaLabelRaw = $derived.by(() =>
    typeof triggerAriaLabel === 'function'
      ? triggerAriaLabel({ open, disabled })
      : triggerAriaLabel,
  );
  const computedTriggerAriaLabel = $derived(
    typeof computedTriggerAriaLabelRaw === 'string' && computedTriggerAriaLabelRaw.trim().length > 0
      ? computedTriggerAriaLabelRaw
      : undefined,
  );
  // A lazy panel only exists while open, so it is what `aria-controls` can point at.
  const panelExists = $derived(!lazy || open);

  // True from the lazy panel's mount until its exit slide has finished and Svelte has removed it, so
  // the `<details>` stays open long enough for the slide to be seen.
  let lazyPanelMounted = $state(false);
  function trackLazyPanel(): () => void {
    lazyPanelMounted = true;
    return () => (lazyPanelMounted = false);
  }

  function setOpen(next: boolean): void {
    open = next;
    onOpenChange?.(next);
  }

  function handleClick(event: MouseEvent): void {
    // The state drives the element, so the browser's own toggle never runs here.
    event.preventDefault();
    if (disabled) return;
    setOpen(!open);
  }

  const disclosure = nativeDisclosure({
    open: () => open,
    disabled: () => disabled,
    holdOpen: () => lazyPanelMounted,
    onBrowserToggle: setOpen,
  });
</script>

{#snippet chevronIcon()}
  <svg
    class="cinder-collapsible__chevron"
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 20 20"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path
      fill-rule="evenodd"
      d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06z"
      clip-rule="evenodd"
    />
  </svg>
{/snippet}

{#snippet panelContent()}
  <div class="cinder-collapsible__panel-inner">
    {@render children()}
  </div>
{/snippet}

<details
  {...rest}
  {...servedDisclosureAttributes(open)}
  {@attach disclosure}
  class={classNames('cinder-collapsible', className)}
  data-cinder-chevron={chevron === 'start' ? 'start' : undefined}
  data-cinder-variant={flat ? 'flat' : undefined}
  data-cinder-disclosure={variant === 'disclosure' ? '' : undefined}
  data-cinder-expanded={hydratedExpandedAttribute(open)}
  data-cinder-disabled={disabled ? '' : undefined}
  data-cinder-animated={animated && !lazy ? '' : undefined}
>
  <summary
    id={headerId}
    class={classNames('cinder-collapsible__trigger', triggerClass)}
    aria-label={computedTriggerAriaLabel}
    aria-controls={panelExists ? panelId : undefined}
    aria-disabled={disabled ? 'true' : undefined}
    tabindex={disabled ? -1 : undefined}
    onclickcapture={handleClick}
  >
    {#if chevron === 'start'}{@render chevronIcon()}{/if}
    {#if leadingIcon}<span class="cinder-collapsible__leading-icon" aria-hidden="true"
        >{@render leadingIcon()}</span
      >{/if}
    <span class={classNames('cinder-collapsible__label cinder-_label-text', labelClass)}>
      {#if typeof trigger === 'string'}
        <span id={labelId}>{trigger}</span>
      {:else}
        <span id={labelId}>
          {@render trigger({ open, disabled })}
        </span>
      {/if}
    </span>
    {#if chevron === 'end'}{@render chevronIcon()}{/if}
  </summary>

  {#if !lazy}
    <div id={panelId} role="region" aria-labelledby={labelId} class="cinder-collapsible__panel">
      {@render panelContent()}
    </div>
  {:else if open && animated}
    <div
      transition:slide={{ duration: slideMs }}
      {@attach trackLazyPanel}
      id={panelId}
      role="region"
      aria-labelledby={labelId}
      class="cinder-collapsible__panel"
    >
      {@render panelContent()}
    </div>
  {:else if open}
    <div id={panelId} role="region" aria-labelledby={labelId} class="cinder-collapsible__panel">
      {@render panelContent()}
    </div>
  {/if}
</details>
