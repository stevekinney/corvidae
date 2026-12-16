<script lang="ts">
  import { untrack } from 'svelte';
  import { createCopyState } from '../copy-state.svelte.ts';

  let { confirmDuration = 2000 }: { confirmDuration?: number } = $props();

  const copyState = untrack(() => createCopyState<'json' | 'markdown'>(confirmDuration));
</script>

<button type="button" onclick={() => copyState.trigger('json', 'JSON text')}>copy json</button>
<button type="button" onclick={() => copyState.trigger('markdown', 'Markdown text')}>
  copy markdown
</button>
<button type="button" onclick={() => copyState.reset()}>reset</button>

<output data-copied-key={copyState.copiedKey ?? ''}>{copyState.copiedKey ?? 'none'}</output>
