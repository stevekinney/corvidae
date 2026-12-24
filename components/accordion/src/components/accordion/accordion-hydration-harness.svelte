<!--
  Test-only harness for hydrating server HTML: the readout shows the expanded ids the Accordion told
  its caller about. Not a public component.
-->
<script lang="ts">
  import { untrack } from 'svelte';

  import AccordionItem from '../accordion-item/accordion-item.svelte';
  import Accordion from './accordion.svelte';

  let { initialIds = [], multiple = false }: { initialIds?: string[]; multiple?: boolean } =
    $props();

  let expandedIds = $state(untrack(() => [...initialIds]));
</script>

<output data-testid="expanded-readout">{expandedIds.join(',')}</output>

<Accordion {multiple} bind:expandedIds>
  <AccordionItem id="first" title="First"><p>first body</p></AccordionItem>
  <AccordionItem id="second" title="Second"><p>second body</p></AccordionItem>
  <AccordionItem id="third" title="Third" disabled><p>third body</p></AccordionItem>
</Accordion>
