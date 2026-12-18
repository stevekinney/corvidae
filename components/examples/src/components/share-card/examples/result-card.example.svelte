<script lang="ts" module>
  export const title = 'Export result share card';
  export const description =
    'A share card for a generated report link with custom actions. Each icon-only action carries its own icon, so two copy actions never look identical.';
</script>

<script lang="ts">
  import Link from '@lucide/svelte/icons/link';
  import Type from '@lucide/svelte/icons/type';
  import { ShareCard } from '@lostgradient/cinder';
</script>

<div style="max-inline-size: 30rem;">
  <ShareCard
    value="https://reports.example.com/r/q4-revenue-2024"
    title="Q4 Revenue Report"
    description="This link expires in 7 days."
    actions={[
      {
        key: 'copy-link',
        label: 'Copy link',
        copyValue: 'https://reports.example.com/r/q4-revenue-2024',
        icon: linkIcon,
      },
      { key: 'copy-text', label: 'Copy title', copyValue: 'Q4 Revenue Report', icon: titleIcon },
    ]}
  />
</div>

{#snippet linkIcon()}
  <Link size="1em" />
{/snippet}

{#snippet titleIcon()}
  <Type size="1em" />
{/snippet}
