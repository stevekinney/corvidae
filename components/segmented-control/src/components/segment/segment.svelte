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
  // A chosen option that is disabled still submits with no script, so its input stays enabled. A
  // disabled control submits nothing.
  const lockedChoice = $derived(effectiveDisabled && isSelected);
  // A checkbox of a multiple choice is inert then. A radio is not: it is its group's one tab stop.
  const heldInert = $derived(lockedChoice && multiple);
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

  /** A named choice is a `<label>` over a native input, which a page with no script can change. */
  function handleChoiceClick(event: MouseEvent): void {
    // Which also stops the label forwarding its click to its input.
    event.preventDefault();
    context.toggle(buttonValue);
  }

  // A button answers Enter and Space itself. A link answers only Enter, and only with an `href`,
  // and a label answers neither.
  let spacePressed = false;

  function handleKeydown(event: KeyboardEvent & { currentTarget: HTMLElement }): void {
    (elementAttributes.onkeydown as ((event: KeyboardEvent) => void) | undefined)?.(event);
    if (event.defaultPrevented) return;
    if (event.key === ' ') {
      event.preventDefault();
      spacePressed = true;
    } else if (event.key === 'Enter' && (role !== 'tab' || tabHref === undefined)) {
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
       is the button. It is decoration; the option's aria-checked carries the state. -->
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
  <!-- Until mount the native input is the control. After it the label takes the role and states,
       and the input is inert. Its selected looks are drawn from the input until then. -->
  <!-- svelte-ignore a11y_no_noninteractive_element_to_interactive_role, a11y_no_noninteractive_tabindex (the mounted label is the control, with the role and tab stop its button had) -->
  <label
    {...elementAttributes}
    role={context.mounted ? (multiple ? 'button' : 'radio') : undefined}
    data-cinder-segment-value={buttonValue}
    aria-checked={context.mounted && !multiple ? isSelected : undefined}
    aria-pressed={context.mounted && multiple ? isSelected : undefined}
    aria-disabled={effectiveDisabled ? 'true' : undefined}
    title={reason ?? elementAttributes.title}
    tabindex={context.mounted ? (isFocusable ? 0 : -1) : undefined}
    class={classNames('cinder-segmented-control-option', customClassName)}
    data-cinder-unhydrated={context.mounted ? undefined : ''}
    data-cinder-selected={context.mounted && isSelected ? '' : undefined}
    data-cinder-pressed={context.mounted && multiple && isSelected ? '' : undefined}
    onclick={handleChoiceClick}
    onkeydown={handleKeydown}
    onkeyup={handleKeyup}
    {@attach registerSegment}
  >
    <input
      type={multiple ? 'checkbox' : 'radio'}
      class="cinder-segmented-control-native cinder-sr-only"
      name={context.mounted ? undefined : context.choiceName}
      value={buttonValue}
      checked={isSelected}
      disabled={context.controlDisabled || (effectiveDisabled && !lockedChoice)}
      inert={context.mounted || heldInert}
      aria-hidden={context.mounted ? 'true' : undefined}
      tabindex={context.mounted || heldInert ? -1 : undefined}
    />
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
