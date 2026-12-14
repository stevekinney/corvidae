<script lang="ts">
  import { Alert, Button, DescriptionList, Textarea } from '@lostgradient/cinder';
  import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';
  import { router } from '~/src/lib/router.svelte.ts';
  import { reviewTitle } from '~/src/routes/reviews/review-items.ts';

  interface Props {
    review: BureauHumanWait;
    agent: string;
    decide: (decision: 'approve' | 'deny', note: string) => Promise<void>;
  }

  let { review, agent, decide }: Props = $props();
  let note = $state('');
  let busy = $state(false);
  let noteOpen = $state(false);
  let failed = $state(false);
  const child = $derived(review.child);
  const facts = $derived([
    ...(child?.command === undefined
      ? []
      : [{ id: 'command', term: 'Command', definition: child.command }]),
    ...(child?.cwd === undefined ? [] : [{ id: 'folder', term: 'Folder', definition: child.cwd }]),
  ]);

  async function submit(decision: 'approve' | 'deny') {
    if (busy) return;
    failed = false;
    busy = true;
    try {
      await decide(decision, note.trim());
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }
</script>

<Alert variant="warning" heading={reviewTitle(review)}>
  <p>Approval from {agent}</p>
  {#if facts.length > 0}<DescriptionList variant="fields" items={facts} />{/if}
  {#if child?.reason !== undefined}
    <details>
      <summary>Why {agent} wants to do this</summary>
      <p>{child.reason}</p>
    </details>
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
    {#if !noteOpen}<Button size="sm" variant="ghost" onclick={() => (noteOpen = true)}
        >Add note</Button
      >{/if}
    <Button
      size="sm"
      variant="ghost"
      href={router.href(`/reviews?review=${encodeURIComponent(`bureau:${review.id}`)}`)}
      >Review in deck</Button
    >
    <Button
      data-changes
      size="sm"
      variant="secondary"
      disabled={busy}
      onclick={() => void submit('deny')}>Deny</Button
    >
    <Button
      data-changes
      size="sm"
      variant="primary"
      disabled={busy}
      onclick={() => void submit('approve')}>Approve</Button
    >
  {/snippet}
</Alert>
