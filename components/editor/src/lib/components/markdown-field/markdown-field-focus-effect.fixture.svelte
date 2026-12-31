<script lang="ts">
  /** Test-only fixture: a page that asks a field for its caret from an effect, as it opens. */
  import MarkdownField from './markdown-field.svelte';

  let field = $state<{ focus(caret?: 'start' | 'end'): void }>();

  $effect(() => field?.focus('end'));
</script>

<input aria-label="Elsewhere" />
<MarkdownField bind:this={field} id="asked" label="Body" value="Hello" />
