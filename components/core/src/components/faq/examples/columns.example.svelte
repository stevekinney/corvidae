<script lang="ts" module>
  export const title = 'Three-column list';
  export const description =
    'Every question and answer printed at once in three columns; the list drops to two and then one column as its container narrows.';
</script>

<script lang="ts">
  import { Faq, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'regions',
      question: 'Which regions do you run in?',
      answer: 'Twelve regions across North America, Europe and Asia Pacific, with more on the way.',
    },
    {
      id: 'uptime',
      question: 'What uptime do you promise?',
      answer:
        'Our paid plans carry a 99.95% monthly uptime commitment, with credits when we miss it.',
    },
    {
      id: 'support',
      question: 'How fast does support reply?',
      answer:
        'Under an hour on Pro and Enterprise during working hours, and within a day on Starter.',
    },
    {
      id: 'migrate',
      question: 'Can you help me migrate?',
      answer:
        'Yes. Our team imports your projects and checks the result with you before you switch.',
    },
    {
      id: 'sso',
      question: 'Do you support single sign-on?',
      answer: 'SAML and OIDC are on Enterprise, along with SCIM provisioning for your directory.',
    },
    {
      id: 'discount',
      question: 'Are there discounts for nonprofits?',
      answer: 'Registered nonprofits and schools get 50% off any paid plan. Ask us to apply it.',
    },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="FAQ"
  title="Questions, answered"
  description="The things people ask us most before they sign up."
>
  <Faq {items} presentation="list" columns={3} headingLevel={3} />
</Section>
