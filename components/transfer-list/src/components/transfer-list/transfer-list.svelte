<script lang="ts" module>
  export type { TransferListItem, TransferListProps } from './transfer-list.types.ts';
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';

  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { overflowShadow } from '@lostgradient/foundation/utilities/attachments.ts';
  import { useAnnouncer } from '@lostgradient/foundation/utilities/use-announcer.svelte.ts';
  import type { TransferListItem, TransferListProps } from './transfer-list.types.ts';
  import '@lostgradient/foundation/components/_label-value.css';
  import '@lostgradient/foundation/components/_row-item.css';
  import './transfer-list.css';

  const baseId = $props.id();

  let {
    items,
    value = $bindable([]),
    label = 'Items',
    onValueChange,
    class: customClassName,
    ...rest
  }: TransferListProps = $props();

  let activeId = $state<string | null>(null);
  let anchorId: string | null = null;
  let rangeBase: string[] | null = null;
  let listElement: HTMLUListElement | undefined = $state();
  const announcer = useAnnouncer({ clearDelay: 5000 });

  const uniqueItems = $derived.by(() => {
    const seenIds = new SvelteSet<string>();
    return items.filter((item) => {
      if (seenIds.has(item.id)) return false;
      seenIds.add(item.id);
      return true;
    });
  });
  const itemById = $derived.by(() => new Map(uniqueItems.map((item) => [item.id, item])));
  const knownValue = $derived.by(() => {
    const seenIds = new SvelteSet<string>();
    return value.filter((id) => {
      if (!itemById.has(id) || seenIds.has(id)) return false;
      seenIds.add(id);
      return true;
    });
  });
  const selectedIds = $derived(new Set(knownValue));
  const selectedCount = $derived(knownValue.length);
  const activeOptionId = $derived.by(() => {
    if (!activeId) return undefined;
    const index = uniqueItems.findIndex((item) => item.id === activeId);
    return index === -1 ? undefined : `${baseId}-option-${index}`;
  });

  function optionId(index: number): string {
    return `${baseId}-option-${index}`;
  }

  function isSelectable(item: TransferListItem): boolean {
    return selectedIds.has(item.id) || !item.disabled;
  }

  function enabledItems(): TransferListItem[] {
    return uniqueItems.filter(isSelectable);
  }

  function resolveActiveId(currentId: string | null): string | null {
    const enabled = enabledItems();
    if (enabled.length === 0) return null;
    if (currentId && enabled.some((item) => item.id === currentId)) return currentId;
    return enabled[0]?.id ?? null;
  }

  $effect(() => {
    if (activeId === null) return;
    const resolvedId = resolveActiveId(activeId);
    if (resolvedId !== activeId) activeId = resolvedId;
  });

  function announceSelection(item: TransferListItem, selected: boolean): void {
    announcer.announce(
      `${item.label} ${selected ? 'selected' : 'deselected'}. ${selectedCount} ${selectedCount === 1 ? 'item' : 'items'} selected.`,
    );
  }

  function commitSelection(id: string): void {
    const item = itemById.get(id);
    if (!item || !isSelectable(item)) return;
    const selected = selectedIds.has(id);
    anchorId = id;
    rangeBase = null;
    const nextValue = selected
      ? knownValue.filter((valueId) => valueId !== id)
      : [...knownValue, id];
    value = nextValue;
    if (selected && item.disabled) {
      const removedIndex = uniqueItems.findIndex((candidate) => candidate.id === id);
      const nextSelectedIds = new Set(nextValue);
      const selectableAfterCommit = uniqueItems.filter(
        (candidate) => nextSelectedIds.has(candidate.id) || !candidate.disabled,
      );
      activeId =
        selectableAfterCommit.find(
          (candidate) =>
            uniqueItems.findIndex((uniqueItem) => uniqueItem.id === candidate.id) > removedIndex,
        )?.id ??
        selectableAfterCommit.at(-1)?.id ??
        null;
    }
    onValueChange?.(nextValue);
    announceSelection(item, !selected);
  }

  function selectRange(targetId: string): void {
    const start = uniqueItems.findIndex((item) => item.id === anchorId);
    const end = uniqueItems.findIndex((item) => item.id === targetId);
    if (start < 0 || end < 0) return;
    rangeBase ??= [...knownValue];
    const next = new SvelteSet(rangeBase);
    for (const item of uniqueItems.slice(Math.min(start, end), Math.max(start, end) + 1)) {
      if (!item.disabled || selectedIds.has(item.id)) next.add(item.id);
    }
    const nextValue = [...next];
    value = nextValue;
    onValueChange?.(nextValue);
    announcer.announce(
      `${nextValue.length} ${nextValue.length === 1 ? 'item' : 'items'} selected.`,
    );
  }

  function handleOptionClick(item: TransferListItem, event: MouseEvent): void {
    if (!isSelectable(item)) return;
    activeId = item.id;
    if (event.shiftKey && !event.metaKey && !event.ctrlKey && anchorId) selectRange(item.id);
    else commitSelection(item.id);
    listElement?.focus();
  }

  function handleListFocus(): void {
    activeId = resolveActiveId(activeId);
  }

  async function handleListKeydown(event: KeyboardEvent): Promise<void> {
    const enabled = enabledItems();
    const currentId = resolveActiveId(activeId);
    if (enabled.length === 0 || !currentId) return;
    const currentIndex = enabled.findIndex((item) => item.id === currentId);

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      const nextValue = uniqueItems.filter(isSelectable).map((item) => item.id);
      value = nextValue;
      rangeBase = null;
      onValueChange?.(nextValue);
      announcer.announce(
        `${nextValue.length} ${nextValue.length === 1 ? 'item' : 'items'} selected.`,
      );
      return;
    }

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = event.shiftKey
        ? Math.max(0, Math.min(enabled.length - 1, currentIndex + direction))
        : (currentIndex + direction + enabled.length) % enabled.length;
      activeId = enabled[nextIndex]?.id ?? null;
      if (event.shiftKey && activeId) {
        anchorId ??= currentId;
        if (activeId !== currentId) selectRange(activeId);
      } else {
        rangeBase = null;
      }
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      activeId = event.key === 'Home' ? (enabled[0]?.id ?? null) : (enabled.at(-1)?.id ?? null);
      return;
    }
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      commitSelection(currentId);
      await tick();
    }
  }
