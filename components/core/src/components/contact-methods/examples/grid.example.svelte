<script lang="ts" module>
  export const title = 'A grid of four methods';
  export const description =
    'A centred display Section over a grid of email, chat, office and phone, each with an icon tile; the email and phone values are links.';
</script>

<script lang="ts">
  import Mail from '@lucide/svelte/icons/mail';
  import MapPin from '@lucide/svelte/icons/map-pin';
  import MessageCircle from '@lucide/svelte/icons/message-circle';
  import Phone from '@lucide/svelte/icons/phone';
  import { ContactMethods, Section } from '@lostgradient/cinder';

  const items = [
    {
      id: 'email',
      icon: Mail,
      title: 'Email',
      description: 'We read every message and answer within a day.',
      value: 'hello@example.com',
      href: 'mailto:hello@example.com',
    },
    {
      id: 'chat',
      icon: MessageCircle,
      title: 'Chat',
      description: 'Talk to a person, not a bot. Weekdays, 9 to 5.',
      value: 'Start a chat',
      href: '/support/chat',
    },
    {
      id: 'office',
      icon: MapPin,
      title: 'Office',
      description: 'Come say hello.',
      value: '100 Market Street, Suite 4, Springfield',
    },
    {
      id: 'phone',
      icon: Phone,
      title: 'Phone',
      description: 'Monday to Friday, 9 to 5.',
      value: '+1 (555) 555-0100',
      href: 'tel:+15555550100',
    },
  ];
</script>

<Section
  size="display"
  align="center"
  eyebrow="Contact"
  title="Get in touch"
  description="Pick whichever way suits you. A person will get back to you."
>
  <ContactMethods layout="grid" headingLevel={3} {items} />
</Section>
