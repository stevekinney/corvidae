<!--
  Accordion, Collapsible and Faq for `unhydrated-disclosures.playwright.ts` (COR-3463): server HTML
  that is never hydrated. A single-open accordion with a disabled item, two collapsibles and a FAQ.
-->
<script lang="ts">
  import { Accordion, AccordionItem, Collapsible, Faq } from '@lostgradient/cinder';
</script>

<div data-testid="accordion">
  <Accordion expandedIds={[]}>
    <AccordionItem id="shipping" title="Shipping">
      <p>Orders ship in two days.</p>
    </AccordionItem>
    <AccordionItem id="returns" title="Returns">
      <p>Returns are free for thirty days.</p>
    </AccordionItem>
    <AccordionItem id="warranty" title="Warranty" disabled>
      <p>The warranty lasts a year.</p>
    </AccordionItem>
  </Accordion>
</div>

<div data-testid="collapsible">
  <Collapsible trigger="Order details">
    <p>Order 1042 has two boxes.</p>
  </Collapsible>
  <Collapsible trigger="Locked section" disabled>
    <p>Nothing to read yet.</p>
  </Collapsible>
</div>

<div data-testid="faq">
  <Faq
    items={[
      { id: 'trial', question: 'Is there a free trial?', answer: 'Yes, for fourteen days.' },
      { id: 'cancel', question: 'Can I cancel?', answer: 'Yes, at any time.' },
    ]}
  />
</div>
