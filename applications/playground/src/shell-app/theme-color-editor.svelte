<script lang="ts">
  /*
   * The color editor (COR-263), registered for every color record. The visual picker, the
   * text field, and the numeric channel controls all edit one working value: the authored DTCG
   * color, in the space it is authored in. Apply validates through the runtime and commits one
   * transaction; an invalid text stays in its field and the input buffer and never reaches the
   * preview. A value outside sRGB, or authored in another space such as Display P3, is never
   * converted or clamped by the picker: the picker previews it, and editing through the picker
   * is an explicit choice that writes OKLCH. An alias stays linked until the user detaches it.
   */
  import { Button, Collapsible, ColorPicker, Input, Select } from '@lostgradient/cinder';
  import { untrack } from 'svelte';

  import ThemeDetachControl from './theme-detach-control.svelte';
  import { keepFocusAfterApply } from './theme-editor-focus.ts';
  import ThemeColorChannels from './theme-color-channels.svelte';
  import ThemeColorSummary from './theme-color-summary.svelte';
  import {
    aliasTargets,
    colorFromPicker,
    committedColor,
    pickerBinding,
  } from './theme-color-editing.ts';
  import {
    authoredSpaces,
    authoredText,
    colorToJson,
    convertTo,
    parseColorText,
    sameColor,
    spaceDefinition,
    type DtcgColor,
  } from './theme-color-model.ts';
  import { contextId, inputKey as bufferKey } from './theme-draft-types.ts';
  import GenericTokenEditor from './theme-token-editor-generic.svelte';
  import {
    buildEdit,
    defaultScope,
    editorMode,
    overrideScopeFor,
    overrideValue,
    scopeOptions,
    sourcePathOf,
    type EditScope,
  } from './theme-token-edit.ts';
  import type { TokenEditorProps } from './theme-token-editors.ts';
  import { anchoredFamily } from './theme-palette-proposal.ts';

  let { controller, workbench, row, compact = false }: TokenEditorProps = $props();

  let scopeChoice = $state<EditScope>(untrack(() => defaultScope(row)));
  let working = $state<DtcgColor | null>(null);
  let pickerEngaged = $state(false);
  let textError = $state<string | null>(null);
  let notice = $state<string | null>(null);

  const idBase = $derived(`theme-builder-color-${row.path.replaceAll('.', '-')}`);
  const draft = $derived(controller.draft);
  const envelope = $derived(draft?.envelope ?? null);
  const context = $derived(workbench.context);
  const scope = $derived(overrideScopeFor(scopeChoice, context));
  const mode = $derived(envelope === null ? 'literal' : editorMode(row, envelope, scope));
  const committed = $derived(
    envelope === null ? null : committedColor(row, envelope, context, scope),
  );
  const shown = $derived(working ?? committed);
  const dirty = $derived(working !== null && !sameColor(working, committed));
  /*
   * A typed value waiting to be kept makes Apply the one filled action: the family's palette
   * button steps back, so the eye lands on what keeps the value rather than on another task.
   */
  const keepsTyped = $derived(dirty && textError === null);
  const key = $derived(
    bufferKey(row.path, scopeChoice === 'shared' ? 'source' : contextId(context)),
  );
  const buffered = $derived(draft?.inputBuffer[key]);
  const options = $derived(scopeOptions(context));
  const subject = $derived(`${row.path} (${context.colorMode})`);
  const linked = $derived(mode === 'alias' || mode === 'recipe');
  /** A family's main color: changing it alone leaves the other color mode and its tiers behind. */
  const family = $derived(anchoredFamily(row.path));

  /*
   * A field that is partly in view takes focus without scrolling, so in a short sheet a tapped
   * field could sit half under the pinned Apply row. Once focused, a covered field is brought
   * into view; its scroll margin stops it above the row.
   */
  function revealFocused(event: FocusEvent): void {
    const field = event.target;
    const editor = event.currentTarget;
    if (!(field instanceof HTMLElement) || !(editor instanceof HTMLElement)) return;
    if (!field.matches('input, textarea, select, [role="combobox"]')) return;
    const actions = editor.querySelector<HTMLElement>('.actions');
    if (actions === null || actions.contains(field)) return;
    requestAnimationFrame(() => {
      const fieldBox = field.getBoundingClientRect();
      if (fieldBox.bottom > actions.getBoundingClientRect().top) {
        field.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function buildPalette(): void {
    if (family === undefined) return;
    workbench.openPalette({ family, seed: textError === null ? text : '' });
  }
  const aliasOf = $derived(
    envelope === null || scope === null
      ? []
      : aliasTargets(row, overrideValue(envelope, scope, row.path)),
  );
  const binding = $derived(shown === null ? null : pickerBinding(shown));
  const pickerUsable = $derived(binding !== null && (binding.direct || pickerEngaged));
  const shippedCss = $derived(controller.shippedValues.get(row.cssProperty) ?? 'Not evaluated yet');
  const draftCss = $derived(controller.draftValues.get(row.cssProperty) ?? 'Not evaluated yet');
  const overridden = $derived(controller.changedPaths.has(row.path));
  const text = $derived(buffered?.text ?? (shown === null ? '' : authoredText(shown)));
  const error = $derived(buffered?.error ?? textError ?? undefined);

  // The controls follow the committed value when the token, scope, context or revision
  // changes, unless the buffer holds text the user has not committed (a restored draft).
  $effect(() => {
    void committed;
    void key;
    working = null;
    textError = null;
    notice = null;
    pickerEngaged = false;
    const pending = untrack(() => controller.draft?.inputBuffer[key]);
    if (pending !== undefined) {
      const parsed = parseColorText(pending.text);
      if (parsed.ok) working = parsed.color;
    }
  });

  // The preview follows a valid typed value before it is applied, with every color drawn from it;
  // Enter or Apply commits it as one undo step (owner decision, 2026-12-15). Invalid text keeps
  // the preview at the last value that could be shown.
  $effect(() => {
    if (envelope === null || scope === null || textError !== null) return;
    if (!dirty || working === null) {
      void controller.previewEdit(null);
      return;
    }
    const built = buildEdit(row, envelope, context, scope, JSON.stringify(colorToJson(working)));
    if (built.ok) void controller.previewEdit(built.edit);
  });
  // Leaving the token or closing the editor puts the preview back on the committed theme.
  $effect(() => () => void untrack(() => controller.previewEdit(null)));

  $effect(() => {
    if (!options.find((option) => option.value === scopeChoice)?.disabled) return;
    scopeChoice = defaultScope(row);
  });

  /** One working value feeds every control; a change clears any text error. */
  function setWorking(next: DtcgColor): void {
    working = next;
    textError = null;
    notice = null;
    if (committed !== null && sameColor(next, committed)) controller.clearInputBuffer(key);
    else controller.setInputBuffer(key, { text: authoredText(next), error: null });
  }

  function editText(next: string): void {
    const parsed = parseColorText(next);
    if (parsed.ok) {
      working = parsed.color;
      textError = null;
      controller.setInputBuffer(key, { text: next, error: null });
    } else {
      textError = parsed.message;
      controller.setInputBuffer(key, { text: next, error: `${row.path}: ${parsed.message}` });
    }
  }

  function picked(value: string): void {
    if (binding === null) return;
    const writeSpace = binding.direct ? binding.writeSpace : 'oklch';
    const next = colorFromPicker(value, writeSpace);
    if (next === null) return;
    if (!binding.direct) notice = 'Edited through the picker: the value is now written as OKLCH.';
    setWorking(next);
  }

  function engagePicker(): void {
    pickerEngaged = true;
    notice = 'Picker edits will be written as OKLCH. The current value stays until you edit.';
  }

  function changeSpace(space: string): void {
    if (shown === null) return;
    const converted = convertTo(shown, space);
    if (converted === null) return;
    setWorking(converted);
    notice = `Converted from ${spaceDefinition(shown.colorSpace)?.label ?? shown.colorSpace} to ${spaceDefinition(space)?.label ?? space}. The source changes only when you apply.`;
  }

  async function apply(): Promise<void> {
    if (envelope === null || working === null || textError !== null) return;
    const built = buildEdit(row, envelope, context, scope, JSON.stringify(colorToJson(working)));
    if (!built.ok) {
      controller.setInputBuffer(key, { text, error: `${row.path}: ${built.message}` });
      controller.announcement = `${row.path}: ${built.message}`;
      return;
    }
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Edit ${row.name}`,
      edit: built.edit,
      inputKey: key,
    });
    if (!outcome.ok) {
      const message = `${outcome.path ?? row.path}: ${outcome.message}`;
      controller.setInputBuffer(key, { text, error: message });
      controller.announcement = message;
    }
  }

  async function resetField(): Promise<void> {
    const path = envelope === null ? row.path : sourcePathOf(envelope, row.path);
    await controller.reset({ kind: 'field', path }, `Reset ${row.path}`);
    controller.clearInputBuffer(key);
  }

  function keydown(event: KeyboardEvent): void {
    // An overlay holding this editor (the phone's editor sheet) already took Escape and closed.
    if (event.key === 'Escape' && event.defaultPrevented) return;
    // Enter applies from a field the color is typed in; on a button it presses that button.
    const typedIn =
      event.target instanceof HTMLInputElement &&
      !['button', 'checkbox', 'radio', 'range', 'submit', 'reset'].includes(event.target.type);
    if (event.key === 'Enter' && !event.isComposing && typedIn) {
      event.preventDefault();
      void apply();
    } else if (event.key === 'Escape' && (buffered !== undefined || dirty)) {
      event.preventDefault();
      event.stopPropagation();
      working = null;
      controller.clearInputBuffer(key);
    }
  }
</script>

{#if mode === 'css-only' || shown === null}
  <GenericTokenEditor {controller} {workbench} {row} />
{:else}
  <div class="color-editor" data-testid="color-token-editor" onfocusin={revealFocused}>
    <!-- Setting a family's main color for one color mode left dark mode on
         the shipped blue, so the palette, which sets light, dark and the colors drawn from it
         together, leads (owner decision, 2026-12-15). Editing this one token comes after it. -->
    {#if family !== undefined}
      <section
        class="main-color"
        aria-labelledby={`${idBase}-main-color`}
        data-testid="palette-suggestion"
      >
        <h3 id={`${idBase}-main-color`} class="main-color__title">Set your main {family} color</h3>
        <p class="note">
          A palette sets light and dark mode and the colors drawn from them in one step, with
          readable contrast in both.
        </p>
        <Button
          label="Create a palette from this color"
          variant={keepsTyped ? 'secondary' : 'primary'}
          size="sm"
          onclick={buildPalette}
        />
        <p class="note">Or change only this token below.</p>
      </section>
    {/if}

    {#snippet valuesList()}
      <dl class="values">
        <div>
          <dt>Cinder’s value</dt>
          <dd><code data-testid="shipped-value">{shippedCss}</code></dd>
        </div>
        <div>
          <dt>Your value</dt>
          <dd><code data-testid="draft-value">{draftCss}</code></dd>
        </div>
      </dl>
    {/snippet}

    {#if !compact}
      {@render valuesList()}
    {/if}

    <Select
      id={`${idBase}-scope`}
      label="Apply to"
      {options}
      value={scopeChoice}
      onchange={(event) => (scopeChoice = event.currentTarget.value as EditScope)}
    />

    {#if family !== undefined && scopeChoice === 'color-mode'}
      <p class="note" data-testid="scope-note">
        This changes the {family} color in {context.colorMode} mode only.
      </p>
    {/if}

    {#if linked}
      <p class="note" data-testid={mode === 'alias' ? 'alias-note' : 'recipe-note'}>
        {#if mode === 'alias'}
          This token is linked to {aliasOf.length > 0 ? aliasOf.join(', ') : 'another token'} and shows
          its resolved color. It stays linked until you detach it; detaching shows every change first.
        {:else}
          A trusted CSS recipe derives this color{row.recipeInputs.length > 0
            ? ` from ${row.recipeInputs.join(', ')}`
            : ''}. It stays derived until you replace it with a literal color.
        {/if}
      </p>
      <ThemeDetachControl
        {controller}
        {workbench}
        {row}
        {scope}
        label={mode === 'alias' ? 'Detach alias' : 'Replace recipe with literal color'}
      />
    {:else}
      <div class="editing" onkeydown={keydown} role="presentation">
        <Input
          id={`${idBase}-text`}
          label="Color value"
          description="A literal color in the space you type it in, for example oklch(0.5 0.22 270) or color(display-p3 1 0 0)."
          value={text}
          {...error === undefined ? {} : { error }}
          onValueChange={editText}
        />

        {#if compact}
          <!-- The phone's sheet sits under the preview strip at half height (owner decision,
               2026-12-15): the value field and Apply fit, and the other ways in fold away. -->
          <Collapsible variant="flat" trigger="More ways to set the color">
            {#snippet children()}
              <div class="editing">
                {@render valuesList()}
                {@render otherWays()}
              </div>
            {/snippet}
          </Collapsible>
        {:else}
          {@render otherWays()}
        {/if}
      </div>
    {/if}

    {#snippet otherWays()}
      <Select
        id={`${idBase}-space`}
        label="Authored color space"
        options={authoredSpaces().map((space) => ({ value: space.space, label: space.label }))}
        value={shown.colorSpace}
        onchange={(event) => changeSpace(event.currentTarget.value)}
      />

      <ThemeColorChannels color={shown} {subject} idPrefix={idBase} onChange={setWorking} />

      {#if binding !== null}
        <div class="picker" data-testid="color-picker-region">
          <ColorPicker
            label={`Color picker for ${subject}`}
            labelVisible={false}
            alpha
            format="oklch"
            value={binding.value}
            disabled={!pickerUsable}
            onValueCommit={picked}
          />
          {#if !binding.direct}
            <p class="note" data-testid="picker-preview-note">{binding.reason}</p>
            {#if !pickerEngaged}
              <Button
                label="Edit with the picker (writes OKLCH)"
                variant="secondary"
                onclick={engagePicker}
              />
            {/if}
          {/if}
        </div>
      {/if}
    {/snippet}

    {#if notice !== null}
      <p class="note" role="status" data-testid="color-editor-notice">{notice}</p>
    {/if}

    <div class="actions">
      <Button
        label="Apply"
        variant={family === undefined || keepsTyped ? 'primary' : 'secondary'}
        disabled={!dirty || textError !== null}
        onclick={(event) => {
          const button = event.currentTarget;
          void apply().then(() => keepFocusAfterApply(button, event));
        }}
      />
      <Button
        label="Reset field"
        variant="secondary"
        disabled={!overridden}
        onclick={() => void resetField()}
      />
    </div>

    <!-- What the color is and what it reaches comes after the controls that change it, so the
         value field and Apply are in view when the editor opens. -->
    {#if envelope !== null}
      <ThemeColorSummary
        {row}
        {envelope}
        {context}
        color={shown}
        onFollow={(path) => workbench.followToken(path, row.path)}
      />
    {/if}
  </div>
{/if}

<style>
  .editing,
  .picker {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  /*
   * One column: a stack, not a grid. The pinned Apply row overlaps whatever scrolls under it,
   * and a grid's rows would then read as two items side by side.
   */
  .color-editor {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
  }
  .values {
    display: grid;
    gap: 4px;
    margin: 0;
    font-size: var(--cinder-text-sm);
  }
  .values > div {
    display: grid;
    grid-template-columns: minmax(5rem, 6rem) minmax(0, 1fr);
    gap: 8px;
  }
  dt {
    color: var(--cinder-text-muted);
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
  }
  .main-color {
    display: grid;
    justify-items: start;
    gap: 6px;
    padding: 12px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
  }
  .main-color__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
  }
  .note {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  /*
   * The color picker sits between the value fields and Apply, so a value typed above it left
   * Apply off screen. In the inspector column the row pins to the bottom of the column while the
   * editor is in view, beside whatever field is being edited. The phone's sheet is too short to
   * give a pinned row the room.
   */
  /* Apply stays in view below the controls that change it, in the inspector column and in the
     phone's editor sheet: one row of two buttons, so it never takes much of a short sheet. */
  .actions {
    position: sticky;
    inset-block-end: 0;
    z-index: 1;
    padding-block: 8px;
    border-block-start: 1px solid var(--cinder-border-muted);
    /* The surface the editor sits on, so the pinned row covers what scrolls beneath it. */
    background: var(--_theme-editor-surface, var(--cinder-surface-raised));
  }
  /* A control scrolled into view to be edited, or reached with Tab, stops above the pinned row
     instead of under it: fields, selects and buttons alike. */
  .color-editor :global(:is(a[href], button, input, select, textarea)) {
    scroll-margin-block-end: 4.5rem;
  }
</style>
