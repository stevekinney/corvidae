<script lang="ts" module>
  export const title = 'Dense inspector accordion';
  export const description =
    'Inspector panels can compact trigger and panel spacing once, on the Accordion, with the public Accordion.Item CSS variables, which every item inherits.';
</script>

<script lang="ts">
  import { Accordion } from '@lostgradient/cinder';

  let expandedIds = $state<string[]>(['selection', 'metadata']);
</script>

<Accordion multiple bind:expandedIds class="dense-inspector">
  <Accordion.Item lazy id="selection" title="Selection">
    Current workflow edge, matched transition, and queued activity identifiers.
  </Accordion.Item>
  <Accordion.Item lazy id="metadata" title="Metadata">
    Retry policy, namespace, task queue, and worker lease timing.
  </Accordion.Item>
  <Accordion.Item lazy id="payload" title="Payload">
    Normalized event fields and source artifact references.
  </Accordion.Item>
</Accordion>

<style>
  :global(.dense-inspector) {
    --cinder-accordion-item-trigger-padding-block: var(--cinder-space-2);
    --cinder-accordion-item-trigger-padding-inline: var(--cinder-space-3);
    --cinder-accordion-item-trigger-gap: var(--cinder-space-2);
    --cinder-accordion-item-trigger-font-size: var(--cinder-text-sm);
    --cinder-accordion-item-panel-inner-padding-block-start: var(--cinder-space-2);
    --cinder-accordion-item-panel-inner-padding-block-end: var(--cinder-space-3);
    --cinder-accordion-item-panel-inner-padding-inline: var(--cinder-space-3);
    --cinder-accordion-item-panel-font-size: var(--cinder-text-sm);
  }
</style>
