<script lang="ts">
  /**
   * The run's steps, from the workflow engine, with the async-activity completion tokens the
   * fleet feed reports for it. The observations start when the timeline mounts, which is as early
   * as this page can reach (`workflow-live-observations.svelte.ts` says why not earlier), and end
   * with it. Only a run the engine answered for mounts this, so a caller without engine access
   * never opens them. Stream links need `streams:read`.
   */
  import type { WorkflowReadState as WorkflowState } from '~/src/lib/client.ts';
  import { useQueryClient } from '@tanstack/svelte-query';
  import { onDestroy, untrack } from 'svelte';

  import { getFleetEventSource } from '~/src/application/engine-status.svelte.ts';
  import { getPrincipalStore } from '~/src/lib/scopes.svelte.ts';
  import TimelineTab from '../detail/timeline-tab.svelte';
  import { WorkflowLiveObservations } from '../detail/timeline/workflow-live-observations.svelte.ts';
  import type { RunEngine } from './run-engine.svelte.ts';
  import type { InstanceTimelineNames } from './run-instance.ts';

  interface RunTimelineProps {
    engine: RunEngine;
    workflow: WorkflowState;
    documentWorkflow?: boolean | undefined;
    timelineNames?: InstanceTimelineNames | undefined;
  }

  let { engine, workflow, documentWorkflow = false, timelineNames }: RunTimelineProps = $props();

  const principal = getPrincipalStore();
  const canReadStreams = $derived(principal.hasScope('streams:read'));
  const liveObservations = new WorkflowLiveObservations(
    getFleetEventSource(),
    useQueryClient(),
    untrack(() => workflow.id),
  );
  onDestroy(() => liveObservations.dispose());
</script>

<TimelineTab
  client={engine.client}
  {workflow}
  {documentWorkflow}
  names={timelineNames}
  {liveObservations}
  finalizerStatus={engine.finalizerStatus}
  {canReadStreams}
  now={engine.clock.now}
/>
