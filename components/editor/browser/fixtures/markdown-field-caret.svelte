<script lang="ts">
  /** Fields that ask for their caret as they mount, before the editor has loaded (COR-3744). */
  import { Button, FormField, Input, Modal } from '@lostgradient/cinder';
  import { MarkdownEditor, MarkdownField } from '@lostgradient/editor';
  import type { Attachment } from 'svelte/attachments';

  const VALUES = {
    paragraph: 'Ring the plumber',
    empty: '',
    list: 'Buy\n\n- milk\n- bread',
    code: 'Run\n\n```\nbun test\n```',
    letter: 'R',
  };
  const names = Object.keys(VALUES) as (keyof typeof VALUES)[];

  type Focusable = { focus(caret?: 'start' | 'end'): void };
  type Kind = keyof typeof VALUES | 'wrapped' | 'editor' | 'late' | 'start' | 'stored' | 'long';
  /** Taller than the window. */
  const LONG = Array.from({ length: 24 }, (_, index) => `Paragraph ${index + 1}`).join('\n\n');

  let kind = $state<Kind>();
  let value = $state('');
  let sheetOpen = $state(false);
  let field = $state<Focusable>();
  let sheetField = $state<Focusable>();

  function open(next: Kind): void {
    value = next in VALUES ? VALUES[next as keyof typeof VALUES] : VALUES.paragraph;
    if (next === 'long') value = LONG;
    // Stored text that arrives in the task after the field is on the page.
    if (next === 'late') {
      value = '';
      setTimeout(() => (value = VALUES.paragraph));
    }
    kind = next;
  }

  // `stored` is a field nobody focuses from the page: the caret is the person's.
  const ask: Attachment = () => {
    if (kind !== 'stored') field?.focus(kind === 'start' ? 'start' : 'end');
  };
  const askInSheet: Attachment = () => sheetField?.focus('end');
</script>

{#each [...names, 'wrapped', 'editor', 'late', 'start', 'stored', 'long'] as const as name (name)}
  <Button onclick={() => open(name)}>Open {name}</Button>
{/each}
<Button onclick={() => field?.focus('start')}>Caret to the start</Button>
<Button onclick={() => field?.focus('end')}>Caret to the end</Button>
<Button onclick={() => (sheetOpen = true)}>Open sheet</Button>
<Input id="elsewhere" aria-label="Elsewhere" value="" />

{#key kind}
  {#if kind === 'wrapped'}
    <FormField id="caret" label="Note">
      <MarkdownField bind:this={field} id="caret" bind:value />
    </FormField>
  {:else if kind === 'editor'}
    <MarkdownEditor bind:this={field} id="caret" label="Note" bind:value />
  {:else if kind !== undefined}
    <MarkdownField bind:this={field} id="caret" label="Note" bind:value />
  {/if}
  {#if kind !== undefined}<span {@attach ask}></span>{/if}
{/key}
<Button>After</Button>
<output data-testid="caret-value">{JSON.stringify(value)}</output>

<Modal bind:open={sheetOpen} title="Capture">
  <MarkdownField bind:this={sheetField} id="sheet" label="Note" value={VALUES.paragraph} />
  <span {@attach askInSheet}></span>
</Modal>
