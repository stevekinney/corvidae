<script lang="ts">
  /**
   * Deployment versions and routing (COR-277): for each deployment, the routing
   * pointer (current and ramping build, traffic share, generation), every
   * retained immutable build with its lifecycle state, digests, references, and
   * connected workers, and the operator actions on them. The view decides
   * nothing about routing: it shows what the server reports and calls back for
   * each action, and every action is gated on `system:admin` with the reason
   * shown when it is not held.
   */
  import { tick } from 'svelte';

  import {
    Badge,
    Button,
    DescriptionList,
    EmptyState,
    SectionHeading,
    Table,
    Tooltip,
  } from '@lostgradient/cinder';

  import { formatRelativeTime, truncateId } from '~/src/lib/format/index.ts';
  import type { ScopeGate } from '~/src/lib/scopes.svelte.ts';
  import type { DeploymentOverview } from './deployments-data.ts';
  import {
    formatBasisPoints,
    moveDirection,
    removalBlockedReason,
    versionFleet,
    versionRole,
    versionStatePresentation,
  } from './deployments-presentation.ts';
  import { deploymentOwner, type EnrolledWorker } from './paired-workers-data.ts';
  import type { WorkerSummary } from './worker-catalog-types.ts';
  import WorkflowBucketExplainer from './workflow-bucket-explainer.svelte';

  interface DeploymentVersionsViewProps {
    readonly overviews: readonly DeploymentOverview[];
    readonly workers: readonly WorkerSummary[];
    /** The pairing records, to say whose a deployment is, or `undefined` until they are read. */
    readonly pairedWorkers?: readonly EnrolledWorker[] | undefined;
    /** The deployment a person asked for by name, whose heading takes focus once. */
    readonly requested?: string | undefined;
    readonly onRequestMet?: (() => void) | undefined;
    readonly adminGate: ScopeGate;
    readonly now: number;
    readonly onSetRouting: (deploymentName: string) => void;
    readonly onMove: (
      kind: 'promote' | 'rollback',
      deploymentName: string,
      buildId: string,
    ) => void;
    readonly onDrain: (deploymentName: string, buildId: string) => void;
    readonly onResume: (deploymentName: string, buildId: string) => void;
    readonly onRemove: (deploymentName: string, buildId: string) => void;
  }

  let {
    overviews,
    workers,
    pairedWorkers,
    requested,
    onRequestMet,
    adminGate,
    now,
    onSetRouting,
    onMove,
    onDrain,
    onResume,
    onRemove,
  }: DeploymentVersionsViewProps = $props();

  let list = $state<HTMLElement>();
  // Once, and for a deployment that isn't listed too, so a later answer never moves the focus of a
  // person who has gone on.
  $effect(() => {
    if (requested === undefined) return;
    const card = [...(list?.children ?? [])].find(
      (each) => each instanceof HTMLElement && each.dataset['deployment'] === requested,
    );
    if (card) void moveTo(card);
    onRequestMet?.();
  });

  async function moveTo(card: Element): Promise<void> {
    // The section around the card may open in this same update, and nothing in a closed one takes
    // the focus.
    await tick();
    const heading = card.querySelector<HTMLElement>('h3');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    // From its top, because what a person came for is at its end.
    card.scrollIntoView({ block: 'start' });
  }

  /**
   * Brings an action reached by keyboard wholly into view. A browser leaves one that shows in part
   * where it is, under the edge of a table that scrolls sideways.
   */
  function revealAction(event: FocusEvent): void {
    if (event.target instanceof HTMLElement && event.target.matches(':focus-visible'))
      event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  const ROLE_LABEL = { current: 'Current', ramping: 'Ramping', none: '' } as const;
</script>

{#if overviews.length === 0}
  <EmptyState
    kind="first-use"
    headingLevel={3}
    title="No deployment versions"
    description="No worker has registered a deployment build with this server yet. Builds appear here once a worker with a deploymentName and buildId connects."
  />
{:else}
  <div class="weft-deployments" bind:this={list}>
    {#each overviews as overview, index (overview.deploymentName)}
      {@const routing = overview.routing}
      {@const visible = overview.versions.filter((version) => version.state !== 'removed')}
      {@const removed = overview.versions.length - visible.length}
      {const owner = $derived(deploymentOwner(overview.deploymentName, pairedWorkers))}
      {const named = $derived(owner !== undefined && owner.name !== '')}
      <section
        class="weft-workers-panel weft-deployment"
        data-deployment={overview.deploymentName}
        aria-label={named ? `${owner?.name}, ${overview.deploymentName}` : overview.deploymentName}
      >
        <div class="weft-deployment__bar">
          <SectionHeading
            level={3}
            title={owner?.name || overview.deploymentName}
            {...owner === undefined ? {} : { description: owner.standing }}
          >
            {#snippet actions()}
              {#if adminGate.disabled}
                <Tooltip text={adminGate.title ?? ''}>
                  <Button variant="secondary" size="sm" disabled label="Set routing" />
                </Tooltip>
              {:else}
                <Button
                  data-changes
                  variant="secondary"
                  size="sm"
                  label="Set routing"
                  onclick={() => onSetRouting(overview.deploymentName)}
                />
              {/if}
            {/snippet}
          </SectionHeading>
        </div>

        <div class="weft-deployment__body">
          {#if named}
            <p class="weft-workers-mono weft-deployment__name">{overview.deploymentName}</p>
          {/if}
          {#if routing === null}
            <EmptyState
              kind="first-use"
              headingLevel={4}
              title="No routing pointer yet"
              description="Until one is set, no build is chosen for unpinned traffic."
            />
          {:else}
            <DescriptionList
              items={[
                { term: 'Current build', definition: routing.currentBuildId },
                { term: 'Ramping build', definition: routing.rampingBuildId ?? 'None' },
                {
                  term: 'Traffic to the ramping build',
                  definition:
                    routing.rampingBuildId === undefined
                      ? 'Not applicable'
                      : `${formatBasisPoints(routing.rampBasisPoints)} (${routing.rampBasisPoints} of 10000 basis points)`,
                },
                { term: 'Rollout generation', definition: String(routing.generation) },
                { term: 'Updated', definition: formatRelativeTime(routing.updatedAt, now) },
              ]}
            />
          {/if}

          <WorkflowBucketExplainer
            deploymentName={overview.deploymentName}
            inputId={`bucket-workflow-${index}`}
            {routing}
            versions={overview.versions}
          />

          <Table
            caption={`Builds of ${overview.deploymentName}`}
            scrollable
            class="weft-deployment__versions"
          >
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell label="Build">Build</Table.HeaderCell>
                <Table.HeaderCell label="State">State</Table.HeaderCell>
                <Table.HeaderCell label="Artifact digest">Artifact digest</Table.HeaderCell>
                <Table.HeaderCell label="Manifest digest">Manifest digest</Table.HeaderCell>
                <Table.HeaderCell label="References">References</Table.HeaderCell>
                <Table.HeaderCell label="Workers">Workers</Table.HeaderCell>
                <Table.HeaderCell label="Actions">Actions</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each visible as version (version.buildId)}
                {@const role = versionRole(routing, version.buildId)}
                {@const state = versionStatePresentation(version)}
                {@const fleet = versionFleet(workers, version.deploymentName, version.buildId)}
                {@const blocked = removalBlockedReason(version, routing, fleet)}
                <Table.Row>
                  <Table.Cell>
                    <span class="weft-workers-mono">{version.buildId}</span>
                    {#if role !== 'none'}
                      <Badge variant="neutral" size="sm">{ROLE_LABEL[role]}</Badge>
                    {/if}
                  </Table.Cell>
                  <Table.Cell
                    ><Badge variant={state.variant} size="sm">{state.label}</Badge></Table.Cell
                  >
                  <Table.Cell
                    ><span class="weft-workers-mono" title={version.artifactDigest}
                      >{truncateId(version.artifactDigest)}</span
                    ></Table.Cell
                  >
                  <Table.Cell
                    ><span class="weft-workers-mono" title={version.manifestDigest}
                      >{truncateId(version.manifestDigest)}</span
                    ></Table.Cell
                  >
                  <Table.Cell>
                    {version.executionReferences}
                    {version.executionReferences > 0 ? 'referenced, reachable' : 'unreferenced'}
                  </Table.Cell>
                  <Table.Cell>
                    {#if fleet.workers === 0}
                      None connected
                    {:else}
                      {fleet.workers}
                      {fleet.workers === 1 ? 'worker' : 'workers'}, {fleet.inFlight}/{fleet.concurrency}
                      in flight{fleet.draining + fleet.drained > 0
                        ? `, ${fleet.draining} draining, ${fleet.drained} drained`
                        : ''}
                    {/if}
                  </Table.Cell>
                  <Table.Cell>
                    <div class="weft-deployment__actions" onfocusin={revealAction}>
                      {#if adminGate.disabled}
                        <Tooltip text={adminGate.title ?? ''}>
                          <Button variant="ghost" size="sm" disabled label="Drain" />
                        </Tooltip>
                      {:else}
                        {#if role !== 'current' && version.state === 'ready'}
                          {@const direction = moveDirection(routing, overview.versions, version)}
                          <Button
                            data-changes
                            variant="ghost"
                            size="sm"
                            label={direction === 'rollback' ? 'Roll back to' : 'Promote'}
                            onclick={() =>
                              onMove(direction, version.deploymentName, version.buildId)}
                          />
                        {/if}
                        <Button
                          data-changes
                          variant="ghost"
                          size="sm"
                          label="Drain"
                          onclick={() => onDrain(version.deploymentName, version.buildId)}
                        />
                        <Button
                          data-changes
                          variant="ghost"
                          size="sm"
                          label="Resume"
                          onclick={() => onResume(version.deploymentName, version.buildId)}
                        />
                        {#if blocked === undefined}
                          <Button
                            data-changes
                            variant="ghost"
                            size="sm"
                            label="Remove"
                            onclick={() => onRemove(version.deploymentName, version.buildId)}
                          />
                        {:else}
                          <Button variant="ghost" size="sm" disabled label="Remove" />
                        {/if}
                      {/if}
                    </div>
                    {#if blocked !== undefined}
                      <p class="weft-deployment__blocked">Cannot remove: {blocked}</p>
                    {/if}
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table>
          {#if removed > 0}
            <p class="weft-deployment__note">
              {removed} removed {removed === 1 ? 'build is' : 'builds are'} retained by the server and
              not listed.
            </p>
          {/if}
        </div>
      </section>
    {/each}
  </div>
{/if}
