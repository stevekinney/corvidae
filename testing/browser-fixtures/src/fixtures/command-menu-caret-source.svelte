<script lang="ts">
  import { CommandItem, CommandMenu } from '@lostgradient/cinder';
  import { onMount } from 'svelte';
  import SlashInContenteditable from '../../../../components/examples/src/components/command-menu/examples/slash-in-contenteditable.example.svelte';

  // The sweep names the state it captures with `?fixture=`: `assertion` is the example's host at
  // rest, and the two `menu-open` states have the menu open at the caret, the second with the
  // caret at the inline end of the line so the menu meets the edge of the viewport. An open state
  // is put in place directly, on a page that is visible on load: the host's text is written, the
  // caret is placed with a DOM `Range`, and the menu is opened through its own bindable `open`
  // prop. Nothing is typed, so the state does not depend on the browser delivering input.
  const fixtureName = new URLSearchParams(globalThis.location.search).get('fixture');
  const opensMenu = fixtureName?.startsWith('menu-open') ?? false;
  const atInlineEnd = fixtureName === 'menu-open-inline-end';

  const commands = [
    { value: 'summary', label: 'Summary', description: 'Insert a summary block.' },
    { value: 'decision', label: 'Decision', description: 'Insert a decision marker.' },
    { value: 'follow-up', label: 'Follow-up', description: 'Insert a follow-up item.' },
  ];

  let host: HTMLDivElement | null = $state(null);
  let open = $state(false);
  let query = $state('');

  // The caret source: the element the menu treats as its combobox and the caret's rectangle, read
  // from the real selection. A collapsed range has no box in some browsers, so fall back to the
  // rectangle of the text just before it.
  const anchor = $derived.by(() => {
    const element = host;
    return element ? { element, getCaretRect: () => readCaretRect(element) } : null;
  });

  // The caret as a DOM `Range`. The selection holds it too, but a page that blurs the host may
  // drop the selection, and the caret does not move with it.
  let caret: Range | null = null;

  function readCaretRect(element: HTMLElement): DOMRectReadOnly | null {
    const selection = window.getSelection();
    const live = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    const range =
      live && selection?.isCollapsed && element.contains(live.startContainer) ? live : caret;
    if (!range || !element.contains(range.startContainer)) return null;
    const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) return rect;
    if (range.startOffset === 0 || range.startContainer.nodeType !== Node.TEXT_NODE) return null;
    const previous = document.createRange();
    previous.setStart(range.startContainer, range.startOffset - 1);
    previous.setEnd(range.startContainer, range.startOffset);
    const previousRect = previous.getBoundingClientRect();
    return new DOMRect(previousRect.right, previousRect.top, 0, previousRect.height);
  }

  onMount(() => {
    if (!opensMenu || !host) return;
    // The trigger is the host's text, and the caret goes after it.
    const text = document.createTextNode('/');
    host.replaceChildren(text);
    const range = document.createRange();
    range.setStart(text, text.length);
    range.collapse(true);
    caret = range;
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    query = '';
    open = true;
  });
</script>

<div id="example-mount-slash-in-contenteditable" class:fixture-inline-end={atInlineEnd}>
  {#if opensMenu}
    <div class="menu-host">
      <span id="menu-host-label" class="menu-host__label">Notes</span>
      <div
        bind:this={host}
        class="menu-host__field"
        contenteditable="true"
        role="textbox"
        aria-multiline="true"
        aria-labelledby="menu-host-label"
        tabindex="0"
      ></div>
    </div>

    <CommandMenu
      bind:open
      bind:query
      {anchor}
      label="Slash commands"
      onDismiss={() => {
        open = false;
        query = '';
      }}
    >
      {#snippet items()}
        {#each commands as command (command.value)}
          <CommandItem
            value={command.value}
            description={command.description}
            selectionMode="parent"
          >
            {command.label}
          </CommandItem>
        {/each}
      {/snippet}
    </CommandMenu>
  {:else}
    <SlashInContenteditable />
  {/if}
</div>

<style>
  .menu-host {
    display: grid;
    gap: var(--cinder-space-2);
  }

  .menu-host__label {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  .menu-host__field {
    min-block-size: var(--cinder-space-24);
    padding: var(--cinder-space-3);
    border: var(--cinder-border-width) solid var(--cinder-control-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-control-background);
    color: var(--cinder-text-default);
  }

  /* The caret at the inline end of a line that runs the width of the viewport. */
  .fixture-inline-end .menu-host__field {
    text-align: end;
  }
</style>
