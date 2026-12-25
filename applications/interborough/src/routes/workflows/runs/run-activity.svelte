<script lang="ts">
  /**
   * What the run did, in the order it reads best: the agent's tool calls (with a tool approval
   * decided under its call), then, for a run the workflow engine holds, its timeline, and, closed
   * until asked for, its events and its checkpoints. The run's logs are under Details. Each part is gated on the scope its
   * own reads need, and says which one it needs when the caller lacks it, so a caller who can read
   * the timeline but not the events still has the timeline.
   */
  import { Section, Stack } from '@lostgradient/cinder';
  import type { WorkflowReadState as WorkflowState } from '~/src/lib/client.ts';

  import { TASK_COPY } from '~/src/application/copy/tasks.ts';
  import type { TaskView } from '~/src/lib/bureau-tasks.ts';
  import RunEngineHistory from './run-engine-history.svelte';
  import RunTimeline from './run-timeline.svelte';
  import RunToolCalls from './run-tool-calls.svelte';
  import { threadIdForTask } from './run-activity.ts';
  import type { RunEngine } from './run-engine.svelte.ts';
  import type { InstanceTimelineNames } from './run-instance.ts';

  interface RunActivityProps {
    /** The Bureau's task: the agent's tool calls are its thread. */
    task?: TaskView | undefined;
    /** The thread a goal's attempt ran in; `undefined` reads the task's own. */
    threadId?: string | null | undefined;
    /** How many elements the task's stream has reported, so the calls are read again. */
    taskEvents?: number;
    /** Said to a caller who has nothing else to read here: no tool calls and no steps. */
    note?: string | undefined;
    /** The engine's side of the run. */
    engine?: RunEngine | undefined;
    /** The run, as the engine holds it. */
    workflow?: WorkflowState | undefined;
    documentWorkflow?: boolean | undefined;
    /** What names the steps of a workflow file's run in its timeline. */
    timelineNames?: InstanceTimelineNames | undefined;
    /** Whether a tool approval is decided under its call; off where the page decides it above. */
    decideApprovals?: boolean;
    /**
     * Whether the engine's events and checkpoints are drawn here, under the timeline. Off on the
     * run page, where they have a tab of their own (Events and logs, COR-2424).
     */
    history?: boolean;
  }

  let {
    task,
    threadId,
    taskEvents = 0,
    note,
    engine,
    workflow,
    documentWorkflow = false,
    timelineNames,
    decideApprovals = true,
    history = true,
  }: RunActivityProps = $props();

  const taskThreadId = $derived(task === undefined ? undefined : threadIdForTask(task, threadId));
</script>

<!-- The tab above it is its heading, so it draws none: the tool calls and the steps each name
     themselves, at level 3 under How it ran. -->
<div data-section="activity">
  <Stack gap="var(--cinder-space-5)">
    {#if note !== undefined}
      <p class="ib-run__note">{note}</p>
    {/if}
    {#if task !== undefined}
      <Section level={3} title={TASK_COPY.toolCallsHeading}>
        <!-- A goal's attempt reads the thread of its own session, once the goals have named it; its waits show either way. -->
        <RunToolCalls {task} threadId={taskThreadId} events={taskEvents} decide={decideApprovals} />
      </Section>
    {/if}

    {#if engine !== undefined && workflow !== undefined}
      <RunTimeline {engine} {workflow} {documentWorkflow} {timelineNames} />
    {/if}

    {#if engine !== undefined && workflow !== undefined && history}
      <RunEngineHistory {engine} {workflow} />
    {/if}
  </Stack>
</div>
