<script lang="ts">
  /**
   * The popover on an agent's reply (COR-1983): why the reply ran on its model, what the model saw,
   * and the tokens and cost its run used. This reads them: the first two from `bureau.tasks.inspect`
   * for the reply's step, read when the popover opens; the third from the run's terminal event,
   * which the page holds only for a run it watched end. Chat's `ChatReplyDetails` draws them (COR-2726).
   * The model's name comes from the reply's row. A part with no source is left out, never worked
   * out: the effort and the time are not carried by any. The run's cost and who it billed are said
   * as `lib/format/cost.ts` says them everywhere (COR-3266), never "$0.00" for a missing figure.
   */
  import { ChatReplyDetails } from '@lostgradient/chat';
  import { createQuery } from '@tanstack/svelte-query';

  import { inspectTaskStep } from '~/src/lib/bureau-tasks.ts';
  import { faultErrorStateAdvice } from '~/src/lib/faults.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import { replyDetailsOf, REPLY_DETAILS_LABELS } from './reply-details.ts';
  import type { RunUsage } from './run-wiring.ts';

  interface ReplyDetailsProps {
    /** The reply's run: the task `bureau.tasks.inspect` takes. */
    runId: string;
    /** The reply's step in that run. */
    step: number;
    /** What the run's terminal event reported, when the page watched it end. */
    usage?: RunUsage | undefined;
    /** The reply's model by name, from its row; the details always name it. */
    model?: string | undefined;
  }

  let { runId, step, usage, model }: ReplyDetailsProps = $props();

  let open = $state(false);

  // Read when the popover opens, and kept for the next time; a failed read is tried again on demand.
  const inspected = createQuery(
    () => ({
      queryKey: queryKeys.bureauTasks.step(runId, step),
      queryFn: ({ signal }) => inspectTaskStep(runId, step, { signal }),
      enabled: open,
      retry: false,
    }),
    undefined,
  );
  const details = $derived(replyDetailsOf(inspected.data, usage, model));
</script>

<ChatReplyDetails
  bind:open
  content={details}
  pending={inspected.isPending}
  failed={inspected.isError}
  failureProps={inspected.isError
    ? faultErrorStateAdvice(inspected.error, () => void inspected.refetch())
    : {}}
  labels={REPLY_DETAILS_LABELS}
/>
