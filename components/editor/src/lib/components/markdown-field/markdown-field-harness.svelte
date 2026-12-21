<script lang="ts">
  /**
   * Test-only fixture: a real `bind:value` consumer of MarkdownField inside a native form, with the
   * imperative surface the test needs, because `render()` passes props one way only.
   */
  import MarkdownField from './markdown-field.svelte';

  let {
    initialValue = '',
    name = 'notes',
    label = 'Notes',
    description,
    error,
  }: {
    initialValue?: string;
    name?: string;
    label?: string;
    description?: string;
    error?: string;
  } = $props();

  // svelte-ignore state_referenced_locally -- seeding local state from an initial prop is intended.
  let value = $state(initialValue);
  let toolbarVisible = $state(true);
  let field: MarkdownField | undefined = $state();

  export function getValue(): string {
    return value;
  }
  export function getToolbarVisible(): boolean {
    return toolbarVisible;
  }
  export function setValue(next: string): void {
    value = next;
  }
  export function getView() {
    return field?.getView();
  }
  export function getLiveMarkdown(): string {
    return field?.getMarkdown() ?? '';
  }
</script>

<form data-testid="form">
  <MarkdownField
    bind:this={field}
    id="field"
    {name}
    {label}
    {description}
    {error}
    bind:value
    bind:toolbarVisible
  />
</form>
