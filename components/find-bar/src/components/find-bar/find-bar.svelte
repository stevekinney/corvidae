<script lang="ts" module>
  export type { FindBarProps } from './find-bar.types.ts';
</script>

<script lang="ts">
  import type { Attachment } from 'svelte/attachments';
  import { onDestroy } from 'svelte';
  import { default as FormField } from '@lostgradient/form-field/components/form-field/index.ts';
  import { default as Input } from '@lostgradient/input/components/input/index.ts';
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import X from '@lucide/svelte/icons/x';
  import ChevronLeft from '@lucide/svelte/icons/chevron-left';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { FindBarProps } from './find-bar.types.ts';
  import './find-bar.css';
  let {
    value = $bindable(''),
    matchCount = $bindable(null),
    activeIndex = $bindable(0),
    minQueryLength = 3,
    debounceMs = 250,
    onQueryChange,
    onPrevious,
    onNext,
    onDismiss,
    label = 'Find',
    class: customClassName,
    id,
    ...rest
  }: FindBarProps = $props();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const generatedId = $props.id();
  const inputId = $derived(id ?? generatedId);
  let lastKeystroke = 0;
  let inputNode = $state<HTMLInputElement | null>(null);
  let queryWasEligible = false;
  let lastObservedValue = '';
  const inputAttachment: Attachment<HTMLInputElement> = (element) => {
    inputNode = element;
    return () => {
      if (inputNode === element) inputNode = null;
    };
  };
  function handleInput(event: Event) {
    value = (event.currentTarget as HTMLInputElement).value;
    lastObservedValue = value;
    matchCount = null;
    activeIndex = 0;
    lastKeystroke = Date.now();
    if (timer) clearTimeout(timer);
    const eligible = value.trim().length >= minQueryLength;
    if (!eligible && queryWasEligible) {
      queryWasEligible = false;
      onQueryChange?.('');
    }
    const query = value;
    timer = setTimeout(() => {
      timer = undefined;
      if (query.trim().length >= minQueryLength) {
        queryWasEligible = true;
        onQueryChange?.(query);
      }
    }, debounceMs);
  }
  $effect(() => {
    const nextValue = value;
    const eligible = nextValue.trim().length >= minQueryLength;
    if (nextValue === lastObservedValue && (eligible || !queryWasEligible)) return;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    lastObservedValue = nextValue;
    if (!eligible && queryWasEligible) {
      queryWasEligible = false;
      onQueryChange?.('');
    } else if (eligible) {
      queryWasEligible = true;
    }
  });
  $effect(() => {
    if (matchCount === null) return;
    const maximumIndex = Math.max(0, matchCount - 1);
    activeIndex = Math.min(Math.max(activeIndex, 0), maximumIndex);
  });
  function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      if (value.trim().length < minQueryLength || !matchCount) return;
      const navigationHandler = event.shiftKey ? onPrevious : onNext;
      if (!navigationHandler) return;
      event.preventDefault();
      navigationHandler();
    }
  }
  function handleInputFocus() {
    if (Date.now() - lastKeystroke > 400) {
      inputNode?.focus();
      inputNode?.select();
    }
  }
  const status = $derived(
    value.trim().length < minQueryLength || matchCount === null
      ? ''
      : matchCount === 0
        ? 'No matches'
        : `${activeIndex + 1} of ${matchCount}`,
  );
  onDestroy(() => {
    if (timer) clearTimeout(timer);
  });
</script>

<div class={classNames('cinder-find-bar', customClassName)} {...rest}>
  <FormField id={inputId} {label} labelVisible={false}
    >{#snippet children()}<Input
        id={inputId}
        type="search"
        {value}
        {inputAttachment}
        aria-describedby={`${inputId}-description`}
        oninput={handleInput}
        onfocus={handleInputFocus}
        onkeydown={handleKeydown}
        placeholder="Find in page"
      />{/snippet}</FormField
  >
  <span id={`${inputId}-description`} class="cinder-sr-only"
    >Type at least {minQueryLength} characters to search.</span
  >
  <div class="cinder-find-bar__controls">
    <span class="cinder-find-bar__status" role="status" aria-live="polite">{status}</span>
    {#if onPrevious || onNext || onDismiss}
      <div class="cinder-find-bar__actions">
        {#if onPrevious}<Button
            size="md"
            variant="ghost"
            aria-label="Previous match"
            disabled={!matchCount}
            iconOnly
            onclick={onPrevious}><ChevronLeft /></Button
          >{/if}
        {#if onNext}<Button
            size="md"
            variant="ghost"
            aria-label="Next match"
            disabled={!matchCount}
            iconOnly
            onclick={onNext}><ChevronRight /></Button
          >{/if}
        {#if onDismiss}<Button
            size="md"
            variant="ghost"
            iconOnly
            aria-label="Close find bar"
            onclick={onDismiss}><X /></Button
          >{/if}
      </div>
    {/if}
  </div>
</div>
