<script lang="ts" module>
  export type { ChoiceGridItemProps, ChoiceGridItemState } from './choice-grid-item.types.ts';
</script>

<script lang="ts">
  import type { ChoiceGridItemProps } from './choice-grid-item.types.ts';
  import { untrack } from 'svelte';
  import { getChoiceGridContext } from '../choice-grid/choice-grid-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { rovingTabIndex } from '@lostgradient/foundation/_internal/collection.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import './choice-grid-item.css';

  // The word a graded tile adds for assistive technology, beside the glyph it draws.
  const FEEDBACK_LABELS = {
    correct: 'Correct',
    incorrect: 'Incorrect',
    pending: 'Pending',
  } as const;
  const ITEM_STATES = ['neutral', 'correct', 'incorrect', 'pending'] as const;

  let {
    value,
    // Renamed off `state` to avoid svelte-check treating the bare identifier as
    // the `$state` rune; the public prop name is still `state`.
    state: stateProp = 'neutral',
    disabled = false,
    keyboardShortcut,
    description,
    icon,
    class: className,
    children,
  }: ChoiceGridItemProps = $props();

  // Validate the public `state` against the allowed union so a plain-JS or
  // dynamic value can't emit an unsupported `data-cinder-state`. Invalid values
  // fall back to neutral (no data attribute) with a dev warning.
  const feedbackState = $derived(
    (ITEM_STATES as readonly string[]).includes(stateProp) ? stateProp : 'neutral',
  );
  $effect(() => {
    if (!(ITEM_STATES as readonly string[]).includes(stateProp)) {
      devWarn(
        `ChoiceGridItem: invalid state "${String(stateProp)}". Expected one of ${ITEM_STATES.join(', ')}. Falling back to "neutral".`,
      );
    }
  });

  const context = getChoiceGridContext();

  // `value` is the registry key and is fixed for the item's lifetime. Captured
  // via untrack so a runtime mutation does not silently re-key the parent
  // registry. EVERY ChoiceGrid interaction (selection, focusability, click)
  // routes through `registeredValue`, never the live `value` prop, so a changing
  // `value` can't desync the registry key from the selection/focus key. A
  // changing `value` is unsupported and warned in development.
  const registeredValue = untrack(() => value);
  $effect(() => {
    if (value !== registeredValue) {
      devWarn(
        `ChoiceGridItem: \`value\` changed from "${registeredValue}" to "${value}" after mount. ChoiceGridItem.value must be stable — give the item a fixed value (use {#key} to remount if the value must change). The grid keeps using the original value.`,
      );
    }
  });

  const isSelected = $derived(context.isSelected(registeredValue));
  const isDisabled = $derived(disabled || context.disabled);
  const isFocusable = $derived(context.isFocusable(registeredValue));
  const tabIndex = $derived(rovingTabIndex(isFocusable));
  // The parent ChoiceGrid's `size` prop, propagated via context (COR-330).
  // There is no separate `size` prop on ChoiceGridItem — the grid is the
  // single source of truth so every item in a grid sizes consistently.
  const size = $derived(context.size);
  // A row draws a card's content (the indicator, the title and its description) with no box.
  const isCard = $derived(context.variant === 'card' || context.variant === 'row');
  const descriptionId = $props.id();

  let elementRef: HTMLElement | null = $state(null);

  // Effect A — mount/unmount registration. Uses untrack to avoid creating a
  // reactive cycle: register/unregister write to a reactive version counter,
  // reading that inside an effect would self-trigger an infinite loop.
  $effect(() => {
    const el = elementRef;
    if (!el) return;
    untrack(() => {
      context.register(registeredValue, el, isDisabled);
    });
    return () => {
      untrack(() => {
        context.unregister(registeredValue);
      });
    };
  });

  // Effect B — keep the parent's tracked disabled state in sync when this item's
  // effective disabled state changes, so roving navigation and the focusable
  // computation skip it. Reading isDisabled subscribes us; the write is untracked
  // to stay out of the version-counter cycle.
  $effect(() => {
    const nextDisabled = isDisabled;
    untrack(() => {
      context.setItemDisabled(registeredValue, nextDisabled);
    });
  });

  function handleClick(): void {
    if (isDisabled) return;
    context.select(registeredValue);
  }

  function handleKeydown(event: KeyboardEvent): void {
    // Always forward to the parent so arrow/Home/End navigation works even when
    // this tile is disabled (a disabled tile that holds focus must not trap the
    // keyboard). The parent's `select()` already refuses to activate a disabled
    // item, so Space/Enter on a disabled tile is a safe no-op.
    context.handleKeydown(event);
  }
