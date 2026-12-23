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
  import { Button, ColorPicker, Input, Select } from '@lostgradient/cinder';
  import { applyIcon, discardIcon, paletteIcon, resetIcon } from './theme-action-icons.svelte';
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
    colorToJson,
    displayText,
    convertTo,
    parseColorText,
    readableCss,
    sameColor,
    spaceDefinition,
    type DtcgColor,
  } from './theme-color-model.ts';
  import { contextId, inputKey as bufferKey } from './theme-draft-types.ts';
  import GenericTokenEditor from './theme-token-editor-generic.svelte';
  import {
    fieldReset,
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
  import { PaletteFitCancelled } from './theme-palette-contrast.ts';
  import { fittedPaletteState, paletteDraftState } from './theme-palette-from-color.ts';
  import { anchoredFamily, familyMembers } from './theme-palette-proposal.ts';
  import ThemeEditorActions from './theme-editor-actions.svelte';
  import ThemeEditorAdvanced from './theme-editor-advanced.svelte';

  let { controller, workbench, row, compact = false }: TokenEditorProps = $props();

  /**
   * A family's main color sets its whole palette in both modes by default (UX audit A5); any
   * other color starts in the scope its token defaults to.
   */
  const startingScope = (): EditScope =>
    anchoredFamily(row.path) === undefined ? defaultScope(row) : 'palette';
  let scopeChoice = $state<EditScope>(untrack(startingScope));
  let working = $state<DtcgColor | null>(null);
  let pickerEngaged = $state(false);
  let actionsHeight = $state(0);
  let textError = $state<string | null>(null);
  let notice = $state<string | null>(null);
  /** A brand color being drawn into its palette and fitted to the checks, which takes a moment. */
  let drawingText = $state<string | null>(null);
  let drawingSequence = 0;
  const drawing = $derived(drawingText !== null);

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
  const key = $derived(
    bufferKey(row.path, scopeChoice === 'shared' ? 'source' : contextId(context)),
  );
  const buffered = $derived(draft?.inputBuffer[key]);
  const options = $derived(scopeOptions(context, anchoredFamily(row.path) !== undefined));
  const subject = $derived(`${row.path} (${context.colorMode})`);
  const linked = $derived(mode === 'alias' || mode === 'recipe');
  /** A family's main color: changing it alone leaves the other color mode and its tiers behind. */
  const family = $derived(anchoredFamily(row.path));
  /** The main color sets its family in both modes; any other scope changes this token alone. */
  const wholePalette = $derived(family !== undefined && scopeChoice === 'palette');
  const familyPaths = $derived(
    family === undefined ? [] : familyMembers(family).map((member) => member.path),
  );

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
  const overridden = $derived(
    wholePalette
      ? familyPaths.some((path) => controller.changedPaths.has(path))
      : controller.changedPaths.has(row.path),
  );
  /** Typed or dragged and not applied yet: Discard draft drops it, leaving the saved value. */
  const drafted = $derived(buffered !== undefined || dirty);
  const text = $derived(buffered?.text ?? (shown === null ? '' : displayText(shown)));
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
    if (wholePalette && family !== undefined) {
      const state = paletteDraftState({
        color: working,
        family,
        envelope,
        locked: controller.lockedPaths,
      });
      void controller.previewEdit(state === null ? null : { kind: 'replace', state });
      return;
    }
    const built = buildEdit(row, envelope, context, scope, JSON.stringify(colorToJson(working)));
    if (built.ok) void controller.previewEdit(built.edit);
  });
  // Leaving the token or closing the editor puts the preview back on the committed theme.
  $effect(() => () => void untrack(() => controller.previewEdit(null)));

  $effect(() => {
    if (!options.find((option) => option.value === scopeChoice)?.disabled) return;
    scopeChoice = startingScope();
  });

  /** One working value feeds every control; a change clears any text error. */
  function setWorking(next: DtcgColor): void {
    working = next;
    textError = null;
    notice = null;
    if (committed !== null && sameColor(next, committed)) controller.clearInputBuffer(key);
    else controller.setInputBuffer(key, { text: displayText(next), error: null });
  }

  function editText(next: string): void {
    const parsed = parseColorText(next);
    if (parsed.ok && committed !== null && sameColor(parsed.color, committed)) {
      // Typing the saved value back is no draft: nothing waits to be applied.
      working = null;
      textError = null;
      controller.clearInputBuffer(key);
    } else if (parsed.ok) {
      working = parsed.color;
      textError = null;
      controller.setInputBuffer(key, { text: next, error: null });
    } else {
      textError = parsed.message;
      controller.setInputBuffer(key, { text: next, error: `${row.path}: ${parsed.message}` });
    }
  }

  function fromPicker(value: string): DtcgColor | null {
    if (binding === null) return null;
    return colorFromPicker(value, binding.direct ? binding.writeSpace : 'oklch');
  }

  /** While the picker moves, the preview follows it (UX audit A9); the draft keeps on release. */
  function dragging(value: string): void {
    const next = fromPicker(value);
    if (next === null) return;
    working = next;
    textError = null;
  }

  function picked(value: string): void {
    const next = fromPicker(value);
    if (next === null || binding === null) return;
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

  /** The brand color drawn into its family, fitted to the checks, kept as one undo step. */
  async function applyPalette(color: DtcgColor): Promise<void> {
    if (drawingText === text) return;
    // Busy until the palette is kept, and an earlier note about where a color went is cleared,
    // so nothing on screen describes the last color while the next one is drawn.
    const sequence = ++drawingSequence;
    drawingText = text;
    notice = null;
    try {
      await drawPalette(color, sequence);
    } finally {
      if (sequence === drawingSequence) drawingText = null;
    }
  }

  async function drawPalette(color: DtcgColor, sequence: number): Promise<void> {
    if (envelope === null || family === undefined || draft === null) return;
    // The fit takes a moment. An undo, another edit or a switch of theme meanwhile makes the
    // state it was drawn from stale, and committing it would overwrite that change.
    // Typing on or Discard draft change only the typed text, not the revision, so the text the
    // fit started from fences it too: a stale fit never keeps a color the person moved past.
    const { id } = envelope;
    const { revision } = draft;
    const typedText = text;
    const isCurrent = (): boolean =>
      sequence === drawingSequence &&
      controller.draft?.envelope.id === id &&
      controller.draft.revision === revision &&
      text === typedText;
    const fitted = await fittedPaletteState({
      color,
      family,
      envelope,
      locked: controller.lockedPaths,
      evaluator: controller.themeEvaluator,
      revision,
      isCurrent,
    }).catch((thrown: unknown) =>
      thrown instanceof PaletteFitCancelled
        ? null
        : {
            ok: false as const,
            message: thrown instanceof Error ? thrown.message : String(thrown),
          },
    );
    if (fitted === null || !isCurrent()) return;
    if (!fitted.ok) {
      controller.setInputBuffer(key, { text, error: `${row.path}: ${fitted.message}` });
      controller.announcement = `${row.path}: ${fitted.message}`;
      return;
    }
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Set the ${family} color`,
      edit: { kind: 'replace', state: fitted.state },
      inputKey: key,
      isCurrent,
    });
    if (sequence !== drawingSequence) return;
    if (!outcome.ok) {
      if (!isCurrent()) return;
      const message = `${outcome.path ?? row.path}: ${outcome.message}`;
      controller.setInputBuffer(key, { text, error: message });
      controller.announcement = message;
      return;
    }
    // The fit keeps text on the color readable. When that meant moving the color itself, say
    // where it went, rather than leave a value the person did not type to be discovered.
    notice =
      fitted.moved.length === 0
        ? null
        : `To keep text on it readable, your color became ${fitted.moved
            .map((moved) => `${displayText(moved.color)} in ${moved.colorMode} mode`)
            .join(' and ')}.`;
  }

  async function apply(): Promise<void> {
    if (envelope === null || working === null || textError !== null) return;
    if (wholePalette) return applyPalette(working);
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

  /**
   * Back to Cinder's value at the chosen scope (UX audit A1): the whole family for a main color,
   * else this token in the scope "Apply to" names, never another mode behind the person's back.
   */
  async function resetField(): Promise<void> {
    if (envelope === null) return;
    const source = (path: string): string => sourcePathOf(envelope, path);
    if (wholePalette && family !== undefined) {
      const paths = familyPaths.filter((path) => !controller.lockedPaths.has(path)).map(source);
      await controller.reset({ kind: 'fields', paths }, `Reset the ${family} color`);
    } else {
      const reset = fieldReset(envelope, row.path, scope);
      await controller.reset(reset.scope, reset.label);
    }
    controller.clearInputBuffer(key);
  }

  /** Drop what was typed or dragged and not applied; the saved value stays (UX audit A3). */
  function discardDraft(): void {
    working = null;
    textError = null;
    notice = null;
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
    } else if (event.key === 'Escape' && drafted) {
      event.preventDefault();
      event.stopPropagation();
      discardDraft();
    }
  }
  const applyDisabled = $derived(!dirty || textError !== null || drawingText === text);
</script>

{#if mode === 'css-only' || shown === null}
  <GenericTokenEditor {controller} {workbench} {row} {compact} />
{:else}
  <div
    class="color-editor"
    data-testid="color-token-editor"
    style:--_theme-actions-height={`${actionsHeight}px`}
    onfocusin={revealFocused}
  >
    {#snippet valuesList()}
      <dl class="values">
        <div>
          <dt>Cinder’s value</dt>
          <dd><code data-testid="shipped-value">{readableCss(shippedCss)}</code></dd>
        </div>
        <div>
          <dt>Your value</dt>
          <dd>
            <code data-testid="draft-value" data-css-value={draftCss}>{readableCss(draftCss)}</code>
          </dd>
        </div>
      </dl>
    {/snippet}

    {#snippet scopeSelect()}
      <Select
        id={`${idBase}-scope`}
        label="Apply to"
        {options}
        value={scopeChoice}
        onchange={(event) => (scopeChoice = event.currentTarget.value as EditScope)}
      />
    {/snippet}

    {#if linked}
      {@render scopeSelect()}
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
      <!-- The value leads, then where it applies, then the picker (UX audit B4): at 1280 by 800
           and in the phone's half-height sheet the field is in view when the editor opens. The
           color space and its channels are in Advanced (B5): the picker is not an OKLCH control,
           so the two never sat together as one. -->
      <div class="editing" onkeydown={keydown} role="presentation">
        <Input
          id={`${idBase}-text`}
          label="Color value"
          data-editor-field
          {...compact ? {} : { description: 'Any CSS color, such as #3366ff.' }}
          value={text}
          {...error === undefined ? {} : { error }}
          onValueChange={editText}
        />
      </div>
      <!-- In the phone's half-height sheet the picker comes straight after the value: in Advanced
           it went unnoticed, and a color could only be typed. -->
      {#if !compact}{@render scopeSelect()}{/if}
      <div class="editing" class:editing--compact={compact} onkeydown={keydown} role="presentation">
        {@render picker()}
      </div>
      {#if compact}{@render scopeSelect()}{/if}
    {/if}

    <!-- Setting a family's main color for one color mode left dark mode on the shipped blue
         and the colors drawn from it behind (UX audit A5), so its Apply sets the whole family in
         both modes. The palette panel stays one step away for adjusting each role. -->
    {#if family !== undefined}
      <div class="palette-lead" data-testid="palette-suggestion">
        <p class="note">
          {#if wholePalette}
            Apply sets your {family} color in light and dark mode, with the colors drawn from it and readable
            contrast in both.
          {:else}
            Only <code>{row.path}</code> changes. The other {family} colors stay as they are, so text
            on this color can become hard to read.
          {/if}
        </p>
        <Button
          label="Adjust each color in the palette"
          leadingIcon={paletteIcon}
          variant="secondary"
          size="sm"
          onclick={buildPalette}
        />
      </div>
    {/if}

    {#snippet channels()}
      <Select
        id={`${idBase}-space`}
        label="Color space"
        options={authoredSpaces().map((space) => ({ value: space.space, label: space.label }))}
        value={shown.colorSpace}
        onchange={(event) => changeSpace(event.currentTarget.value)}
      />

      <ThemeColorChannels color={shown} {subject} idPrefix={idBase} onChange={setWorking} />
    {/snippet}

    {#snippet picker()}
      {#if binding !== null}
        <div class="picker" data-testid="color-picker-region">
          <ColorPicker
            label={`Color picker for ${subject}`}
            labelVisible={false}
            alpha
            format="oklch"
            value={binding.value}
            disabled={!pickerUsable}
            onValueChange={dragging}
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

    {#if drawing}
      <p class="note" role="status" data-testid="palette-drawing">
        Drawing your {family} colors for light and dark mode…
      </p>
    {/if}

    {#if !compact}
      {@render valuesList()}
    {/if}

    <!-- Everything else about the color is one step away, after the controls that change it
         (UX audit B4): its color space and channels, and what it is and reaches. -->
    <ThemeEditorAdvanced {controller} {workbench} {row} {compact}>
      {#snippet extra()}
        <div class="editing" data-testid="color-advanced">
          <!-- The phone's sheet is half height (owner decision, 2026-12-15): the value field, the
               picker and Apply fit, and the comparison waits here with the rest. -->
          {#if compact}
            {@render valuesList()}
          {/if}
          {#if !linked}
            <!-- Enter applies and Escape discards from a channel field as from the value. -->
            <div class="editing" onkeydown={keydown} role="presentation">
              {@render channels()}
            </div>
          {/if}
          {#if envelope !== null}
            <ThemeColorSummary
              {row}
              {envelope}
              {context}
              color={shown}
              bind:dependentsOpen={workbench.colorDependentsOpen}
              onFollow={(path) => workbench.followToken(path, row.path)}
            />
          {/if}
        </div>
      {/snippet}
    </ThemeEditorAdvanced>

    <!-- Apply comes last, after Advanced, so it stays pinned while the picker or a channel in
         Advanced is in view: placed before it, the row scrolled away from a phone's picker. -->
    <!-- Discarding what was typed and going back to Cinder's value were one "Reset field"
         (UX audit A3): each is now its own action, and the reset names its reach. -->
    {#if applyDisabled}
      <!-- With nothing typed yet the phone's short sheet has no room to say the obvious; it is
           still read out with the button. -->
      <p
        class="note"
        class:note--unseen={compact && !linked && textError === null && drawingText !== text}
        id={`${idBase}-apply-reason`}
      >
        {drawingText === text
          ? 'Wait for the palette to finish drawing.'
          : linked
            ? 'Detach this color to edit it.'
            : textError !== null
              ? 'Enter a valid color to enable Apply.'
              : 'Change the color to enable Apply.'}
      </p>
    {/if}
    <ThemeEditorActions {workbench} inSheet={compact}>
      <div class="actions" class:actions--pinned={!compact} bind:offsetHeight={actionsHeight}>
        <Button
          label="Apply"
          leadingIcon={applyIcon}
          variant="primary"
          disabled={applyDisabled}
          aria-describedby={applyDisabled ? `${idBase}-apply-reason` : undefined}
          onclick={(event) => {
            const button = event.currentTarget;
            void apply().then(() => keepFocusAfterApply(button, event));
          }}
        />
        <!-- While something is drafted the choice is keep it or drop it; going back to Cinder's
           value is offered once nothing waits, so the two never sit side by side (UX audit A3). -->
        {#if drafted}
          <Button
            label="Discard draft"
            leadingIcon={discardIcon}
            variant="secondary"
            onclick={discardDraft}
          />
        {:else}
          <Button
            label={wholePalette ? `Reset the ${family} color` : 'Reset to Cinder’s value'}
            leadingIcon={resetIcon}
            variant="ghost"
            disabled={!overridden || drawing}
            onclick={() => void resetField()}
          />
        {/if}
      </div>
    </ThemeEditorActions>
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
  /* The picker fills the column, in line with the fields above it. */
  .picker > :global(.cinder-color-picker) {
    inline-size: 100%;
  }
  /* Short enough that the hue slider is in view above Apply when the half-height sheet opens. */
  .editing--compact :global(.cinder-color-picker__gradient) {
    aspect-ratio: 3 / 1;
  }
  .values > div {
    display: grid;
    /* The same columns as the token's path at the head of the editor. */
    grid-template-columns: 7rem minmax(0, 1fr);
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
  .palette-lead {
    display: grid;
    justify-items: start;
    gap: 8px;
  }
  .note {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .note--unseen {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  /* A narrowed column or larger text can wrap the actions. Measure the whole row so
     a focused control clears it both in the inspector and in the phone sheet. */
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .actions--pinned {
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
    scroll-margin-block-start: var(--cinder-space-2);
    scroll-margin-block-end: calc(var(--_theme-actions-height) + var(--cinder-space-2));
  }
</style>
