<script lang="ts">
  import PageHeader from '@lostgradient/page-header/components/page-header/page-header.svelte';
  import AppBar from '@lostgradient/app-bar/components/app-bar/app-bar.svelte';

  let collapsed = $state(false);
</script>

<AppBar title="Runs" titleVisible={collapsed} back={{ href: '/' }} />
<PageHeader variant="large" title="Runs" bind:collapsed collapsedBar={false} />
