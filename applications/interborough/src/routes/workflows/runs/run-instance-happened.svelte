<script lang="ts">
  /**
   * What happened in an instance of a workflow file, which no chat thread describes: when it
   * started, then each step it began with how long after the start. A run that failed shows its
   * failure on the step that failed ("Step 2, Collect merged changes, failed after 2 tries"), with
   * why it failed under it and no banner above the page (row 14t). The entries are made from the
   * history the Bureau keeps of the instance (`run-instance.ts`).
   */
  import { Alert, Button, Section } from '@lostgradient/cinder';
  import type { WorkflowState } from '@lostgradient/weft';
  import { TriangleAlert } from '@lucide/svelte';

  import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
  import { clockTimeWithSeconds } from '~/src/lib/format/clock.ts';
  import {
    failureHeading,
    sentenceOf,
    triesTookWords,
    type InstanceEntry,
    type InstanceProgress,
  } from './run-instance.ts';
  import { oneLine } from '~/src/lib/one-line.ts';
  import { durationWords } from './run-rows.ts';
  import RunFailureExplanation from './run-failure-explanation.svelte';
  import RunInstancePartial from './run-instance-partial.svelte';
  import type { StreamChunksClient } from '../detail/streams/stream-chunks-data.ts';

  interface RunInstanceHappenedProps {
    /** The instance's id, whose failure the block explains. */
    runId: string;
    entries: readonly InstanceEntry[];
    /** When the run started, in epoch milliseconds. */
    startedAt: number;
    /** How far the run got, which names the step that failed. */
    progress: InstanceProgress | undefined;
    /** Whether the run failed, which draws the block on the step that failed. */
    failed?: boolean;
    /** Why the run failed, in the engine's words, when it says. */
    failure?: string | undefined;
    /** What kind of failure the engine says it was, and its stack, for an operator. */
    category?: WorkflowState['failureCategory'];
    errorStack?: string | undefined;
    /** How long the failing step's tries took, in milliseconds, when the history says (row 55b). */
    triesTook?: number | undefined;
    /**
     * The version a retry runs on, when Retry from this step is offered: the block then says what
     * the retry keeps and runs again (row 55b).
     */
    retryVersion?: string | undefined;
    /** Open the failed step in How it ran. Execution actions belong to the header. */
    onOpenStep?: (() => void) | undefined;
    /** The signals the run is parked on, which the current step says it waits for (row 56h). */
    waitingForSignals?: readonly string[] | undefined;
    /**
     * The stream the current step writes its output to, while the run goes on (row 54m): the
     * output so far shows under that step with a cursor.
     */
    streamed?: { readonly client: StreamChunksClient; readonly streamKey: string } | undefined;
  }

  let {
    runId,
    entries,
    startedAt,
    progress,
    failed = false,
    failure = undefined,
    category = undefined,
    errorStack = undefined,
    triesTook = undefined,
    retryVersion = undefined,
    onOpenStep = undefined,
    waitingForSignals = [],
    streamed = undefined,
  }: RunInstanceHappenedProps = $props();

  const copy = RUN_DETAIL_COPY.instance;

  // The step a run parked on a signal is on says what it waits for and what sends it on (row 56h).
  const signalDetail = $derived(
    waitingForSignals.length === 0
      ? undefined
      : RUN_DETAIL_COPY.happened.waitingForSignalDetail(waitingForSignals.join(', ')),
  );

  // How long a step that was tried again took in all (row 55b): the explanation's Tries row says
  // it, and the page's own sentence below says it while the Bureau has no answer.
  const tookWords = $derived(
    progress === undefined || progress.tries < 2 || triesTook === undefined
      ? undefined
      : triesTookWords(triesTook),
  );
  // "Interborough tried 3 times in 3.4 s.", said after why it failed when the step was tried again.
  const tried = $derived(
    progress === undefined || progress.tries < 2
      ? undefined
      : copy.triedIn(progress.tries, tookWords),
  );
  const retryKeeps = $derived(
    retryVersion === undefined || progress?.at === null || progress?.at === undefined
      ? undefined
      : copy.retryKeeps(progress.at),
  );

  // What the step said, in its own words and never the error's JSON (row 55b): "GitHub didn’t
  // answer (HTTP 503)". The stack below says the rest.
  const said = $derived(
    failure === undefined || failure === ''
      ? undefined
      : sentenceOf(oneLine(failure, { keepParenthetical: true }) || oneLine(failure) || failure),
  );
  const heading = $derived(progress === undefined ? undefined : failureHeading(progress));
  const stepNumber = $derived(progress?.at ?? undefined);
  // The failing step is told once, in the failure block under the list, so its own row (the same
  // words) is left out of the list while the block is drawn; its time after the start moves into
  // the block's heading.
  const blockDrawn = $derived(failed && heading !== undefined);
  const failedEntry = $derived(
    blockDrawn ? entries.find((entry) => entry.state === 'failed') : undefined,
  );
  const shownEntries = $derived(
    failedEntry === undefined ? entries : entries.filter((entry) => entry !== failedEntry),
  );
  // A cancellation is a person's doing; any other failure of a step is not (row 14t).
  const notYourFault = $derived(category !== 'cancellation');
