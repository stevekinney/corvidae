<script lang="ts" module>
  export type { PolicyLockProps } from './policy-lock.types.ts';
</script>

<script lang="ts">
  import { Lock } from '@lucide/svelte';
  import Badge from '../badge/badge.svelte';
  import Tooltip from '../tooltip/tooltip.svelte';
  import { classNames } from '../../utilities/class-names.ts';
  import type { PolicyLockProps } from './policy-lock.types.ts';
  let { id, reason, source, scope, class: className, ...rest }: PolicyLockProps = $props();
  // The reason and the source are joined by a full stop the component supplies, whatever
  // punctuation the caller's reason ends with ("Managed by your organization. Source: ...").
  const description = $derived(
    source ? `${reason.trim().replace(/[.!?:;,\s]+$/, '')}. Source: ${source}.` : reason,
  );
</script>

<span {...rest} {id} class={classNames('cinder-policy-lock', className)}>
  <Tooltip text={description}>
    <button type="button" class="cinder-policy-lock__explanation" aria-label="Policy details">
      <Lock size={16} aria-hidden="true" />
    </button>
  </Tooltip>
  <span id={`${id}-description`} class="cinder-sr-only">{description}</span>
  {#if scope}<Badge variant="neutral" size="xs">{scope}</Badge>{/if}
</span>
