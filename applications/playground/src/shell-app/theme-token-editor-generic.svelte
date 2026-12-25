<script lang="ts">
  /*
   * The generic value editor: the fallback editing path for any token (COR-490, COR-261).
   * It shows one labeled field for the token's DTCG `$value` (or its CSS value, for a CSS-only
   * token), a scope selector, and the Shipped and Draft values. Apply validates through the
   * runtime before anything commits; invalid input stays in the field and the input buffer and
   * never reaches the preview. A linked or calculated token is shown as such and becomes a
   * literal only through an explicit "Unlink".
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
  import ThemeReferencePanel from './theme-reference-panel.svelte';
  import {
    fieldReset,
    buildEdit,
    defaultScope,
    editorMode,
    initialValueText,
    overrideScopeFor,
    refusalMessage,
    scopeOptions,
    VERBATIM_FIELD,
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
  const committedText = $derived(
    envelope === null ? '' : initialValueText(row, envelope, workbench.context, scope),
  );
  /** Typed and not applied: going back drops it, leaving the saved value. */
  const drafted = $derived(buffered !== undefined || text !== committedText);
  /** A typed value that cannot be saved says why while it is typed, and Apply waits for it. */
  const invalid = $derived.by(() => {
    if (mode !== 'literal' || !drafted || envelope === null) return null;
    const built = buildEdit(row, envelope, workbench.context, scope, text);
    return built.ok ? null : built.message;
  });
  const error = $derived(buffered?.error ?? localError ?? invalid ?? undefined);
  const shipped = $derived(
    row.edit === 'css-only' && row.shippedCssValue !== undefined
      ? row.shippedCssValue
      : (controller.shippedValues.get(row.cssProperty) ?? 'Not evaluated yet'),
  );
  const current = $derived(controller.draftValues.get(row.cssProperty) ?? controller.missingValue);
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

  function refused(message: string): void {
    controller.setInputBuffer(key, { text, error: message });
    controller.announcement = `${row.name}: ${message}`;
  }

  async function apply(): Promise<void> {
    if (envelope === null || !editable || draft === null) return;
    if (mode === 'css-only') {
      // A CSS-only value shows its consequences first, like every other reference change.
      const proposed = proposeCssOverride(draft, row, [contextId(workbench.context)], text);
      cssProposal = proposed;
      if (!proposed.ok) refused(proposed.message);
      return;
    }
    const built = buildEdit(row, envelope, workbench.context, scope, text);
    if (!built.ok) return refused(built.message);
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Edit ${row.name}`,
      edit: built.edit,
      inputKey: key,
    });
    if (outcome.ok) localError = null;
    else refused(refusalMessage(outcome, row.path));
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
    cssProposal = null;
    controller.clearInputBuffer(key);
  }
  const applyDisabled = $derived(!editable || !drafted || error !== undefined);
</script>

<div class="generic" data-testid="generic-token-editor">
  {#if mode === 'alias'}
    <p class="note" data-testid="alias-note">
      This token is linked to {row.aliases.length > 0 ? row.aliases.join(', ') : 'another token'}.
      Unlink it to edit it here; you see every change first.
    </p>
    <ThemeDetachControl {controller} {workbench} {row} {scope} />
  {:else if mode === 'recipe'}
    <p class="note" data-testid="recipe-note">
      A CSS formula calculates this value. Unlink it to edit it here, or change the formula under
      Advanced.
    </p>
    <ThemeDetachControl {controller} {workbench} {row} {scope} />
  {:else}
    <div class="field" onkeydown={keydown} role="presentation">
      <Input
        id={fieldId}
        label={mode === 'css-only' ? 'CSS value' : 'Value'}
        description={mode === 'css-only'
          ? 'A plain CSS value for the current context. It is stored as a CSS-only edit.'
          : 'The token’s DTCG $value as authored, for example {"value": 4, "unit": "px"}.'}
        {...VERBATIM_FIELD}
        value={text}
        {...error === undefined ? {} : { error }}
        onValueChange={edited}
      />
    </div>
  {/if}

  {#if mode !== 'css-only'}
    <Select
      id={`${fieldId}-scope`}
      label="Apply to"
      {options}
      value={scopeChoice}
      onchange={(event) => (scopeChoice = event.currentTarget.value as EditScope)}
    />
  {/if}

  <dl class="values">
    <div>
      <dt>Cinder’s value</dt>
      <dd><code data-testid="shipped-value">{shipped}</code></dd>
    </div>
    <div>
      <dt>Your value</dt>
      <dd>
        <svelte:element
          this={current === controller.missingValue ? 'span' : 'code'}
          data-testid="draft-value">{current}</svelte:element
        >
      </dd>
    </div>
  </dl>

  {#if mode === 'css-only'}
    <ThemeProposalFlow
      {controller}
      proposal={cssProposal}
      title={`Set the CSS for ${row.name}`}
      idBase={`${fieldId}-css`}
      showError={false}
      onapplied={() => {
        cssProposal = null;
        controller.clearInputBuffer(key);
      }}
      oncancel={() => (cssProposal = null)}
    />
  {/if}

  <ThemeEditorActions {workbench} inSheet={compact}>
    <div class="actions">
      <Button
        label="Apply"
        leadingIcon={applyIcon}
        variant="primary"
        disabled={applyDisabled}
        onclick={() => void apply()}
      />
      <!-- One reset. Where something is typed over a changed value, dropping the typing and going
         back to Cinder's value differ, so the button says which it does (UX audit A3). -->
      <Button
        label={drafted && overridden ? 'Back to saved value' : 'Reset'}
        leadingIcon={drafted && overridden ? discardIcon : resetIcon}
        variant="secondary"
        disabled={!drafted && !overridden}
        onclick={() => (drafted ? discardDraft() : void resetField())}
      />
    </div>
  </ThemeEditorActions>
  <ThemeEditorAdvanced {controller} {workbench} {row} {compact}>
    {#snippet extra()}
      <ThemeReferencePanel {controller} {workbench} {row} {scopeChoice} />
    {/snippet}
  </ThemeEditorAdvanced>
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
</style>
