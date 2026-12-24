<script lang="ts">
  import { untrack } from 'svelte';
  import Container from '@lostgradient/container/components/container/container.svelte';
  import CodeEditor from './code-editor.svelte';
  import type { CodeEditorDiagnostic, CodeEditorLanguage } from './code-editor.types.ts';

  type FixtureProps = {
    value?: string;
    /** Repeat `value`'s line this many times, to make a long document without a long fixture. */
    lines?: number;
    language?: CodeEditorLanguage;
    diagnostics?: CodeEditorDiagnostic[];
    tabIndents?: boolean;
    readonly?: boolean;
    disabled?: boolean;
  };

  let {
    value = '',
    lines = 0,
    language = 'text',
    diagnostics,
    tabIndents = false,
    readonly = false,
    disabled = false,
  }: FixtureProps = $props();

  let source = $state(
    untrack(() =>
      lines > 0
        ? Array.from({ length: lines }, (_, index) => `const step${index + 1} = ${index};`).join(
            '\n',
          )
        : value,
    ),
  );
  let editor: CodeEditor | undefined = $state();
</script>

<Container maxWidth="narrow" centered={false} padded={false}>
  <button type="button" data-testid="before">Before the editor</button>
  <CodeEditor
    bind:this={editor}
    bind:value={source}
    id="fixture-code-editor"
    name="source"
    label="Source"
    {language}
    {tabIndents}
    {readonly}
    {disabled}
    {...diagnostics === undefined ? {} : { diagnostics }}
  />
  <button type="button" data-testid="after">After the editor</button>
  <button type="button" data-testid="jump" onclick={() => editor?.focusLine(lines)}>
    Go to the last line
  </button>
</Container>
