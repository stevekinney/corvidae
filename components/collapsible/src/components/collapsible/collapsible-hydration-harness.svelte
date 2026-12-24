<!--
  Test-only harness for hydrating server HTML: the readouts show what the component told its caller.
  Not a public component.
-->
<script lang="ts">
  import { untrack } from 'svelte';

  import Collapsible from './collapsible.svelte';

  let {
    initialOpen = false,
    disabled = false,
    lazy = false,
  }: { initialOpen?: boolean; disabled?: boolean; lazy?: boolean } = $props();

  let open = $state(untrack(() => initialOpen));
  let toggles = $state<boolean[]>([]);
</script>

<output data-testid="open-readout">{open ? 'open' : 'closed'}</output>
<output data-testid="toggle-readout">{toggles.join(',')}</output>

<Collapsible
  bind:open
  {disabled}
  {lazy}
  trigger="Harness"
  onOpenChange={(next) => toggles.push(next)}
>
  <p>panel body</p>
</Collapsible>
