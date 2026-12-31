<script lang="ts" module>
  export type { SegmentedControlProps } from './segmented-control.types.ts';
</script>

<script lang="ts" generics="T extends string = string">
  import { onMount, tick, untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { SvelteSet } from 'svelte/reactivity';

  import {
    ariaInvalid,
    composeDescribedBy,
    describeId,
    errorId as buildErrorId,
  } from '@lostgradient/foundation/_internal/field-control.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import {
    UNHYDRATED_ATTRIBUTE,
    unhydratedElement,
  } from '@lostgradient/foundation/_internal/unhydrated-element.ts';
  import { scrollEdgeFade } from '@lostgradient/foundation/utilities/attachments.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import NativeSelect from '@lostgradient/select/components/select/native-select.svelte';

  import {
    SegmentedControlController,
    setSegmentedControlContext,
    type SegmentedControlContextValue,
  } from './segmented-control-state.svelte.ts';
  import type { SegmentedControlProps } from './segmented-control.types.ts';
  import '@lostgradient/form-field/components/form-field/form-field.css';
  import '@lostgradient/foundation/components/_scroll-edge-fade.css';
  import '@lostgradient/radio-group/components/radio-group/radio-indicator.css';
  import './segmented-control.css';

  let {
    id,
    value = $bindable<T | SvelteSet<T> | undefined>(),
    label,
    name,
    labelVisible = true,
    description,
    note,
    error,
    errorAction,
    disabled = false,
    size = 'md',
    density,
    spacing = 'default',
    orientation = 'horizontal',
    detached = false,
    fullWidth = false,
    divided = true,
    variant = 'radiogroup',
    selectionMode = 'single',
    selectionRequired = true,
    overflow = 'scroll',
    class: customClassName,
    onValueChange,
    children,
    ...rest
  }: SegmentedControlProps<T> = $props();
  let resetSyncTimeout: ReturnType<typeof setTimeout> | undefined;
  const initialSingleValue = untrack(() => (typeof value === 'string' ? value : undefined));
  const initialMultipleValues = untrack(() =>
    selectionMode === 'multiple' && value instanceof SvelteSet ? Array.from(value) : undefined,
  );
  const effectiveVariant = $derived(
    selectionMode === 'multiple' && variant !== 'radiogroup' ? 'radiogroup' : variant,
  );
  const rendersNavigation = $derived(effectiveVariant === 'navigation');
  // A tab list picks a panel and a navigation a place, so neither has a value to submit.
  const choiceName = $derived(effectiveVariant === 'radiogroup' ? name || undefined : undefined);

  /** False in the server HTML and until mount. */
  let mounted = $state(false);
  // What a person changed before the script arrived, read before the template writes its own state
  // over the native inputs. An input nobody touched says nothing: the client's value stands.
  const servedStrip = untrack(() => unhydratedElement(id, 'div'));
  const changedBeforeMount = untrack(() =>
    Array.from(
      servedStrip?.querySelectorAll<HTMLInputElement>('.cinder-segmented-control-native') ?? [],
    )
      .filter((input) => input.checked !== input.defaultChecked)
      .map((input) => ({ value: input.value, checked: input.checked })),
  );

  // `overflow="select"` applies to a single-choice radio group: a tab list and a navigation are
  // places, and a multiple selection is many values, which a Select does not hold. Such a control
  // shows a Select when its segments do not fit, and never stacks.
  const overflowsToSelect = $derived(
    overflow === 'select' && selectionMode === 'single' && effectiveVariant === 'radiogroup',
  );
  let containerElement: HTMLDivElement | undefined = $state();
  let stripElement = $state<HTMLElement | null>(null);
  /**
   * Whether the segments are wider than the room the control has, so a Select stands in for them.
   * It is measured from the strip's own width, which does not change with what is shown (the strip
   * stays in the document, hidden, while the Select shows), against the room of the container's
   * parent, so showing the Select cannot make the strip fit again and flip the control back.
   */
  let overflowing = $state(false);

  /**
   * The nearest ancestor that has a box. A `display: contents` parent draws none, so its
   * `clientWidth` is 0 and the room it offers cannot be read; the room is the first ancestor above
   * it that does.
   */
  function boxParentOf(element: HTMLElement): HTMLElement | null {
    let parent = element.parentElement;
    while (parent !== null && getComputedStyle(parent).display === 'contents') {
      parent = parent.parentElement;
    }
    return parent;
  }

  $effect(() => {
    const container = containerElement;
    const strip = stripElement;
    if (!overflowsToSelect || container === undefined || strip === null) {
      overflowing = false;
      return;
    }
    const parent = boxParentOf(container);
    const measure = () => {
      const available = parent?.clientWidth ?? 0;
      const natural = strip.offsetWidth;
      overflowing = available > 0 && natural > available;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    if (parent) observer.observe(parent);
    return () => observer.disconnect();
  });

  // A horizontal control whose options do not fit the room it has falls back to a stacked radio
  // list, one option per row, instead of clipping the last one (COR-2448 AC3). While stacked the
  // options' sideways extent cannot be measured, so the width they needed is remembered from the
  // moment they overflowed and compared with the room as it changes.
  let stacked = $state(false);
  let stackedNeed = 0;
  // What the parent's width exceeded the control's own by when it overflowed.
  let stackedSlack = 0;
  let measureRequest = $state(0);
  const effectiveOrientation = $derived(stacked ? 'vertical' : orientation);

  $effect(() => {
    void measureRequest;
    const wasStacked = stacked;
    const container = containerElement;
    // A toolbar is one row and owns its own overflow, so a toolbar-density control never stacks:
    // three radio rows would make the bar three rows tall. A control that overflows to a Select
    // shows the Select instead.
    if (
      container === undefined ||
      orientation !== 'horizontal' ||
      density === 'toolbar' ||
      overflowsToSelect
    ) {
      if (wasStacked) stacked = false;
      return;
    }
    untrack(() => {
      const room = boxParentOf(container)?.clientWidth ?? 0;
      // No layout (hidden, or a DOM that draws nothing) measures nothing and keeps what is drawn.
      if (room <= 0) return;
      if (wasStacked) {
        // The control can be as wide as the parent less what the parent keeps for itself (its
        // padding, which `clientWidth` includes), so the judgement mirrors the one that stacked it:
        // the options against the width the control itself would have. Judging by the parent's
        // whole width un-stacked a control the next pass stacked again, and the effect never
        // settled.
        if (stackedNeed > 0 && room - stackedSlack + 1 >= stackedNeed) stacked = false;
        return;
      }
      if (container.scrollWidth - container.clientWidth > 1) {
        stackedNeed = container.scrollWidth;
        stackedSlack = room - container.clientWidth;
        stacked = true;
      }
    });
  });

  // The room the control has, the options' text, and fonts that finish loading all change what
  // fits without the options themselves changing.
  const measureRoom: Attachment<HTMLDivElement> = (node) => {
    containerElement = node;
    const request = (): void => {
      measureRequest += 1;
    };
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(request);
    resizeObserver?.observe(node);
    const boxParent = boxParentOf(node);
    if (boxParent) resizeObserver?.observe(boxParent);
    const mutationObserver =
      typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(request);
    mutationObserver?.observe(node, { childList: true, subtree: true, characterData: true });
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    fonts?.addEventListener('loadingdone', request);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      fonts?.removeEventListener('loadingdone', request);
      containerElement = undefined;
    };
  };

  // COR-3604: a scrolling control fades each end that hides options (`_scroll-edge-fade.css`), and
  // the chosen or focused option is scrolled clear of the fade. Only the container moves:
  // `scrollIntoView` would scroll the page too.
  const edgeFade = scrollEdgeFade('inline');
  const CHOSEN_OPTION =
    '.cinder-segmented-control-option:is([data-cinder-selected], [data-cinder-current], [data-cinder-pressed])';

  /** The option that holds the focus: itself, or the label around a focused native input. */
  const optionOf = (focused: Element | null): Element | null =>
    focused?.closest('.cinder-segmented-control-option') ?? focused;

  const keepOptionClear: Attachment<HTMLDivElement> = (node) => {
    const reveal = (option: Element | null): void => {
      if (option === null) return;
      const style = getComputedStyle(node);
      const frame = node.getBoundingClientRect();
      const box = option.getBoundingClientRect();
      // The scroll padding is the fade and the ring, the same room focus scrolling keeps.
      const low = frame.left + (Number.parseFloat(style.scrollPaddingLeft) || 0);
      const high = frame.right - (Number.parseFloat(style.scrollPaddingRight) || 0);
      let distance = 0;
      if (box.left < low) distance = box.left - low;
      else if (box.right > high) distance = box.right - high;
      if (distance !== 0) node.scrollBy({ left: distance, behavior: 'instant' });
    };
    const revealCurrent = (): void => {
      reveal(optionOf(node.querySelector(':focus-visible')) ?? node.querySelector(CHOSEN_OPTION));
    };
    // Only for the keyboard: moving an option between a pointer's press and release loses the click.
    const onFocus = (event: FocusEvent): void => {
      const target = event.target as Element;
      if (target.matches(':focus-visible')) reveal(optionOf(target));
    };
    node.addEventListener('focusin', onFocus);
    // The first observation is the first layout; a narrower room or a late font comes after.
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(revealCurrent);
    resizeObserver?.observe(node);
    for (const child of node.children) resizeObserver?.observe(child);
    const mutationObserver =
      typeof MutationObserver === 'undefined'
        ? undefined
        : new MutationObserver((records) => {
            for (const record of records) {
              const target = record.target as Element;
              if (target.matches(CHOSEN_OPTION)) reveal(target);
            }
          });
    mutationObserver?.observe(node, {
      subtree: true,
      attributeFilter: ['data-cinder-selected', 'data-cinder-current', 'data-cinder-pressed'],
    });
    return () => {
      node.removeEventListener('focusin', onFocus);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  };

  const controller = new SegmentedControlController({
    selectionMode: () => selectionMode,
    variant: () => effectiveVariant,
    orientation: () => orientation,
    controlDisabled: () => disabled,
    selectionRequired: () => selectionRequired,
    getValue: () => value as string | SvelteSet<string> | undefined,
    setValue: (next) => {
      value = next as T | SvelteSet<T> | undefined;
    },
    onChange: (selected) => onValueChange?.(selected as T),
  });

  const contextValue: SegmentedControlContextValue = {
    get selectionMode() {
      return selectionMode;
    },
    get variant() {
      return effectiveVariant;
    },
    get controlDisabled() {
      return disabled;
    },
    get stacked() {
      return stacked;
    },
    get choiceName() {
      return choiceName;
    },
    get mounted() {
      return mounted;
    },
    register: (registration) => controller.register(registration),
    isSelected: (segmentValue) => controller.isSelected(segmentValue),
    isFocusable: (segmentValue) => controller.isFocusable(segmentValue),
    isInitiallySelected: (segmentValue) =>
      selectionMode === 'multiple'
        ? (initialMultipleValues?.includes(segmentValue as T) ?? false)
        : initialSingleValue === segmentValue,
    toggle: (segmentValue) => {
      controller.toggle(segmentValue);
      if (choiceName !== undefined) void restoreInputs();
    },
  };

  setSegmentedControlContext(contextValue);

  /** The state may be the same as before a choice, when the page refuses it. */
  async function restoreInputs(): Promise<void> {
    await tick();
    controller.restoreInputs();
  }

  // Runs after every segment has registered.
  onMount(() => {
    mounted = true;
    if (changedBeforeMount.length === 0) return;
    if (selectionMode !== 'multiple') {
      const chosen = changedBeforeMount.find((change) => change.checked)?.value;
      if (chosen !== undefined && !controller.isSelected(chosen)) controller.toggle(chosen);
      return;
    }
    const added = changedBeforeMount.filter((change) => change.checked);
    if (!(value instanceof SvelteSet)) {
      if (added.length > 0) value = new SvelteSet(added.map((change) => change.value as T));
      return;
    }
    for (const change of changedBeforeMount) {
      if (change.checked) value.add(change.value as T);
      else value.delete(change.value as T);
    }
  });

  // What the Select shows when the segments do not fit: the same options, read from the segments.
  const selectOptions = $derived(
    controller.segments.map((segment) => ({
      value: segment.value,
      label: segment.node.textContent?.trim() || segment.value,
      disabled: segment.disabled,
    })),
  );
  const selectedValue = $derived(typeof value === 'string' ? value : undefined);

  // See documentation/decisions/segmented-control-tablist-variant.md for why tablist remains a SegmentedControl variant.
  const groupRole = $derived(
    selectionMode === 'multiple'
      ? 'group'
      : variant === 'navigation'
        ? undefined
        : variant === 'tablist'
          ? 'tablist'
          : 'radiogroup',
  );

  // When density="toolbar" is requested it resolves to the compact `sm` visual
  // size — explicit `size` values are ignored while toolbar density is on so
  // toolbars line up with sibling toolbar controls. `data-cinder-size` reflects
  // this resolved size; raw requested `size` is not surfaced through the DOM.
  const effectiveSize = $derived(density === 'toolbar' ? 'sm' : size);
  const selectedValues = $derived(
    selectionMode === 'multiple'
      ? value instanceof SvelteSet
        ? Array.from(value as SvelteSet<T>)
        : []
      : typeof value === 'string'
        ? [value]
        : [],
  );

  const valuesWithoutOption = $derived(
    selectedValues.filter(
      (selected) => !controller.segments.some((segment) => segment.value === selected),
    ),
  );

  function resetToInitialValue(event: Event): void {
    if (resetSyncTimeout !== undefined) clearTimeout(resetSyncTimeout);
    resetSyncTimeout = setTimeout(() => {
      resetSyncTimeout = undefined;
      if (event.defaultPrevented) return;
      if (selectionMode === 'multiple') {
        value =
          initialMultipleValues === undefined
            ? undefined
            : new SvelteSet(initialMultipleValues as T[]);
      } else {
        value = initialSingleValue as T | undefined;
      }
      void restoreInputs();
    }, 0);
  }

  $effect(() => {
    if (choiceName === undefined || stripElement === null) return;
    const form = stripElement.closest('form');
    form?.addEventListener('reset', resetToInitialValue);
    return () => {
      form?.removeEventListener('reset', resetToInitialValue);
      if (resetSyncTimeout !== undefined) {
        clearTimeout(resetSyncTimeout);
        resetSyncTimeout = undefined;
      }
    };
  });

  // A description, a note or an error is drawn by the shared form-field frame under the control, so
  // it reads as RadioGroup's and Input's do. The frame's id is its own: the group keeps `id`.
  const frameId = $derived(`${id}-field`);
  const hasMessage = $derived(!!description || !!note || !!error);
  const describedBy = $derived(
    hasMessage
      ? composeDescribedBy(
          describeId(frameId, !!description),
          note ? `${frameId}-note` : undefined,
          buildErrorId(frameId, !!error),
        )
      : undefined,
  );
</script>

{#snippet body()}
  <div
    class="cinder-segmented-control-container"
    data-cinder-overflowing={overflowing ? '' : undefined}
    data-cinder-stacked={stacked ? '' : undefined}
    {@attach measureRoom}
    {@attach overflowing ? undefined : edgeFade}
    {@attach keepOptionClear}
  >
    {#if overflowing}
      <NativeSelect
        id={`${id}-select`}
        {label}
        {labelVisible}
        {disabled}
        size={effectiveSize}
        options={selectOptions}
        {...selectedValue === undefined ? {} : { value: selectedValue }}
        onValueChange={(next) => controller.toggle(next)}
      />
    {:else}
      <span
        id={`${id}-label`}
        class={classNames('cinder-segmented-control-label', !labelVisible && 'cinder-sr-only')}
      >
        {label}
      </span>
    {/if}
    {#if rendersNavigation}
      <nav
        {...rest}
        {id}
        role={effectiveVariant === 'navigation' ? 'navigation' : undefined}
        aria-labelledby={`${id}-label`}
        data-cinder-orientation={effectiveOrientation}
        data-cinder-size={effectiveSize}
        data-cinder-density={density === 'toolbar' ? 'toolbar' : undefined}
        data-cinder-spacing={spacing}
        data-cinder-selection-mode={selectionMode}
        data-cinder-detached={detached ? '' : undefined}
        data-cinder-divided={divided ? undefined : 'false'}
        data-cinder-full-width={fullWidth ? '' : undefined}
        data-cinder-variant={effectiveVariant}
        class={classNames('cinder-segmented-control', customClassName)}
      >
        {@render children()}
      </nav>
    {:else}
      <div
        {...rest}
        {id}
        bind:this={stripElement}
        role={groupRole}
        aria-hidden={overflowing ? 'true' : undefined}
        inert={overflowing ? true : undefined}
        data-cinder-measuring={overflowing ? '' : undefined}
        aria-labelledby={`${id}-label`}
        aria-disabled={disabled ? 'true' : undefined}
        {...{ [UNHYDRATED_ATTRIBUTE]: mounted || choiceName === undefined ? undefined : '' }}
        {...describedBy === undefined ? {} : { 'aria-describedby': describedBy }}
        {...error ? { 'aria-invalid': ariaInvalid(true) } : {}}
        aria-orientation={selectionMode === 'single' ? effectiveOrientation : undefined}
        data-cinder-orientation={effectiveOrientation}
        data-cinder-size={effectiveSize}
        data-cinder-density={density === 'toolbar' ? 'toolbar' : undefined}
        data-cinder-spacing={spacing}
        data-cinder-selection-mode={selectionMode}
        data-cinder-detached={detached ? '' : undefined}
        data-cinder-divided={divided ? undefined : 'false'}
        data-cinder-full-width={fullWidth ? '' : undefined}
        data-cinder-variant={effectiveVariant}
        class={classNames('cinder-segmented-control', customClassName)}
        onkeydown={(event) => controller.handleKeydown(event)}
      >
        {@render children()}
      </div>
    {/if}
    <!-- Each option's native input submits it. A chosen value that no option holds has none. -->
    {#if choiceName !== undefined && mounted}
      {#each valuesWithoutOption as selectedValue (selectedValue)}
        <input type="hidden" name={choiceName} value={selectedValue} {disabled} />
      {/each}
    {/if}
  </div>
{/snippet}

{#if hasMessage}
  <FormFieldFrame
    id={frameId}
    class="cinder-segmented-control-field"
    {description}
    {note}
    {error}
    {errorAction}
    {disabled}
    control={body}
  />
{:else}
  {@render body()}
{/if}
