<script lang="ts" module>
  // The frame every Cinder text field draws: control edge, focus ring, invalid and disabled states.
  import '@lostgradient/foundation/components/_input-frame.css';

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
  import { knownToolbarButtons } from '../markdown-editor/editor-toolbar/toolbar-button-names.ts';
  import { setMarkdownFieldEditorOptions } from '../markdown-editor/field-options-context.ts';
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
    rows = 4,
    required,
    optional = false,
    readonly = false,
    disabled,
    toolbarVisible = $bindable(true),
    toolbarButtons,
    toolbarLabel = 'Formatting toolbar',
    toolbarButtonLabels,
    onBeforeKeyDown,
    suppressRemoteImages = false,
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

  // The toggle sits on the label's row. Inside a surrounding FormField, or with no label, the
  // frame draws no label here, so it takes a row of its own.
  const onLabelRow = $derived(!!label && !context?.labelId);

  const shownButtons = $derived(
    toolbarButtons === undefined ? undefined : knownToolbarButtons(toolbarButtons),
  );
  // A list that names no button asks for no toolbar, so there is nothing to show or hide.
  const hasToolbar = $derived(shownButtons?.length !== 0);

  setMarkdownFieldEditorOptions({
    toolbarButtons: () => shownButtons,
    toolbarLabel: () => toolbarLabel,
    toolbarButtonLabels: () => toolbarButtonLabels,
    suppressRemoteImages: () => suppressRemoteImages,
  });

  // The editor's own props accept no explicit `undefined`, so this is passed only when it is set.
  const optionalProps = $derived(
    describedBy === undefined ? {} : { 'aria-describedby': describedBy },
  );

  /** Puts `next` in the native control. */
  function submitAs(next: string): void {
    formValue?.write(next);
    if (next !== '') requiredMessage = '';
  }

  setDocumentEditListener(() => {
    if (!editor) return;
    edited = true;
    // No empty block is written, so a surface with nothing in it submits an empty string, as a
    // cleared textarea does.
    submitAs(editor.getMarkdown());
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

  /**
   * Focus the editing surface, with the caret where it was, or before the first character for
   * `start` and after the last for `end`. Called before the editor is ready, the focus comes once
   * it is, unless focus has moved to another element or the person has pressed elsewhere by then. A
   * disabled or readonly field takes no focus.
   */
  export function focus(caret?: 'start' | 'end'): void {
    // Untracked, so an effect that asks once does not ask again when the field changes.
    untrack(() => {
      if (!disabledHere) editor?.focus(caret);
    });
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

{#snippet toolbarToggle()}
  <Button
    variant="ghost"
    size="sm"
    class="cinder-markdown-field__toggle"
    aria-pressed={toolbarVisible}
    onclick={() => (toolbarVisible = !toolbarVisible)}
  >
    {toolbarVisible ? 'Hide formatting' : 'Show formatting'}
  </Button>
{/snippet}

{#snippet editorControl()}
  <div
    {...rest}
    bind:this={container}
    class={classNames('cinder-markdown-field', customClassName)}
    data-cinder-disabled={disabledHere || undefined}
    style:--_cinder-markdown-field-rows={rows}
  >
    {#if editable && hasToolbar && !onLabelRow}
      <div class="cinder-markdown-field__bar">{@render toolbarToggle()}</div>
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
      toolbarEnabled={toolbarVisible && editable && hasToolbar}
      onReady={() => (ready = true)}
      onBeforeKeyDown={(event: KeyboardEvent) => onBeforeKeyDown?.(event)}
      placeholder={placeholder ?? ''}
      {...optionalProps}
      class="cinder-_input-frame cinder-markdown-field__frame"
      data-invalid={field.ariaInvalid || requiredMessage ? '' : undefined}
      data-disabled={disabledHere ? '' : undefined}
      data-field-readonly={readonly && !disabledHere ? '' : undefined}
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
  labelSuffix={editable && hasToolbar && onLabelRow ? toolbarToggle : undefined}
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

  :global(.cinder-markdown-field-field > .cinder-form-field__label-row) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
  }

  /* A quiet toggle in both states: the label says which way it goes, so it takes none of the filled
     face a pressed Button otherwise wears. These rules are unlayered, so they replace that face's
     hover, focus and forced-colors rules too, and restate the ghost ones. */
  :global(.cinder-button.cinder-markdown-field__toggle) {
    /* Its box ends on the field's edge, also when a long label wraps it onto its own line. */
    margin-inline-start: auto;
    background: transparent;
    border-color: transparent;
    color: var(--cinder-text-muted);
  }

  @media (hover: hover) {
    :global(.cinder-button.cinder-markdown-field__toggle:hover) {
      background: var(--cinder-surface-hover);
    }
  }

  :global(.cinder-button.cinder-markdown-field__toggle:active) {
    background: var(--cinder-surface-pressed);
  }

  :global(.cinder-button.cinder-markdown-field__toggle:focus-visible) {
    box-shadow: var(--_cinder-focus-ring-shadow);
  }

  @media (forced-colors: active) {
    :global(.cinder-button.cinder-markdown-field__toggle) {
      background: ButtonFace;
      border-color: ButtonBorder;
      color: ButtonText;
    }
  }

  /* The toggle takes no height from its label's row, so the field lines up with its neighbours. Not
     with a coarse pointer: a 44px target does not fit in the aligned row. */
  @media not (any-pointer: coarse) {
    :global(.cinder-form-field__label-row > .cinder-button.cinder-markdown-field__toggle) {
      min-height: 0;
      block-size: 1.25rem;
      padding-block: 0;
      margin-block: -0.1875rem;
    }
  }

  /* The frame hugs its content, and the surface holds the least height, in its own lines. */
  .cinder-markdown-field :global(.markdown-editor-wrapper) {
    min-height: 0;
  }

  .cinder-markdown-field :global(.markdown-editor.surface) {
    min-height: calc(var(--_cinder-markdown-field-rows) * 1lh + 2 * var(--cinder-space-5));
    /* A touch screen's field floor keeps the text at 16px, so focusing it never zooms the page. */
    font-size: max(var(--_cinder-field-text-floor, 0px), var(--cinder-text-base));
  }

  /* The last block's spacing would add to the least height, and a field ends at its text. */
  .cinder-markdown-field :global(.markdown-editor.surface .ProseMirror > :last-child) {
    margin-block-end: 0;
  }

  /* The frame draws the field's fill and its one focus ring, so the surface draws neither. */
  .cinder-markdown-field :global(.markdown-editor.surface[data-readonly]) {
    background: transparent;
  }

  .cinder-markdown-field :global(.markdown-editor.surface:focus-visible) {
    outline: none;
    box-shadow: none;
  }

  /* The ring belongs to the surface. A focused toolbar button draws its own. */
  .cinder-markdown-field
    :global(
      .cinder-markdown-field__frame:focus-within:not(:has(.markdown-editor.surface:focus-within))
    ) {
    outline: none;
    border-color: var(--cinder-control-border);
    box-shadow: none;
  }

  .cinder-markdown-field
    :global(
      .cinder-markdown-field__frame[data-invalid]:focus-within:not(
          :has(.markdown-editor.surface:focus-within)
        )
    ) {
    border-color: var(--cinder-control-border-invalid);
  }

  /* Read-only, as Textarea draws it: a recessed fill, a dashed edge, the text in full colour. */
  .cinder-markdown-field :global(.cinder-markdown-field__frame[data-field-readonly]) {
    /* cinder-allow-raw-color: structural-pattern — a theme-arm pick between two surface tokens, not a colour literal */
    background: light-dark(
      color-mix(in oklch, var(--cinder-surface-inset), var(--cinder-border-ink) 6%),
      var(--cinder-surface-raised)
    );
    border-style: dashed;
    cursor: default;
    caret-color: transparent;
  }
</style>
