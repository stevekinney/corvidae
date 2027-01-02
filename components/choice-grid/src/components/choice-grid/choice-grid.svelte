<script lang="ts" module>
  export type {
    ChoiceGridColumns,
    ChoiceGridContext,
    ChoiceGridItemState,
    ChoiceGridProps,
    ChoiceGridSize,
    ChoiceGridVariant,
  } from './choice-grid.types.ts';
</script>

<script lang="ts">
  import type { ChoiceGridProps } from './choice-grid.types.ts';
  import { setChoiceGridContext } from './choice-grid-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import {
    createSingleSelection,
    createMultiSelection,
  } from '@lostgradient/foundation/_internal/collection.ts';
  import { handleRovingKeydown } from '@lostgradient/foundation/utilities/roving-tabindex.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { default as Grid } from '@lostgradient/grid/components/grid/index.ts';
  import '../choice-grid-item/choice-grid-item.css';
  import './choice-grid.css';

  let {
    value = $bindable(null),
    values = $bindable([]),
    multiple = false,
    columns = 'responsive',
    size,
    variant = 'tile',
    // The responsive default depends on `size`: a compact grid needs a
    // smaller minimum column before consumers have a reason to override it
    // (COR-330). An explicit `minColumnWidth` always wins over either default.
    minColumnWidth = size === 'sm' ? '6rem' : '10rem',
    ariaLabel,
    ariaLabelledby,
    disabled = false,
    onValueChange,
    onValuesChange,
    onActivate,
    class: className,
    children,
    ...rest
  }: ChoiceGridProps = $props();

  // Registry of items keyed by value. Insertion order determines navigation
  // order (linear roving through the visual grid). `disabled` is tracked so both
  // the roving-tabindex computation and arrow-key navigation skip disabled items.
  type RegisteredItem = { element: HTMLElement; disabled: boolean };
  const items: Map<string, RegisteredItem> = new Map();
  let version = $state(0);
  let focusedAction = $state<string | null>(null);
  const explicitActivation = $derived(onActivate !== undefined);

  const singleSelection = $derived(
    createSingleSelection(
      () => value ?? null,
      (next) => {
        if (value === next) return;
        value = next;
        onValueChange?.(next);
      },
    ),
  );

  const multiSelection = $derived(
    createMultiSelection(
      () => values,
      (next) => {
        values = next;
        onValuesChange?.(next);
      },
    ),
  );

  function isSelected(candidate: string): boolean {
    if (explicitActivation) return false;
    if (multiple) {
      return multiSelection.isSelected(candidate);
    }
    return singleSelection.isSelected(candidate);
  }

  function select(candidate: string): void {
    // Refuse to activate when the grid is disabled OR the specific item is
    // disabled — items forward keydown unconditionally (so navigation isn't
    // trapped), which means Space/Enter can reach here for a disabled item.
    if (isItemDisabled(candidate)) return;
    if (onActivate) {
      focusedAction = candidate;
      onActivate(candidate);
      return;
    }
    if (multiple) {
      multiSelection.toggle(candidate);
    } else {
      singleSelection.select(candidate);
    }
  }

  function isItemDisabled(candidate: string): boolean {
    if (disabled) return true;
    return items.get(candidate)?.disabled ?? false;
  }

  // Item values ordered by their RENDERED DOM position, not Map-insertion order.
  // Reordering keyed `{#each}` children reorders the DOM without re-registering,
  // so roving navigation and the default tabindex target must follow the visual
  // order — otherwise focus moves along the wrong sequence.
  function orderedKeys(): string[] {
    const entries = [...items.entries()];
    entries.sort(([, a], [, b]) => {
      const position = a.element.compareDocumentPosition(b.element);
      if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
      if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return 0;
    });
    return entries.map(([key]) => key);
  }

  // The single ENABLED value that should hold `tabindex="0"`. Disabled items are
  // never focusable: prefer the (enabled) selected value, else the first enabled
  // registered item. Returns null when every item is disabled.
  const focusableValue = $derived.by(() => {
    void version;
    void value;
    void values;
    const ordered = orderedKeys();
    if (ordered.length === 0) return null;

    if (explicitActivation) {
      if (focusedAction !== null && items.has(focusedAction) && !isItemDisabled(focusedAction)) {
        return focusedAction;
      }
      return ordered.find((key) => !isItemDisabled(key)) ?? null;
    }

    if (!multiple && value !== null && value !== undefined) {
      if (items.has(value) && !isItemDisabled(value)) return value;
    }
    if (multiple && values.length > 0) {
      for (const selected of values) {
        if (items.has(selected) && !isItemDisabled(selected)) return selected;
      }
    }
    // First enabled item in DOM order.
    for (const key of ordered) {
      if (!isItemDisabled(key)) return key;
    }
    return null;
  });

  function isFocusable(candidate: string): boolean {
    // Subscribe to reactive inputs so this stays current inside $derived.
    void version;
    void value;
    void values;
    return focusableValue === candidate;
  }

  function register(itemValue: string, element: HTMLElement, itemDisabled: boolean): void {
    items.set(itemValue, { element, disabled: itemDisabled });
    version += 1;
  }

  function setItemDisabled(itemValue: string, itemDisabled: boolean): void {
    const existing = items.get(itemValue);
    if (existing && existing.disabled !== itemDisabled) {
      items.set(itemValue, { element: existing.element, disabled: itemDisabled });
      version += 1;
    }
  }

  function unregister(itemValue: string): void {
    if (items.delete(itemValue)) {
      version += 1;
    }
  }

  function handleKeydown(event: KeyboardEvent): void {
    const keys = orderedKeys();
    const currentIndex = keys.findIndex((key) => {
      const entry = items.get(key);
      return entry?.element === event.currentTarget || entry?.element === event.target;
    });

    if (currentIndex === -1) return;

    // Space/Enter: activate the currently focused item.
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      const focusedValue = keys[currentIndex];
      if (focusedValue !== undefined && !(explicitActivation && event.repeat)) {
        select(focusedValue);
      }
      return;
    }

    // Arrow keys: LINEAR roving through the visual grid in DOM order (the
    // responsive column count is layout-dependent, so v1 uses linear roving
    // rather than measured 2D movement). Disabled items are skipped.
    const nextIndex = handleRovingKeydown(event, currentIndex, keys.length, {
      horizontal: true,
      vertical: true,
      isDisabled: (index) => {
        const key = keys[index];
        return key === undefined ? true : isItemDisabled(key);
      },
    });

    if (nextIndex === null || nextIndex === currentIndex) return;
    event.preventDefault();

    const nextValue = keys[nextIndex];
    if (nextValue === undefined) return;
    items.get(nextValue)?.element.focus();

    // WAI-ARIA radiogroup pattern: arrow navigation also moves the selection in
    // single-select mode. Multi-select (checkbox semantics) only moves focus —
    // selection toggles on Space/Enter/click.
    if (explicitActivation) {
      focusedAction = nextValue;
    } else if (!multiple) {
      select(nextValue);
    }
  }

  setChoiceGridContext({
    get value() {
      return value ?? null;
    },
    get multiple() {
      return multiple;
    },
    get explicitActivation() {
      return explicitActivation;
    },
    get disabled() {
      return disabled;
    },
    get size() {
      return size;
    },
    get variant() {
      return variant;
    },
    isSelected,
    select,
    register,
    setItemDisabled,
    unregister,
    isFocusable,
    handleKeydown,
  });

  // Empty strings are normalized to `undefined` so `aria-label=""` does not
  // suppress the accessible-name fallback and leave the group unnamed.
  const resolvedAriaLabel = $derived(ariaLabel?.trim() ? ariaLabel : undefined);
  const resolvedAriaLabelledby = $derived(ariaLabelledby?.trim() ? ariaLabelledby : undefined);

  // Dev-time guardrails for the two easy-to-miss API contracts.
  $effect(() => {
    if (!explicitActivation && values.length > 0 && !multiple) {
      devWarn(
        'ChoiceGrid: `values` was provided without `multiple`. Binding `values` does not enable multi-select — set `multiple` explicitly. The grid is operating in single-select mode and ignoring `values`.',
      );
    }
    // Check the resolved (non-empty) names so `ariaLabel=""` / `ariaLabelledby=""`
    // still warn — an empty string leaves the control unnamed.
    if (!resolvedAriaLabel && !resolvedAriaLabelledby) {
      devWarn(
        'ChoiceGrid: no `ariaLabel` or `ariaLabelledby` provided. The radiogroup/group has no accessible name — pass one.',
      );
    }
  });

  // ARIA role: radiogroup for single-select, group for multi-select.
  const role = $derived(explicitActivation || multiple ? 'group' : 'radiogroup');

  // Grid renders a configurable HTMLElement tag, while ChoiceGrid preserves
  // the div-specific attributes from its public API. The forwarded attributes
  // are otherwise identical at runtime.
  const gridRest = $derived(rest as Record<string, unknown>);
  const gridLayout = $derived(
    columns === 'responsive' ? { minItemWidth: minColumnWidth } : { columns },
  );
</script>

<Grid
  {...gridRest}
  {...gridLayout}
  gap={variant === 'row' ? '0' : 'var(--cinder-space-3)'}
  class={classNames('cinder-choice-grid', className)}
  {role}
  aria-label={resolvedAriaLabel}
  aria-labelledby={resolvedAriaLabelledby}
  aria-disabled={disabled || undefined}
  data-cinder-multiple={(!explicitActivation && multiple) || undefined}
  data-cinder-disabled={disabled || undefined}
  data-cinder-size={size}
  data-cinder-variant={variant === 'tile' ? undefined : variant}
>
  {@render children()}
</Grid>
