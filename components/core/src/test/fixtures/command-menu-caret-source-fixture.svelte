<script lang="ts">
  import CommandItem from '../../components/command-item/command-item.svelte';
  import CommandMenu from '../../components/command-menu/command-menu.svelte';
  import { detectTrigger } from '../../components/command-menu/command-menu-trigger.ts';

  type Props = {
    /** The caret rectangle the host reports. Read live on every reposition. */
    getRect?: () => DOMRectReadOnly | null;
    onSelected?: (value: string, query: string) => void;
    onDismissed?: () => void;
    onStateChanged?: (listboxId: string, activeItemId: string | null) => void;
  };

  const props: Props = $props();

  const commands = [
    { value: 'alpha', label: 'Alpha' },
    { value: 'beta', label: 'Beta' },
  ];

  let element: HTMLDivElement | null = $state(null);
  let open = $state(false);
  let query = $state('');
  let triggerRange: { start: number; end: number } | null = null;

  const getRect = $derived(props.getRect ?? (() => null));
  // A new source object whenever the host reports a different rectangle reader, the way a host
  // that derives it from its editor's caret would.
  const source = $derived(element ? { element, getCaretRect: getRect } : null);
  const filteredCommands = $derived(
    commands.filter((command) => command.label.toLowerCase().includes(query.toLowerCase())),
  );

  function syncTrigger() {
    const text = element?.textContent ?? '';
    const match = detectTrigger({ text, selectionStart: text.length, selectionEnd: text.length });
    if (!match) {
      open = false;
      query = '';
      triggerRange = null;
      return;
    }
    open = true;
    query = match.query;
    triggerRange = { start: match.start, end: match.end };
  }

  function selectCommand(value: string) {
    props.onSelected?.(value, query);
    if (!element || !triggerRange) return;
    const text = element.textContent ?? '';
    element.textContent = `${text.slice(0, triggerRange.start)}[${value}]${text.slice(triggerRange.end)}`;
    open = false;
    query = '';
    triggerRange = null;
  }
</script>

<div
  bind:this={element}
  contenteditable="true"
  role="textbox"
  aria-multiline="true"
  aria-label="Notes"
  tabindex="0"
  data-testid="host"
  oninput={syncTrigger}
  onclick={syncTrigger}
  onkeyup={syncTrigger}
></div>

<button type="button" data-testid="outside">Outside</button>

<CommandMenu
  bind:open
  bind:query
  anchor={source}
  label="Commands"
  onSelect={(selection) => selectCommand(selection.value)}
  onDismiss={() => {
    open = false;
    query = '';
    triggerRange = null;
    props.onDismissed?.();
  }}
  onStateChange={(state) => props.onStateChanged?.(state.listboxId, state.activeItemId)}
>
  {#snippet items()}
    {#each filteredCommands as command (command.value)}
      <CommandItem value={command.value} selectionMode="parent">{command.label}</CommandItem>
    {/each}
  {/snippet}
</CommandMenu>
