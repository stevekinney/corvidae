<script lang="ts" module>
  export const title = 'Page rhythm';
  export const description =
    'Use rhythm="page" for page blocks. Each Section takes its step from the Stack.';
</script>

<script lang="ts">
  import { Section, Stack, Text } from '@lostgradient/cinder';
</script>

<Stack rhythm="page">
  <Text>Manage your account and notification preferences.</Text>
  <Section title="Profile"><Text>Update your display name and photo.</Text></Section>
  <Section title="Notifications"><Text>Choose which updates to receive.</Text></Section>
</Stack>
