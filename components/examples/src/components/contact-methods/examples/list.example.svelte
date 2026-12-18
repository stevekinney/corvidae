<script lang="ts" module>
  export const title = 'A stacked list';
  export const description =
    'The default list layout with three methods in one column, for a sidebar with no Section around it.';
</script>

<script lang="ts">
  import Mail from '@lucide/svelte/icons/mail';
  import MapPin from '@lucide/svelte/icons/map-pin';
  import Phone from '@lucide/svelte/icons/phone';
  import { ContactMethods } from '@lostgradient/cinder';

  const items = [
    {
      id: 'email',
      icon: Mail,
      title: 'Email',
      value: 'support@example.com',
      href: 'mailto:support@example.com',
    },
    {
      id: 'phone',
      icon: Phone,
      title: 'Phone',
      description: 'Monday to Friday, 9 to 5.',
      value: '+1 (555) 555-0100',
      href: 'tel:+15555550100',
    },
    {
      id: 'office',
      icon: MapPin,
      title: 'Office',
      value: '100 Market Street, Suite 4, Springfield',
    },
  ];
</script>

<ContactMethods headingLevel={2} {items} />
