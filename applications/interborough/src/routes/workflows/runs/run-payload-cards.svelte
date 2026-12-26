<script lang="ts">
  /**
   * A workflow run's input and its output as two payload cards side by side, both of the one
   * inspector and sharing one Fields or JSON choice: the engine's input and result, or the Bureau's
   * record of a workflow file's run (its trigger and result). Output says why there is none when the
   * run failed, ended without one, or is still going. Drawn under Input and output for a run of a
   * workflow, and under How it ran, as the raw payloads, for a run that answered a chat.
   *
   * A workflow file that names what it produces (`outputName`, COR-2424) has its Output card read
   * "Output `notes`", and a run that failed at a step says that name was never produced (rows 54p,
   * 55c). A file without one reads "Output".
   */
  import { PayloadInspector, Spinner } from '@lostgradient/cinder';
  import type { WorkflowReadState as WorkflowState } from '~/src/lib/client.ts';

  import { RUN_DETAIL_COPY } from '~/src/application/copy/runs.ts';
  import type { WorkflowFileRunDetail } from '~/src/lib/workflow-files.ts';
  import RunPayload from './run-payload.svelte';
  import { inputEnvelopeView } from './run-payload-links.ts';

  interface RunPayloadCardsProps {
    /** The engine's run. */
    workflow?: WorkflowState | undefined;
    /** The Bureau's record of a workflow file's run, when the engine does not hold it. */
    record?: WorkflowFileRunDetail | undefined;
    /** The step a failed run failed at, counted from one, when its history says. */
    failedAt?: number | undefined;
  }

  let { workflow, record, failedAt = undefined }: RunPayloadCardsProps = $props();

  const copy = RUN_DETAIL_COPY.io;
  const endedWords = $derived(workflow?.status === 'cancelled' ? 'was cancelled' : 'timed out');
  // What the version the run ran calls its output, from the Bureau's record of the run.
  const outputName = $derived(
    record?.outputName === null || record?.outputName === undefined || record.outputName === ''
      ? undefined
      : record.outputName,
  );
  // The Input card shows what the run was given, and the engine's envelope around it only in JSON.
  const input = $derived(
    inputEnvelopeView(workflow !== undefined ? workflow.input : record?.trigger),
  );
  const running = $derived(
    workflow !== undefined &&
      !['completed', 'failed', 'cancelled', 'timed-out'].includes(workflow.status),
  );
  const failedWords = $derived(
    outputName !== undefined && failedAt !== undefined
      ? copy.noOutputFailedAt(failedAt, outputName)
      : copy.noOutputFailed,
  );
</script>

{#if workflow !== undefined || record !== undefined}
  <div
    class="ib-run__payloads"
    data-no-output={workflow !== undefined && workflow.status !== 'completed' ? '' : undefined}
  >
    <RunPayload
      value={input.stored}
      fieldsValue={input.fields === input.stored ? undefined : input.fields}
      label={copy.input}
      ownRunId={workflow?.id ?? record?.id}
      jsonOnlyKeys={input.jsonOnly}
    />
    {#if workflow !== undefined}
      {#if workflow.status === 'completed'}
        <RunPayload value={workflow.result} label={copy.output} labelCode={outputName} />
      {:else}
        <!-- The same card as Input's with no payload in it, so the two read as a pair. -->
        <div class="ib-run__payload">
          <PayloadInspector
            label={copy.output}
            {...outputName === undefined ? {} : { labelCode: outputName }}
          >
            {#snippet empty()}
              <p class={['ib-run__note', running && 'ib-run__pending']}>
                {#if workflow.status === 'failed'}
                  {failedWords}
                {:else if workflow.status === 'cancelled' || workflow.status === 'timed-out'}
                  {copy.noOutputEnded(endedWords)}
                {:else}
                  <!-- Cinder's spinner, hidden from assistive technology: the sentence says it all. -->
                  <span aria-hidden="true"><Spinner size="sm" /></span>
                  {copy.appearsWhenFinished}
                {/if}
              </p>
            {/snippet}
          </PayloadInspector>
        </div>
      {/if}
    {:else if record !== undefined}
      {#if record.result !== undefined && record.result !== null}
        <RunPayload value={record.result} label={copy.output} labelCode={outputName} />
      {/if}
    {/if}
  </div>
{/if}
