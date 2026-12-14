<script lang="ts">
  /**
   * `/workflows/:workflow/run`: set up one run of the workflow in the path. The workflow is fixed
   * by the address and never chosen again here; the title names it, then Input and When are two
   * plain sections, and a footer holds the summary, Cancel and the primary action
   * (`run-setup-form.svelte`).
   *
   * The heading comes from the route at once, and the form stands in every state: a skeleton while
   * the workflow is read, the Input section's own error block when it cannot be, and the form once
   * it can. What stops a run is detected on load, not at submit, and said in an alert above Input
   * while Start run is off with the reason beside it: a paused file (with Resume), a file the
   * Bureau cannot read (with Open Code), and a step whose agent needs a model while no provider is
   * connected. Once the form shows, it stays: a reload that finds the workflow paused must not
   * discard what was typed. Only the types the Bureau starts itself have nothing to set up here.
   */
  import { Alert, Button, EmptyState, PageHeader } from '@lostgradient/cinder';
  import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { Ban } from '@lucide/svelte';
  import { untrack } from 'svelte';

  import { usePageLabel } from '~/src/application/breadcrumbs.svelte.ts';
  import { WORKFLOW_COPY } from '~/src/application/copy/workflows.ts';
  import { readScheduleAttention } from '~/src/lib/bureau-attention.ts';
  import { getClient } from '~/src/lib/client.ts';
  import { queryKeys, workflowViewInstance } from '~/src/lib/query.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { getDefinition, resolveWorkflow, type CatalogRow } from '~/src/lib/workflow-catalog.ts';
  import { resumeWorkflowFile } from '~/src/lib/workflow-files.ts';
  import { workflowRunSetupPath, workflowTypePath } from '~/src/lib/workflow-type-paths.ts';
  import { loadModelAgents } from '~/src/routes/schedules/schedule-row-context.ts';
  import {
    agentNames,
    jsonFallbackTarget,
    runSetupIdentity,
    runSetupTarget,
    runSetupTrigger,
    stepAgentsOf,
    type RunSetupTarget,
    type StartBlock,
  } from './run-setup-model.ts';
  import RunSetupForm from './run-setup-form.svelte';
  import { locateJsonProblem } from '@lostgradient/bureau/workflow-json';
  import { problemSentence } from './workflow-source.ts';

  const copy = WORKFLOW_COPY.runSetup;
  const client = getClient();
  const queryClient = useQueryClient();

  /** Settings › Models, where a provider is connected. */
  const MODELS_PATH = '/settings/models';

  // One page belongs to one type: the outlet mounts a new page when the path changes.
  const type = untrack(() => router.current.params['workflow'] ?? '');
  const catalogRow = queryClient
    .getQueryData<readonly CatalogRow[]>(queryKeys.workflowCatalog.list())
    ?.find((row) => row.name === type);
  const workflowPath = workflowTypePath(type);
  /** The workflow's Code tab, which marks the line a file that cannot load stops on. */
  const codePath = `${workflowPath}?tab=code`;

  // The same read as the workflow's own page, so one answers the other from the cache.
  const resolution = createQuery(
    () => ({
      queryKey: queryKeys.workflowCatalog.detail(type),
      queryFn: async ({ signal }) => (await resolveWorkflow(client, type, { signal })) ?? null,
      retry: false,
    }),
    undefined,
  );

  const target = $derived(
    resolution.data === undefined || resolution.data === null
      ? undefined
      : runSetupTarget(type, resolution.data),
  );

  let retryingWithFallback = $state(false);
  const detailUnavailable = $derived(
    resolution.data === undefined && (resolution.isError || retryingWithFallback),
  );
  /** The code contract is read separately only after the detail read failed: catalog rows name code but do not carry its schema. */
  const codeDefinition = createQuery(() => ({
    queryKey: [...queryKeys.workflowCatalog.detail(type), 'fallback-definition'],
    queryFn: async () => (await getDefinition(client, type)) ?? null,
    enabled: detailUnavailable && catalogRow?.kind === 'code',
    retry: false,
  }));
  /** Catalog metadata names the exact route's file; it never guesses a kind from the route itself. */
  const fallback = $derived(
    detailUnavailable
      ? jsonFallbackTarget(catalogRow, codeDefinition.data ?? undefined)
      : undefined,
  );

  async function retryDetail(): Promise<void> {
    if (resolution.isFetching) return;
    // TanStack moves an initial error back to pending on refetch. Keep the independently verified
    // editor mounted while it does, so the input and its focus survive the retry.
    retryingWithFallback = fallback !== undefined;
    try {
      const result = await resolution.refetch();
      if (result.isSuccess) {
        await queryClient.invalidateQueries({
          queryKey: queryKeys.view(
            'workflows',
            workflowViewInstance('/workflows/:workflow/run', type),
          ),
          exact: true,
        });
      }
    } finally {
      retryingWithFallback = false;
    }
  }

  /** The form once it has shown, ready or paused, which a later answer does not take away. */
  let shown = $state<Extract<RunSetupTarget, { status: 'ready' | 'paused' }>>();
  $effect(() => {
    const next = target;
    if (untrack(() => shown) !== undefined) return;
    if (next?.status === 'ready' || next?.status === 'paused') shown = next;
  });
  const formTarget = $derived(
    shown ??
      (target?.status === 'ready' || target?.status === 'paused' ? target : undefined) ??
      fallback,
  );

  /** The file the Bureau holds for the type, or `undefined` for a type code registered. */
  const file = $derived(
    resolution.data?.kind === 'agent-authored' ? resolution.data.file : undefined,
  );

  /** Use the route's identity and any catalog metadata already read while the form loads. */
  const identity = $derived(runSetupIdentity(type, resolution.data ?? undefined, catalogRow));
  const trigger = $derived(runSetupTrigger(resolution.data ?? undefined, catalogRow));
  /** The When choice, which the form holds and the heading and the breadcrumb follow. */
  let whenChoice = $state('now');
  const scheduling = $derived(target?.status !== 'engine' && whenChoice === 'schedule');
  // The trail reads "Workflows › Release notes › Run", and "› Schedule" while On a schedule is chosen.
  usePageLabel(() => ({
    path: workflowPath,
    label: identity.name === type ? undefined : identity.name,
  }));
  usePageLabel(() => ({
    path: workflowRunSetupPath(type),
    label: scheduling ? copy.scheduleCrumb : undefined,
  }));

  /**
   * A file the Bureau cannot read, as the alert at the top says it: the file's name, then the line
   * the problem is on when the page can place it and what is wrong there.
   */
  const unreadable = $derived.by(() => {
    if (file === undefined || file.state !== 'invalid') return undefined;
    const fileName = `${type}.json`;
    if (file.problem === null) return { fileName, rest: '.' };
    const located =
      file.problem.code === 'invalid-json' && file.text !== null
        ? locateJsonProblem(file.text)
        : null;
    // The sentence opens with the file's name, which the alert draws in monospace on its own.
    return {
      fileName,
      rest: problemSentence(fileName, file.problem, located).slice(fileName.length),
    };
  });

  /** The agents the file's steps run, for whether one needs a model while no provider is connected. */
  const readyFile = $derived(file ?? (fallback?.kind === 'file' ? catalogRow?.file : undefined));
  const agents = $derived(readyFile?.state === 'ready' ? stepAgentsOf(readyFile.steps) : []);
  /**
   * The named agents that need a model while no provider is connected (the builder's read, so one
   * answers the other). A read that fails says nothing: a run is never said to be blocked on a guess.
   */
  const providerless = createQuery(() => ({
    queryKey: queryKeys.workflows.builderBlockedAgents(agents),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const [attention, models] = await Promise.all([
        readScheduleAttention({ signal }),
        loadModelAgents(agents, { signal }),
      ]);
      return attention.noProvider ? [...models] : [];
    },
    enabled: agents.length > 0,
    retry: false,
  }));
  const blockedAgents = $derived(agents.length === 0 ? [] : (providerless.data ?? []));

  /** What the Input section holds: the form once it has shown, or why there is none yet. */
  const inputMode = $derived.by((): 'ready' | 'loading' | 'failed' | 'unreadable' => {
    if (formTarget !== undefined) return 'ready';
    if (target?.status === 'invalid') return 'unreadable';
    return resolution.isError ? 'failed' : 'loading';
  });
  /** Why Start run is off, which the form says beside it. */
  const block = $derived.by((): StartBlock | undefined => {
    if (inputMode === 'loading') return 'loading';
    if (inputMode === 'failed') return 'unloaded';
    if (target?.status === 'invalid') return 'invalid';
    // A paused file refuses a start, but a schedule of its own is the owner's choice
    // (`scheduleTargetOf`), so Create schedule stays on.
    if ((target?.status === 'paused' || fallback?.paused) && !scheduling) return 'paused';
    if (blockedAgents.length > 0) return 'provider';
    return undefined;
  });

  /** Resumes a paused file; the read is asked again, and the alert and the reason go with it. */
  const resume = createMutation(() => ({
    mutationFn: (hash: string) => resumeWorkflowFile(type, hash),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.workflowCatalog.detail(type) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workflowCatalog.list() });
    },
  }));

  function resumeFile(): void {
    const hash = file?.hash;
    if (hash === null || hash === undefined || resume.isPending) return;
    resume.mutate(hash);
  }
