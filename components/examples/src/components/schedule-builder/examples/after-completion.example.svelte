<script lang="ts" module>
  export const title = 'After completion, on its own';
  export const description =
    'With one choice in repeatsOptions there is no mode to pick, so only that repeat’s fields are drawn. This one comes back a number of days or weeks after the last was completed.';
</script>

<script lang="ts">
  import { ScheduleBuilder, type ScheduleValue } from '@lostgradient/cinder';

  let value = $state<ScheduleValue>({
    afterCompletion: { unit: 'days', count: 90 },
    timeZone: 'America/Los_Angeles',
  });
</script>

<ScheduleBuilder
  {value}
  onValueChange={(next) => (value = next)}
  repeatsOptions={['after-completion']}
  timeZoneVisible={false}
  label="Filter replacement"
/>
