<!-- A named `SegmentedControl` from plain data, so the server and the client can render it. -->
<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import Segment from '../segment/segment.svelte';
  import { SegmentedControl } from './index.ts';

  type Props = {
    options: { value: string; disabled?: boolean }[];
    multiple?: boolean;
    chosen: string[];
    disabled?: boolean;
    onValueChange?: (value: string) => void;
  };

  let { options, multiple = false, chosen, disabled = false, onValueChange }: Props = $props();

  // The seed only: the control owns the choice from here.
  // svelte-ignore state_referenced_locally
  let single = $state(chosen[0]);
  // svelte-ignore state_referenced_locally
  const several = new SvelteSet(chosen);
</script>

<form>
  {#if multiple}
    <SegmentedControl
      id="plan"
      name="plan"
      label="Plan"
      selectionMode="multiple"
      value={several}
      {disabled}
    >
      {#each options as option (option.value)}
        <Segment value={option.value} disabled={option.disabled ?? false}>{option.value}</Segment>
      {/each}
    </SegmentedControl>
  {:else}
    <SegmentedControl
      id="plan"
      name="plan"
      label="Plan"
      bind:value={single}
      {disabled}
      {...onValueChange ? { onValueChange } : {}}
    >
      {#each options as option (option.value)}
        <Segment value={option.value} disabled={option.disabled ?? false}>{option.value}</Segment>
      {/each}
    </SegmentedControl>
  {/if}
</form>
