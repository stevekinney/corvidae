<script lang="ts" module>
  export type { SegmentProps } from './segment.types.ts';
</script>

<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import type { HTMLAttributes } from 'svelte/elements';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { getSegmentedControlContext } from '../segmented-control/segmented-control-state.svelte.ts';
  import type { SegmentProps } from './segment.types.ts';

  let {
    value,
    href,
    download,
    target,
    rel,
    current = false,
    currentToken = 'page',
    disabled = false,
    disabledReason,
    controls,
    count,
    leading,
    trailing,
    children,
    class: customClassName,
    onclick,
    ...rest
  }: SegmentProps = $props();

  const context = getSegmentedControlContext();

  const buttonValue = $derived(value ?? href ?? '');

  // Zero is a real count ("Running 0"), so only a missing or non-finite number hides it.
  const countPending = $derived(count === 'pending');
  const countValue = $derived(
    typeof count === 'number' && Number.isFinite(count)
      ? Math.max(0, Math.trunc(count))
      : undefined,
  );

  /** A named choice's native input. */
  let choiceInput = $state<HTMLInputElement | null>(null);

  const registerSegment: Attachment<HTMLElement> = (node) => {
    // Attachments run inside a tracked effect. Wrap the call to register() in
    // `untrack` so the controller's mutation of its internal state does not
    // re-arm this attachment, which would otherwise unregister + re-register
    // on every render and starve the reactivity graph. The registration
    // object exposes props via getters so prop changes flow live to consumers
    // without needing to re-register.
    return untrack(() =>
      context.register({
        node,
        get input() {
          return choiceInput;
        },
        get value() {
          return buttonValue;
        },
        get disabled() {
          return disabled || context.controlDisabled;
        },
        get controls() {
          return controls;
        },
      }),
    );
  };

  const isSelected = $derived(context.isSelected(buttonValue));
  const isFocusable = $derived(context.isFocusable(buttonValue));
  const effectiveDisabled = $derived(disabled || context.controlDisabled);
  const isNavigationItem = $derived(context.variant === 'navigation');
  const reason = $derived(effectiveDisabled && disabledReason ? disabledReason : undefined);
  const anchorDisabled = $derived(effectiveDisabled || href === undefined);
  const elementAttributes = $derived(rest as Omit<HTMLAttributes<HTMLElement>, 'class'>);
  const anchorTabindex = $derived(anchorDisabled ? -1 : elementAttributes.tabindex);

  const role = $derived(
    context.selectionMode === 'multiple'
      ? undefined
      : context.variant === 'tablist'
        ? 'tab'
        : 'radio',
  );

  const multiple = $derived(context.selectionMode === 'multiple');
  // A chosen option that is disabled still submits; a disabled control submits nothing. A radio
  // stays enabled for that, since it is its group's one tab stop and a click on it changes nothing.
  // A checkbox a click would change, so it is disabled and a hidden input submits for it.
  const lockedChoice = $derived(disabled && !context.controlDisabled && isSelected);
  /** A tab is a link to its panel, so a page with no script reaches it. */
  const tabHref = $derived(
    controls !== undefined && !effectiveDisabled ? `#${controls}` : undefined,
  );

  /** Whether the address names `id`, read as the browser reads a fragment. */
  function isAddressed(id: string): boolean {
    const fragment = window.location.hash.slice(1);
    if (fragment === id) return true;
    try {
      return decodeURIComponent(fragment) === id;
    } catch {
      return false;
    }
  }

  onMount(() => {
    // A person who followed a tab's link before this mounted stays on that tab.
    if (role !== 'tab' || controls === undefined || !isAddressed(controls)) return;
    if (!context.isSelected(buttonValue)) context.toggle(buttonValue);
  });

  function handleTabClick(event: MouseEvent): void {
    // A modified click opens the link elsewhere.
    const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
    if (tabHref !== undefined && (modified || event.button !== 0)) return;
    event.preventDefault();
    context.toggle(buttonValue);
  }

  // A named choice is a native radio or checkbox in its `<label>`, before the script and after it.
  // The attributes that say something about the control, or act on its focus, go to that input; the
  // rest stay on the label, which is the option a page styles.
  const goesToInput = (attribute: string): boolean =>
    attribute.startsWith('aria-') ||
    ['autofocus', 'onblur', 'onfocus', 'title'].includes(attribute);
  const inputAttributes = $derived(
    Object.fromEntries(Object.entries(elementAttributes).filter(([key]) => goesToInput(key))),
  );
  const labelAttributes = $derived(
    Object.fromEntries(Object.entries(elementAttributes).filter(([key]) => !goesToInput(key))),
  );

  /** A native input changed: the choice follows, unless the state already says the same. */
  function handleChoiceChange(event: Event & { currentTarget: HTMLInputElement }): void {
    if (event.currentTarget.checked !== isSelected) context.toggle(buttonValue);
  }

  /** A click on the chosen radio changes nothing in the browser, but may clear the choice. */
  function handleChoiceClick(): void {
    if (!multiple && isSelected) context.toggle(buttonValue);
  }

  /** Enter chooses, as it does on a button, and never submits the form around the control. */
  function handleChoiceKeydown(event: KeyboardEvent & { currentTarget: HTMLElement }): void {
    (elementAttributes.onkeydown as ((event: KeyboardEvent) => void) | undefined)?.(event);
    if (event.defaultPrevented || event.key !== 'Enter') return;
    event.preventDefault();
    choiceInput?.click();
  }

  // A link answers only Enter, and only with an `href`.
  let spacePressed = false;

  function handleKeydown(event: KeyboardEvent & { currentTarget: HTMLElement }): void {
    (elementAttributes.onkeydown as ((event: KeyboardEvent) => void) | undefined)?.(event);
    if (event.defaultPrevented) return;
    if (event.key === ' ') {
      event.preventDefault();
      spacePressed = true;
    } else if (event.key === 'Enter' && tabHref === undefined) {
      event.preventDefault();
      event.currentTarget.click();
    }
  }

  function handleKeyup(event: KeyboardEvent & { currentTarget: HTMLElement }): void {
    (elementAttributes.onkeyup as ((event: KeyboardEvent) => void) | undefined)?.(event);
    if (event.key !== ' ' || !spacePressed) return;
    spacePressed = false;
    if (!event.defaultPrevented) event.currentTarget.click();
  }

  function handleAnchorClick(event: MouseEvent): void {
    if (anchorDisabled) {
      event.preventDefault();
      return;
    }
    (onclick as ((event: MouseEvent) => void) | undefined)?.(event);
  }
