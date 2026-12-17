<script lang="ts">
  import { Button, CommandItem, CommandMenu, detectTrigger } from '@lostgradient/cinder';
  import { MarkdownEditor, type CaretContext } from '@lostgradient/editor';
  import { Selection } from 'prosemirror-state';
  import ReferenceCompletionExample from '../../src/lib/components/markdown-editor/examples/reference-completion.example.svelte';

  // The sweep names the state it captures with `?fixture=`: `assertion` is the page at rest, and
  // the two `completion-open` states have the `@` completion open at the caret, the second with the
  // caret at the inline end of the line so the menu meets the edge of the viewport. An open state
  // is put in place directly, on a page that is visible on load: the editor's Markdown already ends
  // in the trigger, the editor's own view places the caret after it, and the menu opens through its
  // bindable `open` and `query`. Nothing is typed, so the state does not depend on the browser
  // delivering input.
  const fixtureName = new URLSearchParams(globalThis.location.search).get('fixture');
  const opensCompletion = fixtureName?.startsWith('completion-open') ?? false;
  const atInlineEnd = fixtureName === 'completion-open-inline-end';

  let editor = $state<ReturnType<typeof MarkdownEditor>>();
  // A reference chip at rest, in a sentence long enough that the chip sits mid-line.
  let value = $state(
    'Ask [Grace Hopper](person:grace) about the plan, then share the notes with the whole team before the review on Thursday.',
  );
  // The caret rectangle as the editor reports it, written when the button is pressed so a spec
  // reads one consistent value after it has typed.
  let caretRectangle = $state('');

  function readCaretRectangle(): void {
    const rectangle = editor?.getCaretRect();
    caretRectangle = rectangle
      ? JSON.stringify({ top: rectangle.top, bottom: rectangle.bottom, left: rectangle.left })
      : 'none';
  }

  // The open state's own completion: the reference-completion example's composition, with a
  // document that already holds the trigger.
  const people = [
    { id: 'ada', name: 'Ada Lovelace', role: 'Analyst' },
    { id: 'grace', name: 'Grace Hopper', role: 'Compiler author' },
    { id: 'alan', name: 'Alan Turing', role: 'Mathematician' },
  ];
  let openEditor = $state<ReturnType<typeof MarkdownEditor>>();
  let openValue = $state('Ask about the plan @a');
  let open = $state(false);
  let query = $state('');
  let anchor = $state<{
    element: HTMLElement;
    getCaretRect: () => DOMRectReadOnly | null;
  } | null>(null);
  const matches = $derived(
    people.filter((person) => person.name.toLowerCase().includes(query.toLowerCase())),
  );

  function followCaret(context: CaretContext): void {
    const match = context.collapsed
      ? detectTrigger({
          text: context.textBeforeCaret,
          selectionStart: context.textBeforeCaret.length,
          selectionEnd: context.textBeforeCaret.length,
          triggerChar: '@',
        })
      : null;
    const element = openEditor?.getEditableElement();
    if (!match || !element) {
      open = false;
      query = '';
      return;
    }
    anchor = { element, getCaretRect: () => openEditor?.getCaretRect() ?? null };
    query = match.query;
    open = true;
  }

  /** The editor is ready: put the caret at the end of its text, after the trigger. */
  function placeCaret(): void {
    const view = openEditor?.getView();
    if (!view) return;
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
  }
</script>

<div class="caret-fixture" class:caret-fixture--inline-end={atInlineEnd}>
  <div id="caret-editor-mount">
    <MarkdownEditor
      bind:this={editor}
      id="caret-editor"
      bind:value
      label="Caret editor"
      toolbarEnabled={false}
      referenceSchemes={{ person: { kind: 'Person' } }}
    />
  </div>
  <div class="caret-fixture__actions">
    <Button id="read-caret-rectangle" variant="secondary" onclick={readCaretRectangle}>
      Read caret rectangle
    </Button>
    <output id="caret-rectangle" data-testid="caret-rectangle">{caretRectangle}</output>
  </div>

  <div id="example-mount-reference-completion">
    {#if opensCompletion}
      <div class="reference-completion-example">
        <MarkdownEditor
          bind:this={openEditor}
          id="caret-completion-editor"
          bind:value={openValue}
          label="Message"
          toolbarEnabled={false}
          referenceSchemes={{ person: { kind: 'Person' } }}
          onCaretContextChange={followCaret}
          onReady={placeCaret}
        />

        <CommandMenu
          bind:open
          bind:query
          {anchor}
          label="Mention a person"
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
        </CommandMenu>
      </div>
    {:else}
      <ReferenceCompletionExample mountIdPrefix="caret-completion" />
    {/if}
  </div>
</div>

<style>
  /* One maximum width for both editors: the example's own, so neither is wider than the other. */
  .caret-fixture {
    display: grid;
    gap: var(--cinder-space-4);
    max-inline-size: 42rem;
  }

  .caret-fixture__actions {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: var(--cinder-space-3);
  }

  /* The caret at the inline end of a line that runs the width of the viewport. */
  .caret-fixture--inline-end {
    max-inline-size: none;
  }

  .caret-fixture--inline-end :global(#example-mount-reference-completion .ProseMirror p) {
    text-align: end;
  }
</style>
