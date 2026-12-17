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
  import { Button, Callout, Checkbox, Input, Select } from '@lostgradient/cinder';
  import { onDestroy, untrack } from 'svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import type { OutputGamut } from './theme-chroma-grid.ts';
  import ThemePaletteRoles from './theme-palette-roles.svelte';
  import {
    applyPaletteState,
    buildPaletteProposal,
    familyMembers,
    PALETTE_COLOR_MODES,
    PALETTE_FAMILY_OPTIONS,
    selectedRoles,
    type PaletteColorMode,
    type PaletteProposal,
  } from './theme-palette-proposal.ts';
  import { latestEntry } from './theme-history.ts';
  import { fitPaletteToContrast, PaletteFitCancelled } from './theme-palette-contrast.ts';
  import { themePreviewScenesInCategory } from './theme-preview-scenes.ts';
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
  const start = untrack(() => workbench.paletteStart);
  let seed = $state(start?.seed ?? '');
  let family = $state<PaletteFamily>(start?.family ?? 'accent');
  let gamut = $state<OutputGamut>('srgb');
  let selectedModes = $state<ReadonlySet<PaletteColorMode>>(new Set(PALETTE_COLOR_MODES));
  let included = $state<ReadonlySet<string>>(new Set());
  /**
   * Replace every role you set before, including the ones the contrast fit adds after the
   * proposal is drawn. A mode rather than a set, so the fit (which reads the set) never loops.
   */
  let replaceAll = $state(false);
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
  let message = $state<string | null>(null);

  const envelope = $derived(controller.draft?.envelope ?? null);
  const result = $derived(
    envelope === null || seed.trim() === ''
      ? null
      : buildPaletteProposal({ seed, family, gamut, envelope, locked: controller.lockedPaths }),
  );
  const generated = $derived(result?.ok ? result.proposal : null);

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
        message = `The palette could not be fitted to the contrast checks: ${error instanceof Error ? error.message : String(error)}`;
      }
      fitting = false;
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
    if (previewing) void controller.previewState(null);
  });

  function toggle<T>(set: ReadonlySet<T>, value: T, on: boolean): ReadonlySet<T> {
    const next = new Set(set);
    if (on) next.add(value);
    else next.delete(value);
    return next;
  }

  function showScene(category: 'Components' | 'Application'): void {
    const first = themePreviewScenesInCategory(category)[0];
    if (first !== undefined) workbench.selectScene(first.id);
    workbench.showPreview();
  }

  async function apply(): Promise<void> {
    if (envelope === null || fitted === null || chosen.length === 0 || applying) return;
    const toApply = fitted;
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
    });
    applying = false;
    if (!outcome.ok) {
      message = outcome.message;
      return;
    }
    const summary = `Applied the ${familyLabel} palette to ${changedRoles} ${changedRoles === 1 ? 'role' : 'roles'} in ${modes.join(' and ')} mode.`;
    controller.announcement = `${summary} It is fitted to the contrast checks; the full checks run again now.`;
    // The panel closes, so say what happened where the person is looking, with a way back.
    // The toast is its own live region, so it is the only announcement while it shows.
    if (workbench.toaster !== null) {
      controller.announcement = '';
      // The toast's Undo belongs to this palette's transaction, not to whatever Undo would do
      // later: once the theme changes or another transaction lands, it is withdrawn.
      const theme = controller.draft?.envelope.id;
      const applied = latestEntry(controller.history);
      const isCurrent = (): boolean =>
        outcome.changed &&
        controller.draft?.envelope.id === theme &&
        latestEntry(controller.history) === applied;
      // Cinder's Undo toast stays until it is pressed or withdrawn, so withdrawing it matters.
      const toast = workbench.toaster.show(summary, {
        variant: 'success',
        ...(outcome.changed
          ? {
              undo: () => {
                if (isCurrent()) void controller.undo();
              },
              onClose: () => {
                if (workbench.undoOffer?.toast === toast) workbench.undoOffer = null;
              },
            }
          : {}),
      });
      if (outcome.changed) workbench.undoOffer = { toast, isCurrent };
    }
    onClose();
    // Land on the family's main color with the preview in front, not on whatever was selected.
    // On a phone that means closing the sheet the palette was in, which would cover the preview.
    const members = familyMembers(appliedFamily);
    const anchor = members.find((member) => member.anchor) ?? members[0];
    if (anchor !== undefined) workbench.selectToken(anchor.path);
    workbench.editorSheetOpen = false;
    workbench.showPreview();
  }

  function cancel(): void {
    if (previewing) {
      previewing = false;
      void controller.previewState(null);
    }
    controller.announcement = 'Palette proposal discarded.';
    onClose();
  }
</script>

<section
  class="palette"
  aria-labelledby="palette-heading"
  data-testid="palette-panel"
  data-in-sheet={inSheet || undefined}
