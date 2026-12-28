<script lang="ts" module>
  export type { ToggleProps } from './toggle.types.ts';
</script>

<script lang="ts">
  import Lock from '@lucide/svelte/icons/lock';

  import type { ToggleProps } from './toggle.types.ts';
  import { getFormFieldContext } from '@lostgradient/foundation/_internal/form-field-context.ts';
  import {
    getStaleRegionContext,
    isStaleInert,
    mergeDescribedBy,
  } from '@lostgradient/foundation/_internal/stale-region-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { commitValue } from '@lostgradient/foundation/utilities/value-change.ts';
  import './toggle.css';

  let {
    id,
    checked = $bindable(false),
    onCheckedChangeRequest,
    onCheckedChange,
    label,
    disabled,
    readonly = false,
    pending = false,
    description,
    descriptionVisible = true,
    descriptionPlacement = 'inline',
    mutating = false,
    nameDetail,
    labelVisible = true,
    stateText,
    standalone = false,
    labelPosition = 'end',
    controlHeight,
    name,
    value = 'on',
    form,
    class: customClassName,
  }: ToggleProps = $props();

  // A switch implies an immediate-effect setting, so Toggle deliberately does
  // NOT take on `required`/`error` validation semantics — a deferred boolean in
  // a submit form should use Checkbox instead (see the module docstring). It
  // does, however, inherit `disabled` from a wrapping FormField so a disabled
  // field group greys out the switch alongside its peers.
  // A standalone switch is its own field: it is named and labelled by its own label even inside a
  // `<FormField>`, so it is one of several switches in a field rather than the field's one control.
  const fieldContext = getFormFieldContext();
  const context = $derived(standalone ? undefined : fieldContext);
  const generatedId = $props.id();
  const resolvedDisabled = $derived(disabled ?? context?.disabled ?? false);

  const ownLabelId = $derived(label ? `${id ?? generatedId}-label` : undefined);
  const labelId = $derived(context?.labelId ?? ownLabelId);
  const descriptionId = $derived(description ? `${id ?? generatedId}-description` : undefined);
  const resolvedId = $derived(context?.controlId ?? id ?? generatedId);

  // A switch that changes something (`mutating`) under a stale `<StaleRegion>` is inert but still
  // focusable: `aria-disabled` (not the native `disabled`), described by the region's reason, and
  // it ignores a press on the track or on its label.
  const staleRegion = getStaleRegionContext();
  const staleInert = $derived(isStaleInert(staleRegion, mutating));
  const describedBy = $derived(
    mergeDescribedBy(
      mergeDescribedBy(context?.describedBy, descriptionId),
      staleInert ? staleRegion?.reasonId : undefined,
    ),
  );

  // A read-only switch keeps its place in the tab order and its value in the form, but a press
  // changes nothing: it shows a setting that something else owns. A pending switch is the same
  // until the read or the change it waits on is done.
  const locked = $derived(readonly || pending);
  let hasMounted = $state(false);
  $effect(() => {
    hasMounted = true;
  });

  // The browser has already flipped the checkbox when this runs. Preventing the click puts it back
  // whenever the press did not become the value.
  function handleClick(event: MouseEvent & { currentTarget: HTMLInputElement }): void {
    const input = event.currentTarget;
    if (!resolvedDisabled && !staleInert && !locked) {
      commitValue(
        !checked,
        onCheckedChangeRequest,
        (next) => {
          checked = next;
        },
        onCheckedChange,
      );
    }
    if (input.checked !== checked) event.preventDefault();
  }

  // A checkbox leaves Enter to the form, and a switch answers it.
  function handleKeyDown(event: KeyboardEvent & { currentTarget: HTMLInputElement }): void {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.currentTarget.click();
  }
</script>

{#snippet control()}
  <!--
    The wrapper draws the track and thumb. The checkbox covers it: it is what a person presses and
    focuses, and what a form submits, with or without this script.
  -->
  <span
    class={classNames('cinder-toggle', customClassName)}
    data-cinder-checked={checked ? '' : undefined}
    data-cinder-server-locked={locked && !hasMounted && !resolvedDisabled ? '' : undefined}
    data-cinder-readonly={readonly ? '' : undefined}
    data-cinder-pending={pending ? '' : undefined}
    data-cinder-control-height={controlHeight}
  >
    <!-- A checkbox has no read-only state. The server renders a locked one disabled, so nothing
         can change it before mount; after mount it is focusable and refuses the press. -->
    <input
      id={resolvedId}
      class="cinder-toggle__input"
      type="checkbox"
      role="switch"
      name={locked ? undefined : name}
      {value}
      {form}
      bind:checked
      data-cinder-takes-early-input
      aria-labelledby={nameDetail ? undefined : labelId}
      aria-label={nameDetail ? `${label}, ${nameDetail}` : undefined}
      aria-describedby={describedBy}
      aria-readonly={readonly ? 'true' : undefined}
      disabled={resolvedDisabled || (locked && !hasMounted)}
      aria-disabled={staleInert || pending ? 'true' : undefined}
      aria-busy={pending ? 'true' : undefined}
      onclick={handleClick}
      onkeydown={handleKeyDown}
    />
    <span aria-hidden="true" class="cinder-toggle__thumb"
      >{#if readonly}<Lock size={10} strokeWidth={2.5} class="cinder-toggle__lock" />{/if}</span
    >
  </span>
  {#if name && locked && checked}
    <input type="hidden" {name} {value} {form} disabled={resolvedDisabled} />
  {/if}
{/snippet}

{#snippet descriptionText()}
  {#if description}
    <span
      id={descriptionId}
      class={descriptionVisible ? 'cinder-toggle-field__description' : 'cinder-sr-only'}
      >{description}</span
    >
  {/if}
{/snippet}

{#snippet stateWord()}
  {#if stateText}
    <!-- Decorative: the label names the switch and aria-checked carries its state. -->
    <label
      for={resolvedId}
      class="cinder-toggle-field__state"
      aria-hidden="true"
      data-disabled={resolvedDisabled || staleInert || undefined}
      >{checked ? stateText.on : stateText.off}</label
    >
  {/if}
{/snippet}

{#snippet fieldLabel()}
  <label
    for={resolvedId}
    id={labelId}
    class="cinder-toggle-field__label"
    data-hidden={!labelVisible || undefined}
    data-disabled={resolvedDisabled || staleInert || undefined}
  >
    {label}
  </label>
{/snippet}

{#if context}
  {#if label && !context.labelId}
    <span class="cinder-toggle-field" data-cinder-control-height={controlHeight}>
      {@render control()}
      {@render stateWord()}
      {@render fieldLabel()}
      {@render descriptionText()}
    </span>
  {:else}
    {@render control()}
    {@render stateWord()}
    {@render descriptionText()}
  {/if}
{:else if descriptionPlacement === 'below' && description}
  <span
    class="cinder-toggle-field"
    data-cinder-control-height={controlHeight}
    data-cinder-description="below"
  >
    {@render control()}
    {@render stateWord()}
    <span class="cinder-toggle-field__text">
      {@render fieldLabel()}
      {@render descriptionText()}
    </span>
  </span>
{:else}
  <span
    class="cinder-toggle-field"
    data-cinder-control-height={controlHeight}
    data-label-position={labelPosition}
  >
    {#if labelPosition === 'start'}
      {@render fieldLabel()}
      {@render stateWord()}
      {@render control()}
    {:else}
      {@render control()}
      {@render stateWord()}
      {@render fieldLabel()}
    {/if}
    {@render descriptionText()}
  </span>
{/if}
