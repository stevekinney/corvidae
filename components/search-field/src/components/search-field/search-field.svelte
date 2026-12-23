<script lang="ts" module>
  export type { SearchFieldProps } from './search-field.types.ts';
</script>

<script lang="ts">
  import type { Attachment } from 'svelte/attachments';

  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import type { SearchFieldProps } from './search-field.types.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { default as Input } from '@lostgradient/input/components/input/index.ts';
  import './search-field.css';

  let {
    id,
    value = $bindable(''),
    placeholder,
    appearance,
    size = 'md',
    compactTouch = false,
    shortcut,
    disabled,
    readonly,
    class: customClassName,
    onValueChange,
    onSearch,
    onClear,
    onkeydown: consumerKeyDown,
    ...rest
  }: SearchFieldProps = $props();

  const context = getFormFieldContext();
  const generatedId = $props.id();
  const resolvedId = $derived(id ?? context?.controlId ?? generatedId);

  let inputElement = $state<HTMLInputElement | null>(null);

  const currentValue = $derived(value ?? '');
  const hasValue = $derived(currentValue.length > 0);

  const consumerAriaInvalid = $derived(rest['aria-invalid']);
  const resolvedAriaInvalid = $derived(context?.invalid ?? consumerAriaInvalid ?? undefined);
  const isInvalid = $derived(resolvedAriaInvalid === 'true' || resolvedAriaInvalid === true);
  const resolvedRequired = $derived(rest.required ?? context?.required ?? false);
  const resolvedDisabled = $derived(disabled ?? context?.disabled ?? false);
  const clearInert = $derived(resolvedDisabled || readonly === true);

  $effect(() => {
    if (context && id && context.controlId !== id) {
      devWarn(
        `[cinder/SearchField] id mismatch: SearchField id="${id}" but wrapping FormField expects controlId="${context.controlId}". Set the same id on both.`,
      );
    }
  });

  function handleInput(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    onValueChange?.(target.value);
  }

  function handleKeyDown(event: KeyboardEvent) {
    consumerKeyDown?.(event as KeyboardEvent & { currentTarget: EventTarget & HTMLInputElement });
  }

  const inputAttachment: Attachment<HTMLInputElement> = (element) => {
    inputElement = element;
    const handler = () => onSearch?.(element.value);
    element.addEventListener('search', handler);
    return () => {
      element.removeEventListener('search', handler);
      if (inputElement === element) inputElement = null;
    };
  };

  function handleClear() {
    if (clearInert) return;
    if (inputElement) {
      value = '';
      inputElement.value = '';
    }
    inputElement?.focus();
    onValueChange?.('');
    onClear?.();
  }

  function handleCompactPointer(event: PointerEvent) {
    if (compactTouch && !resolvedDisabled && event.target === event.currentTarget) {
      event.preventDefault();
      inputElement?.focus();
    }
  }

  const focusCompactTarget: Attachment<HTMLElement> = (element) => {
    element.addEventListener('pointerdown', handleCompactPointer);
    return () => element.removeEventListener('pointerdown', handleCompactPointer);
  };
</script>

{#snippet leadingIcon()}
  <span class="cinder-search-field__leading" aria-hidden="true">
    <Search class="cinder-search-field__icon" aria-hidden="true" />
  </span>
{/snippet}

{#snippet trailingContent()}
  <button
    type="button"
    class="cinder-search-field__clear"
    aria-label="Clear search"
    tabindex={hasValue && !clearInert ? 0 : -1}
    hidden={!hasValue}
    disabled={clearInert}
    onclick={handleClear}
  >
    <X class="cinder-search-field__icon" aria-hidden="true" />
  </button>

  {#if shortcut}
    <kbd class="cinder-search-field__shortcut" aria-hidden="true">{shortcut}</kbd>
  {/if}
{/snippet}

<div
  class={classNames('cinder-search-field', customClassName)}
  data-cinder-compact-touch={compactTouch ? '' : undefined}
  data-disabled={resolvedDisabled ? '' : undefined}
  data-invalid={isInvalid ? '' : undefined}
  {@attach focusCompactTarget}
>
  <Input
    {...rest}
    id={resolvedId}
    bind:value
    {placeholder}
    {appearance}
    {size}
    {readonly}
    type="search"
    class="cinder-search-field__input"
    disabled={resolvedDisabled}
    required={resolvedRequired}
    aria-invalid={resolvedAriaInvalid}
    oninput={handleInput}
    onkeydown={handleKeyDown}
    {inputAttachment}
    leading={leadingIcon}
    trailing={trailingContent}
    trailingInteractive
  />
</div>
