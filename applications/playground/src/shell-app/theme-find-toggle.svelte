<!--
  @component
  Turns the finder on and off: while it is on, choosing part of the preview names its tokens. Words
  beside the wide preview; on a phone an icon beside the token search.
-->
<script lang="ts">
  import { Button } from '@lostgradient/cinder';
  import Crosshair from '@lucide/svelte/icons/crosshair';

  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = { workbench: ThemeWorkbenchState; iconOnly?: boolean };
  let { workbench, iconOnly = false }: Props = $props();
  const label = 'Find a token';
  const toggle = () => (workbench.picking = !workbench.picking);
</script>

{#snippet icon()}
  <Crosshair size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

{#if iconOnly}
  <Button
    iconOnly
    {label}
    title={label}
    variant="secondary"
    aria-pressed={workbench.picking}
    onclick={toggle}
    data-testid="find-token">{@render icon()}</Button
  >
{:else}
  <Button
    {label}
    leadingIcon={icon}
    variant="secondary"
    size="sm"
    aria-pressed={workbench.picking}
    onclick={toggle}
    data-testid="find-token"
  />
{/if}
