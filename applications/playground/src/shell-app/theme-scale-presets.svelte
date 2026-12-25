<script lang="ts">
  /*
   * Compact, Standard and Comfortable for one scale (COR-489, R5), Sharper and Rounder on
   * corners. A preset (or a custom multiplier from 0 to 4) applies at once as one undoable step,
   * leaving any value you set yourself (UX audit B7). With Review each value on, it computes a
   * proposal instead. The proposal shows the scope it writes
   * to, every proposed value beside the base value, the aliases and recipes that follow, the
   * explicit overrides it would replace (those rows start unselected), locked tokens (they
   * cannot be selected), and the aliases and recipes it skips. Apply is one undoable
   * transaction and is refused once the base, draft or context has moved; Cancel changes
   * nothing. Applying values that are already there changes nothing and adds no history entry.
   */
  import { Button, Checkbox, Collapsible, Input, Select } from '@lostgradient/cinder';
  import Check from '@lucide/svelte/icons/check';

  import { applyIcon } from './theme-action-icons.svelte';
  import { onDestroy, untrack } from 'svelte';

  import ThemeEditorActions from './theme-editor-actions.svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import {
    activePreset,
    applyProposal,
    buildProposal,
    buttonsFollowCorners,
    inStepOrder,
    parseMultiplier,
    presetLabel,
    proposalIsStale,
    SCALE_PRESETS,
    selectableSelection,
    stepOf,
    type Proposal,
    type ProposalRow,
    withButtonCorners,
  } from './theme-scale-presets.ts';
  import { editableState } from './theme-draft-types.ts';
  import {
    overrideScopeFor,
    scopeOptions,
    VERBATIM_FIELD,
    type EditScope,
  } from './theme-token-edit.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    controller: ThemeBuilderController;
    workbench: ThemeWorkbenchState;
    scale: string;
    label: string;
    /** In the phone's sheet, itself a surface: the proposal is not boxed a second time. */
    inSheet?: boolean;
  };
  let { controller, workbench, scale, label, inSheet = false }: Props = $props();

  let scopeChoice = $state<EditScope>('shared');
  let custom = $state('');
  let customError = $state<string | undefined>(undefined);
  let proposal = $state.raw<Proposal | null>(null);
  let selected = $state.raw<readonly string[]>([]);
  let result = $state('');
  /** Off by default: a preset applies at once; on, it lists every value first (UX audit B7). */
  const reviewing = $derived(workbench.reviewPresets);

  const idBase = $derived(`theme-builder-presets-${scale}`);
  const draft = $derived(controller.draft);
  const envelope = $derived(draft?.envelope ?? null);
  const options = $derived(scopeOptions(workbench.context));
  const scope = $derived(overrideScopeFor(scopeChoice, workbench.context));
  const scopeText = $derived(options.find((option) => option.value === scopeChoice)?.label ?? '');
  const active = $derived(
    envelope === null || scope === null
      ? null
      : activePreset(envelope, workbench.context, scope, scale),
  );
  const applyCount = $derived(
    proposal === null ? 0 : selectableSelection(proposal, selected).length,
  );
  /** Tokens that change only by following a changed step through an alias or recipe. */
  const followers = $derived(
    proposal === null ? [] : [...proposal.dependents.aliases, ...proposal.dependents.recipes],
  );
  /** Skipped steps that do not follow either: they keep their value. */
  const leftAlone = $derived(
    proposal === null ? [] : proposal.skipped.filter((entry) => !followers.includes(entry.path)),
  );
  const activeLabel = $derived(active === null ? undefined : presetLabel(active, scale));
  /** What a preset changes, in the words the result and the app bar use. */
  const noun = $derived(scale === 'radius' ? 'corners' : label.toLowerCase());
  const buttonsFollow = $derived(
    envelope !== null && scope !== null && buttonsFollowCorners(envelope, scope),
  );
  const nameOf = (current: Proposal): string =>
    current.presetId === null ? `${current.factor}×` : presetLabel(current.presetId, scale);
  const stale = $derived(
    proposal !== null &&
      envelope !== null &&
      draft !== null &&
      proposalIsStale(proposal, envelope, draft.revision, workbench.context, scope),
  );

  $effect(() => {
    if (!options.find((option) => option.value === scopeChoice)?.disabled) return;
    scopeChoice = 'shared';
  });

  // The preview shows a chosen preset with its selected rows before Apply, the way a typed color
  // shows (owner decision, 2026-12-15); it ends with the proposal, Cancel or the editor.
  let previewing = false;
  $effect(() => {
    void workbench.context.colorMode;
    const shown = proposal !== null && !stale && selected.length > 0 ? proposal : null;
    const rows = selected;
    untrack(() => {
      if (shown !== null && envelope !== null) {
        previewing = true;
        void controller.previewState(applyProposal(envelope, shown, rows));
      } else if (previewing) {
        previewing = false;
        void controller.previewState(null);
      }
    });
  });
  onDestroy(() => {
    if (previewing) void controller.previewState(null);
  });

  /**
   * Bring each new proposal into view: it renders below the preset buttons, under the fold of
   * the inspector, so choosing a preset otherwise looks like it did nothing.
   */
  function reveal(shown: Proposal) {
    return (element: HTMLElement) => {
      void shown;
      element.scrollIntoView?.({ block: 'start' });
    };
  }

  function propose(factor: number): void {
    if (envelope === null || draft === null || scope === null) return;
    result = '';
    proposal = buildProposal({
      envelope,
      draftRevision: draft.revision,
      context: workbench.context,
      scope,
      scale,
      factor,
    });
    selected = proposal.rows.filter((row) => row.selectedByDefault).map((row) => row.path);
    controller.announcement = `${label} proposal for ${factor}: ${proposal.rows.length} values, review before applying.`;
  }

  /** Apply a factor at once to every value that needs no decision; Undo takes it back. */
  async function applyNow(factor: number): Promise<void> {
    if (envelope === null || draft === null || scope === null) return;
    const built = buildProposal({
      envelope,
      draftRevision: draft.revision,
      context: workbench.context,
      scope,
      scale,
      factor,
    });
    const rows = built.rows.filter((row) => row.selectedByDefault).map((row) => row.path);
    const kept = built.rows.filter((row) => row.status === 'overridden').length;
    const name = nameOf(built);
    proposal = null;
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Apply ${name} ${noun}`,
      state: applyProposal(envelope, built, rows),
    });
    const keptText =
      kept === 0
        ? ''
        : `Kept ${kept} ${kept === 1 ? 'value' : 'values'} you set yourself; Review each value to replace ${kept === 1 ? 'it' : 'them'}.`;
    result = !outcome.ok
      ? `Could not apply: ${outcome.message}`
      : outcome.changed
        ? keptText
        : `No change: ${name} ${noun} is already applied in this scope.`;
    controller.announcement = outcome.ok && outcome.changed ? `Applied ${name} ${noun}.` : result;
    if (outcome.ok && outcome.changed) {
      controller.noteAction(`Applied ${name} ${noun}. Undo brings it back.`);
    }
  }

  function choose(factor: number): void {
    if (reviewing) propose(factor);
    else void applyNow(factor);
  }

  function proposeCustom(): void {
    const parsed = parseMultiplier(custom);
    customError = parsed.ok ? undefined : parsed.message;
    if (parsed.ok) choose(parsed.factor);
  }

  /** Link Button's corners to the radius steps, or give them back their pills (UX audit B8). */
  async function setButtons(follow: boolean): Promise<void> {
    if (envelope === null || scope === null) return;
    const outcome = await controller.commit({
      kind: 'edit',
      label: follow ? 'Buttons follow the corners' : 'Buttons pill-shaped again',
      state: withButtonCorners(envelope, editableState(envelope), scope, follow),
    });
    if (!outcome.ok) {
      result = `Could not apply: ${outcome.message}`;
      return;
    }
    if (outcome.changed) {
      controller.noteAction(
        follow
          ? 'Buttons now follow the corners. Undo brings it back.'
          : 'Buttons are pill-shaped again. Undo brings it back.',
      );
    }
  }

  function toggle(path: string, on: boolean): void {
    selected = on ? [...new Set([...selected, path])] : selected.filter((entry) => entry !== path);
  }

  function selectAll(on: boolean): void {
    selected =
      on && proposal !== null
        ? proposal.rows.filter((row) => row.selectable).map((row) => row.path)
        : [];
  }

  function cancel(): void {
    proposal = null;
    result = '';
    controller.announcement = `${label} proposal cancelled.`;
  }

  async function apply(): Promise<void> {
    const current = proposal;
    if (current === null || envelope === null || stale) return;
    const name = nameOf(current);
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Apply ${name} ${label.toLowerCase()}`,
      state: applyProposal(envelope, current, selected),
    });
    proposal = null;
    result = !outcome.ok
      ? `Could not apply: ${outcome.message}`
      : outcome.changed
        ? `Applied ${name} ${label.toLowerCase()} to ${selectableSelection(current, selected).length} tokens.`
        : `No change: ${name} ${label.toLowerCase()} is already applied in this scope.`;
    controller.announcement = result;
  }

  const SCOPE_WORDS = {
    shared: 'all modes',
    light: 'light mode',
    dark: 'dark mode',
    reduced: 'reduced motion',
    forcedReduced: 'always reduced motion',
  } as const;
  /** Only what a person has to know about a row; an ordinary step says nothing. */
  const describe = (row: ProposalRow): string => {
    const own =
      row.status === 'locked'
        ? 'Protected, so it stays.'
        : row.status === 'overridden'
          ? 'You set this one. Check it to replace it.'
          : row.status === 'applied'
            ? 'Already applied.'
            : '';
    const later = row.laterLayers.map((layer) => SCOPE_WORDS[layer]).join(' and ');
    return later === '' ? own : `${own} Your ${later} value still wins.`.trim();
  };
  /** A step by its number, as the token list writes it. */
  const stepName = (row: ProposalRow): string => {
    const step = stepOf(row);
    return step === undefined ? row.name : `${label} ${step}`;
  };
  /** The value the step holds now, then the one it would get. */
  const change = (row: ProposalRow): string => {
    const size = (value: ProposalRow['base']): string => `${value.value}${value.unit}`;
    const held = row.existing;
    const now =
      typeof held === 'object' && held !== null && !Array.isArray(held)
        ? (held as ProposalRow['base'])
        : row.base;
    return `${size(now)} to ${size(row.proposed)}`;
  };
