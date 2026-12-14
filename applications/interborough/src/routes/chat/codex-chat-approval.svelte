<script lang="ts">
  import {
    Alert,
    Button,
    Checkbox,
    countPatchChanges,
    DescriptionList,
    type DescriptionListItem,
    RelativeTime,
    Textarea,
  } from '@lostgradient/cinder';
  import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import CodexFileChangePreview from '~/src/routes/reviews/codex-file-change-preview.svelte';
  import { reviewTitle } from '~/src/routes/reviews/review-items.ts';

  interface Props {
    review: BureauHumanWait;
    agent: string;
    decide: (decision: 'approve' | 'deny', note: string, remember: boolean) => Promise<void>;
  }

  let { review, agent, decide }: Props = $props();
  let note = $state('');
  let remember = $state(false);
  let busy = $state(false);
  let noteOpen = $state(false);
  let failed = $state(false);
  const child = $derived(review.child);
  const rememberScope = $derived(child?.rememberScope);
  const facts = $derived.by((): DescriptionListItem[] => {
    if (child?.action === 'file-change' && child.fileCount === 1 && child.changes?.[0]) {
      const file = child.changes[0];
      const { added, removed } = countPatchChanges(file.diff);
      return [
        { id: 'file', term: 'File', definition: { type: 'code', value: file.path } },
        { id: 'change', term: 'Change', definition: `${added} added, ${removed} removed` },
      ];
    }
    return [
      ...(child?.command === undefined
        ? []
        : [{ id: 'command', term: 'Command', definition: child.command }]),
      ...(child?.cwd === undefined
        ? []
        : [{ id: 'folder', term: 'Folder', definition: child.cwd }]),
    ];
  });

  async function submit(decision: 'approve' | 'deny') {
    if (busy) return;
    failed = false;
    busy = true;
    try {
      await decide(
        decision,
        note.trim(),
        decision === 'approve' && remember && rememberScope !== undefined,
      );
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
</script>

<Alert variant="warning" heading={reviewTitle(review)}>
  <p>Approval from {agent} <RelativeTime date={review.requestedAt} /></p>
  {#if facts.length > 0}<DescriptionList variant="fields" items={facts} />{/if}
  {#if child?.action === 'file-change'}
    <CodexFileChangePreview changes={child.changes} fileCount={child.fileCount} inline />
  {/if}
  {#if child?.reason !== undefined}
    <details>
      <summary>Why {agent} wants to do this</summary>
      <p>{child.reason}</p>
    </details>
  {/if}
  {#if rememberScope !== undefined}
    <Checkbox
      label={rememberScope.kind === 'command'
        ? `Allow ${rememberScope.program} for the rest of this chat`
        : 'Allow file changes for the rest of this chat'}
      bind:checked={remember}
      disabled={busy}
    />
  {/if}
  {#if noteOpen}
    <Textarea
      id={`codex-review-note-${review.id}`}
      label="Note"
      bind:value={note}
      disabled={busy}
    />
  {/if}
  {#if failed}<p role="status">
      Could not confirm the decision. Refresh the review before trying again.
    </p>{/if}
  {#snippet actions()}
    <div class="codex-review-actions">
      <div class="codex-review-actions__links">
        {#if !noteOpen}<Button size="sm" variant="ghost" onclick={() => (noteOpen = true)}
            >Add note</Button
          >{/if}
        <Button
          size="sm"
          variant="ghost"
          href={router.href(`/reviews?review=${encodeURIComponent(`bureau:${review.id}`)}`)}
          >Review in deck</Button
        >
      </div>
      <div class="codex-review-actions__decisions">
        <Button
          class="codex-review-actions__decision"
          data-changes
          size="sm"
          variant="secondary"
          disabled={busy}
          onclick={() => void submit('deny')}>Deny</Button
        >
        <Button
          class="codex-review-actions__decision"
          data-changes
          size="sm"
          variant="primary"
          disabled={busy}
          onclick={() => void submit('approve')}>Approve</Button
        >
      </div>
    </div>
  {/snippet}
</Alert>

<style>
  .codex-review-actions,
  .codex-review-actions__links,
  .codex-review-actions__decisions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
  }

  .codex-review-actions {
    inline-size: 100%;
    justify-content: space-between;
  }

  @media (width < 640px) {
    .codex-review-actions__decisions {
      inline-size: 100%;
    }

    .codex-review-actions__decisions :global(.codex-review-actions__decision) {
      flex: 1 1 0;
    }
  }
</style>
