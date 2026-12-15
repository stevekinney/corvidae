<script lang="ts" module>
  export const title = 'Link and static';
  export const description =
    'A pill that is one link, with a trailing arrow, and a pill that is only a label.';
</script>

<script lang="ts">
  import { BadgeGroup, Stack } from '@lostgradient/cinder';
</script>

<Stack align="start" gap="var(--cinder-space-4)">
  <BadgeGroup badge="New" message="We just shipped audit logs" href="#audit-logs" />
  <BadgeGroup badge="Beta" message="Rollbacks are open to every team" />
</Stack>
