<script lang="ts">
  /**
   * One row of the list on `/workflows`: Cinder's status-first two-line row. Line one is the status
   * word (only Paused and Can’t load have one), the title with its identifier small and monospaced
   * beside it once, and at the right edge when the workflow last ran ("Never run" when it has not).
   * Line two carries the outcome and the counts: the file and its problem for a workflow that
   * cannot load, else the current run, the steps, total runs, and latest outcome. A file with no
   * title is named by its identifier in words. The whole row is the link to the
   * workflow's page, so it carries no actions. A fact the Bureau or the engine did not give is left
   * out, so a count that could not be read is never shown as zero.
   */
  import { StackedListItem, StatusDot } from '@lostgradient/cinder';

  import { router } from '~/src/lib/router.svelte.ts';
  import RowFacts from '~/src/lib/row-facts.svelte';
  import type { CatalogRow } from '~/src/lib/workflow-catalog.ts';
  import { workflowTypeName } from '~/src/lib/workflow-type-name.ts';
  import { workflowTypePath } from '~/src/lib/workflow-type-paths.ts';
  import { sameWords } from '~/src/routes/agents/agent-list-model.ts';
  import type { WorkflowListRow } from './workflow-presentation.ts';

  interface Props {
    /** The catalog row the model was made from. */
    row: CatalogRow;
    /** What the row says, from `workflowListRow`. */
    model: WorkflowListRow;
  }

  let { row, model }: Props = $props();

  const rowState = $derived(
    row.file?.state === 'invalid' ? 'invalid' : row.failure === null ? 'ready' : 'failed',
  );
  /** A file with no title is named by its identifier in words, as every other page names it. */
  const heading = $derived(model.title ?? workflowTypeName(model.name));
  /** A title that only spells the identifier out ("Release notes" for release-notes) says it all. */
  const titleSaysName = $derived(sameWords(heading, model.name));
  /** Diagnostics stay normal inline text, which wraps so a diagnostic reads whole (`wrapMeta`). */
  const diagnostic = $derived(
    model.line.some(
      (part) => part.testId === 'workflow-problem' || part.testId === 'workflow-failure',
    ),
  );
</script>

{#snippet statusSlot()}
  {#if model.statusWord !== null}<StatusDot word={model.statusWord} size="sm" />{/if}
{/snippet}

<StackedListItem
  {...model.statusWord === null ? {} : { status: statusSlot }}
  href={router.href(workflowTypePath(row.name))}
  tooltip={heading}
  data-workflow={row.name}
  data-kind={row.kind}
  data-state={rowState}
  data-status={model.statusWord ?? undefined}
  wrapMeta={diagnostic}
>
  {#snippet title()}
    {heading}
    {#if !titleSaysName}
      <code class="ib-identifier ib-workflow-row__slug" data-testid="workflow-identifier"
        >{model.name}</code
      >
    {/if}
  {/snippet}
  {#snippet time()}
    {#if model.date !== null}<span data-testid="workflow-last-run">{model.date}</span>{/if}
  {/snippet}
  {#snippet meta()}
    {#if diagnostic}
      {#each model.line as part, index (index)}
        <span data-testid={part.testId}>{part.text}</span>{index < model.line.length - 1 ? ' ' : ''}
      {/each}
    {:else}
      {#snippet part(text: string, index: number)}
        {@const entry = model.line[index]}
        <span class="ib-workflow-line__part" data-testid={entry?.testId}
          >{#if entry?.status !== undefined}<StatusDot
              word={entry.status}
              size="sm"
            />{:else}{text}{/if}</span
        >
      {/snippet}
      <RowFacts facts={model.line.map((entry) => entry.text)} fact={part} prose kindFirst={false} />
    {/if}
  {/snippet}
</StackedListItem>
