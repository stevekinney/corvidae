<script lang="ts" module>
  export type { MarkdownFieldProps } from './markdown-field.types.ts';
</script>

<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import MarkdownEditor from '../markdown-editor/markdown-editor.svelte';
  import type { MarkdownFieldProps } from './markdown-field.types.ts';

  let {
    id,
    value = $bindable(''),
    name,
    label,
    description,
    error,
    placeholder,
    required,
    optional = false,
    readonly = false,
    disabled,
    toolbarVisible = $bindable(true),
    class: customClassName,
    onValueChange,
    'aria-describedby': consumerDescribedBy,
    ...rest
  }: MarkdownFieldProps = $props();

  const context = getFormFieldContext();
  const field = $derived(
    resolveFieldControl({
      id,
      generatedId: id,
      context,
      hasDescription: !!description,
      hasError: !!error,
      localIdNamespace: 'markdown-field',
      consumerDescribedBy,
      required: required ?? undefined,
      disabled,
    }),
  );

  let editor: MarkdownEditor | undefined = $state();
  let ready = $state(false);
  let container: HTMLDivElement | undefined = $state();

  // The editor's own props accept no explicit `undefined`, so each one is passed only when it is set.
  const optionalProps = $derived({
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(onValueChange === undefined ? {} : { onValueChange }),
    ...(field.describedBy === undefined ? {} : { 'aria-describedby': field.describedBy }),
  });

  const editable = $derived(!readonly && !field.disabled);
  // A contenteditable is not labelable, so a `<label for>` cannot name it: the surface is named by
  // pointing `aria-labelledby` at the label the frame (or the surrounding FormField) draws.
  const labelId = $derived(context?.labelId ?? (label ? `${field.id}-label` : undefined));

  // The rich editor applies the accessible name, description and validation state to its own
  // ProseMirror element, which exists only once it is ready.
  $effect(() => {
    if (!ready) return;
    const surface = editor?.getEditableElement();
    if (!surface) return;
    const set = (attribute: string, next: string | undefined) => {
      if (next === undefined) surface.removeAttribute(attribute);
      else surface.setAttribute(attribute, next);
    };
    set('aria-labelledby', labelId);
    set('aria-invalid', field.ariaInvalid);
    set('aria-required', field.required ? 'true' : undefined);
    set('aria-disabled', field.disabled ? 'true' : undefined);
  });

  // The field submits with its form through the form's `formdata` event, which fires whenever the
  // form builds its data (a submit, `new FormData(form)`). The data carries the live document, so an
  // edit the editor has not reported yet (it reports after a short debounce) is never lost. No
  // control is rendered for it: the surface is a contenteditable, which a form never reads.
  $effect(() => {
    const form = container?.closest('form');
    if (!form || !name || field.disabled) return;
    const fieldName = name;
    const addLiveValue = (event: FormDataEvent) => {
      event.formData.set(fieldName, editor ? editor.getMarkdown() : value);
    };
    form.addEventListener('formdata', addLiveValue);
    return () => form.removeEventListener('formdata', addLiveValue);
  });

  /** Moves focus into the editing surface. */
  export function focus(): void {
    editor?.focus();
  }

  /** The ProseMirror view behind the surface, for a host that drives the document itself. */
  export function getView() {
    return editor?.getView();
  }

  /** The Markdown of the live document, including an edit that has not been reported yet. */
  export function getMarkdown(): string {
    return editor?.getMarkdown() ?? value;
  }
</script>

{#snippet editorControl()}
  <div
    {...rest}
    bind:this={container}
    class={classNames('cinder-markdown-field', customClassName)}
    data-cinder-disabled={field.disabled || undefined}
  >
    {#if editable}
      <div class="cinder-markdown-field__bar">
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={toolbarVisible}
          onclick={() => (toolbarVisible = !toolbarVisible)}
        >
          {toolbarVisible ? 'Hide formatting' : 'Show formatting'}
        </Button>
      </div>
    {/if}
    <MarkdownEditor
      bind:this={editor}
      {id}
      bind:value
      label={label ?? 'Markdown editor'}
      readonly={!editable}
      toolbarEnabled={toolbarVisible && editable}
      onReady={() => (ready = true)}
      {...optionalProps}
    />
  </div>
{/snippet}

{#if context && !(label || description || error)}
  {@render editorControl()}
{:else}
  <FormFieldFrame
    id={field.id}
    label={context?.labelId ? undefined : label}
    labelAsCaption
    {description}
    {error}
    required={field.required}
    {optional}
    disabled={field.disabled}
    class="cinder-markdown-field-field"
    labelClass="cinder-markdown-field-label"
    descriptionClass="cinder-markdown-field-description"
    errorClass="cinder-markdown-field-error"
    descriptionId={context ? field.ownDescriptionId : undefined}
    errorId={context ? field.ownErrorId : undefined}
    control={editorControl}
  />
{/if}

<style>
  .cinder-markdown-field {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    inline-size: 100%;
  }

  .cinder-markdown-field__bar {
    display: flex;
    justify-content: flex-end;
  }
</style>
