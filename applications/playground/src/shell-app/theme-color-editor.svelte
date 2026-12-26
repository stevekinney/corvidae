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
  import {
    applyIcon,
    discardIcon,
    paletteIcon,
    resetIcon,
    showIcon,
  } from './theme-action-icons.svelte';
  import { untrack } from 'svelte';
  import { on } from 'svelte/events';

  import ThemeDetachControl from './theme-detach-control.svelte';
  import { keepFocusAfterApply } from './theme-editor-focus.ts';
  import ThemeColorChip from './theme-color-chip.svelte';
  import ThemeColorChannels from './theme-color-channels.svelte';
  import ThemeColorSummary from './theme-color-summary.svelte';
  import {
    aliasTargets,
    colorFromPicker,
    calculatedColor,
    committedColor,
    keepPickerFocus,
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
    refusalMessage,
    scopeOptions,
    sourcePathOf,
    VERBATIM_FIELD,
    type EditScope,
  } from './theme-token-edit.ts';
  import ThemeReferencePanel from './theme-reference-panel.svelte';
  import type { TokenEditorProps } from './theme-token-editors.ts';
  import { PaletteFitCancelled } from './theme-palette-contrast.ts';
  import { fittedPaletteState, paletteDraftState } from './theme-palette-from-color.ts';
  import { anchoredFamily, familyMembers } from './theme-palette-proposal.ts';
  import ThemeEditorActions from './theme-editor-actions.svelte';
  import ThemeEditorAdvanced from './theme-editor-advanced.svelte';

  let { controller, workbench, row, compact = false }: TokenEditorProps = $props();

  /**
   * A family's main color: changing it alone leaves the other color mode and its tiers behind. An
   * older theme that cannot update makes no palettes, so there it is a color like any other.
   */
  const family = $derived(controller.unfitChanges === null ? anchoredFamily(row.path) : undefined);
  const context = $derived(workbench.context);
  const options = $derived(scopeOptions(context, family !== undefined));

  /**
   * A family's main color sets its whole palette in both modes by default (UX audit A5); any
   * other color starts in the scope its token defaults to. A choice stands while it is offered: the
   * palette goes from an older theme that cannot update, and a motion scope from default motion.
   */
  let chosenScope = $state<EditScope | null>(null);
  const scopeChoice = $derived<EditScope>(
    chosenScope !== null &&
      options.some((option) => option.value === chosenScope && !option.disabled)
      ? chosenScope
      : family === undefined
        ? defaultScope(row)
        : 'palette',
  );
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
  const scope = $derived(overrideScopeFor(scopeChoice, context));
  const mode = $derived(envelope === null ? 'literal' : editorMode(row, envelope, scope));
  const committed = $derived(
    envelope === null ? null : committedColor(row, envelope, context, scope),
  );
  const shown = $derived(working ?? committed);
  /** A linked or calculated token is shown as it comes out now, not as it was stored. */
  const painted = $derived(
    mode === 'alias' || mode === 'recipe'
      ? (calculatedColor(row, controller.draftValues, context) ?? shown)
      : shown,
  );
  const dirty = $derived(working !== null && !sameColor(working, committed));
  const key = $derived(
    bufferKey(row.path, scopeChoice === 'shared' ? 'source' : contextId(context)),
  );
  const buffered = $derived(draft?.inputBuffer[key]);
  const subject = $derived(`${row.path} (${context.colorMode})`);
  const linked = $derived(mode === 'alias' || mode === 'recipe');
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
  /* What the picker last said, and the color written for it. The written color is rounded, so
     reading it back as the picker's value turned the hue a little with every move of a drag. */
  let drawn = $state.raw<{ value: string; color: DtcgColor } | null>(null);
  const pickerValue = $derived(
    drawn !== null && sameColor(drawn.color, shown) ? drawn.value : (binding?.value ?? ''),
  );
  /** What a drag started from, while one is under way: canceling the drag puts it back. */
  let before = $state.raw<{
    color: DtcgColor | null;
    textError: string | null;
    drawn: { value: string; color: DtcgColor } | null;
    rewritten: boolean;
  } | null>(null);
  /** Counts the pickers a drag was cut off in: a new one takes the place of each. */
  let pickerRound = $state(0);
  let pickerRegion = $state<HTMLElement | null>(null);
  const pickerUsable = $derived(binding !== null && (binding.direct || pickerEngaged));
  const shippedCss = $derived(controller.shippedValues.get(row.cssProperty) ?? 'Not evaluated yet');
  const draftCss = $derived(controller.draftValues.get(row.cssProperty) ?? controller.missingValue);
  const overridden = $derived(
    wholePalette
      ? familyPaths.some((path) => controller.changedPaths.has(path))
      : controller.changedPaths.has(row.path),
  );
  /** Typed or dragged and not applied yet: Discard draft drops it, leaving the saved value. */
  const drafted = $derived(buffered !== undefined || dirty);
  /* During a drag the box shows the dragged color; otherwise what was typed, mistakes included. */
  const typed = $derived(before === null ? buffered : undefined);
  const text = $derived(typed?.text ?? (shown === null ? '' : displayText(shown)));
  const error = $derived(typed?.error ?? textError ?? undefined);

  // The controls follow the committed value when the token, scope, context or revision
  // changes, unless the buffer holds text the user has not committed (a restored draft).
  $effect(() => {
    void committed;
    void key;
    working = null;
    textError = null;
    notice = null;
    pickerEngaged = false;
    untrack(endDrag);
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
    if (envelope === null || scope === null) return;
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

  /** One working value feeds every control; a change clears any text error. */
  function setWorking(next: DtcgColor): void {
    endDrag();
    working = next;
    textError = null;
    notice = null;
    if (committed !== null && sameColor(next, committed)) controller.clearInputBuffer(key);
    else controller.setInputBuffer(key, { text: displayText(next), error: null });
  }

  function editText(next: string): void {
    endDrag();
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
      controller.setInputBuffer(key, { text: next, error: parsed.message });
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
    before ??= { color: working, textError, drawn, rewritten: binding?.direct === false };
    drawn = { value, color: next };
    working = next;
    textError = null;
  }

  /** The browser took the drag for a scroll. */
  function canceled(): void {
    if (before === null) return;
    working = before.color;
    textError = before.textError;
    drawn = before.drawn;
    before = null;
  }

  /** Something else changed the color mid-drag. A new picker drops the rest of that drag. */
  function endDrag(): void {
    if (before === null) return;
    before = null;
    drawn = null;
    void keepPickerFocus(pickerRegion);
    pickerRound += 1;
  }

  function picked(value: string): void {
    const next = fromPicker(value);
    if (next === null || binding === null) return;
    const rewritten = before?.rewritten ?? !binding.direct;
    before = null;
    drawn = { value, color: next };
    setWorking(next);
    if (rewritten) notice = 'Edited through the picker: the value is now written as OKLCH.';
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
    if (!fitted.ok) return refused(fitted.message);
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
      return refused(refusalMessage(outcome, row.path));
    }
    // The palette stays within sRGB and the fit keeps text on the color readable. When either
    // moved the color itself, say where it went, rather than leave a value the person did not
    // type to be discovered.
    notice =
      fitted.moved.length === 0
        ? null
        : `So every screen can show it and text on it stays readable, your color became ${fitted.moved
            .map((moved) => `${displayText(moved.color)} in ${moved.colorMode} mode`)
            .join(' and ')}.`;
  }

  async function apply(): Promise<void> {
    if (envelope === null || working === null || textError !== null) return;
    if (wholePalette) return applyPalette(working);
    const built = buildEdit(row, envelope, context, scope, JSON.stringify(colorToJson(working)));
    if (!built.ok) return refused(built.message);
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Edit ${row.name}`,
      edit: built.edit,
      inputKey: key,
    });
    if (!outcome.ok) refused(refusalMessage(outcome, row.path));
  }

  function refused(message: string): void {
    controller.setInputBuffer(key, { text, error: message });
    controller.announcement = `${row.name}: ${message}`;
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
    endDrag();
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
            <svelte:element
              this={draftCss === controller.missingValue ? 'span' : 'code'}
              data-testid="draft-value"
              data-css-value={draftCss}>{readableCss(draftCss)}</svelte:element
            >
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
        onchange={(event) => (chosenScope = event.currentTarget.value as EditScope)}
      />
    {/snippet}

    {#if linked}
      {@render scopeSelect()}
      <p class="note" data-testid={mode === 'alias' ? 'alias-note' : 'recipe-note'}>
        {#if mode === 'alias'}
          This token is linked to {aliasOf.length > 0 ? aliasOf.join(', ') : 'another token'}.
          Unlink it to edit it here; you see every change first.
        {:else}
          A CSS formula calculates this color. Unlink it to edit it here, or change the formula
          under Advanced.
        {/if}
      </p>
      <ThemeDetachControl {controller} {workbench} {row} {scope} />
    {:else}
      <!-- The value leads with its picker under it, then where it applies, beside the sentence
           that says what Apply will change. The field is in view when the editor opens at 1280 by
           800 and in the phone's half-height sheet (UX audit B4). The color space and its channels
           are in Advanced (B5): the picker is not an OKLCH control, so the two never sat together
           as one. -->
      {#snippet chip()}<ThemeColorChip {text} />{/snippet}
      <div class="editing" onkeydown={keydown} role="presentation">
        <Input
          id={`${idBase}-text`}
          label="Color value"
          data-editor-field
          {...compact ? {} : { description: 'Any CSS color, such as #3366ff.' }}
          {...VERBATIM_FIELD}
          value={text}
          {...error === undefined ? {} : { error }}
          onValueChange={editText}
          trailing={chip}
        />
      </div>
      <div class="editing" class:editing--compact={compact} onkeydown={keydown} role="presentation">
        {@render picker()}
      </div>
      {@render scopeSelect()}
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
        <div
          class="picker"
          data-testid="color-picker-region"
          bind:this={pickerRegion}
          {@attach (region) => on(region, 'pointercancel', canceled)}
        >
          {#key pickerRound}
            <ColorPicker
              label={`Color picker for ${subject}`}
              labelVisible={false}
              alpha
              format="oklch"
              value={pickerValue}
              disabled={!pickerUsable}
              onValueChange={dragging}
              onValueCommit={picked}
            />
          {/key}
          {#if !binding.direct}
            <p class="note" data-testid="picker-preview-note">{binding.reason}</p>
            {#if !pickerEngaged}
              <Button
                label="Edit with the picker (writes OKLCH)"
                leadingIcon={showIcon}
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
        <ThemeReferencePanel {controller} {workbench} {row} {scopeChoice} />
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
              color={painted ?? shown}
              values={controller.draftValues}
              {linked}
              bind:dependentsOpen={workbench.colorDependentsOpen}
              onFollow={(path) => workbench.followToken(path, row.path)}
            />
          {/if}
        </div>
      {/snippet}
    </ThemeEditorAdvanced>

    <!-- Apply comes last, after Advanced, so it stays pinned while the picker or a channel in
         Advanced is in view: placed before it, the row scrolled away from a phone's picker. -->
    <ThemeEditorActions {workbench} inSheet={compact}>
      <div class="actions" class:actions--pinned={!compact} bind:offsetHeight={actionsHeight}>
        <Button
          label="Apply"
          leadingIcon={applyIcon}
          variant="primary"
          disabled={applyDisabled}
          onclick={(event) => {
            const button = event.currentTarget;
            void apply().then(() => keepFocusAfterApply(button, event));
          }}
        />
        <!-- One reset. Where something is typed over a changed value, dropping the typing and
           going back to Cinder's value differ, so the button says which it does (UX audit A3). -->
        <Button
          label={drafted && overridden ? 'Back to saved value' : 'Reset'}
          leadingIcon={drafted && overridden ? discardIcon : resetIcon}
          variant="secondary"
          disabled={!drafted && (!overridden || drawing)}
          onclick={() => (drafted ? discardDraft() : void resetField())}
        />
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
  /* A wide column made the square of colors taller than the pane, with the sliders below it. */
  .editing :global(.cinder-color-picker__gradient) {
    max-block-size: 12rem;
  }
  /* On a tablet the editor has only the lower half of the page: the square gives way to the hue slider
     and to the preview above. */
  @media (min-width: 768px) and (max-width: 1199.98px) {
    .editing :global(.cinder-color-picker__gradient) {
      max-block-size: 7rem;
    }
  }
  /* Short enough that the hue slider is in view above Apply when the half-height sheet opens. */
  .editing--compact :global(.cinder-color-picker__gradient) {
    aspect-ratio: 3 / 1;
  }
  /* The same in a short window, where the pinned Apply row takes the height the sliders need. */
  @media (max-height: 680px) {
    .editing :global(.cinder-color-picker__gradient) {
      aspect-ratio: 3 / 1;
    }
  }
  .values > div {
    display: grid;
    /* The same columns as the token's path at the head of the editor. */
    grid-template-columns: 5.75rem minmax(0, 1fr);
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
    margin-block-start: 12px;
    padding-block: 8px;
    /* The surface the editor sits on, so the pinned row covers what scrolls beneath it, and a little
       past each end, where a slider's handle reaches outside its track. */
    background: var(--_theme-editor-surface, var(--cinder-surface-raised));
    box-shadow:
      -10px 0 0 var(--_theme-editor-surface, var(--cinder-surface-raised)),
      10px 0 0 var(--_theme-editor-surface, var(--cinder-surface-raised));
  }
  /* What scrolls under the pinned row fades out above it, so no line of text is sliced in half. */
  .actions--pinned::before {
    content: '';
    position: absolute;
    inset-inline: -10px;
    inset-block-end: 100%;
    block-size: 24px;
    background: linear-gradient(
      to top,
      var(--_theme-editor-surface, var(--cinder-surface-raised)) 25%,
      transparent
    );
    pointer-events: none;
  }
  /* A control scrolled into view to be edited, or reached with Tab, stops above the pinned row
     instead of under it: fields, selects and buttons alike. */
  .color-editor :global(:is(a[href], button, input, select, textarea)) {
    scroll-margin-block-start: var(--cinder-space-2);
    scroll-margin-block-end: calc(var(--_theme-actions-height) + 24px);
  }
</style>
