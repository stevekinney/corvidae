<script lang="ts" module>
  export const title = 'Centred accordion';
  export const description =
    'A display Section, centred, over an accordion of questions; one answer opens at a time.';
</script>

<script lang="ts">
  import { Faq, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'trial',
      question: 'Is there a free trial?',
      answer: 'Yes. Every paid plan starts with 14 days free, and no card is needed to begin.',
    },
    {
      id: 'cancel',
      question: 'Can I cancel at any time?',
      answer:
        'Yes. Cancel from your account settings and you keep access until the end of the period you paid for.',
    },
    {
      id: 'seats',
      question: 'How does billing work for teams?',
      answer:
        'You pay per active seat each month. Adding or removing a person adjusts the next invoice, pro rata.',
    },
    {
      id: 'export',
      question: 'Can I export my data?',
      answer:
        'Yes. Every project exports as JSON or CSV from its settings page, on every plan, with no extra charge.',
    },
    {
      id: 'security',
      question: 'Where is my data stored?',
      answer:
        'In the region you pick when you create a workspace, encrypted at rest and in transit.',
    },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="FAQ"
  title="Frequently asked questions"
  description="Can't find an answer here? Our support team replies within a day."
>
  <div style="max-inline-size: var(--cinder-content-width-prose); margin-inline: auto;">
    <Faq {items} headingLevel={3} />
  </div>
</Section>
