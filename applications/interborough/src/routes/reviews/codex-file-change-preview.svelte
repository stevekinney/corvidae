<script lang="ts">
  import { CodeBlock, SourceDiffViewer, countPatchChanges } from '@lostgradient/cinder';
  import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';

  type CodexApproval = NonNullable<BureauHumanWait['child']>;
  interface Props {
    changes: CodexApproval['changes'];
    fileCount: CodexApproval['fileCount'];
    inline?: boolean;
  }

  let { changes = [], fileCount, inline = false }: Props = $props();
</script>

{#if fileCount !== undefined && fileCount > changes.length}
  <p>Showing {changes.length} of {fileCount} files.</p>
{/if}
{#each changes as change, index (index)}
  {@const counts = countPatchChanges(change.diff)}
  {#if !inline || fileCount !== 1}
    <p>
      <code>{change.path}</code> <span>{counts.added} added, {counts.removed} removed</span>
    </p>
  {/if}
  <div class:codex-approval-file-inline={inline}>
    <SourceDiffViewer
      patch={change.diff}
      headers={false}
      ariaLabel={`Changes to ${change.path}`}
      {...inline ? { variant: 'inline', maxLines: 80 } : {}}
    >
      {#snippet empty()}<CodeBlock code={change.diff} />{/snippet}
    </SourceDiffViewer>
  </div>
{/each}

<style>
  .codex-approval-file-inline {
    border-inline-start: 1px solid var(--cinder-border-muted);
    padding-inline-start: var(--cinder-space-2);
  }
</style>
