<script lang="ts">
  /*
   * The foundation value editor (COR-489): dimension, fontFamily, fontWeight, number, duration
   * and cubicBezier tokens. It keeps the generic editor's contract (Shipped and Draft values, an
   * "Apply to" scope, alias and recipe notes with an explicit "Replace with literal", Apply and
   * Reset field) and swaps the raw `$value` text for fields that fit the type.
   *
   * The staged fields hold exactly what was typed. Apply builds the `$value` from them, the
   * runtime validates the whole theme, and only then does anything commit; a rejected edit
   * stays in the fields and in the input buffer while the preview keeps the last-valid value.
   * A slider commits as it moves, and the whole gesture is one history transaction.
   */
  import { Button, Checkbox, Select } from '@lostgradient/cinder';
  import { applyIcon, discardIcon, resetIcon } from './theme-action-icons.svelte';
  import { onDestroy, untrack } from 'svelte';

  import { contextId, inputKey as bufferKey } from './theme-draft-types.ts';
  import ThemeFoundationBezierField from './theme-foundation-bezier-field.svelte';
  import ThemeFoundationFontStack from './theme-foundation-font-stack.svelte';
  import ThemeFoundationScalarField from './theme-foundation-scalar-field.svelte';
  import ThemeFoundationTokenPreview from './theme-foundation-token-preview.svelte';
  import {
    blankFields,
    deserializeFields,
    fieldsFromValue,
    foundationKindOf,
    serializeFields,
    valueFromFields,
    type FoundationFields,
    type FoundationKind,
  } from './theme-foundation-values.ts';
  import {
    fieldReset,
    buildEdit,
    defaultScope,
    editorMode,
    literalValueOf,
    overrideScopeFor,
    overrideValue,
    scopeOptions,
    type EditScope,
  } from './theme-token-edit.ts';
  import ThemeDetachControl from './theme-detach-control.svelte';
  import GenericTokenEditor from './theme-token-editor-generic.svelte';
  import type { TokenEditorProps } from './theme-token-editors.ts';
  import ThemeEditorActions from './theme-editor-actions.svelte';
  import ThemeEditorAdvanced from './theme-editor-advanced.svelte';

  let { controller, workbench, row, compact = false }: TokenEditorProps = $props();

  const kind = $derived(foundationKindOf(row.type) as FoundationKind);

  let scopeChoice = $state<EditScope>(untrack(() => defaultScope(row)));
  let fields = $state.raw<FoundationFields>(untrack(() => blankFields(kind)));
  let gesture = false;

  const draft = $derived(controller.draft);
  const envelope = $derived(draft?.envelope ?? null);
  const scope = $derived(overrideScopeFor(scopeChoice, workbench.context));
  const mode = $derived(envelope === null ? 'literal' : editorMode(row, envelope, scope));
  const key = $derived(
    bufferKey(row.path, scopeChoice === 'shared' ? 'source' : contextId(workbench.context)),
  );
  const idBase = $derived(`theme-builder-foundation-${row.path.replaceAll('.', '-')}`);
  const locked = $derived(controller.lockedPaths.has(row.path));
  const editable = $derived(mode === 'literal' && !locked);
  const buffered = $derived(draft?.inputBuffer[key]);
  const options = $derived(scopeOptions(workbench.context));
  const overridden = $derived(controller.changedPaths.has(row.path));

  // The editor's heading names the token and "Apply to" names the scope, so a field says only
  // which part it is ("Value", "Unit"), not the whole address again (UX audit C2).
  const fieldLabel = (part: string): string =>
    part === 'slider' ? 'Value slider' : part.charAt(0).toUpperCase() + part.slice(1);

  const committedValue = $derived.by(() => {
    if (envelope === null) return undefined;
    const own = scope === null ? undefined : overrideValue(envelope, scope, row.path);
    return own ?? literalValueOf(envelope, workbench.context, row.path);
  });
  const committedFields = $derived(
    committedValue === undefined ? null : fieldsFromValue(kind, committedValue),
  );
  const committedText = $derived(committedFields === null ? '' : serializeFields(committedFields));
  const committedBezier = $derived(
    committedFields?.kind === 'cubicBezier' ? committedFields.points.map(Number) : null,
  );

  const shipped = $derived(controller.shippedValues.get(row.cssProperty) ?? 'Not evaluated yet');
  const current = $derived(controller.draftValues.get(row.cssProperty) ?? 'Not evaluated yet');

  // The fields follow the committed value when the token, scope, context or revision changes,
  // unless the buffer holds text the user has not committed (a restored draft).
  $effect(() => {
    void committedText;
    void key;
    const pending = untrack(() =>
      deserializeFields(kind, controller.draft?.inputBuffer[key]?.text),
    );
    fields = pending ?? committedFields ?? blankFields(kind);
  });

  $effect(() => {
    if (!options.find((option) => option.value === scopeChoice)?.disabled) return;
    scopeChoice = defaultScope(row);
  });

  const dirty = $derived(serializeFields(fields) !== committedText);
  const drafted = $derived(buffered !== undefined || dirty);
  const built = $derived(valueFromFields(row, fields));
  const fieldErrors = $derived(dirty && !built.ok ? built.errors : {});
  const runtimeError = $derived(buffered?.error ?? undefined);
  // A rejection from the runtime rides on one field so it is read through that field's error
  // association (aria-invalid and aria-describedby) rather than a loose message.
  const withRuntime = (errors: Record<string, string | undefined>, part: string) =>
    runtimeError !== undefined && errors[part] === undefined
      ? { ...errors, [part]: runtimeError }
      : errors;

  function edited(next: FoundationFields): void {
    fields = next;
    const text = serializeFields(next);
    if (text === committedText) controller.clearInputBuffer(key);
    else controller.setInputBuffer(key, { text, error: null });
  }

  async function commitFields(next: FoundationFields, transaction: string): Promise<boolean> {
    if (envelope === null || !editable) return false;
    const value = valueFromFields(row, next);
    if (!value.ok) {
      const message = `${row.path}: ${Object.values(value.errors)[0] ?? 'Invalid value.'}`;
      controller.setInputBuffer(key, { text: serializeFields(next), error: message });
      controller.announcement = message;
      return false;
    }
    const edit = buildEdit(row, envelope, workbench.context, scope, JSON.stringify(value.value));
    if (!edit.ok) {
      const message = `${row.path}: ${edit.message}`;
      controller.setInputBuffer(key, { text: serializeFields(next), error: message });
      controller.announcement = message;
      return false;
    }
    const outcome = await controller.commit({
      kind: 'edit',
      label: transaction,
      edit: edit.edit,
      inputKey: key,
    });
    if (outcome.ok) return true;
    const message = `${outcome.path ?? row.path}: ${outcome.message}`;
    controller.setInputBuffer(key, { text: serializeFields(next), error: message });
    controller.announcement = message;
    return false;
  }

  // A slider gesture is begin, any number of commits, then end. They share one chain so the
  // end can never run while a commit is still evaluating and be overwritten when it lands.
  let pending: Promise<unknown> = Promise.resolve();
  const chained = <T,>(work: () => T | Promise<T>): Promise<T> => {
    const run = pending.then(work);
    pending = run.catch(() => undefined);
    return run;
  };

  function apply(): Promise<boolean> {
    return chained(() => commitFields(fields, `Edit ${row.name}`));
  }

  function slide(amount: string): void {
    if (fields.kind !== 'number' && fields.kind !== 'fontWeight') return;
    const next = { ...fields, amount };
    fields = next;
    void chained(() => commitFields(next, `Adjust ${row.name}`));
  }

  const ongesture = {
    begin(): void {
      if (gesture || !editable) return;
      gesture = true;
      void chained(() => controller.beginGesture('edit', `Adjust ${row.name}`));
    },
    end(): void {
      if (!gesture) return;
      gesture = false;
      void chained(() => controller.endGesture());
    },
  };
  onDestroy(() => ongesture.end());

  /** Back to Cinder's value in the scope "Apply to" names (UX audit A1). */
  async function resetField(): Promise<void> {
    const reset = fieldReset(envelope, row.path, scope);
    await controller.reset(reset.scope, reset.label);
    controller.clearInputBuffer(key);
  }

  function discard(event: KeyboardEvent): void {
    // An overlay holding this editor (the phone's editor sheet) already took Escape and closed,
    // which destroyed this component before the key reached it here.
    if (event.defaultPrevented) return;
    if (event.key !== 'Escape' || !drafted) return;
    event.preventDefault();
    event.stopPropagation();
    discardDraft();
  }

  /** Drop what was typed and not applied; the saved value stays (UX audit A3). */
  function discardDraft(): void {
    fields = committedFields ?? blankFields(kind);
    controller.clearInputBuffer(key);
  }
  const applyDisabled = $derived(!editable || !drafted);