</script>

<svelte:element
  this={context.explicitActivation ? 'button' : 'div'}
  bind:this={elementRef}
  type={context.explicitActivation ? 'button' : undefined}
  role={context.explicitActivation ? undefined : context.multiple ? 'checkbox' : 'radio'}
  aria-checked={context.explicitActivation ? undefined : isSelected}
  aria-disabled={isDisabled || undefined}
  aria-keyshortcuts={keyboardShortcut}
  aria-describedby={isCard && description ? descriptionId : undefined}
  tabindex={tabIndex}
  class={classNames('cinder-choice-grid-item', className)}
  data-cinder-selected={isSelected ? '' : undefined}
  data-cinder-disabled={isDisabled || undefined}
  data-cinder-state={feedbackState !== 'neutral' ? feedbackState : undefined}
  data-cinder-size={isCard ? undefined : size}
  data-cinder-variant={isCard ? context.variant : undefined}
  onclick={handleClick}
  onkeydown={handleKeydown}
>
  {#if isCard}
    {#if !context.explicitActivation}
      <span class="cinder-choice-grid-item__indicator" aria-hidden="true">
        {#if isSelected}
          {@render mark(context.multiple ? 'check' : 'dot')}
        {/if}
      </span>
    {/if}
    <span class="cinder-choice-grid-item__card">
      <span class="cinder-choice-grid-item__heading">
        {#if icon}
          <span class="cinder-choice-grid-item__icon" aria-hidden="true">{@render icon()}</span>
        {/if}
        <span class="cinder-choice-grid-item__title">{@render children()}</span>
      </span>
      {#if description}
        <span id={descriptionId} class="cinder-choice-grid-item__description">{description}</span>
      {/if}
    </span>
  {:else}
    <span class="cinder-choice-grid-item__content">
      {@render children()}
    </span>
  {/if}
  {#if feedbackState !== 'neutral'}
    <span class="cinder-sr-only"
      >{FEEDBACK_LABELS[feedbackState as keyof typeof FEEDBACK_LABELS]}</span
    >
    {#if context.variant !== 'row'}
      {@render mark(feedbackState as keyof typeof FEEDBACK_LABELS)}
    {/if}
  {:else if isSelected && !isCard}
    {@render mark('check')}
  {/if}
</svelte:element>

<!-- Inline, so a mark loads no image: a policy of `default-src 'none'` blocks a `data:` URL mask. -->
{#snippet mark(shape: 'check' | 'dot' | 'correct' | 'incorrect' | 'pending')}
  <svg
    class="cinder-choice-grid-item__mark"
    data-cinder-mark={shape}
    viewBox="0 0 16 16"
    fill={shape === 'dot' ? 'currentColor' : 'none'}
    stroke={shape === 'dot' ? 'none' : 'currentColor'}
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    {#if shape === 'dot'}
      <circle cx="8" cy="8" r="3.5" />
    {:else if shape === 'incorrect'}
      <path d="M4 4 12 12M12 4 4 12" />
    {:else if shape === 'pending'}
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3l2 1.5" />
    {:else}
      <path d="M3.5 8.5 6.5 11.5 12.5 5" />
    {/if}
  </svg>
{/snippet}
