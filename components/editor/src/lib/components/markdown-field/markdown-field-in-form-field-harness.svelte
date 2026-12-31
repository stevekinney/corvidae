<script lang="ts">
  /** Test-only fixture: MarkdownField inside a FormField that supplies the label, description and error. */
  import { FormField } from '@lostgradient/cinder';
  import MarkdownField from './markdown-field.svelte';

  let ownError: string | undefined = $state();

  export function setOwnError(next: string | undefined): void {
    ownError = next;
  }

  let field = $state<{ focus(caret?: 'start' | 'end'): void }>();

  export function focus(caret?: 'start' | 'end'): void {
    field?.focus(caret);
  }
</script>

<FormField id="body" label="Body" description="Markdown is supported." error="A body is required.">
  <MarkdownField bind:this={field} id="body" value="Hello" error={ownError} />
</FormField>
