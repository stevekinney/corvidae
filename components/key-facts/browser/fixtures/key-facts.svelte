<script lang="ts">
  import { default as KeyFacts } from '@lostgradient/key-facts/components/key-facts/index.ts';
</script>

<KeyFacts
  label="Venue details"
  labelsVisible
  items={[
    { label: 'Hours', value: 'Open until 2:00 am' },
    { label: 'Neighborhood', value: 'Lower East Side' },
    { label: 'Menu', value: 'Read the menu', href: '#menu' },
    { label: 'Price', value: '$$' },
  ]}
/>
