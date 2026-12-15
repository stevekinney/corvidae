<script lang="ts" module>
  export type { MarkdownEditorMode, MarkdownEditorProps } from './markdown-editor.types.ts';
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import Bold from '@lucide/svelte/icons/bold';
  import Italic from '@lucide/svelte/icons/italic';
  import Link from '@lucide/svelte/icons/link';
  import List from '@lucide/svelte/icons/list';
  import type { MarkdownEditorProps } from './markdown-editor.types.ts';
  import { applyMarkdownCommand, type MarkdownCommand } from './markdown-editor-commands.ts';
  import { resolveFieldControl } from '../../_internal/field-control.ts';
  import { getFormFieldContext } from '../../_internal/form-field-context.ts';
  import FormFieldFrame from '../../_internal/form-field-frame.svelte';
  import { classNames } from '../../utilities/class-names.ts';
  import Button from '../button/button.svelte';
  import Markdown from '../markdown/markdown.svelte';
  import Segment from '../segment/segment.svelte';
  import SegmentedControl from '../segmented-control/segmented-control.svelte';
  import Toolbar from '../toolbar/toolbar.svelte';
  import ToolbarGroup from '../toolbar/toolbar-group.svelte';

  let {
    id,
    value = $bindable(''),
    mode = $bindable('write'),
    label,
    description,
    error,
    rows = 8,
    disabled,
    readonly,
    required,
    optional = false,
    class: customClassName,
    'aria-describedby': consumerDescribedBy,
    'aria-invalid': consumerInvalid,
    oninvalid: consumerOnInvalid,
    ...rest
  }: MarkdownEditorProps = $props();

  const context = getFormFieldContext();
  const field = $derived(
    resolveFieldControl({
      id,
      generatedId: id,
      context,
      hasDescription: !!description,
      hasError: !!error,
      localIdNamespace: 'markdown-editor',
      consumerDescribedBy,
      consumerInvalid,
      required: required ?? undefined,
      disabled,
    }),
  );

  let textareaElement: HTMLTextAreaElement | undefined = $state();
  const writing = $derived(mode === 'write');

  async function runCommand(command: MarkdownCommand): Promise<void> {
    const element = textareaElement;
    if (!element || field.disabled || readonly) return;
    const next = applyMarkdownCommand(command, {
      value,
      selectionStart: element.selectionStart,
      selectionEnd: element.selectionEnd,
    });
    value = next.value;
    await tick();
    element.focus();
    element.setSelectionRange(next.selectionStart, next.selectionEnd);
  }

  // A hidden textarea cannot take focus, so a failed native validation would give no feedback. Return
  // to Write mode and re-report so the browser can focus the field and show its message.
  async function handleInvalid(
    event: Event & { currentTarget: HTMLTextAreaElement },
  ): Promise<void> {
    const element = event.currentTarget;
    (consumerOnInvalid as ((event: Event) => void) | null | undefined)?.(event);
    if (mode === 'write') return;
    mode = 'write';
    await tick();
    element.focus();
    element.reportValidity();
  }

  const commands: { command: MarkdownCommand; label: string }[] = [
    { command: 'bold', label: 'Bold' },
    { command: 'italic', label: 'Italic' },
    { command: 'link', label: 'Link' },
    { command: 'list', label: 'Bulleted list' },
  ];
</script>

{#snippet editorControl()}
  <div class={classNames('cinder-markdown-editor', customClassName)} data-cinder-mode={mode}>
    <div class="cinder-markdown-editor__bar">
      <SegmentedControl
        id={`${id}-mode`}
        label="Editor mode"
        labelVisible={false}
        size="sm"
        bind:value={mode}
        disabled={field.disabled}
        selectionRequired
      >
        <Segment value="write">Write</Segment>
        <Segment value="preview">Preview</Segment>
      </SegmentedControl>
      {#if writing}
        <Toolbar aria-label="Formatting" class="cinder-markdown-editor__toolbar">
          <ToolbarGroup>
            {#each commands as item (item.command)}
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                aria-label={item.label}
                disabled={field.disabled || readonly}
                onclick={() => runCommand(item.command)}
              >
                {#if item.command === 'bold'}<Bold aria-hidden="true" />
                {:else if item.command === 'italic'}<Italic aria-hidden="true" />
                {:else if item.command === 'link'}<Link aria-hidden="true" />
                {:else}<List aria-hidden="true" />{/if}
              </Button>
            {/each}
          </ToolbarGroup>
        </Toolbar>
      {/if}
    </div>
    <!-- The textarea stays mounted in Preview (hidden) so its value still submits with a form. -->
    <textarea
      bind:this={textareaElement}
      {id}
      {rows}
      hidden={!writing}
      disabled={field.disabled}
      {readonly}
      required={field.required}
      oninvalid={handleInvalid}
      class="cinder-_input-frame cinder-textarea cinder-markdown-editor__textarea"
      aria-invalid={field.ariaInvalid}
      aria-describedby={field.describedBy}
      bind:value
      {...rest}></textarea>
    {#if !writing}
      <div
        class="cinder-markdown-editor__preview"
        role="region"
        aria-label="Preview"
        data-testid="markdown-editor-preview"
      >
        {#if value.trim().length > 0}
          <Markdown content={value} />
        {:else}
          <p class="cinder-markdown-editor__empty">Nothing to preview.</p>
        {/if}
      </div>
    {/if}
  </div>
{/snippet}

{#if context && !(label || description || error)}
  {@render editorControl()}
{:else}
  <FormFieldFrame
    id={field.id}
    label={context?.labelId ? undefined : label}
    {description}
    {error}
    required={field.required}
    {optional}
    disabled={field.disabled}
    class="cinder-markdown-editor-field"
    labelClass="cinder-markdown-editor-label"
    descriptionClass="cinder-markdown-editor-description"
    errorClass="cinder-markdown-editor-error"
    descriptionId={context ? field.ownDescriptionId : undefined}
    errorId={context ? field.ownErrorId : undefined}
    control={editorControl}
  />
{/if}
