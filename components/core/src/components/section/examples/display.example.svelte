<script lang="ts" module>
  export const title = 'A marketing section intro';
  export const description =
    'A centred display header with an eyebrow over its content, as a pricing or FAQ section opens.';
</script>

<script lang="ts">
  import { Card, Grid, Section } from '@lostgradient/cinder';
</script>

<Section
  size="display"
  align="center"
  eyebrow="Pricing"
  title="A plan for every team"
  description="Start free and pay only when your team grows. Every plan includes rollbacks."
>
  <Grid columns="repeat(auto-fit, minmax(min(100%, 12rem), 1fr))" gap="var(--cinder-space-4)">
    <Card title="Starter" description="$0 a month">For trying things out.</Card>
    <Card title="Team" description="$29 a month">For teams that ship together.</Card>
    <Card title="Business" description="$99 a month">For companies with compliance needs.</Card>
  </Grid>
</Section>
