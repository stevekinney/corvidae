<script lang="ts">
  /*
   * References (COR-488): link a linked token to another compatible one, change a calculated
   * value through its inputs, or give it a complete CSS value. It sits in the editor's Advanced
   * section and writes to the scope the editor's "Apply to" names. Each change is a proposal.
   * Nothing commits until the author has seen every value that would change, in all six
   * contexts, and applies that exact result; a proposal the runtime rejects (a type mismatch, a
   * cycle, a missing target, an unsafe CSS value) leaves the draft, history and preview
   * untouched. Unlinking is the editor's own button.
   */
  import { Button, Input } from '@lostgradient/cinder';
  import Check from '@lucide/svelte/icons/check';
  import { linkIcon } from './theme-action-icons.svelte';

  import { catalogueRowByPath } from './theme-builder-catalogue.ts';
  import { resolveCssValue } from './theme-foundation-values.ts';
  import ThemeProposalFlow from './theme-proposal-flow.svelte';
  import {
    aliasCandidates,
    proposeCssOverride,
    proposeRebind,
    type Proposal,
  } from './theme-reference-edits.ts';
  import { untrustedRecipes } from './theme-recipe-trust.ts';
  import { THEME_CONTEXT_IDS, contextId } from './theme-draft-types.ts';
  import {
    VERBATIM_FIELD,
    defaultScope,
    editorMode,
    overrideScopeFor,
    type EditScope,
  } from './theme-token-edit.ts';
  import type { TokenEditorProps } from './theme-token-editors.ts';

  let { controller, workbench, row, scopeChoice }: TokenEditorProps & { scopeChoice?: EditScope } =
    $props();

  let proposal = $state.raw<Proposal | null>(null);
  let proposalKind = $state<'link' | 'css'>('link');
  let title = $state('');
  let picking = $state(false);
  let chosen = $state<string | null>(null);
  let search = $state('');
  let overrideText = $state('');

  const draft = $derived(controller.draft);
  const envelope = $derived(draft?.envelope ?? null);
  const editScope = $derived(scopeChoice ?? defaultScope(row));
  const scope = $derived(overrideScopeFor(editScope, workbench.context));
  const mode = $derived(envelope === null ? 'literal' : editorMode(row, envelope, scope));
  const idBase = $derived(`theme-builder-references-${row.path.replaceAll('.', '-')}`);
  const locked = $derived(controller.lockedPaths.has(row.path));
  const recipe = $derived(row.edit === 'recipe');
  const untrusted = $derived(
    envelope === null ? [] : untrustedRecipes(envelope).filter((site) => site.path === row.path),
  );
  const relevant = $derived(mode === 'alias' || recipe || untrusted.length > 0);
  // The candidate list needs the full provenance, so it is only computed once the picker opens.
  const candidates = $derived(
    picking && draft !== null ? aliasCandidates(draft, row, search) : { items: [], total: 0 },
  );

  const nameOf = (path: string): string => catalogueRowByPath(path)?.name ?? path;
  /** A color candidate's current color, to show in place of the word "color". */
  const swatchOf = (path: string): string | undefined =>
    resolveCssValue(controller.draftValues, catalogueRowByPath(path)?.cssProperty ?? '');

  function propose(kind: 'link' | 'css', label: string, make: () => Proposal): void {
    proposalKind = kind;
    title = label;
    proposal = draft === null ? null : make();
    if (proposal !== null && !proposal.ok) controller.announcement = proposal.message;
  }

  function link(target: string): void {
    chosen = target;
    propose('link', `Link ${row.name} to ${nameOf(target)}`, () =>
      proposeRebind(draft!, row, workbench.context, scope, target),
    );
  }

  const override = (): void =>
    propose('css', `Set the CSS for ${row.name}`, () =>
      proposeCssOverride(
        draft!,
        row,
        editScope === 'shared' ? THEME_CONTEXT_IDS : [contextId(workbench.context)],
        overrideText,
      ),
    );

  const cancel = (): void => {
    proposal = null;
    chosen = null;
    controller.announcement = 'Cancelled. Nothing changed.';
  };
</script>

