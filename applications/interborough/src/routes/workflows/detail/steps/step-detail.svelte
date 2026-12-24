<script lang="ts">
  /**
   * One step, read from the top: its name, one line of status (the dot, the word, when it started,
   * how long it took, and its name in code), then its ordinary side-by-side input and output or a
   * failed step's full-width inspectable payloads, the branches of a step that ran several things
   * at once, the lines the run logged under it, whatever the step offers to do (complete an
   * activity, open a stream, read a worker's record).
   */
  import { Collapsible, PayloadInspector, StatusDot } from '@lostgradient/cinder';
  import type { WorkflowTimelineEntry } from '@lostgradient/weft';
  import type { Snippet } from 'svelte';

  import { RUN_STEPS_COPY } from '~/src/application/copy/runs.ts';
  import { displayDocumentActivityInput } from '~/src/lib/run-diagnostic-display.ts';
  import { formatDuration } from '~/src/lib/format/index.ts';
  import LogLines from '../../runs/log-lines.svelte';
  import type { InstanceStep } from '../../runs/run-instance.ts';
  import type { RunLogLine } from '../../runs/run-logs-data.ts';
  import { isDegradedCoordinationEntry } from '../timeline/timeline-mapping.ts';
  import { documentBranchTitle } from './document-step-titles.ts';
  import { parseStepSummary, prettySummary, stepName, stepStatus } from './step-presentation.ts';
  import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';

  interface StepDetailProps {
    readonly entry: WorkflowTimelineEntry;
    /** The step's title in the workflow file it belongs to, which is then its only name. */
    readonly title?: string | undefined;
    /** The steps of that file, which name the branches of a step that ran several at once. */
    readonly documentSteps?: readonly InstanceStep[] | undefined;
    readonly documentWorkflowId?: string | undefined;
    readonly bar: WaterfallBar | undefined;
    /** Whether the run is still in this step; false for a `running` entry it has left. */
    readonly open: boolean;
    /** The lines the run logged under this step (`placeLogLines`); none when it has none or they cannot be placed. */
    readonly logs?: readonly RunLogLine[] | undefined;
    /** What the step offers to do, rendered after the branches. */
    readonly actions?: Snippet | undefined;
  }

  let {
    entry,
    title,
    documentSteps,
    documentWorkflowId,
    bar,
    open,
    logs,
    actions,
  }: StepDetailProps = $props();

  const displayInput = $derived(
    documentWorkflowId === undefined || entry.operationType !== 'activity'
      ? entry.inputSummary
      : displayDocumentActivityInput(entry.inputSummary, documentWorkflowId),
  );
  const name = $derived(stepName(entry, title));
  const status = $derived(stepStatus(entry.status, open));
  const failed = $derived(entry.status === 'failed' || entry.status === 'timed-out');
  const branches = $derived(entry.operationType === 'speculate' ? entry.children : entry.branches);
  // The only race a workflow file runs is a wait for a signal against its time limit.
  const timedWait = $derived(title !== undefined && entry.operationType === 'race');
  const degradedGroup = $derived(isDegradedCoordinationEntry(entry));
  const omitted = $derived(
    entry.operationType === 'speculate'
      ? (entry.childrenOmitted ?? 0)
      : (entry.branchesOmitted ?? 0),
  );
</script>

