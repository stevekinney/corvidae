<script lang="ts" module>
  export type { PolicyLockProps } from './policy-lock.types.ts';
</script>

<script lang="ts">
  import Lock from '@lucide/svelte/icons/lock';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import Tooltip from '@lostgradient/tooltip/components/tooltip/tooltip.svelte';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import type { PolicyLockProps } from './policy-lock.types.ts';
  import './policy-lock.css';
  let {
    id,
    reason,
    source,
    scope,
    label = 'Policy details',
    reasonVisible = false,
    class: className,
    ...rest
  }: PolicyLockProps = $props();
  // The reason and the source are joined by a full stop the component supplies, whatever
  // punctuation the caller's reason ends with ("Managed by your organization. Source: ...").
  const description = $derived(
    source ? `${reason.trim().replace(/[.!?:;,\s]+$/, '')}. Source: ${source}.` : reason,
  );
</script>

<span {...rest} {id} class={classNames('cinder-policy-lock', className)}>
  {#snippet lock()}
    <button
      type="button"
      class="cinder-policy-lock__explanation"
      aria-label={label}
      aria-describedby={`${id}-description`}
    >
      <Lock size={16} aria-hidden="true" />
    </button>
  {/snippet}
  <!-- A reason already written out beside the lock needs no bubble repeating it. -->
  {#if reasonVisible}
    {@render lock()}
  {:else}
    <!-- Showing this is all the button does, and a tap is how a touch screen asks. -->
    <Tooltip text={description} closeOnPress={false}>
      {@render lock()}
    </Tooltip>
  {/if}
  <span
    id={`${id}-description`}
    class={reasonVisible ? 'cinder-policy-lock__reason' : 'cinder-sr-only'}>{description}</span
  >
  {#if scope}<Badge variant="neutral" size="xs">{scope}</Badge>{/if}
</span>
