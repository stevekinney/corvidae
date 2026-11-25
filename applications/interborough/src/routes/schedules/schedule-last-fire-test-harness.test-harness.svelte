<script lang="ts">
  /** Test-only composition of `<SchedulesTestHarness>` + `<ScheduleLastFire>`, to follow one schedule's last-run glyph as fleet frames arrive. */
  import type { HttpClient } from '@lostgradient/weft';

  import type { QueryClient } from '@tanstack/svelte-query';
  import type { AuthorizationScope } from '../../lib/scopes.svelte.ts';

  import ScheduleLastFire from './schedule-last-fire.svelte';
  import SchedulesTestHarness from './schedules-test-harness.test-harness.svelte';

  interface Props {
    client: HttpClient;
    scheduleId: string;
    lastFireAt: number | undefined;
    phone?: boolean;
    summary?: boolean;
    waitingRunIds?: ReadonlySet<string> | undefined;
    scopes?: readonly AuthorizationScope[] | undefined;
    onQueryClient?: ((queryClient: QueryClient) => void) | undefined;
  }

  let {
    client,
    scheduleId,
    lastFireAt,
    phone = false,
    summary = false,
    waitingRunIds,
    scopes,
    onQueryClient,
  }: Props = $props();
</script>

<SchedulesTestHarness {client} {onQueryClient} {scopes}>
  {#snippet children()}
    <ScheduleLastFire {scheduleId} {lastFireAt} {phone} {summary} {waitingRunIds} />
  {/snippet}
</SchedulesTestHarness>