</script>

{#if mode === 'css-only'}
  <GenericTokenEditor {controller} {workbench} {row} {compact} />
{:else}
  <div
    class="foundation"
    data-testid="foundation-token-editor"
    data-kind={kind}
    onkeydown={discard}
    role="presentation"
  >
    <!-- The field leads, as the color editor's value does (UX audit B4): the sheet opens on
         what can be changed, then where it applies, then the sample and the values compared. -->
    {#if mode === 'alias'}
      <p class="note" data-testid="alias-note">
        <!-- One target per mode is listed once; "same as" is the list's word for it. -->
        This token is the same as {[...new Set(row.aliases)].join(', ') || 'another token'}.
        Replacing it with a literal shows every change first; it is never severed silently.
      </p>
      <ThemeDetachControl {controller} {workbench} {row} {scope} disabled={locked} />
    {:else if mode === 'recipe'}
      <p class="note" data-testid="recipe-note">
        This token's CSS comes from a trusted recipe{row.recipeInputs.length > 0
          ? ` that reads ${row.recipeInputs.join(', ')}`
          : ''}. Replacing it with a literal shows every change first and can be undone.
      </p>
      <ThemeDetachControl {controller} {workbench} {row} {scope} disabled={locked} />
    {:else}
      {#if fields.kind === 'dimension' || fields.kind === 'duration' || fields.kind === 'number' || fields.kind === 'fontWeight'}
        <ThemeFoundationScalarField
          {row}
          {fields}
          errors={withRuntime(fieldErrors, 'amount')}
          {idBase}
          label={fieldLabel}
          disabled={locked}
          onchange={edited}
          onslide={slide}
          {ongesture}
          onenter={() => void apply()}
        />
      {:else if fields.kind === 'fontFamily'}
        <ThemeFoundationFontStack
          {fields}
          errors={withRuntime(fieldErrors, 'families')}
          {idBase}
          label={fieldLabel}
          disabled={locked}
          onchange={edited}
          onenter={() => void apply()}
        />
      {:else if fields.kind === 'cubicBezier'}
        <ThemeFoundationBezierField
          {fields}
          errors={withRuntime(fieldErrors, 'x1')}
          {idBase}
          label={fieldLabel}
          disabled={locked}
          committed={committedBezier}
          onchange={edited}
          onenter={() => void apply()}
        />
      {/if}
    {/if}

    <Select
      id={`${idBase}-scope`}
      label="Apply to"
      {options}
      value={scopeChoice}
      onchange={(event) => (scopeChoice = event.currentTarget.value as EditScope)}
    />

    <ThemeFoundationTokenPreview {row} values={controller.draftValues} />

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

    <Checkbox
      id={`${idBase}-locked`}
      label="Protect this value"
      description="Presets that change a whole scale skip it, and it cannot be edited until you turn this off."
      checked={locked}
      onValueChange={(next) => void controller.setLocked(row.path, next)}
    />

    {#if applyDisabled}
      <p class="note" id={`${idBase}-apply-reason`}>
        {locked
          ? 'Turn off Protect this value to edit it.'
          : !editable
            ? 'Detach this value to edit it.'
            : 'Change the value to enable Apply.'}
      </p>
    {/if}
    <ThemeEditorActions {workbench} inSheet={compact}>
      <div class="actions">
        <!-- Apply waits for something typed: an unchanged value has nothing to keep (UX audit B10),
           while invalid text still answers Apply with its error. -->
        <Button
          label="Apply"
          leadingIcon={applyIcon}
          variant="primary"
          disabled={applyDisabled}
          aria-describedby={applyDisabled ? `${idBase}-apply-reason` : undefined}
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
            disabled={!overridden || locked}
            onclick={() => void resetField()}
          />
        {/if}
      </div>
    </ThemeEditorActions>
    <ThemeEditorAdvanced {controller} {workbench} {row} {compact} />
  </div>
{/if}

<style>
  .foundation {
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
