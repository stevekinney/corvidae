<script lang="ts" module>
  export type { SpotlightProps } from './spotlight.types.ts';
</script>

<script lang="ts">
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import StatusDot from '@lostgradient/status-dot/components/status-dot/status-dot.svelte';
  import type { SpotlightProps } from './spotlight.types.ts';
  import './spotlight.css';

  let {
    value,
    status,
    statusLabel,
    caveat,
    caveatTone = 'warning',
    action,
    class: className,
    ...rest
  }: SpotlightProps = $props();
</script>

<!-- The action follows the value in the reading order and shares the block that draws the caveat,
     so a Spotlight with neither renders exactly what it always did. -->
<div
  {...rest}
  class={classNames(
    'cinder-spotlight',
    action !== undefined && 'cinder-spotlight--action',
    className,
  )}
>
  {#if status}
    <StatusDot
      class="cinder-spotlight__status"
      {...status ? { status } : {}}
      {...statusLabel ? { label: statusLabel } : {}}
    />
  {/if}
  <p class="cinder-spotlight__value">
    {#if typeof value === 'string'}{value}{:else}{@render value()}{/if}
  </p>
  {#if caveat && action}
    <div class="cinder-spotlight__action">{@render action()}</div>
    <p class="cinder-spotlight__caveat" data-cinder-tone={caveatTone}>{@render caveat()}</p>
  {:else if caveat}
    <p class="cinder-spotlight__caveat" data-cinder-tone={caveatTone}>{@render caveat()}</p>
  {:else if action}
    <div class="cinder-spotlight__action">{@render action()}</div>
  {/if}
</div>