</script>

{#snippet activeMark()}
  <Check size={15} strokeWidth={2} aria-hidden="true" />
{/snippet}

<section class="presets" aria-labelledby={`${idBase}-heading`} data-testid={`presets-${scale}`}>
  <h3 id={`${idBase}-heading`}>{label} presets</h3>
  <p class="muted" data-testid={`presets-${scale}-active`}>
    {activeLabel === undefined ? 'Your own values, not one of these.' : `Active: ${activeLabel}.`}
  </p>

  <Select
    id={`${idBase}-scope`}
    label="Modes to change"
    {options}
    value={scopeChoice}
    onchange={(event) => {
      scopeChoice = event.currentTarget.value as EditScope;
      proposal = null;
    }}
  />

  <div class="buttons" role="group" aria-label={`${label} presets`}>
    {#each SCALE_PRESETS as preset (preset.id)}
      {@const isActive = preset.id === active}
      {@const name = presetLabel(preset.id, scale)}
      <Button
        label={`${name} (${preset.factor})`}
        aria-label={`${name} (${preset.factor})${isActive ? ', active' : ''}`}
        variant="secondary"
        disabled={scope === null}
        data-active={isActive || undefined}
        {...isActive ? { leadingIcon: activeMark } : {}}
        onclick={() => choose(preset.factor)}
      />
    {/each}
  </div>
  {#if scale === 'radius'}
    <Checkbox
      id={`${idBase}-buttons`}
      label="Buttons follow these corners"
      description="Cinder’s buttons are pill-shaped. Turn this on and every corner choice here reaches them too."
      checked={buttonsFollow}
      disabled={scope === null}
      onCheckedChange={(on) => void setButtons(on)}
    />
  {/if}
  <div class="custom">
    <Input
      id={`${idBase}-custom`}
      label={`${label} custom multiplier`}
      description="A number from 0 to 4."
      inputmode="decimal"
      {...VERBATIM_FIELD}
      value={custom}
      {...customError === undefined ? {} : { error: customError }}
      onValueChange={(next) => {
        custom = next;
        customError = undefined;
      }}
    />
    <!-- With Review each value on, it lists the values the multiplier would write first. -->
    <Button label="Apply multiplier" variant="secondary" onclick={proposeCustom} />
  </div>
  <div class="buttons">
    <Button
      label="Review each value"
      variant="secondary"
      size="sm"
      aria-pressed={reviewing}
      {...reviewing ? { leadingIcon: activeMark } : {}}
      onclick={() => {
        const next = !reviewing;
        workbench.reviewPresets = next;
        if (!next) proposal = null;
      }}
    />
  </div>

  {#if result !== ''}
    <p class="result" role="status" data-testid={`presets-${scale}-result`}>{result}</p>
  {/if}

  {#if proposal !== null}
    {@const current = proposal}
    <div
      class="proposal"
      data-in-sheet={inSheet || undefined}
      {@attach reveal(current)}
      role="region"
      aria-label={`${label} proposal`}
      data-testid={`proposal-${scale}`}
    >
      <p>
        <strong
          >{current.presetId === null ? 'Custom' : presetLabel(current.presetId, scale)} ×{current.factor}</strong
        >
        writes to <strong>{scopeText}</strong>.
      </p>
      {#if stale}
        <p class="stale" role="alert" data-testid={`proposal-${scale}-stale`}>
          The theme changed after this list was worked out. Choose the preset again to apply it.
        </p>
      {/if}
      <div class="buttons" role="group" aria-label={`${label} selection`}>
        <Button
          label="Select all rows"
          variant="ghost"
          size="sm"
          disabled={stale}
          onclick={() => selectAll(true)}
        />
        <Button
          label="Clear selection"
          variant="ghost"
          size="sm"
          disabled={stale}
          onclick={() => selectAll(false)}
        />
      </div>
      <table>
        <caption class="sr-only">Proposed {label.toLowerCase()} values</caption>
        <thead class="sr-only">
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          {#each inStepOrder(current.rows) as row (row.path)}
            {@const note = describe(row)}
            <tr data-path={row.path} data-status={row.status}>
              <td>
                <Checkbox
                  id={`${idBase}-row-${row.path.replaceAll('.', '-')}`}
                  label={stepName(row)}
                  checked={row.selectable && selected.includes(row.path)}
                  disabled={!row.selectable || stale}
                  onCheckedChange={(next) => toggle(row.path, next)}
                />
              </td>
              <td>
                {change(row)}
                {#if note !== ''}<span class="muted">{note}</span>{/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      <!-- A follower changes through its source; what neither changes nor follows is listed as
           left as it is. The sentence counts them, and the names wait behind it. -->
      {#if followers.length > 0}
        <div data-testid={`proposal-${scale}-dependents`}>
          <p class="muted">
            {followers.length === 1
              ? '1 other value follows'
              : `${followers.length} other values follow`}
            these steps without being written.
          </p>
          <Collapsible lazy variant="flat" trigger="Which values follow">
            {#snippet children()}<p class="muted">{followers.join(', ')}</p>{/snippet}
          </Collapsible>
        </div>
      {/if}
      {#if leftAlone.length > 0}
        <div data-testid={`proposal-${scale}-skipped`}>
          <p class="muted">
            {leftAlone.length === 1
              ? '1 value is left as it is.'
              : `${leftAlone.length} values are left as they are.`}
          </p>
          <Collapsible lazy variant="flat" trigger="Which values are left">
            {#snippet children()}
              <p class="muted">{leftAlone.map((entry) => entry.path).join(', ')}</p>
            {/snippet}
          </Collapsible>
        </div>
      {/if}
      <ThemeEditorActions {workbench} {inSheet} review>
        <div class="buttons">
          <!-- The confirmation names what it changes, so a multiplier never lands blind. -->
          <Button
            label={applyCount === 0
              ? 'Apply'
              : `Apply to ${applyCount} ${applyCount === 1 ? 'token' : 'tokens'}`}
            leadingIcon={applyIcon}
            variant="primary"
            disabled={stale || applyCount === 0}
            onclick={() => void apply()}
          />
          <Button label="Cancel" variant="secondary" onclick={cancel} />
        </div>
      </ThemeEditorActions>
    </div>
  {/if}
</section>

<style>
  .presets,
  .proposal {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  h3 {
    margin: 0;
    font-size: var(--cinder-text-md);
    font-weight: var(--cinder-font-semibold);
  }
  p {
    margin: 0;
  }
  .muted {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .buttons,
  .custom {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 8px;
  }
  /* A number up to four digits needs no more than this, and its button sits on its line. */
  .custom {
    align-items: start;
  }
  .custom > :global(:first-child) {
    flex: 0 1 12rem;
    min-width: 0;
  }
  /* As tall as the field, and level with it: down by the field's label and the gap under it. */
  .custom > :global(button) {
    min-block-size: var(--cinder-control-height-md);
    margin-block-start: calc(
      var(--cinder-text-sm) * var(--cinder-leading-tight) + var(--cinder-space-1-5)
    );
  }
  .buttons :global(button) {
    justify-content: center;
    text-align: center;
  }
  /* A hairline above the proposal, not a box inside the editor (UX audit C8); the phone's sheet
     is itself a surface, so there it has none. */
  .proposal {
    padding-block-start: 8px;
    border-block-start: 1px solid var(--cinder-border-muted);
  }
  .proposal[data-in-sheet] {
    padding: 0;
    border: 0;
  }
  table {
    border-collapse: collapse;
    font-size: var(--cinder-text-sm);
  }
  td {
    padding: var(--cinder-space-1) var(--cinder-space-2) var(--cinder-space-1) 0;
    text-align: start;
    vertical-align: middle;
  }
  tbody tr {
    border-block-start: 1px solid var(--cinder-border-muted);
  }
  td > .muted {
    display: block;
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
  }
</style>
