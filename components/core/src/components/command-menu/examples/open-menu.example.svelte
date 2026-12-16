<script lang="ts" module>
  export const title = 'Open command menu';
  export const description =
    'The menu already open under a slash in a text field, so each CommandItem (its label, its description and the highlighted row) is visible without typing. Choose a command or press Escape to close it.';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import { CommandItem, CommandMenu, Textarea } from '@lostgradient/cinder';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let fieldId = $derived(`${mountIdPrefix ?? uid}-open-field`);

  const commands = [
    { value: 'summary', label: 'Summary', description: 'Insert a summary block.' },
    { value: 'decision', label: 'Decision', description: 'Insert a decision marker.' },
    { value: 'follow-up', label: 'Follow-up', description: 'Insert a follow-up item.' },
  ];

  let value = $state('Meeting notes\n\n/');
  let open = $state(false);
  let query = $state('');
  let anchor: HTMLTextAreaElement | null = $state(null);

  // The field exists once the page has mounted; the menu opens against it from then on.
  onMount(() => {
    anchor = document.getElementById(fieldId) as HTMLTextAreaElement | null;
    open = anchor !== null;
  });

  function selectCommand(commandValue: string) {
    const command = commands.find((item) => item.value === commandValue);
    if (!command) return;
    value = `${value.slice(0, value.lastIndexOf('/'))}[${command.label}]`;
    open = false;
    query = '';
  }
</script>

<div
  style="display: grid; gap: var(--cinder-space-3); max-inline-size: 42rem; padding-block-end: 14rem;"
>
  <Textarea id={fieldId} label="Meeting notes" rows={4} bind:value />
</div>

<CommandMenu
  bind:open
  bind:query
  {anchor}
  caretIndex={value.length}
  label="Slash commands"
  onSelect={(selection) => selectCommand(selection.value)}
  onDismiss={() => {
    open = false;
    query = '';
  }}
>
  {#snippet items()}
    {#each commands as command (command.value)}
      <CommandItem value={command.value} description={command.description} selectionMode="parent">
        {command.label}
      </CommandItem>
    {/each}
  {/snippet}

  {#snippet empty()}
    No commands match "{query}".
  {/snippet}
</CommandMenu>
