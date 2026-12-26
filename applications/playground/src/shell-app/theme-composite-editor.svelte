<script lang="ts">
  /*
   * The composite value editor (COR-488), registered for strokeStyle, border, transition,
   * shadow, gradient and typography. It keeps the typed editors' contract (Shipped and Draft
   * values, an "Apply to" scope, Apply and Reset) and edits every member of the value: the same
   * numeric, color, font stack and cubic-bezier fields the other editors use, plus ordered
   * layers, stops and dashes with Move up and Move down. A shadow is drawn above its fields.
   *
   * The staged fields hold exactly what was typed. Apply builds the `$value` from them, the
   * runtime validates the whole theme, and only then does anything commit; a rejected edit
   * stays in the fields and the input buffer while the preview keeps the last-valid value. A
   * member that is a reference stays a reference, and an unchanged composite is written back
   * byte for byte, so editing one member never rewrites the others or their metadata.
   */
  import { Button, Select } from '@lostgradient/cinder';
  import { addIcon, applyIcon, discardIcon, resetIcon } from './theme-action-icons.svelte';
  import { untrack } from 'svelte';

  import ThemeDetachControl from './theme-detach-control.svelte';
  import { keepFocusAfterApply } from './theme-editor-focus.ts';
  import ThemeCompositeLayer from './theme-composite-layer.svelte';
  import ThemeCompositeStroke from './theme-composite-stroke.svelte';
  import {
    blankComposite,
    compositeFromValue,
    compositeToValue,
    DASH_SPEC,
    deserializeComposite,
    isCompositeType,
    MEMBER_SPECS,
    moved,
    newLayer,
    readMember,
    serializeComposite,
    shadowCss,
    type CompositeFields,
    type CompositeType,
    type Member,
    type MemberSpec,
  } from './theme-composite-values.ts';
  import { contextId, inputKey as bufferKey } from './theme-draft-types.ts';
  import ThemeReferencePanel from './theme-reference-panel.svelte';
  import ThemeReorderControls from './theme-reorder-controls.svelte';
  import {
    fieldReset,
    buildEdit,
    defaultScope,
    editorMode,
    isAliasValue,
    literalValueOf,
    overrideScopeFor,
    overrideValue,
    refusalMessage,
    resolvedValueOf,
    scopeOptions,
    type EditScope,
  } from './theme-token-edit.ts';
  import type { TokenEditorProps } from './theme-token-editors.ts';
  import ThemeEditorActions from './theme-editor-actions.svelte';
  import ThemeEditorAdvanced from './theme-editor-advanced.svelte';

  let { controller, workbench, row, compact = false }: TokenEditorProps = $props();

  const type = $derived(row.type as CompositeType);

  let scopeChoice = $state<EditScope>(untrack(() => defaultScope(row)));
  let fields = $state.raw<CompositeFields>(
    untrack(() => blankComposite(row.type as CompositeType)),
  );

  const draft = $derived(controller.draft);
  const envelope = $derived(draft?.envelope ?? null);
  const scope = $derived(overrideScopeFor(scopeChoice, workbench.context));
  const mode = $derived(envelope === null ? 'literal' : editorMode(row, envelope, scope));
  const key = $derived(
    bufferKey(row.path, scopeChoice === 'shared' ? 'source' : contextId(workbench.context)),
  );
  const idBase = $derived(`theme-builder-composite-${row.path.replaceAll('.', '-')}`);
  const locked = $derived(controller.lockedPaths.has(row.path));
  const editable = $derived(mode === 'literal' && !locked);
  const buffered = $derived(draft?.inputBuffer[key]);
  const options = $derived(scopeOptions(workbench.context));
  const overridden = $derived(controller.changedPaths.has(row.path));
  const sourceOnly = $derived(row.cssProperty === '');

  // The heading names the token and "Apply to" the scope; a field needs only the name (UX audit C2).
  const subject = $derived(row.name);

  const committedValue = $derived.by(() => {
    if (envelope === null) return undefined;
    const own = scope === null ? undefined : overrideValue(envelope, scope, row.path);
    return own ?? literalValueOf(envelope, workbench.context, row.path);
  });
  const committedFields = $derived(
    committedValue === undefined || !isCompositeType(row.type)
      ? null
      : compositeFromValue(type, committedValue),
  );
  const committedText = $derived(
    committedFields === null ? '' : serializeComposite(committedFields),
  );
  const unreadable = $derived(committedValue !== undefined && committedFields === null);

  const shipped = $derived(
    sourceOnly
      ? 'Source only; no CSS value'
      : (controller.shippedValues.get(row.cssProperty) ?? 'Not evaluated yet'),
  );
  const current = $derived(
    sourceOnly
      ? 'Source only; no CSS value'
      : (controller.draftValues.get(row.cssProperty) ?? controller.missingValue),
  );

  // The fields follow the committed value when the token, scope, context or revision changes,
  // unless the buffer holds text the user has not committed (a restored draft).
  $effect(() => {
    void committedText;
    void key;
    const pending = untrack(() =>
      deserializeComposite(type, controller.draft?.inputBuffer[key]?.text),
    );
    fields = pending ?? committedFields ?? blankComposite(type);
  });

  $effect(() => {
    if (!options.find((option) => option.value === scopeChoice)?.disabled) return;
    scopeChoice = defaultScope(row);
  });

  const dirty = $derived(serializeComposite(fields) !== committedText);
  const drafted = $derived(buffered !== undefined || dirty);
  const built = $derived(compositeToValue(fields));
  const fieldErrors = $derived(dirty && !built.ok ? built.errors : {});
  const problem = $derived(buffered?.error ?? Object.values(fieldErrors)[0]);
  /** The shadow as typed, or the last value the theme resolved while a part cannot be drawn. */
  const sample = $derived(
    type !== 'shadow' ? null : ((built.ok ? shadowCss(built.value) : null) ?? current),
  );

  const announce = (message: string): void => {
    controller.announcement = message;
  };

  function edited(next: CompositeFields): void {
    fields = next;
    const text = serializeComposite(next);
    if (text === committedText) controller.clearInputBuffer(key);
    else {
      const value = compositeToValue(next);
      const error = value.ok ? null : (Object.values(value.errors)[0] ?? null);
      controller.setInputBuffer(key, { text, error });
    }
  }

  function refused(message: string): false {
    controller.setInputBuffer(key, { text: serializeComposite(fields), error: message });
    announce(`${row.name}: ${message}`);
    return false;
  }

  async function apply(): Promise<boolean> {
    if (envelope === null || !editable) return false;
    const value = compositeToValue(fields);
    if (!value.ok) return refused(Object.values(value.errors)[0] ?? 'Invalid value.');
    const edit = buildEdit(row, envelope, workbench.context, scope, JSON.stringify(value.value));
    if (!edit.ok) return refused(edit.message);
    const outcome = await controller.commit({
      kind: 'edit',
      label: `Edit ${row.name}`,
      edit: edit.edit,
      inputKey: key,
    });
    return outcome.ok ? true : refused(refusalMessage(outcome, row.path));
  }

  /** Back to Cinder's value in the scope "Apply to" names (UX audit A1). */
  async function resetField(): Promise<void> {
    const reset = fieldReset(envelope, row.path, scope);
    await controller.reset(reset.scope, reset.label);
    controller.clearInputBuffer(key);
  }

  /** What stands in for a reference member when the author replaces it: its resolved value. */
  function literalFor(member: Member, spec: MemberSpec): Member {
    if (member.kind !== 'ref' || envelope === null) return member;
    const target = isAliasValue(member.value) ? member.value.slice(1, -1) : undefined;
    const resolved =
      target === undefined ? undefined : resolvedValueOf(envelope, workbench.context, target);
    return readMember(spec, resolved);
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
    fields = committedFields ?? blankComposite(type);
    controller.clearInputBuffer(key);
  }

  const enter = (): void => void apply();
  const layerLabel = (kind: 'shadow' | 'gradient'): string =>
    kind === 'shadow' ? 'Shadow layer' : 'Gradient stop';
  // An invalid value says why in its own field, so Apply waits for it to be put right.
  const applyDisabled = $derived(!editable || unreadable || !dirty || !built.ok);