</script>

<div {...rest} class={classNames('cinder-transfer-list', customClassName)}>
  <div class="cinder-transfer-list__header">
    <h3 id={`${baseId}-label`} class="cinder-_label-text cinder-transfer-list__label">
      {label}
    </h3>
    <span class="cinder-_value-text cinder-transfer-list__count">
      {selectedCount}
      {selectedCount === 1 ? 'item' : 'items'} selected
    </span>
  </div>
  <ul
    bind:this={listElement}
    class="cinder-transfer-list__list"
    role="listbox"
    aria-multiselectable="true"
    aria-labelledby={`${baseId}-label`}
    aria-activedescendant={activeOptionId}
    tabindex="0"
    onfocus={handleListFocus}
    onkeydown={handleListKeydown}
    {@attach overflowShadow('block')}
  >
    {#each uniqueItems as item, index (item.id)}
      <li
        id={optionId(index)}
        class="cinder-_option-row cinder-transfer-list__option"
        role="option"
        aria-selected={selectedIds.has(item.id) ? 'true' : 'false'}
        aria-disabled={!isSelectable(item) ? 'true' : undefined}
        data-cinder-active={activeId === item.id ? 'true' : undefined}
        data-cinder-transfer-list-item-id={item.id}
        onclick={(event) => handleOptionClick(item, event)}
        onkeydown={(event) => {
          event.stopPropagation();
          if (event.key === ' ' || event.key === 'Enter') {
            event.preventDefault();
            activeId = item.id;
            commitSelection(item.id);
            listElement?.focus();
          }
        }}
      >
        <span class="cinder-transfer-list__text">
          <span>{item.label}</span>
          {#if item.description}
            <span class="cinder-transfer-list__description">{item.description}</span>
          {/if}
        </span>
        {#if selectedIds.has(item.id)}
          <span class="cinder-transfer-list__status" aria-hidden="true">Selected</span>
        {/if}
      </li>
    {:else}
      <li class="cinder-transfer-list__empty" role="presentation">No items</li>
    {/each}
  </ul>
  <div role="alert" aria-atomic="true" class="cinder-sr-only">{announcer.message}</div>
</div>
