<script lang="ts">
  /*
   * The generic value editor: the fallback editing path for any token (COR-490, COR-261).
   * It shows the Shipped and Draft values, a scope selector, and one labeled field for the
   * token's DTCG `$value` (or its CSS value, for a CSS-only token). Apply validates through
   * the runtime before anything commits; invalid input stays in the field and the input
   * buffer and never reaches the preview. An alias or a recipe is shown as such and becomes a
   * literal only through an explicit "Replace with literal".
   *
   * The typed editors (COR-489, COR-263, COR-488) replace this per DTCG type through
   * `editorForToken`; the rules they share live in `theme-token-edit.ts`.
   */
  import { Button, Input, Select } from '@lostgradient/cinder';
  import { applyIcon, discardIcon, resetIcon } from './theme-action-icons.svelte';
  import { untrack } from 'svelte';

  import ThemeDetachControl from './theme-detach-control.svelte';
  import { contextId, inputKey as bufferKey } from './theme-draft-types.ts';
  import ThemeProposalFlow from './theme-proposal-flow.svelte';
  import { proposeCssOverride, type Proposal } from './theme-reference-edits.ts';
  import {
    fieldReset,
    buildEdit,
    defaultScope,
    editorMode,
    initialValueText,
    overrideScopeFor,
    scopeOptions,
    type EditScope,
  } from './theme-token-edit.ts';
  import type { TokenEditorProps } from './theme-token-editors.ts';
  import ThemeEditorActions from './theme-editor-actions.svelte';
  import ThemeEditorAdvanced from './theme-editor-advanced.svelte';

  let { controller, workbench, row, compact = false }: TokenEditorProps = $props();

  let scopeChoice = $state<EditScope>(untrack(() => defaultScope(row)));
  let cssProposal = $state.raw<Proposal | null>(null);
  let text = $state('');
  let localError = $state<string | null>(null);

  const draft = $derived(controller.draft);
  const envelope = $derived(draft?.envelope ?? null);
  const scope = $derived(overrideScopeFor(scopeChoice, workbench.context));
  const mode = $derived(envelope === null ? 'literal' : editorMode(row, envelope, scope));
  const key = $derived(
    bufferKey(row.path, scopeChoice === 'shared' ? 'source' : contextId(workbench.context)),
  );
  const fieldId = $derived(`theme-builder-value-${row.path.replaceAll('.', '-')}`);
  const editable = $derived(mode === 'literal' || mode === 'css-only');
  const buffered = $derived(draft?.inputBuffer[key]);
  const error = $derived(buffered?.error ?? localError ?? undefined);
  const committedText = $derived(
    envelope === null ? '' : initialValueText(row, envelope, workbench.context, scope),
  );
  /** Typed and not applied: Discard draft drops it, leaving the saved value. */
  const drafted = $derived(buffered !== undefined || text !== committedText);
  const shipped = $derived(
    row.edit === 'css-only' && row.shippedCssValue !== undefined
      ? row.shippedCssValue
      : (controller.shippedValues.get(row.cssProperty) ?? 'Not evaluated yet'),
  );
  const current = $derived(controller.draftValues.get(row.cssProperty) ?? 'Not evaluated yet');
  const overridden = $derived(controller.changedPaths.has(row.path));
  const options = $derived(scopeOptions(workbench.context));

  // The field follows the committed value when the token, scope, context or revision
  // changes, unless the buffer holds text the user has not committed (a restored draft).
  $effect(() => {
    void committedText;
    void key;
    const pending = untrack(() => controller.draft?.inputBuffer[key]);
    text = pending?.text ?? committedText;
    localError = null;
  });

  $effect(() => {
    if (!options.find((option) => option.value === scopeChoice)?.disabled) return;
    scopeChoice = defaultScope(row);
  });

  function edited(next: string): void {
    text = next;
    cssProposal = null;
    localError = null;
    if (next === committedText) controller.clearInputBuffer(key);
    else controller.setInputBuffer(key, { text: next, error: null });
  }

  async function apply(): Promise<void> {
    if (envelope === null || !editable || draft === null) return;
    if (mode === 'css-only') {
      // A CSS-only value shows its consequences first, like every other reference change.
      const proposed = proposeCssOverride(draft, row, [contextId(workbench.context)], text);
      cssProposal = proposed;
      if (!proposed.ok) {
        controller.setInputBuffer(key, { text, error: proposed.message });
        controller.announcement = proposed.message;
      }
      return;
    }
    const built = buildEdit(row, envelope, workbench.context, scope, text);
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
    if (outcome.ok) {
      localError = null;
    } else {
      const message = `${outcome.path ?? row.path}: ${outcome.message}`;
      controller.setInputBuffer(key, { text, error: message });
      controller.announcement = message;
    }
  }

  /** Back to Cinder's value in the scope "Apply to" names (UX audit A1). */
  async function resetField(): Promise<void> {
    const reset = fieldReset(envelope, row.path, scope);
    await controller.reset(reset.scope, reset.label);
    controller.clearInputBuffer(key);
    cssProposal = null;
  }

  function keydown(event: KeyboardEvent): void {
    // An overlay holding this editor (the phone's editor sheet) already took Escape and closed.
    if (event.key === 'Escape' && event.defaultPrevented) return;
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      void apply();
    } else if (event.key === 'Escape' && drafted) {
      event.preventDefault();
      event.stopPropagation();
      discardDraft();
    }
  }

  /** Drop what was typed and not applied; the saved value stays (UX audit A3). */
  function discardDraft(): void {
    text = committedText;
    controller.clearInputBuffer(key);
  }
  const applyDisabled = $derived(!editable || !drafted);
