<script lang="ts" module>
  export const title = 'Badge placement';
  export const description =
    'The badge at the start of the pill and at the end; a screen reader reads the badge first either way.';
</script>

<script lang="ts">
  import { BadgeGroup, Stack } from '@lostgradient/cinder';
</script>

<Stack align="start" gap="var(--cinder-space-4)">
  <BadgeGroup badge="New" message="Roles and access are here" href="#roles" />
  <BadgeGroup badge="New" message="Roles and access are here" href="#roles" badgePlacement="end" />
  <BadgeGroup
    badge="Update"
    message="Plans changed on the first of the month"
    badgePlacement="end"
  />
</Stack>
