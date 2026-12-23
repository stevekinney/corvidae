<script lang="ts" module>
  export const title = 'Status beside the rows';
  export const description =
    'Loading, nothing else matched, failed and offline each show under the rows, which stay usable. A failure is an alert; the rest are polite. Return chooses the row, and Shift and Return is an action of its own.';
</script>

<script lang="ts">
  import {
    Button,
    CommandItem,
    CommandPalette,
    type CommandPaletteStatus,
    type CommandPaletteStatusKind,
  } from '@lostgradient/cinder';

  let open = $state(false);
  let kind = $state<CommandPaletteStatusKind>('loading');
  let triggerRef: HTMLElement | null = $state(null);
  let added = $state('');

  const states: readonly { kind: CommandPaletteStatusKind; label: string }[] = [
    { kind: 'loading', label: 'Searching' },
    { kind: 'info', label: 'No other match' },
    { kind: 'error', label: 'Search failed' },
    { kind: 'warning', label: 'Offline' },
    { kind: 'success', label: 'Added' },
  ];

  const statuses: Record<CommandPaletteStatusKind, CommandPaletteStatus> = {
    loading: { kind: 'loading', title: 'Searching…' },
    info: { kind: 'info', title: 'Nothing else matched.' },
    error: {
      kind: 'error',
      title: 'Search didn’t load',
      description: 'Check your connection, then try again.',
      action: { label: 'Try again', onSelect: () => (kind = 'loading') },
    },
    warning: {
      kind: 'warning',
      title: 'You’re offline',
      description: 'New notes are sent when you’re back online. Search needs a connection.',
    },
    success: {
      kind: 'success',
      title: 'Added to your notes',
      description: 'Type another, or press Esc to close.',
    },
  };
</script>

<div style="display: flex; flex-wrap: wrap; gap: var(--cinder-space-2);">
  {#each states as state (state.kind)}
    <Button
      variant="secondary"
      label={state.label}
      onclick={(event) => {
        triggerRef = event.currentTarget as HTMLElement;
        kind = state.kind;
        open = true;
      }}
    />
  {/each}
</div>

{#if added}
  <p>Last action: {added}</p>
{/if}

<CommandPalette
  bind:open
  label="Add or search"
  placeholder="Add or search"
  listLabel="Results"
  closeButtonVisible
  escapeHint="Esc"
  status={statuses[kind]}
  onShiftEnter={({ query }) => {
    added = `a longer note, "${query}"`;
    open = false;
  }}
  {triggerRef}
>
  {#snippet items({ query })}
    <CommandItem value="add" keys={['↵']} onSelect={() => (kind = 'success')}>
      {query ? `Add “${query}” to your notes` : 'Add a note'}
    </CommandItem>
    <CommandItem value="longer" keys={['⇧↵']} onSelect={() => (open = false)}>
      Write a longer note
    </CommandItem>
  {/snippet}
</CommandPalette>
