<script lang="ts">
  import { Callout, Section, Stack, Text } from '@lostgradient/cinder';
</script>

<Stack rhythm="page" data-testid="page-rhythm">
  <Callout variant="info" title="Maintenance scheduled">
    Project settings will be read-only during Sunday's maintenance window.
  </Callout>
  <dialog aria-label="Maintenance details">
    <Text>Maintenance begins at 02:00 UTC.</Text>
  </dialog>
  <Text>Review the current project settings before maintenance begins.</Text>
  <Section title="Access">
    <Text>Project members can view runs and reports.</Text>
  </Section>
  <Section title="Notifications">
    <Text>Run failures are sent to project owners.</Text>
  </Section>
  <div>
    <Section title="Retention">
      <Text>Run history is available for 30 days.</Text>
    </Section>
  </div>
</Stack>
