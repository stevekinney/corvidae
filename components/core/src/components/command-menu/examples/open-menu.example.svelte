<script lang="ts" module>
  export const title = 'Open command list';
  export const description =
    'A command menu already open beneath a search field, showing items, descriptions and the active row.';
</script>

<script lang="ts">
  import { CommandItem, CommandMenu, Input } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-field`);

  const commands = [
    { value: 'summary', label: 'Summary', description: 'Insert a summary block.' },
    { value: 'decision', label: 'Decision', description: 'Insert a decision marker.' },
    { value: 'follow-up', label: 'Follow-up', description: 'Insert a follow-up item.' },
  ];

  let open = $state(false);
  let query = $state('');
  let anchor = $state<HTMLInputElement | null>(null);
  let selected = $state<string | undefined>();

  // The menu needs its anchor field before it can position itself, so it opens
  // once the field has mounted.
  $effect(() => {
    const field = document.getElementById(fieldId);
    if (field instanceof HTMLInputElement) {
      anchor = field;
      open = true;
    }
  });
</script>

<div style="display: grid; gap: var(--cinder-space-3); max-inline-size: 28rem;">
  <Input
    id={fieldId}
    label="Command"
    value="/"
    oninput={(event) => {
      query = event.currentTarget.value.replace(/^\//, '');
      open = true;
    }}
  />
  <p style="margin: 0; color: var(--cinder-text-muted); font-size: var(--cinder-text-sm);">
    Chosen: {selected ?? 'none'}
  </p>
  <!-- Reserves the space the open menu occupies beneath the field. -->
  <div style="min-block-size: 14rem;"></div>
</div>

<CommandMenu
  bind:open
  bind:query
  {anchor}
  caretIndex={1}
  label="Commands"
  onSelect={(selection) => (selected = selection.value)}
>
  {#snippet items()}
    {#each commands.filter((command) => command.label
        .toLowerCase()
        .includes(query.toLowerCase())) as command (command.value)}
      <CommandItem value={command.value} description={command.description} selectionMode="parent">
        {command.label}
      </CommandItem>
    {/each}
  {/snippet}

  {#snippet empty()}
    No commands match "{query}".
  {/snippet}
</CommandMenu>
