<script lang="ts">
  import { Button } from '@lostgradient/button/components/button/index.ts';
  import { SectionHeading } from '@lostgradient/section-heading/components/section-heading/index.ts';
  import ListDetail from './list-detail.svelte';

  let {
    withActions = false,
    collapsible = false,
    compactActions = true,
  }: { withActions?: boolean; collapsible?: boolean; compactActions?: boolean } = $props();
  const items = [{ id: 'alpha', title: 'Alpha' }];
</script>

<ListDetail
  {items}
  key={(item) => item.id}
  label="Chats"
  selectionParameter={null}
  listCollapsible={collapsible}
  {compactActions}
>
  {#snippet header()}
    <Button iconOnly touchFace aria-label="Filter" variant="secondary">
      {#snippet leadingIcon()}+{/snippet}
    </Button>
    <SectionHeading title="Chats" level={2}>
      {#snippet actions()}
        {#if withActions}
          <Button iconOnly aria-label="New chat" variant="ghost">
            {#snippet leadingIcon()}+{/snippet}
          </Button>
        {/if}
      {/snippet}
    </SectionHeading>
  {/snippet}
  {#snippet list(item)}{item.title}{/snippet}
  {#snippet detail(item)}{item.title}{/snippet}
</ListDetail>
