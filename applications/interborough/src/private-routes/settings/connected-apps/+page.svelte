<script lang="ts">
  import type { SettingsAccess } from '~/src/routes/settings/section-access.ts';
  import ConnectedAppsSettings from '~/src/routes/settings/connected-apps/index.svelte';

  let { data }: { data: { access: SettingsAccess } } = $props();
</script>

<ConnectedAppsSettings initialAccess={data.access} documentPath="/settings/connected-apps" />