</script>

{#snippet fallback()}
  {#if said !== undefined}
    <p class="weft-overview-tab__failure-explanation">
      <strong>{copy.whyItFailed}.</strong>
      {said}{#if notYourFault}{` ${copy.notYourFault}`}{/if}{#if tried !== undefined}{` ${tried}`}{/if}
    </p>
  {:else if tried !== undefined}
    <p class="weft-overview-tab__failure-explanation">{tried}</p>
  {/if}
{/snippet}

<Section title={RUN_DETAIL_COPY.happened.heading} data-section="what-happened">
  <ol class="ib-run-happened" aria-label={RUN_DETAIL_COPY.happened.listLabel}>
    <li class="ib-run-happened__entry" data-state="done">
      <span class="ib-run-happened__title"
        >{RUN_DETAIL_COPY.happened.started(clockTimeWithSeconds(startedAt))}</span
      >
    </li>
    {#each shownEntries as entry (entry.key)}
      <li
        class="ib-run-happened__entry"
        data-state={entry.state === 'failed' ? 'done' : entry.state}
        data-failed={entry.state === 'failed' ? '' : undefined}
      >
        <span class="ib-run-happened__title">{entry.title}</span>
        {#if entry.offsetMilliseconds !== undefined}
          <span class="ib-run-happened__offset">+{durationWords(entry.offsetMilliseconds)}</span>
        {/if}
        {#if entry.state === 'current' && signalDetail !== undefined}
          <span class="ib-run-happened__detail">{signalDetail}</span>
        {/if}
        {#if entry.state === 'current' && streamed !== undefined}
          <!-- Keyed by the stream, so a step that moves on starts its own output afresh. -->
          {#key streamed.streamKey}
            <RunInstancePartial
              client={streamed.client}
              workflowId={runId}
              streamKey={streamed.streamKey}
              live
            />
          {/key}
        {/if}
      </li>
    {/each}
  </ol>
  {#if failed && heading !== undefined}
    <Alert variant="danger" class="weft-overview-tab__failure" data-testid="run-step-failure">
      <p class="ib-run-happened__failure-heading">
        <TriangleAlert aria-hidden="true" size={20} />
        <span class="ib-run-happened__failure-title">{heading}</span>
        {#if failedEntry?.offsetMilliseconds !== undefined}
          <span class="ib-run-happened__offset"
            >+{durationWords(failedEntry.offsetMilliseconds)}</span
          >
        {/if}
      </p>
      <!-- Why it failed, as the Bureau stored it (COR-2533): the one reason in the block, with the
           stack behind a disclosure (rows 14t, 55b). The page's own words about the failure show
           only while the Bureau has no answer, or holds none. The step is named once, in the
           heading, and the Bureau's remediation is the one next step. -->
      <RunFailureExplanation
        {runId}
        {category}
        {errorStack}
        showStep={false}
        took={tookWords}
        {fallback}
      />
      {#if retryKeeps !== undefined}
        <p class="weft-overview-tab__failure-explanation" data-run-retry-sentence>{retryKeeps}</p>
      {/if}
      {#if onOpenStep !== undefined && stepNumber !== undefined}
        <div class="ib-run-happened__actions" data-run-failure-actions>
          <Button
            variant="ghost-accent"
            size="sm"
            flush
            label={copy.inBlock.openStep(stepNumber)}
            onclick={onOpenStep}
          />
        </div>
      {/if}
    </Alert>
  {/if}
</Section>
