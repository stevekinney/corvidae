<script lang="ts">
  /*
   * Create palette (COR-263). The user gives a seed color and picks a family; the panel
   * proposes an OKLCH value for every role in that family, for the light and the dark color
   * mode separately, against the immutable shipped baseline. Nothing is committed until Apply,
   * and Apply writes only the selected color modes as one undoable transaction. The preview
   * frame shows the proposal in the active color mode before Apply. Before it previews or
   * applies, the proposal is fitted to the contrast checks (`theme-palette-contrast.ts`), and
   * the checks run again afterwards.
   */
  import {
    Button,
    Callout,
    Checkbox,
    Collapsible,
    ColorPicker,
    Input,
    Select,
  } from '@lostgradient/cinder';
  import { onDestroy, untrack } from 'svelte';

  import { applyIcon } from './theme-action-icons.svelte';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import type { OutputGamut } from './theme-chroma-grid.ts';
  import { colorsByMode } from './theme-color-editing.ts';
  import {
    authoredText,
    displayText,
    parseColorText,
    readableCss,
    sameColor,
  } from './theme-color-model.ts';
  import { VERBATIM_FIELD } from './theme-token-edit.ts';
  import ThemeColorChip from './theme-color-chip.svelte';
  import ThemeEditorActions from './theme-editor-actions.svelte';
  import ThemePaletteRoles from './theme-palette-roles.svelte';
  import {
    applyPaletteState,
    buildPaletteProposal,
    familyMembers,
    PALETTE_COLOR_MODES,
    PALETTE_FAMILY_OPTIONS,
    paletteFamilyOf,
    selectedRoles,
    type PaletteColorMode,
    type PaletteProposal,
  } from './theme-palette-proposal.ts';
  import { fitPaletteToContrast, PaletteFitCancelled } from './theme-palette-contrast.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';
  import type { PaletteFamily } from '@lostgradient/cinder/tokens/runtime';

  type Props = {
    controller: ThemeBuilderController;
    workbench: ThemeWorkbenchState;
    onClose: () => void;
    /** In the phone's sheet, whose title already names the panel: no box and no second title. */
    inSheet?: boolean;
  };
  let { controller, workbench, onClose, inSheet = false }: Props = $props();

  // A color editor can open the panel on its own family with its typed color as the seed.
  // Otherwise it opens on the selected color's family, or Accent, starting from the color that
  // family has now (UX audit B6: an empty field left a first-time visitor nowhere to start).
  const start = untrack(() => workbench.paletteStart);
  let seed = $state(start?.seed ?? '');
  let family = $state<PaletteFamily>(
    start?.family ?? untrack(() => paletteFamilyOf(workbench.selectedTokenPath ?? '')) ?? 'accent',
  );
  /** Once the seed is typed or picked, choosing another family no longer replaces it. */
  let seedChosen = $state(start !== null && start.seed !== '');
  let gamut = $state<OutputGamut>('srgb');
  let selectedModes = $state<ReadonlySet<PaletteColorMode>>(new Set(PALETTE_COLOR_MODES));
  let included = $state<ReadonlySet<string>>(new Set());
  /** What the person chose about replacing what they set; `null` until they choose. */
  let replaceChoice = $state<boolean | null>(null);
  let previewing = false;

  /** The keys of the roles in a proposal that already carry an override. */
  function keysOverridden(source: PaletteProposal | null): ReadonlySet<string> {
    if (source === null) return new Set();
    return new Set(
      PALETTE_COLOR_MODES.flatMap((mode) => source.modes[mode])
        .filter((role) => role.override !== null && role.skipped === null)
        .map((role) => role.key),
    );
  }
  let applying = $state(false);
  /**
   * The theme Apply was pressed for while its palette was still being fitted; it applies when that
   * ends. Switching themes drops it: the panel stays open and fits the same color to the new theme.
   */
  let applyWhenFitted = $state<string | null>(null);
  let message = $state<string | null>(null);

  const envelope = $derived(controller.draft?.envelope ?? null);
  // While the field has focus it is the person's: a commit landing between selecting its text and
  // typing over it would rewrite the value, drop the selection and leave both colors in the field.
  let seedFocused = $state(false);
  // The family's main color as it stands, in light mode, the mode the palette is drawn from.
  $effect(() => {
    if (seedChosen || seedFocused || envelope === null) return;
    const anchor = familyMembers(family).find((member) => member.anchor);
    const current = anchor === undefined ? null : colorsByMode(envelope, anchor.path).light;
    if (current !== null) seed = displayText(current);
  });
  function chooseSeed(next: string): void {
    applyWhenFitted = null;
    seedChosen = true;
    seed = next;
  }
  const result = $derived(
    envelope === null || seed.trim() === ''
      ? null
      : buildPaletteProposal({ seed, family, gamut, envelope, locked: controller.lockedPaths }),
  );
  const generated = $derived(result?.ok ? result.proposal : null);

  /** A seed that is not the family's main color as it stands: the person asked for a new one. */
  const seedDiffers = $derived.by(() => {
    if (!seedChosen || envelope === null) return false;
    const anchor = familyMembers(family).find((member) => member.anchor);
    const typed = parseColorText(seed);
    if (anchor === undefined || !typed.ok) return false;
    return !sameColor(typed.color, colorsByMode(envelope, anchor.path).light);
  });
  /** Every color this palette would change is one already set by hand. */
  const onlyOverridden = $derived.by(() => {
    if (generated === null) return false;
    const changing = PALETTE_COLOR_MODES.filter((mode) => selectedModes.has(mode))
      .flatMap((mode) => generated.modes[mode])
      .filter((role) => role.skipped === null && authoredText(role.proposed) !== role.originalText);
    return changing.length > 0 && changing.every((role) => role.override !== null);
  });
  /**
   * Replace every role you set before, including the ones the contrast fit adds after the
   * proposal is drawn. A mode rather than a set, so the fit (which reads the set) never loops.
   * It is the default where a new color would otherwise change nothing.
   */
  const replaceAll = $derived(replaceChoice ?? (onlyOverridden && seedDiffers));

  // The generated proposal knows nothing about contrast; the fit moves what it must so the
  // checks pass in both modes. It takes up to a few seconds, so it waits for typing to settle,
  // and a newer proposal cancels it. Nothing previews or applies until it is done.
  let fitted = $state<PaletteProposal | null>(null);
  let fitting = $state(false);
  let fitTicket = 0;
  $effect(() => {
    const base = generated;
    const overrides = replaceAll ? keysOverridden(generated) : included;
    const locked = controller.lockedPaths;
    const revision = controller.draft?.revision ?? 0;
    const ticket = ++fitTicket;
    const isCurrent = () => ticket === fitTicket;
    untrack(() => {
      fitted = null;
      fitting = base !== null && envelope !== null;
      if (applyWhenFitted !== envelope?.id) applyWhenFitted = null;
    });
    if (base === null || envelope === null) return;
    const source = envelope;
    void (async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 250));
      if (!isCurrent()) return;
      try {
        const next = await fitPaletteToContrast({
          proposal: base,
          envelope: source,
          includeOverrides: overrides,
          locked,
          evaluator: controller.themeEvaluator,
          revision,
          isCurrent,
        });
        if (!isCurrent()) return;
        fitted = next;
      } catch (error) {
        if (error instanceof PaletteFitCancelled || !isCurrent()) return;
        applyWhenFitted = null;
        message = `The text in this palette could not be checked: ${error instanceof Error ? error.message : String(error)}`;
      }
      fitting = false;
      if (applyWhenFitted === source.id && (!inSheet || workbench.editorSheetOpen)) void apply();
    })();
  });
  const proposal = $derived(fitted ?? generated);
  const seedError = $derived(result !== null && !result.ok ? result.message : undefined);
  const effectiveIncluded = $derived(replaceAll ? keysOverridden(proposal) : included);
  const selection = $derived({ modes: selectedModes, includeOverrides: effectiveIncluded });
  const chosen = $derived(proposal === null ? [] : selectedRoles(proposal, selection));
  /** Roles that already carry an override, which the palette replaces only when included. */
  const overriddenKeys = $derived([...keysOverridden(proposal)]);
  const overrideCount = $derived(overriddenKeys.length);
  const allIncluded = $derived(
    replaceAll || overriddenKeys.every((key) => effectiveIncluded.has(key)),
  );
  const leftAlone = $derived(overriddenKeys.filter((key) => !effectiveIncluded.has(key)).length);
  const countWords = (count: number): string => `${count} ${count === 1 ? 'color' : 'colors'}`;
  /** Where nothing would change, the way forward sits directly above Apply. */
  const overridesBesideApply = $derived(chosen.length === 0 && !allIncluded);
  /**
   * Opened over a palette already applied, and nothing picked yet. There is nothing to warn about
   * until the person chooses a color, and the warning would cover the picker they need for that.
   */
  const awaitingColor = $derived(onlyOverridden && !seedDiffers && replaceChoice === null);
  /** Said only once the fit has run, and only where the palette changes something. */
  const adjusted = $derived(chosen.some((role) => role.contrastNote !== null));
  const familyLabel = $derived(
    PALETTE_FAMILY_OPTIONS.find((option) => option.id === family)?.label,
  );

  // The preview shows the proposal in the active color mode; it ends when the panel does.
  $effect(() => {
    void workbench.context.colorMode;
    const shown = fitted !== null && chosen.length > 0 ? fitted : null;
    untrack(() => {
      if (shown !== null && envelope !== null) {
        previewing = true;
        void controller.previewState(applyPaletteState(envelope, shown, selection));
      } else if (previewing) {
        previewing = false;
        void controller.previewState(null);
      }
    });
  });

  onDestroy(() => {
    // Closing the panel abandons a fit in progress, and an Apply waiting on it.
    fitTicket += 1;
    if (previewing) void controller.previewState(null);
  });

  function toggle<T>(set: ReadonlySet<T>, value: T, on: boolean): ReadonlySet<T> {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  }

  /** The palette as swatches: on a phone the sheet covers the preview that would show it. */
  const swatches = $derived(
    proposal === null
      ? []
      : PALETTE_COLOR_MODES.filter((mode) => selectedModes.has(mode)).map((mode) => ({
          mode,
          colors: proposal.modes[mode]
            .filter((role) => role.skipped === null)
            // The path under the family, in words: "solid", "text".
            .map((role) => ({
              name: role.path.split('.').slice(1).join(' ').replaceAll('-', ' ') || role.name,
              color: role.proposedText,
            })),
        })),
  );

  const swatchNames = $derived([
    ...new Set(swatches.flatMap(({ colors }) => colors.map(({ name }) => name))),
  ]);

  async function apply(): Promise<void> {
    // Fitting takes a moment. A press during it counts, rather than asking for a second one.
    if (fitting && fitted === null) {
      applyWhenFitted = envelope?.id ?? null;
      return;
    }
    applyWhenFitted = null;
    if (envelope === null || fitted === null || chosen.length === 0 || applying) return;
    const toApply = fitted;
    const themeId = envelope.id;
    const isCurrent = () => controller.draft?.envelope.id === themeId;
    applying = true;
    previewing = false;
    const modes = PALETTE_COLOR_MODES.filter((mode) => selectedModes.has(mode));
    // Counted now: once the commit lands, the proposal is rebuilt against the new draft and
    // every role it just set already holds its proposed value.
    const changedRoles = chosen.length;
    const appliedFamily = family;
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Apply ${familyLabel} palette (${modes.join(', ')})`,
      state: applyPaletteState(envelope, toApply, selection),
      isCurrent,
    });
    applying = false;
    if (!outcome.ok) {
      // A switch to another theme ends the commit, and that theme has nothing to be told.
      if (isCurrent()) message = outcome.message;
      return;
    }
    const summary = `Applied the ${familyLabel} palette to ${changedRoles} ${changedRoles === 1 ? 'role' : 'roles'} in ${modes.join(' and ')} mode.`;
    controller.announcement = `${summary} The contrast checks run again now.`;
    // The panel closes, so the app bar says what happened, in the cell it keeps for that; the
    // bar's Undo takes it back (UX audit B3: no toast for an edit).
    if (outcome.changed)
      controller.noteAction(`Applied the ${familyLabel} palette. Undo brings it back.`);
    onClose();
    // Land on the family's main color, not on whatever was selected. On a phone the sheet the
    // palette was in closes, and the pinned strip above the list shows the new colors.
    const members = familyMembers(appliedFamily);
    const anchor = members.find((member) => member.anchor) ?? members[0];
    if (anchor !== undefined) {
      // The closing sheet keeps showing the palette as it slides away, so select underneath it.
      if (inSheet) workbench.selectedTokenPath = anchor.path;
      else workbench.selectToken(anchor.path);
    }
  }

  function cancel(): void {
    applyWhenFitted = null;
    if (previewing) {
      previewing = false;
      void controller.previewState(null);
    }
    controller.announcement = 'Palette proposal discarded.';
    onClose();
  }
</script>

{#snippet familySelect()}
  <Select
    id="palette-family"
    label="Family"
    options={PALETTE_FAMILY_OPTIONS.map((option) => ({ value: option.id, label: option.label }))}
    value={family}
    onchange={(event) => {
      applyWhenFitted = null;
      family = event.currentTarget.value as PaletteFamily;
    }}
  />
{/snippet}

<!-- Setting the main color writes every role of its family, so a second palette would find
     nothing it may replace and Apply would stay off with no way forward. Replacing them all is
     one click; each role can still be kept under Review each color. -->
{#snippet overrides()}
  <Callout
    variant="warning"
    title={allIncluded
      ? `${countWords(overrideCount)} you set by hand will be replaced`
      : `${countWords(leftAlone)} you set by hand ${leftAlone === 1 ? 'is' : 'are'} left alone`}
    {...allIncluded ? {} : { action: replaceThem }}
  >
    {allIncluded
      ? 'Untick one under Review each color to keep it.'
      : 'Replace them, or choose which under Review each color.'}
  </Callout>
{/snippet}

{#snippet replaceThem()}
  <Button
    label="Replace them"
    variant="secondary"
    size="sm"
    onclick={() => (replaceChoice = true)}
  />
{/snippet}

<section
  class="palette"
  aria-labelledby="palette-heading"
  data-testid="palette-panel"
  data-in-sheet={inSheet || undefined}
>
  <h3 id="palette-heading" class:sr-only={inSheet}>Create a palette from one color</h3>
  {#if !inSheet}
    <p class="note">
      Pick one color and get a matching family for light and dark mode. It starts from Cinder’s own
      colors, so what you have already changed does not shift it. Apply saves these changes to your
      theme.
    </p>
  {/if}

  <div class="inputs-frame">
    <div class="inputs">
      {#snippet chip()}<ThemeColorChip text={seed} />{/snippet}
      <Input
        id="palette-seed"
        label="Seed color"
        description={inSheet
          ? 'Any color, such as #3366ff. The palette is made from it.'
          : 'Any color, for example #3366ff or oklch(0.6 0.2 260).'}
        {...VERBATIM_FIELD}
        value={seed}
        {...seedError === undefined ? {} : { error: seedError }}
        onValueChange={chooseSeed}
        trailing={chip}
        onfocus={() => (seedFocused = true)}
        onblur={() => (seedFocused = false)}
      />
      {#if !inSheet}{@render familySelect()}{/if}
    </div>
  </div>

  <!-- A phone shows the color, the palette it makes and the picker before anything else. -->
  {#if inSheet && swatches.length > 0}
    <div class="swatches" data-testid="palette-swatches">
      {#each swatches as { mode, colors } (mode)}
        <div class="swatches__mode">
          <span class="note">{mode === 'light' ? 'Light' : 'Dark'}</span>
          <ul class="swatches__row" style:--_columns={swatchNames.length}>
            {#each colors as { name, color } (name)}
              <!-- The same role sits in the same column in both modes. -->
              <li style:grid-column={swatchNames.indexOf(name) + 1}>
                <span class="swatches__color" style:background={color} aria-hidden="true"></span>
                {name}
              </li>
            {/each}
          </ul>
        </div>
      {/each}
    </div>
  {/if}

  {#if seedError === undefined && seed.trim() !== ''}
    <div class="picker" data-testid="palette-picker">
      <ColorPicker
        label="Color picker for the seed color"
        labelVisible={false}
        format="oklch"
        value={seed}
        onValueCommit={(value: string) => chooseSeed(readableCss(value))}
      />
    </div>
  {/if}

  {#if inSheet}{@render familySelect()}{/if}

  {#if proposal !== null}
    <div class="modes" role="group" aria-label="Apply to">
      {#each PALETTE_COLOR_MODES as mode (mode)}
        <Checkbox
          id={`palette-apply-${mode}`}
          label={`Apply to ${mode} mode`}
          checked={selectedModes.has(mode)}
          onCheckedChange={(on) => (selectedModes = toggle(selectedModes, mode, on))}
        />
      {/each}
    </div>

    {#if overrideCount > 0 && !overridesBesideApply}
      {@render overrides()}
    {/if}

    <p
      class="note"
      role="status"
      data-testid="palette-fit"
      data-state={!fitting && fitted !== null ? 'fitted' : undefined}
    >
      {#if fitting}
        Checking that text stays readable…
      {:else if fitted !== null && chosen.length > 0}
        {adjusted
          ? 'Some colors were adjusted so text stays readable.'
          : 'Checked for readable text.'}
      {/if}
    </p>
  {/if}

  {#if message !== null}
    <p class="error" role="alert">{message}</p>
  {/if}

  <!-- Apply comes straight after the choices and stays pinned in view; the per-color list is
       long, so it folds away below rather than pushing Apply several screens down (UX audit B6). -->
  <ThemeEditorActions {workbench} {inSheet}>
    <div class="apply" class:footer={!inSheet}>
      {#if overridesBesideApply && overrideCount > 0 && !awaitingColor}
        {@render overrides()}
      {/if}
      <div class="actions">
        <Button
          label="Apply palette"
          leadingIcon={applyIcon}
          variant="primary"
          disabled={chosen.length === 0 || (fitted === null && !fitting)}
          loading={applying || applyWhenFitted !== null}
          loadingStatus="Checking that text stays readable"
          onclick={() => void apply()}
        />
        <Button label="Cancel" variant="secondary" onclick={cancel} />
        <p class="count" aria-live="polite" data-testid="palette-count">
          {#if awaitingColor && chosen.length === 0}
            Pick a new color.
          {:else}
            {chosen.length}
            {chosen.length === 1 ? 'color' : 'colors'} will change.
          {/if}
        </p>
      </div>
    </div>
  </ThemeEditorActions>

  {#if proposal !== null}
    <Collapsible lazy variant="flat" trigger="Review each color" data-testid="palette-review">
      <div class="review">
        <Select
          id="palette-gamut"
          label="Output gamut"
          options={[
            { value: 'srgb', label: 'sRGB (every screen)' },
            { value: 'display-p3', label: 'Display P3 (wide-color screens)' },
          ]}
          value={gamut}
          onchange={(event) => (gamut = event.currentTarget.value as OutputGamut)}
        />
        <p class="note" data-testid="palette-algorithm">
          Each color is an OKLCH value. Where a color would fall outside {gamut === 'srgb'
            ? 'sRGB'
            : 'Display P3'}, its chroma is lowered until it fits, so no channel is clipped. Each
          color keeps its alpha.
        </p>
        {#each PALETTE_COLOR_MODES as mode (mode)}
          <section class="mode" aria-labelledby={`palette-mode-${mode}`}>
            <h4 id={`palette-mode-${mode}`}>{mode === 'light' ? 'Light' : 'Dark'} mode</h4>
            <ThemePaletteRoles
              roles={proposal.modes[mode]}
              {mode}
              locked={controller.lockedPaths}
              included={effectiveIncluded}
              onLock={(path, on) => void controller.setLocked(path, on)}
              onInclude={(key, on) => {
                included = toggle(effectiveIncluded, key, on);
                replaceChoice = false;
              }}
            />
          </section>
        {/each}
      </div>
    </Collapsible>
  {/if}
</section>

<style>
  .palette,
  .mode,
  .review {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  /* The panel takes the editor's place and, like the editor, draws no box of its own (UX audit
     C8). */
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
  h3,
  h4 {
    margin: 0;
    font-size: var(--cinder-text-md);
    font-weight: var(--cinder-font-semibold);
  }
  h4 {
    font-size: var(--cinder-text-sm);
  }
  .note,
  .count {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .error {
    margin: 0;
    color: var(--cinder-status-danger-text);
    font-size: var(--cinder-text-sm);
  }
  /* The seed and the family share a row when there is room for both. */
  .inputs-frame {
    container: palette-inputs / inline-size;
  }
  .inputs {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }
  @container palette-inputs (min-width: 25rem) {
    .inputs {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .review {
    padding-block-start: 8px;
  }
  .modes,
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .modes,
  .actions {
    justify-content: flex-start;
  }
  .modes {
    gap: 16px;
  }
  .apply {
    display: grid;
    gap: 12px;
  }
  /* Pinned like the editor's Apply row, over the surface the editor sits on. */
  .footer {
    position: sticky;
    inset-block-end: 0;
    z-index: 1;
    margin-block-start: 12px;
    padding-block: 8px;
    background: var(--_theme-editor-surface, var(--cinder-surface-raised));
  }
  /* What scrolls under the pinned row fades out above it, so no line of text is sliced in half. */
  .footer::before {
    content: '';
    position: absolute;
    inset-inline: 0;
    inset-block-end: 100%;
    block-size: 24px;
    background: linear-gradient(
      to top,
      var(--_theme-editor-surface, var(--cinder-surface-raised)) 25%,
      transparent
    );
    pointer-events: none;
  }
  .swatches {
    display: grid;
    gap: 8px;
  }
  .swatches__mode {
    display: grid;
    grid-template-columns: 3rem minmax(0, 1fr);
    align-items: start;
  }
  .swatches__row {
    display: grid;
    grid-template-columns: repeat(var(--_columns), minmax(0, 1fr));
    gap: 8px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .swatches__row > li {
    display: grid;
    gap: 2px;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .swatches__color {
    block-size: 1.75rem;
    border: 1px solid var(--cinder-border-control);
    border-radius: var(--cinder-radius-md);
    forced-color-adjust: none;
  }
  /* In the phone's sheet the hue slider clears the footer's fade, which made it look disabled. */
  .palette[data-in-sheet] :global(.cinder-color-picker__gradient) {
    aspect-ratio: 16 / 9;
  }
  /* The picker fills the sheet, in line with the field above it. */
  .picker > :global(.cinder-color-picker) {
    inline-size: 100%;
  }
</style>
