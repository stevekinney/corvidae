<script lang="ts" module>
  export const title = 'Settings prompt editor';
  export const description =
    'MarkdownEditor in a constrained settings column, with the toolbar and Rich/Raw toggle sharing one editor header. The editor is the only frame: it is not wrapped in a card, which would draw a second border around its own.';
</script>

<script lang="ts">
  import { type EditorMode, MarkdownEditor } from '@lostgradient/editor';

  let { mountIdPrefix }: { mountIdPrefix?: string } = $props();
  const uid = $props.id();
  let editorId = $derived(`${mountIdPrefix ?? uid}-agent-prompt`);

  let mode = $state<EditorMode>('source');
  let prompt = $state(`You are a careful review agent.

## Instructions

- Read the patch before commenting.
- Prefer specific line-level feedback.
- Separate blocking issues from suggestions.`);
</script>

<div
  data-testid="markdown-editor-settings-card"
  style="max-width: 46rem; margin-inline: auto; display: grid; gap: 0.5rem;"
>
  <p style="margin: 0; color: var(--cinder-text-muted);">
    The prompt is stored as Markdown and shown in a constrained settings column.
  </p>
  <MarkdownEditor
    id={editorId}
    bind:value={prompt}
    bind:mode
    label="Agent prompt"
    labelVisible
    toolbarEnabled
    modeToggleVisible
  />
</div>
