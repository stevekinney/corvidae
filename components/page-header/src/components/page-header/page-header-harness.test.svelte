<script lang="ts">
  import Button from '@lostgradient/button/components/button/button.svelte';
  import StaleRegion from '@lostgradient/stale-region/components/stale-region/stale-region.svelte';
  import PageHeader from './page-header.svelte';
  import type {
    PageHeaderNarrowActions,
    PageHeaderOverflowAction,
    PageHeaderStatusPlacement,
  } from './page-header.types.ts';

  let {
    compactActions,
    error = false,
    stale = false,
    createHref,
    onCreate,
    statusPlacement,
    withStatus = false,
    withActions = false,
    withCreate = true,
    title = 'Agents',
    narrowActions,
    overflow,
    titleText,
    titleLines,
  }: {
    compactActions?: boolean;
    error?: boolean;
    stale?: boolean;
    createHref?: string;
    onCreate?: () => void;
    statusPlacement?: PageHeaderStatusPlacement;
    withStatus?: boolean;
    withActions?: boolean;
    withCreate?: boolean;
    title?: string;
    narrowActions?: PageHeaderNarrowActions;
    overflow?: PageHeaderOverflowAction[];
    titleText?: string;
    titleLines?: 1 | 2;
  } = $props();
</script>

{#snippet statusSnippet()}
  <span class="harness-status">Waiting on you</span>
{/snippet}

{#snippet actionsSnippet()}
  <Button variant="primary">Add a memory</Button>
  <Button variant="danger">Delete</Button>
{/snippet}

{#snippet markdownTitle()}<em>{title}</em>{/snippet}

<StaleRegion {stale}>
  <PageHeader
    title={titleText === undefined ? title : markdownTitle}
    {...titleText === undefined ? {} : { titleText }}
    {...titleLines === undefined ? {} : { titleLines }}
    description="Agents run your chats, goals and schedules."
    {...compactActions === undefined ? {} : { compactActions }}
    {error}
    {...narrowActions === undefined ? {} : { narrowActions }}
    {...overflow === undefined ? {} : { overflow }}
    {...withStatus ? { status: statusSnippet } : {}}
    {...statusPlacement === undefined ? {} : { statusPlacement }}
    {...withActions ? { actions: actionsSnippet } : {}}
    {...withCreate
      ? {
          createAction: {
            label: 'New agent',
            ...(createHref === undefined ? {} : { href: createHref }),
            ...(onCreate === undefined ? {} : { onclick: onCreate }),
          },
        }
      : {}}
  />
</StaleRegion>
