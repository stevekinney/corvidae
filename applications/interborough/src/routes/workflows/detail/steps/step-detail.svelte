<script lang="ts">
  /**
   * One step, read from the top in one column: its name, one line of status (the dot, the word, when
   * it started, how long it took, and its name in code), then what came of it, which is why it failed
   * in plain words, what an agent answered, or its output, and then what it was given: the prompt an
   * agent was sent, or its input. After those come the branches of a step that ran several things at
   * once, the lines the run logged under it, whatever the step offers to do (complete an activity,
   * open a stream, read a worker's record), and, folded away, the payloads as the engine kept them
   * when the words above leave some of them out.
   */
  import {
    Collapsible,
    Markdown,
    PayloadInspector,
    Segment,
    SegmentedControl,
    StatusDot,
    type PayloadInspectorView,
  } from '@lostgradient/cinder';
  import type { WorkflowTimelineEntry } from '@lostgradient/weft';
  import type { Snippet } from 'svelte';

  import { RUN_STEPS_COPY } from '~/src/application/copy/runs.ts';
  import { TASK_COPY } from '~/src/application/copy/tasks.ts';
  import { agentLabel } from '~/src/lib/agent-label.ts';
  import { formatDuration } from '~/src/lib/format/index.ts';
  import LogLines from '../../runs/log-lines.svelte';
  import type { InstanceStep } from '../../runs/run-instance.ts';
  import type { RunLogLine } from '../../runs/run-logs-data.ts';
  import { isDegradedCoordinationEntry } from '../timeline/timeline-mapping.ts';
  import { documentBranchTitle } from './document-step-titles.ts';
  import { stepContents, stepErrorSentence } from './step-contents.ts';
  import { parseStepSummary, stepName, stepStatus } from './step-presentation.ts';
  import type { WaterfallBar } from '@lostgradient/interborough-plugin/step-waterfall';

  /** A step that began this soon after the run did began with it, to a person. */
  const WITH_THE_RUN_MILLISECONDS = 100;

  const SWITCH_LOOK = {
    // hidden-label-allowed: the options say what they are, and the payloads under them are labelled
    labelVisible: false,
    size: 'sm',
  } as const;

  interface StepDetailProps {
    readonly entry: WorkflowTimelineEntry;
    /** The step's title in the workflow file it belongs to, which is then its only name. */
    readonly title?: string | undefined;
    /** Which step it is, counted from one; a pause between tries is none. */
    readonly number?: number | undefined;
    /** Which try of the step it is, from the second on. */
    readonly tryNumber?: number | undefined;
    /** The steps of that file, which name the branches of a step that ran several at once. */
    readonly documentSteps?: readonly InstanceStep[] | undefined;
    readonly documentWorkflowId?: string | undefined;
    readonly bar: WaterfallBar | undefined;
    /** Whether the run is still in this step; false for a `running` entry it has left. */
    readonly open: boolean;
    /** The lines the run logged under this step (`placeLogLines`); none when it has none or they cannot be placed. */
    readonly logs?: readonly RunLogLine[] | undefined;
    /** How long a step still going has taken, in milliseconds. */
    readonly elapsed?: number | undefined;
    /** What the step offers to do, rendered after the branches. */
    readonly actions?: Snippet | undefined;
  }

  let {
    entry,
    title,
    number,
    tryNumber,
    documentSteps,
    documentWorkflowId,
    bar,
    open,
    logs,
    elapsed,
    actions,
  }: StepDetailProps = $props();

  const contents = $derived(stepContents(entry, documentWorkflowId));
  const name = $derived(stepName(entry, title));
  const status = $derived(stepStatus(entry.status, open));
  const failed = $derived(entry.status === 'failed' || entry.status === 'timed-out');
  const errorSentence = $derived(
    entry.outputSummary === undefined ? '' : stepErrorSentence(entry.outputSummary),
  );
  const outcomeLabel = $derived(
    failed
      ? RUN_STEPS_COPY.error
      : contents.prompt === undefined
        ? RUN_STEPS_COPY.output
        : RUN_STEPS_COPY.result,
  );
  // An ordinary input or output keeps its own JSON view. What the words above leave out, a prompt's
  // envelope, an agent's whole result, the rest of an error, is only here.
  const rawInput = $derived(contents.prompt !== undefined);
  const rawOutcome = $derived(
    entry.outputSummary !== undefined &&
      (failed
        ? errorSentence !== parseStepSummary(entry.outputSummary)
        : contents.answer !== undefined),
  );
  /** One switch for the output and the input, when there are two payloads to read. */
  let view = $state<PayloadInspectorView>('fields');
  const twoPayloads = $derived(
    !failed && contents.prompt === undefined && entry.outputSummary !== undefined,
  );
  /** The same for the payloads as kept, which open as they were kept. */
  let rawView = $state<PayloadInspectorView>('json');
  const twoRawPayloads = $derived(rawOutcome && rawInput);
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
  <header class="ib-step-detail__top">
    <div class="ib-step-detail__title">
      <h3 class="ib-step-detail__name">{name.readable}</h3>
      <p class="ib-step-detail__status">
        {#if number !== undefined}
          <span>{RUN_STEPS_COPY.number(number)}</span>
        {/if}
        {#if tryNumber !== undefined}
          <span>{RUN_STEPS_COPY.tryNumber(tryNumber)}</span>
        {/if}
        <StatusDot status={status.dot} label={status.label} labelVisible live={false} />
        <!-- When it started and how long it took wrap to the next line together, so neither is left
             alone on one. -->
        <span class="ib-step-detail__times">
          {#if bar !== undefined}
            <span>
              {bar.startedAfter < WITH_THE_RUN_MILLISECONDS
                ? RUN_STEPS_COPY.startedWithRun
                : RUN_STEPS_COPY.startedAfter(formatDuration(bar.startedAfter))}
            </span>
          {:else}
            <span>{RUN_STEPS_COPY.noStart}</span>
          {/if}
          {#if elapsed !== undefined}
            <span>{RUN_STEPS_COPY.soFar(formatDuration(elapsed))}</span>
          {:else if entry.duration !== undefined}
            <span>{RUN_STEPS_COPY.took(formatDuration(entry.duration))}</span>
          {/if}
        </span>
        {#if name.raw !== undefined}
          <code class="ib-step-detail__raw">{name.raw}</code>
        {/if}
      </p>
    </div>
    {#if twoPayloads}
      {@render viewSwitch('step', RUN_STEPS_COPY.payloadsAs, view, (next) => (view = next))}
    {/if}
  </header>

  {#if failed && entry.outputSummary !== undefined}
    <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.error}>
      <h4 class="ib-step-detail__label ib-step-detail__label--error">{RUN_STEPS_COPY.error}</h4>
      <p class="ib-step-detail__text">{errorSentence}</p>
    </section>
  {:else if entry.outputSummary === undefined}
    <section class="ib-step-detail__field" aria-label={outcomeLabel}>
      <h4 class="ib-step-detail__label">{outcomeLabel}</h4>
      <p class="ib-step-detail__none">
        {bar?.open === true ? RUN_STEPS_COPY.appearsWhenFinished : RUN_STEPS_COPY.nothingKept}
      </p>
    </section>
  {:else if contents.answer?.kind === 'text'}
    <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.result}>
      <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.result}</h4>
      {#if contents.answer.text.trim() === ''}
        <p class="ib-step-detail__none">{TASK_COPY.noAnswer}</p>
      {:else}
        <Markdown
          id={`ib-step-answer-${String(entry.step)}`}
          content={contents.answer.text}
          class="weft-artifact-markdown ib-step-detail__answer"
        />
      {/if}
    </section>
  {:else if contents.answer?.kind === 'data'}
    <PayloadInspector bare label={RUN_STEPS_COPY.result} value={contents.answer.data} redact={[]} />
  {:else}
    <PayloadInspector
      bare
      bind:view
      viewSwitch={!twoPayloads}
      label={RUN_STEPS_COPY.output}
      value={entry.outputSummary}
      parse={parseStepSummary}
      redact={[]}
    />
  {/if}

  {#if contents.prompt !== undefined}
    <section class="ib-step-detail__field" aria-label={RUN_STEPS_COPY.prompt}>
      <header class="ib-step-detail__heading">
        <h4 class="ib-step-detail__label">{RUN_STEPS_COPY.prompt}</h4>
        <span class="ib-step-detail__none">
          {RUN_STEPS_COPY.toAgent(agentLabel(contents.prompt.agent, undefined))}
        </span>
      </header>
      <p class="ib-step-detail__text">{contents.prompt.message}</p>
    </section>
  {:else}
    {@render input(
      () => view,
      (next) => (view = next),
      !twoPayloads,
    )}
  {/if}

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
            <span class="ib-step-detail__branch-name">
              {branchTitle ??
                (timedWait ? RUN_STEPS_COPY.timeLimit : undefined) ??
                branch.key ??
                branch.operationLabel}
            </span>
            {#if branchTitle === undefined && !timedWait}
              <code class="ib-step-detail__raw">{branch.operationType}</code>
            {/if}
            <span class="ib-step-detail__branch-outcome">
              {RUN_STEPS_COPY.branchOutcome[branch.outcome]}
            </span>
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
      class={['ib-step-detail__field', failed && 'ib-step-detail__disclosure']}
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

  {#if rawInput || rawOutcome}
    <div class="ib-step-detail__disclosure">
      <Collapsible lazy animated={false} variant="flat" trigger={RUN_STEPS_COPY.rawPayloads}>
        <div class="ib-step-detail__raw-payloads">
          {#if twoRawPayloads}
            <div class="ib-step-detail__raw-switch">
              {@render viewSwitch(
                'raw',
                RUN_STEPS_COPY.rawPayloadsAs,
                rawView,
                (next) => (rawView = next),
              )}
            </div>
          {/if}
          {#if rawOutcome}
            <PayloadInspector
              bare
              bind:view={rawView}
              viewSwitch={!twoRawPayloads}
              label={failed ? RUN_STEPS_COPY.error : RUN_STEPS_COPY.output}
              value={entry.outputSummary}
              parse={parseStepSummary}
              redact={[]}
            />
          {/if}
          {#if rawInput}
            {@render input(
              () => rawView,
              (next) => (rawView = next),
              !twoRawPayloads,
            )}
          {/if}
        </div>
      </Collapsible>
    </div>
  {/if}
</article>

{#snippet viewSwitch(
  name: string,
  label: string,
  value: PayloadInspectorView,
  choose: (next: PayloadInspectorView) => void,
)}
  <SegmentedControl
    id={`ib-step-${name}-view-${String(entry.step)}`}
    {label}
    {...SWITCH_LOOK}
    {value}
    onValueChange={choose}
  >
    <Segment value="fields">{RUN_STEPS_COPY.asFields}</Segment>
    <Segment value="json">{RUN_STEPS_COPY.asJson}</Segment>
  </SegmentedControl>
{/snippet}

{#snippet input(
  read: () => PayloadInspectorView,
  write: (next: PayloadInspectorView) => void,
  ownSwitch: boolean,
)}
  <PayloadInspector
    bare
    bind:view={read, write}
    viewSwitch={ownSwitch}
    label={RUN_STEPS_COPY.input}
    value={contents.input.stored}
    {...contents.input.fields === undefined ? {} : { fieldsValue: contents.input.fields }}
    jsonOnly={contents.input.jsonOnly}
    parse={parseStepSummary}
    redact={[]}
  />
{/snippet}

<style>
  .ib-step-detail {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    padding: var(--ib-step-detail-padding, 0);
    min-width: 0;
  }

  /* The switch stands at the end of the heading, and under it where the two do not fit. */
  .ib-step-detail__top {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--cinder-space-2) var(--cinder-space-4);
    min-width: 0;
  }

  .ib-step-detail__title {
    flex: 1 1 14rem;
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    min-width: 0;
  }

  .ib-step-detail__name {
    margin: 0;
    font-size: var(--cinder-text-md);
    line-height: var(--cinder-leading-normal);
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .ib-step-detail__status,
  .ib-step-detail__times {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--cinder-space-1) var(--cinder-space-3);
  }

  .ib-step-detail__status {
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

  /* A disclosure's trigger and body carry room of their own, which would add to the gap between
   * sections, so it is taken back: every section starts the same distance under the last. */
  .ib-step-detail__disclosure {
    min-width: 0;
    margin-block: calc(-1 * var(--cinder-space-2));
  }

  .ib-step-detail__disclosure:has(:global(details[open])) {
    margin-block-end: calc(-1 * var(--cinder-space-4));
  }

  .ib-step-detail__raw-payloads {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    min-width: 0;
  }

  /* At the end of its line, where the step's own switch and a lone payload's are. */
  .ib-step-detail__raw-switch {
    align-self: flex-end;
  }

  .ib-step-detail__heading {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0 var(--cinder-space-2);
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
  }

  .ib-step-detail__label--error {
    color: var(--cinder-status-danger-text);
  }

  .ib-step-detail__text {
    margin: 0;
    max-inline-size: 65ch;
    font-size: var(--cinder-text-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .ib-step-detail :global(.ib-step-detail__answer) {
    min-width: 0;
    max-inline-size: 65ch;
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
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

  /* A step that offers nothing to do leaves no room for it. */
  .ib-step-detail__actions:not(:has(:global(*))) {
    display: none;
  }
</style>