{#if relevant}
  <section class="references" aria-labelledby={`${idBase}-heading`} data-testid="reference-panel">
    <h3 id={`${idBase}-heading`} class="references__heading">References</h3>

    {#if untrusted.length > 0}
      <div class="references__notice" data-testid="untrusted-recipe-note">
        <p>
          This token carries a CSS formula that Cinder does not recognize. It is kept in the theme
          and ignored: it never runs, and the token uses its value instead.
        </p>
        <ul>
          {#each untrusted as site (site.document)}
            <li><code>{site.recipe}</code> in {site.document}</li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if mode === 'alias'}
      <div class="references__actions" data-testid="reference-alias">
        <Button
          label={picking ? 'Close the token list' : 'Link to another token'}
          leadingIcon={linkIcon}
          variant="secondary"
          aria-expanded={picking}
          disabled={locked}
          onclick={() => {
            picking = !picking;
            proposal = null;
            chosen = null;
          }}
        />
      </div>
      {#if picking}
        <div class="references__picker">
          <Input
            id={`${idBase}-search`}
            label="Search tokens"
            description="Only tokens of the same type are listed."
            {...VERBATIM_FIELD}
            value={search}
            onValueChange={(next) => (search = next)}
          />
          {#if candidates.items.length === 0}
            <p class="references__note" data-testid="alias-empty">No compatible token matches.</p>
          {:else}
            <ul
              class="references__list"
              aria-label="Compatible tokens"
              data-testid="alias-candidates"
            >
              {#each candidates.items as candidate (candidate.path)}
                {@const color = candidate.type === 'color' ? swatchOf(candidate.path) : undefined}
                <li>
                  {#if color !== undefined}
                    <span class="references__swatch" style:background={color} aria-hidden="true"
                    ></span>
                  {/if}
                  <Button
                    label={nameOf(candidate.path)}
                    aria-label={`Link to ${nameOf(candidate.path)}`}
                    aria-pressed={chosen === candidate.path}
                    variant={chosen === candidate.path ? 'secondary' : 'ghost'}
                    size="sm"
                    {...chosen === candidate.path ? { leadingIcon: chosenMark } : {}}
                    onclick={() => link(candidate.path)}
                  />
                  {#if candidate.type !== 'color'}
                    <span class="references__type">{candidate.type}</span>
                  {/if}
                </li>
              {/each}
            </ul>
            {#if candidates.total > candidates.items.length}
              <p class="references__note">
                Showing {candidates.items.length} of {candidates.total}. Search to narrow the list.
              </p>
            {/if}
          {/if}
        </div>
      {/if}
    {/if}

    {#if recipe}
      <p class="references__note" data-testid="reference-recipe">
        {row.recipeInputs.length > 0
          ? 'Calculated from these tokens.'
          : 'Calculated by a CSS formula.'}
      </p>
      {#if row.recipeInputs.length > 0}
        <ul class="references__list" aria-label="Recipe inputs">
          {#each row.recipeInputs as input (input)}
            <li>
              <code>{input}</code>
              <Button
                label="Edit input"
                aria-label={`Edit input ${input}`}
                variant="secondary"
                size="sm"
                onclick={() => workbench.followToken(input, row.path)}
              />
            </li>
          {/each}
        </ul>
      {/if}
      <div class="references__override">
        <Input
          id={`${idBase}-override`}
          label="CSS value"
          description={`A CSS value, or a var(--cinder-…) of the same kind. No URLs or semicolons. It applies to ${
            editScope === 'shared' ? 'all modes' : `${contextId(workbench.context)} only`
          }.`}
          {...VERBATIM_FIELD}
          value={overrideText}
          {...proposal !== null && !proposal.ok && proposalKind === 'css'
            ? { error: proposal.message }
            : {}}
          onValueChange={(next) => (overrideText = next)}
        />
        <div class="references__actions">
          <Button
            label="Preview CSS override"
            variant="secondary"
            disabled={locked}
            onclick={override}
          />
        </div>
      </div>
    {/if}

    <ThemeProposalFlow
      {controller}
      {proposal}
      {title}
      {idBase}
      showError={!(proposalKind === 'css' && recipe)}
      onapplied={() => {
        proposal = null;
        picking = false;
        chosen = null;
        search = '';
      }}
      oncancel={cancel}
    />
  </section>
{/if}

{#snippet chosenMark()}
  <Check size={15} strokeWidth={2} aria-hidden="true" />
{/snippet}

<style>
  .references,
  .references__picker,
  .references__override,
  .references__notice {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  .references__heading {
    margin: 0;
    font-size: var(--cinder-text-md);
    font-weight: var(--cinder-font-semibold);
  }
  .references__note,
  .references__notice p {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .references__actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .references__list {
    display: grid;
    gap: 4px;
    margin: 0;
    padding: 0;
    list-style: none;
    max-height: 14rem;
    overflow: auto;
    font-size: var(--cinder-text-sm);
  }
  .references__list li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .references__swatch {
    flex: none;
    inline-size: 1.25rem;
    block-size: 1.25rem;
    border: 1px solid var(--cinder-border-control);
    border-radius: var(--cinder-radius-md);
    forced-color-adjust: none;
  }
  .references__type {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-xs);
  }
  code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    overflow-wrap: anywhere;
  }
</style>
