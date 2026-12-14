<script lang="ts">
  /**
   * The restart notice over a settings session (`settings-session.svelte.ts`): the form, Revert
   * and the restart flow that a section which edits no setting still needs to draw the banner. It
   * builds the session while it initialises, which registers its effects and teardown.
   */
  import { useQueryClient } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';

  import type { SettingsSchema, SettingsSnapshot } from '~/src/lib/bureau-settings.ts';
  import SettingsRestartNotice from './settings-restart-notice.svelte';
  import { SettingsSession } from './settings-session.svelte.ts';

  interface Props {
    schema: SettingsSchema;
    snapshot: SettingsSnapshot;
  }

  let { schema, snapshot }: Props = $props();

  const queryClient = useQueryClient();
  // The schema never changes while the page is open, so it is taken as it is now.
  const session = new SettingsSession({
    schema: untrack(() => schema),
    snapshot: () => snapshot,
    queryClient,
  });
</script>

<SettingsRestartNotice
  keys={session.restartKeys}
  {snapshot}
  flow={session.restartFlow}
  revert={session.revert}
  saving={session.autosave.busy}
/>
