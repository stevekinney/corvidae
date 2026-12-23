<script lang="ts">
  import { default as Button } from '@lostgradient/button/components/button/index.ts';
  import { default as CommandItem } from '@lostgradient/command-menu/components/command-item/index.ts';
  import {
    default as CommandPalette,
    type CommandPaletteStatus,
  } from '@lostgradient/command-palette/components/command-palette/index.ts';

  // The sweep names the state it captures with `?fixture=`.
  const fixtureName = new URLSearchParams(location.search).get('fixture') ?? 'assertion';

  const statuses = new Map<string, CommandPaletteStatus>([
    ['status-loading', { kind: 'loading', title: 'Searching messages…' }],
    ['status-info', { kind: 'info', title: 'Nothing else matched' }],
    [
      'status-error',
      {
        kind: 'error',
        title: 'Messages couldn’t be searched',
        description: 'Check your connection, then try again.',
        action: { label: 'Try again', onSelect: () => {} },
      },
    ],
  ]);
  const status = statuses.get(fixtureName);

  let open = $state(status !== undefined);
  let triggerRef: HTMLElement | null = $state(null);
  let lastSelected = $state('');

  const commands = [
    { value: 'new-file', label: 'New file' },
    { value: 'open-settings', label: 'Open settings' },
    { value: 'sign-out', label: 'Sign out' },
  ];

  function select(label: string) {
    lastSelected = label;
    open = false;
  }
</script>

<div class="example-layout gap-4">
  <Button
    label="Open palette"
    onclick={(event) => {
      triggerRef = event.currentTarget as HTMLElement;
      open = true;
    }}
  />

  {#if lastSelected}
    <p class="note text-muted">
      Selected: <strong>{lastSelected}</strong>
    </p>
  {/if}
</div>

<CommandPalette
  bind:open
  label="Basic palette"
  {triggerRef}
  {...status ? { status, listLabel: 'Commands', closeButtonVisible: true } : {}}
>
  {#snippet items({ query })}
    {@const filteredCommands = commands.filter((command) =>
      command.label.toLowerCase().includes(query.toLowerCase()),
    )}
    {#each filteredCommands as command (command.value)}
      <CommandItem
        value={command.value}
        accessibleLabel={command.label}
        onSelect={() => select(command.label)}
      >
        {command.label}
      </CommandItem>
    {/each}
  {/snippet}

  {#snippet empty()}
    No commands found.
  {/snippet}
</CommandPalette>

<style>
  .example-layout {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
  }

  .note {
    font-size: var(--cinder-text-base);
  }
</style>