</script>

<div class="generic" data-testid="generic-token-editor">
  <dl class="values">
    <div>
      <dt>Cinder’s value</dt>
      <dd><code data-testid="shipped-value">{shipped}</code></dd>
    </div>
    <div>
      <dt>Your value</dt>
      <dd><code data-testid="draft-value">{current}</code></dd>
    </div>
  </dl>

  {#if mode !== 'css-only'}
    <Select
      id={`${fieldId}-scope`}
      label="Apply to"
      {options}
      value={scopeChoice}
      onchange={(event) => (scopeChoice = event.currentTarget.value as EditScope)}
    />
  {/if}

  {#if mode === 'alias'}
    <p class="note" data-testid="alias-note">
      This token is an alias{row.aliases.length > 0 ? ` of ${row.aliases.join(', ')}` : ''}.
      Replacing it with a literal shows every change first; it is never severed silently.
    </p>
    <ThemeDetachControl {controller} {workbench} {row} {scope} />
  {:else if mode === 'recipe'}
    <p class="note" data-testid="recipe-note">
      This token's CSS comes from a trusted recipe{row.recipeInputs.length > 0
        ? ` that reads ${row.recipeInputs.join(', ')}`
        : ''}. Replacing it with a literal shows every change first and can be undone.
    </p>
    <ThemeDetachControl {controller} {workbench} {row} {scope} />
  {:else}
    <div class="field" onkeydown={keydown} role="presentation">
      <Input
        id={fieldId}
        label={mode === 'css-only' ? 'CSS value' : 'Value ($value)'}
        description={mode === 'css-only'
          ? 'A plain CSS value for the current context. It is stored as a CSS-only edit.'
          : 'The token’s DTCG $value as authored, for example {"value": 4, "unit": "px"}.'}
        value={text}
        {...error === undefined ? {} : { error }}
        onValueChange={edited}
      />
    </div>
  {/if}

  {#if mode === 'css-only'}
    <ThemeProposalFlow
      {controller}
      proposal={cssProposal}
      title={`Override the CSS value of ${row.path}`}
      idBase={`${fieldId}-css`}
      showError={false}
      onapplied={() => {
        cssProposal = null;
        controller.clearInputBuffer(key);
      }}
      oncancel={() => (cssProposal = null)}
    />
  {/if}

  {#if applyDisabled}
    <p class="note" id={`${fieldId}-apply-reason`}>
      {!editable ? 'Detach this value to edit it.' : 'Change the value to enable Apply.'}
    </p>
  {/if}
  <ThemeEditorActions {workbench} inSheet={compact}>
    <div class="actions">
      <Button
        label="Apply"
        leadingIcon={applyIcon}
        variant="primary"
        disabled={applyDisabled}
        aria-describedby={applyDisabled ? `${fieldId}-apply-reason` : undefined}
        onclick={() => void apply()}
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
          label="Reset to Cinder’s value"
          leadingIcon={resetIcon}
          variant="ghost"
          disabled={!overridden}
          onclick={() => void resetField()}
        />
      {/if}
    </div>
  </ThemeEditorActions>
  <ThemeEditorAdvanced {controller} {workbench} {row} {compact} />
</div>

<style>
  .generic {
    display: grid;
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
  @media (max-width: 479.98px) {
    .actions {
      flex-direction: column;
    }
  }
</style>
