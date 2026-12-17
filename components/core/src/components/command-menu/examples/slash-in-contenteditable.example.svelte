<script lang="ts" module>
  export const title = 'Slash commands in a contenteditable host';
  export const description =
    'A caret-anchored command menu controlled by a contenteditable host that supplies its own caret rectangle.';
</script>

<script lang="ts">
  import { CommandItem, CommandMenu, detectTrigger } from '@lostgradient/cinder';

  type Command = {
    value: string;
    label: string;
    description: string;
  };

  const commands: Command[] = [
    { value: 'summary', label: 'Summary', description: 'Insert a summary block.' },
    { value: 'decision', label: 'Decision', description: 'Insert a decision marker.' },
    { value: 'follow-up', label: 'Follow-up', description: 'Insert a follow-up item.' },
  ];

  const uid = $props.id();
  const labelId = `${uid}-label`;

  let host: HTMLDivElement | null = $state(null);
  let open = $state(false);
  let query = $state('');

  const filteredCommands = $derived(
    commands.filter((command) => command.label.toLowerCase().includes(query.toLowerCase())),
  );

  // The caret source: the element that receives keys and the caret's viewport rectangle. The menu
  // cannot read a contenteditable's text or selection, so the host does both. A collapsed range
  // has no box in some browsers, so fall back to the rectangle of the text just before it.
  const anchor = $derived.by(() => {
    const element = host;
    return element ? { element, getCaretRect: () => readCaretRect(element) } : null;
  });

  function readCollapsedRange(element: HTMLElement): Range | null {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    return element.contains(range.startContainer) ? range : null;
  }

  function readCaretRect(element: HTMLElement): DOMRectReadOnly | null {
    const range = readCollapsedRange(element);
    if (!range) return null;
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) return rect;
    if (range.startOffset === 0 || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
    const previous = document.createRange();
    previous.setStart(range.startContainer, range.startOffset - 1);
    previous.setEnd(range.startContainer, range.startOffset);
    const previousRect = previous.getBoundingClientRect();
    return new DOMRect(previousRect.right, previousRect.top, 0, previousRect.height);
  }

  function readTextBeforeCaret(element: HTMLElement): string | null {
    const range = readCollapsedRange(element);
    if (!range) return null;
    const before = document.createRange();
    before.selectNodeContents(element);
    before.setEnd(range.startContainer, range.startOffset);
    return before.toString();
  }

  function syncTrigger() {
    const text = host ? readTextBeforeCaret(host) : null;
    const match =
      text === null
        ? null
        : detectTrigger({ text, selectionStart: text.length, selectionEnd: text.length });
    if (!match) {
      open = false;
      query = '';
      return;
    }
    open = true;
    query = match.query;
  }

  function selectCommand(commandValue: string) {
    const command = commands.find((item) => item.value === commandValue);
    const range = host ? readCollapsedRange(host) : null;
    if (!command || !range || range.startContainer.nodeType !== Node.TEXT_NODE) return;

    // The typed trigger and query sit in the text node the caret is in, ending at the caret.
    const typed = `/${query}`;
    range.setStart(range.startContainer, Math.max(0, range.startOffset - typed.length));
    range.deleteContents();
    const inserted = document.createTextNode(`[${command.label}]`);
    range.insertNode(inserted);
    range.setStartAfter(inserted);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    open = false;
    query = '';
  }
</script>

<div class="slash-host-example">
  <span id={labelId} class="slash-host-example__label">Notes</span>
  <div
    bind:this={host}
    class="slash-host-example__field"
    contenteditable="true"
    role="textbox"
    aria-multiline="true"
    aria-labelledby={labelId}
    tabindex="0"
    oninput={syncTrigger}
    onclick={syncTrigger}
    onkeyup={syncTrigger}
  ></div>

  <p class="slash-host-example__caption">
    Type / to open commands, then press Enter or Tab to pick one. Last query: {query || 'none'}
  </p>
</div>

<CommandMenu
  bind:open
  bind:query
  {anchor}
  label="Slash commands"
  onSelect={(selection) => selectCommand(selection.value)}
  onDismiss={() => {
    open = false;
    query = '';
  }}
>
  {#snippet items()}
    {#each filteredCommands as command (command.value)}
      <CommandItem value={command.value} description={command.description} selectionMode="parent">
        {command.label}
      </CommandItem>
    {/each}
  {/snippet}

  {#snippet empty()}
    No commands match "{query}".
  {/snippet}
</CommandMenu>

<style>
  .slash-host-example {
    display: grid;
    gap: var(--cinder-space-2);
    max-inline-size: 42rem;
  }

  .slash-host-example__label {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .slash-host-example__field {
    min-block-size: 8rem;
    padding: var(--cinder-space-3);
    border: 1px solid var(--cinder-control-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-control-background);
    color: var(--cinder-text-default);
  }

  .slash-host-example__caption {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
</style>