>
  <h3 id="palette-heading" class:sr-only={inSheet}>Create a palette from one color</h3>
  <p class="note">
    Generate a family from one seed color. The proposal is built from the shipped baseline, so your
    current overrides never move an offset or an anchor. Nothing changes until you apply.
  </p>

  <div class="inputs-frame">
    <div class="inputs">
      <Input
        id="palette-seed"
        label="Seed color"
        description="Any literal color, for example #3366ff or oklch(0.6 0.2 260)."
        value={seed}
        {...seedError === undefined ? {} : { error: seedError }}
        onValueChange={(next) => (seed = next)}
      />
      <Select
        id="palette-family"
        label="Family"
        options={PALETTE_FAMILY_OPTIONS.map((option) => ({
          value: option.id,
          label: option.label,
        }))}
        value={family}
        onchange={(event) => (family = event.currentTarget.value as PaletteFamily)}
      />
      <Select
        id="palette-gamut"
        label="Output gamut"
        options={[
          { value: 'srgb', label: 'sRGB' },
          { value: 'display-p3', label: 'Display P3' },
        ]}
        value={gamut}
        onchange={(event) => (gamut = event.currentTarget.value as OutputGamut)}
      />
    </div>
  </div>

  <p class="note" data-testid="palette-algorithm">
    Each color is an OKLCH value. Where a color would fall outside {gamut === 'srgb'
      ? 'sRGB'
      : 'Display P3'}, its chroma is lowered until it fits, so no channel is clipped. Each role
    keeps its alpha.
  </p>

  {#if proposal !== null}
    {#each PALETTE_COLOR_MODES as mode (mode)}
      <section class="mode" aria-labelledby={`palette-mode-${mode}`}>
        <div class="mode__header">
          <h4 id={`palette-mode-${mode}`}>{mode === 'light' ? 'Light' : 'Dark'} mode</h4>
          <Checkbox
            id={`palette-apply-${mode}`}
            label={`Apply to ${mode} mode`}
            checked={selectedModes.has(mode)}
            onValueChange={(on) => (selectedModes = toggle(selectedModes, mode, on))}
          />
        </div>
        <ThemePaletteRoles
          roles={proposal.modes[mode]}
          {mode}
          locked={controller.lockedPaths}
          included={effectiveIncluded}
          onLock={(path, on) => void controller.setLocked(path, on)}
          onInclude={(key, on) => {
            included = toggle(effectiveIncluded, key, on);
            replaceAll = false;
          }}
        />
      </section>
    {/each}

    {#if overrideCount > 0}
      <!-- Setting the main color writes every role of its family, so a second palette would find
           nothing it may replace and Apply would stay off with no way forward. Replacing them all
           is one deliberate click; each role can still be kept above. -->
      <Callout variant="warning" title="Existing overrides">
        {#if allIncluded}
          Every role you set before is included and will be replaced. Untick a role above to keep
          it.
        {:else}
          Some roles already carry a value you set. They are listed above and are replaced only when
          you include them.
        {/if}
        {#if !allIncluded}
          <div class="callout-action">
            <Button
              label={`Replace all ${overrideCount}`}
              variant="secondary"
              size="sm"
              onclick={() => (replaceAll = true)}
            />
          </div>
        {/if}
      </Callout>
    {/if}

    <div class="preview-actions" role="group" aria-label="Preview the proposal">
      <Button
        label="Preview Components"
        variant="secondary"
        onclick={() => showScene('Components')}
      />
      <Button
        label="Preview Application"
        variant="secondary"
        onclick={() => showScene('Application')}
      />
    </div>
    <p class="note" role="status" data-testid="palette-fit">
      {#if fitting}
        Fitting the palette to the contrast checks in light and dark mode…
      {:else if fitted !== null}
        Fitted to the contrast checks: where a color could not pass as generated, its lightness
        moved, and the role says so. Checks run again after you apply.
      {/if}
    </p>
  {/if}

  {#if message !== null}
    <p class="error" role="alert">{message}</p>
  {/if}

  <div class="actions">
    <Button
      label="Apply palette"
      variant="primary"
      disabled={chosen.length === 0 || applying || fitted === null}
      loading={fitting}
      loadingStatus="Fitting the palette to the contrast checks"
      onclick={() => void apply()}
    />
    <Button label="Cancel" variant="secondary" onclick={cancel} />
  </div>
  <p class="count" aria-live="polite" data-testid="palette-count">
    {chosen.length}
    {chosen.length === 1 ? 'role' : 'roles'} will change.
  </p>
</section>

<style>
  .palette,
  .mode {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  .palette {
    padding: 12px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
  }
  .palette[data-in-sheet] {
    padding: 0;
    border: 0;
  }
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
  /* The seed, with its long description, takes a row; the two choices share the next one, so
     three fields never leave one alone on a row. */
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
    .inputs > :global(:first-child) {
      grid-column: 1 / -1;
    }
  }
  .mode__header,
  .actions,
  .preview-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .actions,
  .preview-actions {
    justify-content: flex-start;
  }
  .callout-action {
    margin-block-start: 8px;
  }
</style>
