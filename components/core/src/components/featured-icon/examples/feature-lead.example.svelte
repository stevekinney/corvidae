<script lang="ts" module>
  export const title = 'Leading a feature';
  export const description =
    'A large circle icon above a heading, a sentence and a link. Pass `label` to make the icon an image with a name; without it the icon is hidden from assistive technology.';
</script>

<script lang="ts">
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import { FeaturedIcon, Link, Stack } from '@lostgradient/cinder';
</script>

<Stack gap="var(--cinder-space-3)" align="start">
  <FeaturedIcon icon={ShieldCheck} shape="circle" size="lg" tone="success" />
  <h3>Audit trail</h3>
  <p>See who changed what and when, and export the record for your auditors.</p>
  <Link href="#audit">Read about the audit trail</Link>
</Stack>