</script>

{#snippet headingText()}
  {scheduling
    ? copy.scheduleVerb
    : copy.runVerb}{' '}{#if identity.titled}{identity.name}{' '}{/if}<code
    class={identity.titled ? 'ib-identifier ib-run-setup__slug' : 'ib-identifier'}
    data-testid="run-setup-identifier">{type}</code
  >
{/snippet}

{#snippet notice()}
  {#if unreadable !== undefined}
    <!-- Red, because a file that can't load is a failure. -->
    <Alert variant="danger" data-testid="run-setup-unreadable">
      <code>{unreadable.fileName}</code>{unreadable.rest}
      {copy.unreadableStartOff}
      {#snippet actions()}
        <Button variant="secondary" size="sm" href={router.href(codePath)} label={copy.openCode} />
      {/snippet}
    </Alert>
  {:else if target?.status === 'paused'}
    <!-- Not amber: amber is for waiting on you and Needs attention. -->
    <Alert variant="neutral" data-testid="run-setup-paused">
      {copy.paused(identity.name)}
      {#snippet actions()}
        <Button
          data-changes
          variant="secondary"
          size="sm"
          disabled={resume.isPending || file?.hash === null || file?.hash === undefined}
          onclick={resumeFile}
          label={copy.resumeAction}
        />
      {/snippet}
    </Alert>
  {/if}
  {#if blockedAgents.length > 0}
    <Alert variant="warning" data-testid="run-setup-no-provider">
      {copy.noProvider(agentNames(blockedAgents))}
      {#snippet actions()}
        <Button
          variant="secondary"
          size="sm"
          href={router.href(MODELS_PATH)}
          label={copy.connectProvider}
        />
      {/snippet}
    </Alert>
  {/if}
{/snippet}

<article class="ib-run-setup" data-page="run-setup">
  <PageHeader
    headingLevel={1}
    title={headingText}
    titleText={`${scheduling ? copy.scheduleVerb : copy.runVerb} ${identity.name}`}
    {...identity.description === null ? {} : { description: identity.description }}
  />

  {#if target?.status === 'engine'}
    <EmptyState
      kind="first-use"
      title={copy.blocked.engineTitle}
      description={copy.blocked.engineDescription}
      headingLevel={2}
    >
      {#snippet icon()}<Ban size={24} aria-hidden="true" />{/snippet}
      {#snippet action()}
        <Button
          variant="secondary"
          href={router.href(workflowPath)}
          label={copy.blocked.openWorkflow}
        />
      {/snippet}
    </EmptyState>
  {:else if resolution.data !== null}
    <!-- A type nothing knows of is the frame's not-found state, so nothing is drawn for it here. -->
    <RunSetupForm
      {type}
      kind={formTarget?.kind}
      schema={formTarget?.schema}
      input={inputMode}
      fallback={fallback !== undefined}
      {block}
      {identity}
      {trigger}
      {notice}
      onRetry={() => void retryDetail()}
      bind:whenChoice
    />
  {/if}
</article>

<style>
  .ib-run-setup {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-6);
    block-size: 100%;
    min-width: 0;
  }

  /* The identifier beside a workflow's title is a reference, not a second heading: small, muted,
   * on its own line under the words. A workflow with no title is named by it, at heading size. */
  .ib-run-setup__slug {
    display: block;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-normal);
    line-height: var(--cinder-leading-normal);
    overflow-wrap: anywhere;
  }

  /* A phone's setup is short of height: tighter gaps keep every field's help text above the bar. */
  @media (width < 640px) {
    .ib-run-setup {
      gap: var(--cinder-space-4);
    }
  }
</style>
