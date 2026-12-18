<script lang="ts" module>
  export const title = 'Mention completion that inserts a reference chip';
  export const description =
    'Type @ to open a Cinder CommandMenu at the caret. The editor supplies the caret rectangle, the editing surface and the key hook, and the chosen person is inserted as a reference chip stored as a Markdown link.';
</script>

<script lang="ts">
  import { CommandItem, CommandMenu, detectTrigger } from '@lostgradient/cinder';
  import { MarkdownEditor, type CaretContext } from '@lostgradient/editor';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let editorId = $derived(`${mountIdPrefix ?? uid}-editor`);

  type Person = { id: string; name: string; role: string };

  const people: Person[] = [
    { id: 'ada', name: 'Ada Lovelace', role: 'Analyst' },
    { id: 'grace', name: 'Grace Hopper', role: 'Compiler author' },
    { id: 'alan', name: 'Alan Turing', role: 'Mathematician' },
  ];

  // The menu takes these keys while it is open, so the editor must not also act on them.
  const MENU_KEYS = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', 'Tab', 'Escape']);

  // Tab selects the active option, so the editor must not indent a list item or move to the next
  // table cell. Shift+Tab, and Tab with no option to select, stay with the editor.
  function menuTakes(event: KeyboardEvent): boolean {
    if (!open || event.isComposing || !MENU_KEYS.has(event.key)) return false;
    if (event.key !== 'Tab') return true;
    return (
      matches.length > 0 && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
    );
  }

  let editor = $state<ReturnType<typeof MarkdownEditor>>();
  let open = $state(false);
  let query = $state('');
  // How many characters the typed trigger and query take up before the caret.
  let typedLength = $state(0);
  let anchor = $state<{
    element: HTMLElement;
    getCaretRect: () => DOMRectReadOnly | null;
  } | null>(null);
  let value = $state('Ask about the plan.');

  const matches = $derived(
    people.filter((person) => person.name.toLowerCase().includes(query.toLowerCase())),
  );

  function followCaret(context: CaretContext): void {
    const match =
      context.collapsed && !context.inCode
        ? detectTrigger({
            text: context.textBeforeCaret,
            selectionStart: context.textBeforeCaret.length,
            selectionEnd: context.textBeforeCaret.length,
            triggerChar: '@',
          })
        : null;
    if (!match) {
      open = false;
      query = '';
      return;
    }
    const element = editor?.getEditableElement();
    if (element && anchor?.element !== element) {
      // The editor supplies the whole caret source: no adapter between it and the menu.
      anchor = { element, getCaretRect: () => editor?.getCaretRect() ?? null };
    }
    typedLength = match.end - match.start;
    query = match.query;
    open = true;
  }

  function choose(personId: string): void {
    const person = people.find((candidate) => candidate.id === personId);
    if (!person) return;
    // The chip replaces the typed "@query" in one undo step and the caret lands after it.
    editor?.replaceBeforeCaret(typedLength, {
      label: person.name,
      scheme: 'person',
      id: person.id,
    });
    open = false;
    query = '';
  }
</script>

<div class="reference-completion-example">
  <MarkdownEditor
    bind:this={editor}
    id={editorId}
    bind:value
    label="Message"
    toolbarEnabled={false}
    referenceSchemes={{ person: { kind: 'Person' } }}
    onCaretContextChange={followCaret}
    onBeforeKeyDown={menuTakes}
  />

  <CommandMenu
    bind:open
    bind:query
    {anchor}
    label="Mention a person"
    onSelect={(selection) => choose(selection.value)}
    onDismiss={() => {
      open = false;
      query = '';
    }}
  >
    {#snippet items()}
      {#each matches as person (person.id)}
        <CommandItem value={person.id} description={person.role} selectionMode="parent">
          {person.name}
        </CommandItem>
      {/each}
    {/snippet}

    {#snippet empty()}
      No people match "{query}".
    {/snippet}
  </CommandMenu>

  <p class="reference-completion-example__caption">Stored as: <code>{value}</code></p>
</div>

<style>
  .reference-completion-example {
    display: grid;
    gap: var(--cinder-space-2);
    max-inline-size: 42rem;
  }

  .reference-completion-example__caption {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }

  /* The stored Markdown is code: monospace at the caption's own size, not the smaller face the
     browser gives a bare code element. */
  .reference-completion-example__caption code {
    font-family: var(--cinder-font-mono);
    font-size: inherit;
  }
</style>
