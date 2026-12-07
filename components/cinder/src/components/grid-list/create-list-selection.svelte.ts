import { untrack } from 'svelte';

/** Tracks selected keys in the caller's current list order. Create it during component setup. */
export function createListSelection(keys: () => readonly string[]) {
  const order = $derived(keys());
  const available = $derived(new Set(order));
  let selection = $state.raw<ReadonlySet<string>>(new Set());
  let lastToggled: string | undefined;

  const selected = $derived.by<ReadonlySet<string>>(
    () => new Set([...selection].filter((key) => available.has(key))),
  );

  // Discard vanished keys from the backing selection so a returning row cannot inherit its old
  // selection. Reading the derived set already hides stale keys before this effect runs.
  $effect(() => {
    const current = available;
    untrack(() => {
      const kept = new Set([...selection].filter((key) => current.has(key)));
      if (kept.size !== selection.size) selection = kept;
      if (lastToggled !== undefined && !current.has(lastToggled)) lastToggled = undefined;
    });
  });

  return {
    get selected(): ReadonlySet<string> {
      return selected;
    },
    toggle(key: string, { range = false }: { range?: boolean } = {}): void {
      const target = order.indexOf(key);
      if (target === -1) return;

      const next = new Set(selected);
      const anchor = range && lastToggled !== undefined ? order.indexOf(lastToggled) : -1;
      if (anchor !== -1) {
        for (const item of order.slice(Math.min(anchor, target), Math.max(anchor, target) + 1)) {
          next.add(item);
        }
      } else if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      selection = next;
      lastToggled = key;
    },
    selectAll(): void {
      selection = new Set(order);
    },
    clear(): void {
      selection = new Set();
      lastToggled = undefined;
    },
  };
}
