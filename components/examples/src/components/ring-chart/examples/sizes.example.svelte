<script lang="ts" module>
  export const title = 'Size, thickness and gap variants';
  export const description =
    'Small, medium and large rings, plus a thick variant with wider gaps, all from the same data.';
</script>

<script lang="ts">
  import { RingChart } from '@lostgradient/cinder';

  const series = [
    { id: 'move', label: 'Move', value: 82 },
    { id: 'exercise', label: 'Exercise', value: 64 },
    { id: 'stand', label: 'Stand', value: 41 },
  ];
</script>

<div style="display: flex; flex-wrap: wrap; align-items: center; gap: var(--cinder-space-6);">
  <RingChart label="Small activity rings" {series} size="sm" legendPosition="none" />
  <RingChart label="Medium activity rings" {series} size="md" legendPosition="none" />
  <RingChart label="Large activity rings" {series} size="lg" legendPosition="none" />
  <RingChart
    label="Thick activity rings"
    {series}
    size="md"
    thickness="thick"
    gap="md"
    legendPosition="none"
  />
</div>
