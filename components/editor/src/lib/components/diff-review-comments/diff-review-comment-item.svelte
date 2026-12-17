<script lang="ts" module>
  import type { DiffReviewComment } from '../../diff-review-state/index.ts';
  import type { DiffReviewAnchorStatus } from '../diff-review/diff-review-anchor-status.ts';

  export interface DiffReviewCommentItemProps {
    comment: DiffReviewComment;
    status: DiffReviewAnchorStatus;
    readonly?: boolean;
    onedit: (id: string, body: string) => void;
    ondelete: (id: string) => void;
    onresolve: (id: string) => void;
    onreopen: (id: string) => void;
    /**
     * Activated by the "Go to" action for every status. The parent only
     * forwards this to the host for a `current` comment -- for `outdated`/
     * `removed`, this component instead moves DOM focus to its own
     * captured-detail text and never calls it, so the diff is never focused
     * for a stale or gone anchor.
     */
    onnavigate: () => void;
  }
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';

  import { Button, ConfirmDialog, Textarea } from '@lostgradient/cinder';

  import { formatDiffReviewCommentLocation } from './diff-review-comment-location.ts';

  let {
    comment,
    status,
    readonly = false,
    onedit,
    ondelete,
    onresolve,
    onreopen,
    onnavigate,
  }: DiffReviewCommentItemProps = $props();

  const instanceId = $props.id();
  const editTextareaId = `diff-review-comment-edit-${instanceId}`;
  let isEditing = $state(false);
  // Intentionally a one-time snapshot at mount: `startEdit` re-seeds it from
  // the live `comment.body` on every edit, so it never drifts stale.
  let draftBody = $state(untrack(() => comment.body));
  let confirmingDelete = $state(false);
  let capturedDetailElement = $state<HTMLElement | undefined>(undefined);

  function goTo(): void {
    if (status === 'current') {
      onnavigate();
      return;
    }
    // Outdated/removed: focus the captured detail in place. Never call
    // `onnavigate` -- the diff must never be focused for a stale anchor.
    capturedDetailElement?.focus();
  }

  const editTriggerId = `${editTextareaId}-trigger`;

  // The Edit button is replaced by the editor while editing, so focus follows the swap: into the
  // field when it opens, and back to Edit when it closes, instead of being dropped onto the page.
  async function startEdit(): Promise<void> {
    draftBody = comment.body;
    isEditing = true;
    await tick();
    document.getElementById(editTextareaId)?.focus();
  }

  async function closeEdit(): Promise<void> {
    isEditing = false;
    await tick();
    document.getElementById(editTriggerId)?.focus();
  }

  function cancelEdit(): void {
    void closeEdit();
  }

  function saveEdit(): void {
    if (draftBody.trim().length === 0) return;
    onedit(comment.id, draftBody);
    void closeEdit();
  }

  // A fixed UTC rendering, so the server and the client print the same text.
  const createdLabel = $derived.by(() => {
    const created = new Date(comment.createdAt);
    return Number.isNaN(created.getTime())
      ? undefined
      : new Intl.DateTimeFormat('en', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'UTC',
        }).format(created) + ' UTC';
  });

  function requestDelete(): void {
    confirmingDelete = true;
  }

  function confirmDelete(): void {
    confirmingDelete = false;
    ondelete(comment.id);
  }

  const capturedDetailText = $derived(
    [
      comment.capturedContext.targetLabel,
      comment.capturedContext.newPath ?? comment.capturedContext.oldPath,
    ]
      .filter((part): part is string => Boolean(part))
      .join(' · '),
  );
</script>

<li
  class="diff-review-comment-item"
  data-outdated={comment.outdated}
  data-resolved={comment.resolved}
  data-anchor-status={status}
