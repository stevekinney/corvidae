<script lang="ts">
  /**
   * Test-only fixture: a real `bind:value` consumer of MarkdownField inside a native form, because
   * `render()` passes props one way only.
   */
  import MarkdownField from './markdown-field.svelte';
  import type { MarkdownToolbarButton } from './markdown-field.types.ts';

  let {
    initialValue = '',
    label = 'Notes',
    description,
    error,
    required = false,
    readonly = false,
    disabled = false,
    fieldsetDisabled = false,
    outsideForm = false,
    duplicate = false,
    initialToolbarVisible = true,
    onValueChange,
    placeholder,
    toolbarButtons,
    toolbarLabel,
    toolbarButtonLabels,
    onBeforeKeyDown,
    suppressRemoteImages,
  }: {
    toolbarButtonLabels?: Partial<Record<MarkdownToolbarButton, string>>;
    onBeforeKeyDown?: (event: KeyboardEvent) => boolean;
    placeholder?: string;
    toolbarButtons?: readonly MarkdownToolbarButton[];
    toolbarLabel?: string;
    suppressRemoteImages?: boolean;
    initialValue?: string;
    label?: string;
    description?: string;
    error?: string;
    required?: boolean;
    readonly?: boolean;
    disabled?: boolean;
    fieldsetDisabled?: boolean;
    /** Render the field outside the form and tie it to it with the `form` attribute. */
    outsideForm?: boolean;
    /** Add a second control with the same name. */
    duplicate?: boolean;
    initialToolbarVisible?: boolean;
    onValueChange?: (value: string) => void;
  } = $props();

  // svelte-ignore state_referenced_locally -- seeding local state from an initial prop is intended.
  let value = $state(initialValue);
  // svelte-ignore state_referenced_locally -- seeding local state from an initial prop is intended.
  let toolbarVisible = $state(initialToolbarVisible);

  export function getValue(): string {
    return value;
  }
  export function getToolbarVisible(): boolean {
    return toolbarVisible;
  }
  export function setValue(next: string): void {
    value = next;
  }
</script>

{#snippet field()}
  <MarkdownField
    id="field"
    name="notes"
    form={outsideForm ? 'harness-form' : undefined}
    {label}
    {description}
    {error}
    {required}
    {readonly}
    {disabled}
    {...onValueChange ? { onValueChange } : {}}
    {...placeholder ? { placeholder } : {}}
    {...toolbarButtons ? { toolbarButtons } : {}}
    {...toolbarLabel ? { toolbarLabel } : {}}
    {...toolbarButtonLabels ? { toolbarButtonLabels } : {}}
    {...onBeforeKeyDown ? { onBeforeKeyDown } : {}}
    {...suppressRemoteImages === undefined ? {} : { suppressRemoteImages }}
    bind:value
    bind:toolbarVisible
  />
{/snippet}

<form id="harness-form" data-testid="form">
  {#if duplicate}
    <input type="hidden" name="notes" value="other" />
  {/if}
  {#if !outsideForm}
    <fieldset disabled={fieldsetDisabled}>
      {@render field()}
    </fieldset>
  {/if}
  <button type="reset">Reset</button>
</form>
{#if outsideForm}
  {@render field()}
{/if}
