<script lang="ts" module>
  export const title = 'Side by side';
  export const description =
    'A start-aligned display Section over a list with each question beside its answer and a rule between rows; it stacks when the container is narrow.';
</script>

<script lang="ts">
  import { Faq, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'start',
      question: 'How do I get started?',
      answer:
        'Create a workspace, connect a repository, and push. Your first deploy is live in about a minute.',
    },
    {
      id: 'preview',
      question: 'What is a preview deployment?',
      answer:
        'A copy of your site built from a branch, with its own URL, so reviewers see a change before it merges.',
    },
    {
      id: 'rollback',
      question: 'Can I roll back a bad release?',
      answer: 'Yes. Pick any earlier deployment and promote it; the switch takes under a second.',
    },
    {
      id: 'domains',
      question: 'Can I use my own domain?',
      answer:
        'Yes. Add it in settings, point a record at us, and we issue and renew the certificate for you.',
    },
  ];
</script>

<Section
  size="display"
  eyebrow="FAQ"
  title="Frequently asked questions"
  description="Short answers to the questions teams ask in their first week."
>
  <Faq {items} presentation="list" layout="side-by-side" headingLevel={3} />
</Section>
