<script lang="ts">
  import { CodeBlock, SourceDiffViewer, countPatchChanges } from '@lostgradient/cinder';
  import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';

  type CodexApproval = NonNullable<BureauHumanWait['child']>;
  interface Props {
    changes: CodexApproval['changes'];
    fileCount: CodexApproval['fileCount'];
  }

  let { changes = [], fileCount }: Props = $props();
</script>

{#if fileCount !== undefined && fileCount > changes.length}
  <p>Showing {changes.length} of {fileCount} files.</p>
{/if}
{#each changes as change, index (index)}
  {@const counts = countPatchChanges(change.diff)}
  <p>
    <code>{change.path}</code> <span>{counts.added} added, {counts.removed} removed</span>
  </p>
  <SourceDiffViewer patch={change.diff} headers={false} ariaLabel={`Changes to ${change.path}`}>
    {#snippet empty()}<CodeBlock code={change.diff} />{/snippet}
  </SourceDiffViewer>
{/each}
