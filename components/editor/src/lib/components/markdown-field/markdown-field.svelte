<script lang="ts" module>
  export type { MarkdownFieldProps } from './markdown-field.types.ts';
</script>

<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import { resolveFieldControl } from '@lostgradient/foundation/_internal/field-control.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import FormFieldFrame from '@lostgradient/foundation/_internal/form-field-frame.svelte';
  import FormValueInput from '@lostgradient/foundation/_internal/form-value-input.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { untrack } from 'svelte';
  import { setDocumentEditListener } from '../markdown-editor/document-edit-context.ts';
  import MarkdownEditor from '../markdown-editor/markdown-editor.svelte';
  import type { MarkdownFieldProps } from './markdown-field.types.ts';

  let {
    id,
    value = $bindable(''),
    name,
    form,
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
  let formValue: FormValueInput | undefined = $state();
  let fieldsetDisabled = $state(false);
  let requiredMessage = $state('');

  const initialValue = untrack(() => value) ?? '';
  // Whether the person has changed the surface since `value` last came from outside. Until then the
  // editor only holds its own spelling of `value`, which must not replace what was stored.
  let edited = false;
  let valueFromEditor: string | undefined;

  const disabledHere = $derived(field.disabled || fieldsetDisabled);
  const editable = $derived(!readonly && !disabledHere);
  const requiredErrorId = $derived(`${field.id}-required-error`);
  const shownError = $derived(error ?? (requiredMessage || undefined));
  const describedBy = $derived(
    error || !requiredMessage
      ? field.describedBy
      : [field.describedBy, requiredErrorId].filter(Boolean).join(' '),
  );
  // A contenteditable is not labelable, so a `<label for>` cannot name it: the surface is named by
  // pointing `aria-labelledby` at the label the frame (or the surrounding FormField) draws.
  const labelId = $derived(context?.labelId ?? (label ? `${field.id}-label` : undefined));

  // The editor's own props accept no explicit `undefined`, so each one is passed only when it is set.
  const optionalProps = $derived({
    ...(placeholder === undefined ? {} : { placeholder }),
    ...(describedBy === undefined ? {} : { 'aria-describedby': describedBy }),
  });

  /** Puts `next` in the native control. */
  function submitAs(next: string): void {
    formValue?.write(next);
    if (next !== '') requiredMessage = '';
  }

  setDocumentEditListener(() => {
    if (!editor) return;
    edited = true;
    // A surface with nothing in it submits an empty string, as a cleared textarea does.
    submitAs(editor.getMarkdown().replace(/^\n+$/, ''));
  });

  function acceptFromEditor(next: string): void {
    if (!edited) return;
    valueFromEditor = next;
    value = next;
  }

  // A `value` the editor did not report came from outside: it submits exactly as it was given.
  $effect(() => {
    const next = value ?? '';
    untrack(() => {
      if (next === valueFromEditor) return;
      edited = false;
      valueFromEditor = undefined;
      submitAs(next);
    });
  });

  function prepareReset(): () => void {
    const valueAtReset = value;
    return () => {
      requiredMessage = '';
      // A value set from outside since the event wins, as it would in a `textarea`. The editor
      // reporting an edit that was already made does not count.
      if (value !== valueAtReset && value !== valueFromEditor) return;
      edited = false;
      valueFromEditor = undefined;
      value = initialValue;
      // Also when `value` never moved: an edit can still be inside the editor's debounce.
      editor?.setMarkdown(initialValue);
      submitAs(initialValue);
    };
  }

  function refuse(message: string): void {
    requiredMessage = message;
    editor?.focus();
  }

  // A field that no longer blocks its form withdraws what it said when it refused.
  $effect(() => {
    if (!field.required || !editable) requiredMessage = '';
  });

  // A disabled fieldset disables a native control by itself, but not a contenteditable.
  $effect(() => {
    const element = container;
    if (!element) return;
    const fieldsets: HTMLFieldSetElement[] = [];
    for (
      let fieldset = element.closest('fieldset');
      fieldset;
      fieldset = fieldset.parentElement?.closest('fieldset') ?? null
    ) {
      fieldsets.push(fieldset);
    }
    if (fieldsets.length === 0) return;
    const read = () => {
      fieldsetDisabled = fieldsets.some(
        (fieldset) =>
          fieldset.disabled && !fieldset.querySelector(':scope > legend')?.contains(element),
      );
    };
    read();
    const observer = new MutationObserver(read);
    for (const fieldset of fieldsets) {
      observer.observe(fieldset, { attributes: true, attributeFilter: ['disabled'] });
    }
    return () => observer.disconnect();
  });

  // Clicking the label focuses the field, as a `<label for>` would. The listener sits on the root
  // and matches by id, because a surrounding FormField replaces its label element after mounting.
  $effect(() => {
    if (!container || !labelId) return;
    const root = container.getRootNode();
    const labelElementId = labelId;
    const focusSurface = (event: Event) => {
      const clickedLabel = event
        .composedPath()
        .some((node) => (node as Element).id === labelElementId);
      if (clickedLabel && !disabledHere) editor?.focus();
    };
    root.addEventListener('click', focusSurface);
    return () => root.removeEventListener('click', focusSurface);
  });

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
    set('aria-invalid', field.ariaInvalid ?? (requiredMessage ? 'true' : undefined));
    set('aria-required', field.required ? 'true' : undefined);
    set('aria-disabled', disabledHere ? 'true' : undefined);
  });
</script>

{#snippet editorControl()}
  <div
    {...rest}
    bind:this={container}
    class={classNames('cinder-markdown-field', customClassName)}
    data-cinder-disabled={disabledHere || undefined}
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
      bind:value={() => value, acceptFromEditor}
      onValueChange={(next: string) => {
        if (edited) onValueChange?.(next);
      }}
      label={label ?? 'Markdown editor'}
      readonly={!editable}
      toolbarEnabled={toolbarVisible && editable}
      onReady={() => (ready = true)}
      {...optionalProps}
    />
    <FormValueInput
      bind:this={formValue}
      value={initialValue}
      {name}
      {form}
      disabled={field.disabled}
      required={field.required && !readonly}
      oninvalid={refuse}
      onreset={prepareReset}
    />
  </div>
{/snippet}

<!-- Always framed, even inside a FormField that supplies everything: choosing a branch by whether a
     message exists would destroy the editor, and an unreported edit with it, when one appears. -->
<FormFieldFrame
  id={field.id}
  label={context?.labelId ? undefined : label}
  labelAsCaption
  {description}
  error={shownError}
  required={field.required}
  {optional}
  disabled={field.disabled}
  class="cinder-markdown-field-field"
  labelClass="cinder-markdown-field-label"
  descriptionClass="cinder-markdown-field-description"
  errorClass="cinder-markdown-field-error"
  descriptionId={context ? field.ownDescriptionId : undefined}
  errorId={field.ownErrorId ?? requiredErrorId}
  control={editorControl}
/>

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