</script>

<div
  class="composite"
  data-testid="composite-token-editor"
  data-kind={type}
  onkeydown={discard}
  role="presentation"
>
  {#if sample !== null}
    <div
      class="sample"
      class:sample--compact={compact}
      data-testid="shadow-sample"
      aria-hidden="true"
    >
      <span class="sample__card" style:box-shadow={sample}></span>
    </div>
  {/if}

  <Select
    id={`${idBase}-scope`}
    label="Apply to"
    {options}
    value={scopeChoice}
    onchange={(event) => (scopeChoice = event.currentTarget.value as EditScope)}
  />

  {#if mode === 'alias'}
    <p class="note" data-testid="alias-note">
      This token is linked to {row.aliases.length > 0 ? row.aliases.join(', ') : 'another token'}.
      Unlink it to edit it here; you see every change first.
    </p>
    <ThemeDetachControl {controller} {workbench} {row} {scope} disabled={locked} />
  {:else if mode === 'recipe'}
    <p class="note" data-testid="recipe-note">
      A CSS formula calculates this value. Unlink it to edit it here, or change the formula under
      Advanced.
    </p>
    <ThemeDetachControl {controller} {workbench} {row} {scope} disabled={locked} />
  {:else if unreadable}
    <p class="note" data-testid="unreadable-note">
      This token's value is not shaped like a {type}, so it is preserved as written and cannot be
      edited here.
    </p>
  {:else}
    {#if fields.type === 'strokeStyle'}
      <ThemeCompositeStroke
        stroke={fields.stroke}
        at="stroke"
        errors={fieldErrors}
        {idBase}
        subject={`${subject} stroke`}
        disabled={locked}
        onchange={(stroke) => edited({ type: 'strokeStyle', stroke })}
        literalFor={(member) => literalFor(member, DASH_SPEC)}
        {announce}
        onenter={enter}
      />
    {:else if fields.type === 'shadow' || fields.type === 'gradient'}
      {@const kind = fields.type}
      {@const list = fields}
      <ol class="layers">
        {#each list.layers as layer, index (index)}
          {@const name = `${layerLabel(kind)} ${index + 1}`}
          <li class="layer" data-testid="composite-layer" aria-label={name}>
            <div class="layer__head">
              <h4 class="layer__title">{name} of {list.layers.length}</h4>
              <ThemeReorderControls
                subject={name}
                {index}
                count={list.layers.length}
                idBase={`${idBase}-layer`}
                disabled={locked}
                canRemove={list.layers.length > (kind === 'gradient' ? 2 : 1)}
                onmove={(delta) => edited({ ...list, layers: moved(list.layers, index, delta) })}
                onremove={() =>
                  edited({ ...list, layers: list.layers.filter((_, at) => at !== index) })}
                {announce}
              />
            </div>
            <ThemeCompositeLayer
              specs={MEMBER_SPECS[kind]}
              {layer}
              at={`layers.${index}.`}
              errors={fieldErrors}
              idBase={`${idBase}-layer-${index}`}
              subject={`${subject}, ${name.toLowerCase()}`}
              disabled={locked}
              onchange={(next) =>
                edited({
                  ...list,
                  layers: list.layers.map((entry, at) => (at === index ? next : entry)),
                })}
              {literalFor}
              {announce}
              onenter={enter}
            />
          </li>
        {/each}
      </ol>
      {#if fieldErrors['layers'] !== undefined}
        <p class="error" role="alert">{fieldErrors['layers']}</p>
      {/if}
      <Button
        id={`${idBase}-add-layer`}
        label={kind === 'shadow' ? 'Add layer' : 'Add stop'}
        leadingIcon={addIcon}
        aria-label={`Add a ${layerLabel(kind).toLowerCase()} to ${subject}`}
        variant="secondary"
        disabled={locked}
        onclick={() => {
          edited({ ...list, layers: [...list.layers, newLayer(kind)] });
          announce(`Added ${layerLabel(kind).toLowerCase()} ${list.layers.length + 1}`);
        }}
      />
    {:else}
      {@const single = fields.type}
      <ThemeCompositeLayer
        specs={MEMBER_SPECS[single]}
        layer={fields.layer}
        at=""
        errors={fieldErrors}
        {idBase}
        {subject}
        disabled={locked}
        onchange={(layer) => edited({ type: single, layer })}
        {literalFor}
        {announce}
        onenter={enter}
      />
    {/if}

    {#if problem !== undefined}
      <p class="error" role="alert" data-testid="composite-error">{problem}</p>
    {/if}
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

  {#if locked || unreadable}
    <p class="note" id={`${idBase}-apply-reason`}>
      {locked ? 'Turn off Protect this value to edit it.' : 'Reset this value before editing it.'}
    </p>
  {/if}
  <ThemeEditorAdvanced {controller} {workbench} {row} {compact}>
    {#snippet extra()}
      <ThemeReferencePanel {controller} {workbench} {row} {scopeChoice} />
    {/snippet}
  </ThemeEditorAdvanced>
  <!-- Last, so it stays pinned however many layers there are, as in the color editor. -->
  <ThemeEditorActions {workbench} inSheet={compact}>
    <div class="actions" class:actions--pinned={!compact}>
      <Button
        label="Apply"
        leadingIcon={applyIcon}
        variant="primary"
        disabled={applyDisabled}
        aria-describedby={locked || unreadable ? `${idBase}-apply-reason` : undefined}
        onclick={(event) => {
          const button = event.currentTarget;
          void apply().then(() => keepFocusAfterApply(button, event));
        }}
      />
      <!-- One reset. Where something is typed over a changed value, dropping the typing and going
         back to Cinder's value differ, so the button says which it does (UX audit A3). -->
      <Button
        label={drafted && overridden ? 'Back to saved value' : 'Reset'}
        leadingIcon={drafted && overridden ? discardIcon : resetIcon}
        variant="secondary"
        disabled={!drafted && (!overridden || locked)}
        onclick={() => (drafted ? discardDraft() : void resetField())}
      />
    </div>
  </ThemeEditorActions>
</div>

<style>
  .composite,
  .layers {
    display: grid;
    gap: 12px;
    min-width: 0;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .sample {
    display: grid;
    place-items: center;
    padding: var(--cinder-space-4);
    /* Darker than the card, so the card's edge and its shadow both show. */
    background: var(--cinder-surface-inset);
    border-radius: var(--cinder-radius-md);
  }
  .sample__card {
    inline-size: 6rem;
    block-size: 3rem;
    background: var(--cinder-surface-raised);
    border-radius: var(--cinder-radius-md);
  }
  /* The phone's half-height sheet opens with the first color in view, not under Apply. */
  .sample--compact {
    padding: 12px;
  }
  .sample--compact .sample__card {
    block-size: 1.5rem;
  }
  .layer {
    display: grid;
    gap: 12px;
    padding: 12px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
  }
  .layer__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .layer__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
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
  .note,
  .error {
    margin: 0;
    font-size: var(--cinder-text-sm);
  }
  .note {
    color: var(--cinder-text-muted);
  }
  .error {
    color: var(--cinder-status-danger-text, var(--cinder-text-default));
  }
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
  /* A field reached with Tab stops above the pinned row, not under it. */
  .composite :global(:is(input, select, button)) {
    scroll-margin-block-end: calc(var(--cinder-control-height-md) + 40px);
  }
</style>
