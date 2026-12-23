<script lang="ts" module>
  export type { RadioGroupContext, RadioGroupProps } from './radio-group.types.ts';
</script>

<script lang="ts">
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import RequiredMarker from '@lostgradient/foundation/_internal/required-marker.svelte';
  import type { RadioGroupProps } from './radio-group.types.ts';
  import { setRadioGroupContext } from './radio-group-context.ts';

  import {
    ariaInvalid,
    composeDescribedBy,
    describeId,
    errorId as buildErrorId,
  } from '@lostgradient/foundation/_internal/field-control.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import './radio-indicator.css';
  import './radio-group.css';

  let {
    value = $bindable(''),
    name,
    label: legend,
    description,
    error,
    disabled = false,
    required = false,
    variant = 'default',
    onValueChange,
    class: className,
    children,
  }: RadioGroupProps = $props();

  // Group ID is needed to scope the description/error ids; consumers don't
  // pass an id because the group itself is a fieldset, not a labelled input.
  const groupId = $props.id();
  const descriptionId = $derived(describeId(groupId, !!description));
  const errId = $derived(buildErrorId(groupId, !!error));
  const describedBy = $derived(composeDescribedBy(descriptionId, errId));

  setRadioGroupContext({
    get name() {
      return name;
    },
    get value() {
      return value;
    },
    get disabled() {
      return disabled;
    },
    get invalid() {
      return !!error;
    },
    get required() {
      return required;
    },
    select(next) {
      if (value === next) return;
      value = next;
      onValueChange?.(next);
    },
  });

  // Warn once when no accessible group name is provided. The `hasWarned` flag
  // stops the effect re-firing on every `legend` change — matching the
  // tree.svelte convention and dev-warn.ts's guidance against a warn-only
  // effect that re-subscribes on each update.
  let hasWarnedNoLegend = false;
  $effect(() => {
    if (!legend && !hasWarnedNoLegend) {
      hasWarnedNoLegend = true;
      devWarn(
        '[cinder/RadioGroup] A <fieldset> was rendered without a label prop. The fieldset will have no <legend>, which makes it inaccessible. Provide a label prop to describe the group.',
      );
    }
  });
</script>

<!--
  `aria-invalid` on the <fieldset> (implicit role=group) is a deliberate
  best-effort supplemental signal; per-radio invalidity is also set on each
  <input type="radio"> via context, and the visible error is referenced through
  aria-describedby. ARIA does not formally list aria-invalid for role=group, so
  the lint rule is a false positive for this documented, tested tradeoff.
-->
<!-- svelte-ignore a11y_role_supports_aria_props_implicit -->
<fieldset
  class={classNames('cinder-radio-group', className)}
  aria-invalid={ariaInvalid(!!error)}
  aria-required={required || undefined}
  aria-describedby={describedBy}
  data-cinder-disabled={disabled || undefined}
  data-cinder-required={required || undefined}
  data-variant={variant === 'card' ? 'card' : undefined}
>
  {#if legend}
    <legend class="cinder-radio-group__legend">
      {legend}
      {#if required}
        <RequiredMarker />
      {/if}
    </legend>
  {/if}

  <div class="cinder-radio-group__items">
    {@render children()}
  </div>

  {#if description}
    <p id={descriptionId} class="cinder-radio-group__description">{description}</p>
  {/if}

  {#if error}
    <p id={errId} class="cinder-radio-group__error" aria-live="polite">
      <TriangleAlert size={14} aria-hidden="true" class="cinder-radio-group__error-glyph" />
      <span>{error}</span>
    </p>
  {/if}
</fieldset>