<article class="ib-step-detail" aria-label={name.readable} data-step={entry.step}>
  <header class="ib-step-detail__title">
    <h3 class="ib-step-detail__name">{name.readable}</h3>
    <p class="ib-step-detail__status">
      <StatusDot status={status.dot} label={status.label} labelVisible live={false} />
      {#if bar !== undefined}
        <span>{RUN_STEPS_COPY.startedAfter(formatDuration(bar.startedAfter))}</span>
      {:else}
        <span>{RUN_STEPS_COPY.noStart}</span>
      {/if}
      {#if bar?.open === true}
        <span>{RUN_STEPS_COPY.stillGoing}</span>
      {:else if entry.duration !== undefined}
        <span>{RUN_STEPS_COPY.took(formatDuration(entry.duration))}</span>
      {/if}
      {#if name.raw !== undefined}
        <code class="ib-step-detail__raw">{name.raw}</code>
      {/if}
    </p>
  </header>

  <div class={['ib-step-detail__fields', { 'ib-step-detail__fields--failed': failed }]}>
    {#if failed}
      <PayloadInspector
        bare
        label={RUN_STEPS_COPY.input}
        value={displayInput}
        parse={parseStepSummary}
        redact={[]}
      />
      {#if entry.outputSummary === undefined}
        <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.error}>
          <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.error}</h4>
          <p class="ib-step-detail__none">{RUN_STEPS_COPY.nothingKept}</p>
        </section>
      {:else}
        <PayloadInspector
          bare
          label={RUN_STEPS_COPY.error}
          value={entry.outputSummary}
          parse={parseStepSummary}
          redact={[]}
        />
      {/if}
    {:else}
      <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.input}>
        <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.input}</h4>
        <pre class="ib-step-detail__value">{prettySummary(displayInput)}</pre>
      </section>
      <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.output}>
        <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.output}</h4>
        {#if entry.outputSummary === undefined}
          <p class="ib-step-detail__none">{RUN_STEPS_COPY.nothingKept}</p>
        {:else}
          <pre class="ib-step-detail__value">{prettySummary(entry.outputSummary)}</pre>
        {/if}
      </section>
    {/if}
  </div>

  {#if degradedGroup}
    <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.branches}>
      <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.branches}</h4>
      <p class="ib-step-detail__none">{RUN_STEPS_COPY.branchesUnreported}</p>
    </section>
  {:else if branches !== undefined && branches.length > 0}
    <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.branches}>
      <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.branches}</h4>
      <ul class="ib-step-detail__branches">
        {#each branches as branch (branch.index)}
          {@const branchTitle = documentBranchTitle(branch, documentSteps)}
          <li class="ib-step-detail__branch" data-outcome={branch.outcome}>
            <span class="ib-step-detail__branch-name"
              >{branchTitle ??
                (timedWait ? RUN_STEPS_COPY.timeLimit : undefined) ??
                branch.key ??
                branch.operationLabel}</span
            >
            {#if branchTitle === undefined && !timedWait}
              <code class="ib-step-detail__raw">{branch.operationType}</code>
            {/if}
            <span class="ib-step-detail__branch-outcome"
              >{RUN_STEPS_COPY.branchOutcome[branch.outcome]}</span
            >
            {#if branch.errorSummary !== undefined}
              <span class="ib-step-detail__branch-error">{branch.errorSummary}</span>
            {/if}
          </li>
        {/each}
      </ul>
      {#if omitted > 0}
        <p class="ib-step-detail__none">{RUN_STEPS_COPY.omitted(omitted)}</p>
      {/if}
    </section>
  {/if}

  {#if logs !== undefined && logs.length > 0}
    <section
      class="ib-step-detail__field"
      aria-label={RUN_STEPS_COPY.logs}
      data-section="step-logs"
    >
      {#if failed}
        <Collapsible lazy open animated={false} variant="flat" trigger={RUN_STEPS_COPY.logs}>
          <LogLines lines={logs} label={RUN_STEPS_COPY.logsListLabel} />
        </Collapsible>
      {:else}
        <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.logs}</h4>
        <LogLines lines={logs} label={RUN_STEPS_COPY.logsListLabel} />
      {/if}
    </section>
  {/if}

  {#if actions !== undefined}
    <div class="ib-step-detail__actions">{@render actions()}</div>
  {/if}
</article>

<style>
  .ib-step-detail {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    padding: var(--ib-step-detail-padding, var(--cinder-space-4));
    min-width: 0;
  }

  .ib-step-detail__title {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    min-width: 0;
  }

  .ib-step-detail__name {
    margin: 0;
    font-size: var(--cinder-text-md);
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .ib-step-detail__status {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-1) var(--cinder-space-3);
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    min-width: 0;
  }

  .ib-step-detail__raw {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    overflow-wrap: anywhere;
  }

  .ib-step-detail__fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
    gap: var(--cinder-space-4);
    min-width: 0;
  }

  .ib-step-detail__fields--failed {
    display: flex;
    flex-direction: column;
  }

  .ib-step-detail__field {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    min-width: 0;
  }

  .ib-step-detail__label {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: 600;
    color: var(--cinder-text-muted);
  }

  .ib-step-detail__value {
    margin: 0;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    min-width: 0;
  }

  .ib-step-detail__none {
    margin: 0;
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-subtle);
  }

  .ib-step-detail__branches {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .ib-step-detail__branch {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--cinder-space-1) var(--cinder-space-3);
    font-size: var(--cinder-text-sm);
    min-width: 0;
  }

  .ib-step-detail__branch-name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .ib-step-detail__branch-outcome {
    color: var(--cinder-text-subtle);
  }

  .ib-step-detail__branch-error {
    flex-basis: 100%;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    overflow-wrap: anywhere;
  }

  .ib-step-detail__actions {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
    min-width: 0;
  }
</style>