>
  <div class="diff-review-comment-item-meta">
    <span class="diff-review-comment-item-location">{formatDiffReviewCommentLocation(comment)}</span
    >
    {#if comment.resolved}
      <span class="diff-review-comment-item-badge diff-review-comment-item-badge-resolved"
        >Resolved</span
      >
    {/if}
    {#if status === 'removed'}
      <span class="diff-review-comment-item-badge diff-review-comment-item-badge-outdated"
        >Removed</span
      >
    {:else if status === 'outdated'}
      <span class="diff-review-comment-item-badge diff-review-comment-item-badge-outdated"
        >Outdated</span
      >
    {/if}
    <!-- An edged button, not a bare label, and named for the place it goes to, so a list of
         comments does not read as a column of identical "Go to" buttons. -->
    <Button
      variant="secondary"
      size="sm"
      class="diff-review-comment-item-goto"
      aria-label={`Go to ${formatDiffReviewCommentLocation(comment)}`}
      onclick={goTo}>Go to</Button
    >
    {#if createdLabel}
      <time class="diff-review-comment-item-time" datetime={comment.createdAt}>{createdLabel}</time>
    {/if}
  </div>

  {#if status !== 'current'}
    <p
      class="diff-review-comment-item-captured-detail"
      tabindex="-1"
      bind:this={capturedDetailElement}
    >
      {status === 'removed' ? 'Originally at' : 'Captured at'}: {capturedDetailText}
    </p>
  {/if}

  {#if isEditing}
    <Textarea
      id={editTextareaId}
      class="diff-review-comment-item-textarea"
      aria-label="Edit comment"
      bind:value={draftBody}
    />
    <div class="diff-review-comment-item-actions">
      <Button
        variant="primary"
        size="sm"
        onclick={saveEdit}
        disabled={draftBody.trim().length === 0}>Save</Button
      >
      <Button variant="secondary" size="sm" onclick={cancelEdit}>Cancel</Button>
    </div>
  {:else}
    <p class="diff-review-comment-item-body">{comment.body}</p>
    {#if !readonly}
      <div class="diff-review-comment-item-actions">
        <Button id={editTriggerId} variant="secondary" size="sm" onclick={startEdit}>Edit</Button>
        {#if comment.resolved}
          <Button variant="secondary" size="sm" onclick={() => onreopen(comment.id)}>Reopen</Button>
        {:else}
          <Button variant="secondary" size="sm" onclick={() => onresolve(comment.id)}
            >Resolve</Button
          >
        {/if}
        <!-- Delete sits apart from the safe actions, at the row's far end, and asks first. -->
        <Button
          variant="soft-danger"
          size="sm"
          class="diff-review-comment-item-delete"
          onclick={requestDelete}>Delete</Button
        >
      </div>
    {/if}
  {/if}
</li>

<ConfirmDialog
  bind:open={confirmingDelete}
  title="Delete comment?"
  description="This removes the comment from the review and from every export. This cannot be undone."
  confirmLabel="Delete"
  destructive
  onConfirm={confirmDelete}
/>

<style>
  .diff-review-comment-item {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1, 0.25rem);
    padding: var(--cinder-space-2, 0.5rem) 0;
    border-block-end: 1px solid var(--cinder-border-faint);
  }

  .diff-review-comment-item-meta {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2, 0.5rem);
    font-size: var(--cinder-text-xs, 0.75rem);
    color: var(--cinder-text-muted);
  }

  /* "Go to" sits beside the location it navigates to, not at the far edge of the row. */
  .diff-review-comment-item-meta {
    flex-wrap: wrap;
  }

  .diff-review-comment-item-time {
    margin-inline-start: auto;
  }

  .diff-review-comment-item :global(.diff-review-comment-item-delete) {
    margin-inline-start: auto;
  }

  .diff-review-comment-item-captured-detail {
    margin: 0;
    font-size: var(--cinder-text-xs, 0.75rem);
    color: var(--cinder-text-muted);
  }

  .diff-review-comment-item-badge {
    border-radius: var(--cinder-radius-sm, 4px);
    padding: 0 0.375rem;
  }

  .diff-review-comment-item-badge-resolved {
    background: var(--cinder-status-success-background);
    color: var(--cinder-status-success-text);
  }

  .diff-review-comment-item-badge-outdated {
    background: var(--cinder-status-warning-background);
    color: var(--cinder-status-warning-text);
  }

  .diff-review-comment-item-body {
    white-space: pre-wrap;
    margin: 0;
  }

  .diff-review-comment-item :global(.diff-review-comment-item-textarea) {
    width: 100%;
    min-height: 4rem;
  }

  .diff-review-comment-item-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2, 0.5rem);
  }
</style>
