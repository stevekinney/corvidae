<script lang="ts">
  /**
   * The restart notice for a section that edits no setting of its own (API keys, Connected apps):
   * it reads the settings the frame reads for every other section and shows the same banner while a
   * restart is pending, in the same place above the content, so the notice shows on every tab. A
   * read that fails or is refused shows nothing: the section is not about the settings, and the
   * sections that are word that failure.
   */
  import { createQuery } from '@tanstack/svelte-query';

  import { getSettings, getSettingsSchema } from '~/src/lib/bureau-settings.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import SettingsSessionRestartNotice from './settings-session-restart-notice.svelte';

  const schema = createQuery(
    () => ({
      queryKey: queryKeys.settings.schema(),
      queryFn: ({ signal }) => getSettingsSchema({ signal }),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
    }),
    undefined,
  );

  const snapshot = createQuery(
    () => ({
      queryKey: queryKeys.settings.snapshot(),
      queryFn: ({ signal }) => getSettings({ signal }),
      retry: false,
    }),
    undefined,
  );
</script>

{#if schema.data !== undefined && snapshot.data !== undefined}
  <SettingsSessionRestartNotice schema={schema.data} snapshot={snapshot.data} />
{/if}
