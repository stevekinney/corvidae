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
  import { Button, Checkbox, Input, Select } from '@lostgradient/cinder';
  import Check from '@lucide/svelte/icons/check';
  import { onDestroy, untrack } from 'svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import {
    activePreset,
    applyProposal,
    buildProposal,
    buttonsFollowCorners,
    parseMultiplier,
    presetLabel,
    proposalIsStale,
    SCALE_PRESETS,
    selectableSelection,
    type Proposal,
    type ProposalRow,
    withButtonCorners,
  } from './theme-scale-presets.ts';
  import { editableState } from './theme-draft-types.ts';
  import { overrideScopeFor, scopeOptions, type EditScope } from './theme-token-edit.ts';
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
      element.scrollIntoView({ block: 'nearest' });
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

  const describe = (row: ProposalRow): string =>
    row.status === 'locked'
      ? 'Locked'
      : row.status === 'overridden'
        ? 'Has an override; select to replace it'
        : row.status === 'preset'
          ? 'Set by a preset; replaced'
          : row.status === 'applied'
            ? 'Already applied'
            : 'No override';
  /** A rem value with its pixels beside it, so 0.46875rem reads as 7.5px too (UX audit B7). */
  const shown = (row: ProposalRow['base']): string =>
    row.unit === 'rem'
      ? `${row.value}rem (${Math.round(row.value * 1600) / 100}px)`
      : `${row.value}${row.unit}`;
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
    label={`${label} preset scope`}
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
      autocomplete="off"
      value={custom}
      {...customError === undefined ? {} : { error: customError }}
      onValueChange={(next) => {
        custom = next;
        customError = undefined;
      }}
    />
    <!-- With Review each value on, it lists the values the multiplier would write first. -->
    <Button
      label={reviewing ? 'Review values' : 'Apply multiplier'}
      variant="secondary"
      onclick={proposeCustom}
    />
  </div>
  <div>
    <Button
      label="Review each value"
      variant="ghost"
      size="sm"
      aria-pressed={reviewing}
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
        writes to <strong>{scopeText}</strong>. Apply saves these changes to your theme.
      </p>
      {#if stale}
        <p class="stale" role="alert" data-testid={`proposal-${scale}-stale`}>
          This proposal is out of date because the theme, base or context changed. Preview it again
          to apply.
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
        <thead>
          <tr>
            <th scope="col">Include</th>
            <th scope="col">Token</th>
            <th scope="col">Base</th>
            <th scope="col">Proposed</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {#each current.rows as row (row.path)}
            <tr data-path={row.path} data-status={row.status}>
              <td>
                <Checkbox
                  id={`${idBase}-row-${row.path.replaceAll('.', '-')}`}
                  label={`Include ${row.name} (${row.path})`}
                  checked={row.selectable && selected.includes(row.path)}
                  disabled={!row.selectable || stale}
                  onCheckedChange={(next) => toggle(row.path, next)}
                />
              </td>
              <td data-label="Token"><code>{row.path}</code></td>
              <td data-label="Base">{shown(row.base)}</td>
              <td data-label="Proposed"><strong>{shown(row.proposed)}</strong></td>
              <td data-label="Status">
                {describe(row)}{row.existing === undefined
                  ? ''
                  : ` (${JSON.stringify(row.existing)})`}
                {#if row.laterLayers.length > 0}
                  . Still overridden by {row.laterLayers.join(', ')}.
                {/if}
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
      <!-- Each alias is named once: a follower changes through its source, and only what neither
           changes nor follows is listed as left as it is. -->
      {#if followers.length > 0}
        <p class="muted" data-testid={`proposal-${scale}-dependents`}>
          {followers.length === 1
            ? 'This token follows'
            : `These ${followers.length} tokens follow`}
          the new values through an alias or recipe, without being written:
          {followers.slice(0, 8).join(', ')}{followers.length > 8 ? ', …' : ''}.
        </p>
      {/if}
      {#if leftAlone.length > 0}
        <p class="muted" data-testid={`proposal-${scale}-skipped`}>
          Left as {leftAlone.length === 1 ? 'it is' : 'they are'}:
          {leftAlone.map((entry) => `${entry.path} (${entry.kind})`).join(', ')}.
        </p>
      {/if}
      <div class="buttons">
        <!-- The confirmation names what it changes, so a multiplier never lands blind. -->
        <Button
          label={applyCount === 0
            ? 'Apply'
            : `Apply to ${applyCount} ${applyCount === 1 ? 'token' : 'tokens'}`}
          variant="primary"
          disabled={stale || applyCount === 0}
          onclick={() => void apply()}
        />
        <Button label="Cancel" variant="secondary" onclick={cancel} />
      </div>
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
  /* A hairline above the proposal, not a box inside the editor (UX audit C8); the phone's sheet
     is itself a surface, so there it has none. */
  .proposal {
    container: scale-proposal / inline-size;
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
  th,
  td {
    padding: 2px 6px;
    text-align: start;
    vertical-align: top;
  }
  thead th {
    white-space: nowrap;
  }
  /* Five columns don't fit the inspector or a phone: each row stacks as a labelled block, with
     its checkbox first, instead of breaking headers mid-word ("Prop osed"). */
  @container scale-proposal (max-width: 34rem) {
    table,
    tbody,
    tr {
      display: block;
    }
    td {
      display: flex;
      gap: 8px;
    }
    tr {
      padding-block: 6px;
      border-block-start: 1px solid var(--cinder-border-muted);
    }
    thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    td[data-label]::before {
      content: attr(data-label);
      flex: 0 0 4.5rem;
      color: var(--cinder-text-muted);
    }
  }
  code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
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
