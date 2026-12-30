<script lang="ts">
  import { CodeBlock, countPatchChanges, SourceDiffViewer } from '@lostgradient/cinder';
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
      <code>{change.path}</code>
      {#if change.movePath !== undefined}moves to <code>{change.movePath}</code>{/if}
      <span>{counts.added} added, {counts.removed} removed</span>
    </p>
  {/if}
  <SourceDiffViewer
    patch={change.diff}
    headers={false}
    lineNumbers={!inline}
    ariaLabel={`Changes to ${change.path}`}
    {...inline ? { variant: 'flat', maxLines: 80 } : {}}
  >
    {#snippet empty()}
      {#if inline}
        <pre class="codex-approval-file-fallback"><code>{change.diff}</code></pre>
      {:else}
        <CodeBlock code={change.diff} />
      {/if}
    {/snippet}
  </SourceDiffViewer>
{/each}

<style>
  .codex-approval-file-fallback {
    margin: 0;
    padding-inline: var(--cinder-space-3);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
</style>
