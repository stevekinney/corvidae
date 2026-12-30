<script lang="ts">
  import { CodeBlock, countPatchChanges, SourceDiffViewer } from '@lostgradient/cinder';
  import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';
  import { spellUnseen } from '~/src/lib/plain-text.ts';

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
    <p class="codex-file-change">
      <code>{spellUnseen(change.path)}</code>
      {#if change.movePath !== undefined}moves to <code>{spellUnseen(change.movePath)}</code>{/if}
      {#if counts.added + counts.removed > 0}
        <span>{counts.added} added, {counts.removed} removed</span>
      {/if}
    </p>
  {/if}
  {#if change.diff.trim() !== ''}
    <SourceDiffViewer
      patch={change.diff}
      headers={false}
      lineNumbers={!inline}
      ariaLabel={`Changes to ${spellUnseen(change.path)}`}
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
  {/if}
{/each}

<style>
  .codex-file-change {
    overflow-wrap: anywhere;
  }
  .codex-approval-file-fallback {
    margin: 0;
    padding-inline: var(--cinder-space-3);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }
</style>