</script>

{#snippet content()}
  {#if context.stacked && role === 'radio'}
    <!-- A stacked option is a radio row: the radio Radio draws, on a span because the option itself
       is the button. It is decoration; the control under it carries the state. -->
    <span class="cinder-radio-row__control" aria-hidden="true">
      <span class="cinder-radio" data-cinder-checked={isSelected ? '' : undefined}></span>
      <span class="cinder-radio-row__indicator"></span>
    </span>
  {/if}
  {#if leading}
    <span class="cinder-segmented-control-option-icon" aria-hidden="true">
      {@render leading()}
    </span>
  {/if}
  <!-- children: Snippet is required in TypeScript but the optional-chain is a
     JS-caller safety net. Segment requires SegmentedControl's group context to
     render so it can't be tested standalone; the guard is verified at code level. -->
  <!-- The count follows the label with no whitespace between them. Its comma is hidden by a
     zero-size inline box, not by `cinder-sr-only`: an absolutely positioned node is blockified,
     and a browser puts a space around a block when it builds a name from content, which would
     read "Waiting on you , 2". -->
  {@render children?.()}{#if countPending}<span
      class="cinder-segmented-control-option-count"
      data-cinder-count-pending=""
      ><span class="cinder-segmented-control-option-count-separator">, loading</span><span
        aria-hidden="true">–</span
      ></span
    >{:else if countValue !== undefined}<span class="cinder-segmented-control-option-count"
      ><span class="cinder-segmented-control-option-count-separator">, </span>{countValue}</span
    >{/if}
  {#if trailing}
    <span class="cinder-segmented-control-option-trailing" aria-hidden="true">
      {@render trailing()}
    </span>
  {/if}
{/snippet}

{#if isNavigationItem}
  <a
    {...elementAttributes}
    href={anchorDisabled ? undefined : href}
    {download}
    {target}
    {rel}
    data-cinder-segment-value={buttonValue}
    aria-current={current ? currentToken : undefined}
    aria-disabled={anchorDisabled ? 'true' : undefined}
    title={reason ?? elementAttributes.title}
    tabindex={anchorTabindex}
    class={classNames('cinder-segmented-control-option', customClassName)}
    data-cinder-current={current ? '' : undefined}
    onclick={handleAnchorClick}
  >
    {@render content()}
  </a>
{:else if role === 'tab'}
  <a
    {...elementAttributes}
    href={tabHref}
    {role}
    draggable="false"
    data-cinder-segment-value={buttonValue}
    aria-selected={isSelected}
    aria-controls={controls}
    aria-disabled={effectiveDisabled ? 'true' : undefined}
    title={reason ?? elementAttributes.title}
    tabindex={context.mounted ? (isFocusable ? 0 : -1) : undefined}
    class={classNames('cinder-segmented-control-option', customClassName)}
    data-cinder-selected={isSelected ? '' : undefined}
    onclick={handleTabClick}
    onkeydown={handleKeydown}
    onkeyup={handleKeyup}
    {@attach registerSegment}
  >
    {@render content()}
  </a>
{:else if context.choiceName !== undefined}
  <!-- The native input is the control, with its role, state and focus. It lies over the whole label
       unseen; the label draws the option, from the input until mount and from its own attributes
       after it. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (the key comes from the input inside) -->
  <label
    {...labelAttributes}
    data-cinder-segment-value={buttonValue}
    aria-disabled={effectiveDisabled ? 'true' : undefined}
    class={classNames('cinder-segmented-control-option', customClassName)}
    data-cinder-unhydrated={context.mounted ? undefined : ''}
    data-cinder-selected={context.mounted && isSelected ? '' : undefined}
    data-cinder-pressed={context.mounted && multiple && isSelected ? '' : undefined}
    onkeydown={handleChoiceKeydown}
    {@attach registerSegment}
  >
    <input
      {...inputAttributes}
      bind:this={choiceInput}
      type={multiple ? 'checkbox' : 'radio'}
      class="cinder-segmented-control-native"
      name={context.choiceName}
      value={buttonValue}
      checked={isSelected}
      defaultChecked={context.isInitiallySelected(buttonValue)}
      disabled={effectiveDisabled && !(lockedChoice && !multiple)}
      aria-disabled={effectiveDisabled ? 'true' : undefined}
      title={reason ?? elementAttributes.title}
      onclick={handleChoiceClick}
      onchange={handleChoiceChange}
    />
    {#if lockedChoice && multiple}
      <input type="hidden" name={context.choiceName} value={buttonValue} />
    {/if}
    {@render content()}
  </label>
{:else}
  <button
    {...elementAttributes}
    type="button"
    {role}
    data-cinder-segment-value={buttonValue}
    aria-checked={role === 'radio' ? isSelected : undefined}
    aria-pressed={context.selectionMode === 'multiple' ? isSelected : undefined}
    aria-disabled={effectiveDisabled ? 'true' : undefined}
    title={reason ?? elementAttributes.title}
    disabled={context.selectionMode === 'multiple' ? effectiveDisabled : undefined}
    tabindex={isFocusable ? 0 : -1}
    class={classNames('cinder-segmented-control-option', customClassName)}
    data-cinder-selected={isSelected ? '' : undefined}
    data-cinder-pressed={context.selectionMode === 'multiple' && isSelected ? '' : undefined}
    onclick={() => context.toggle(buttonValue)}
    {@attach registerSegment}
  >
    {@render content()}
  </button>
{/if}
