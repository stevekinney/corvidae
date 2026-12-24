<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    Badge,
    Button,
    CircleAlert,
    Info,
    MessageSquare,
    formatDuration,
  } from '@lostgradient/cinder';

  import type { ChildRunStatus, MessageNoteInfo } from '../../utilities/types.ts';

  /**
   * One line a run left under a message: what it remembered, when it continues, a child run, why it
   * stopped. A run that failed reads as a status line in danger text with an error glyph, not as the
   * agent's own words; a notice (`notice: true`, a chat that ended because the server restarted)
   * reads as a muted status line with an info glyph and no "Stopped" label; `action` draws at its
   * end, for a Retry the host can act on.
   */
  let {
    note,
    action,
  }: { note: MessageNoteInfo; action?: Snippet<[note: MessageNoteInfo]> | undefined } = $props();

  let showEarlier = $state(false);
  let now = $state(Date.now());
  $effect(() => {
    if (note.kind !== 'child-run' || note.startedAt === undefined || note.status !== 'running')
      return;
    now = Date.now();
    // poll-reason: clock
    const timer = setInterval(() => (now = Date.now()), 1_000);
    return () => clearInterval(timer);
  });

  const childRunLabels: Record<ChildRunStatus, string> = {
    running: 'Running',
    completed: 'Finished',
    failed: 'Failed',
    aborted: 'Stopped',
  };

  /** A stand-in origin to resolve a link against; any origin the link leaves is not the host's. */
  const HOST_ORIGIN = 'https://host.invalid';

  /**
   * A link inside the host application only. The link is resolved the way a browser resolves it, so
   * `/\evil.example` and a tab inside `//` (both read as a protocol-relative URL) leave the origin
   * and are dropped, where a test of the first characters passes them. The resolved path is what
   * is rendered, so the link followed is the link checked.
   */
  function safeHref(href: string | undefined): string | undefined {
    if (href === undefined || !href.startsWith('/')) return undefined;
    try {
      const resolved = new URL(href, HOST_ORIGIN);
      return resolved.origin === HOST_ORIGIN
        ? `${resolved.pathname}${resolved.search}${resolved.hash}`
        : undefined;
    } catch {
      return undefined;
    }
  }

  /** The time of day for today and the date with it for any other day. */
  function wakeText(wakeAt: number): string {
    const when = new Date(wakeAt);
    const today = new Date();
    const sameDay =
      when.getFullYear() === today.getFullYear() &&
      when.getMonth() === today.getMonth() &&
      when.getDate() === today.getDate();
    return when.toLocaleString(
      undefined,
      sameDay ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' },
    );
  }

  const href = $derived(
    note.kind === 'memory' || note.kind === 'child-run' ? safeHref(note.href) : undefined,
  );
  type Activity = NonNullable<Extract<MessageNoteInfo, { kind: 'child-run' }>['activity']>;
  function activitySummary(activity: Activity): string {
    const counts = [
      { kind: 'command', single: 'command', plural: 'commands' },
      { kind: 'file', single: 'file change', plural: 'file changes' },
      { kind: 'message', single: 'message', plural: 'messages' },
    ];
    const parts = counts.flatMap(({ kind, single, plural }) => {
      const count = activity.filter((item) => item.kind === kind).length;
      return count === 0 ? [] : [`${count} ${count === 1 ? single : plural}`];
    });
    return parts.length === 0
      ? `${activity.length} ${activity.length === 1 ? 'step' : 'steps'}`
      : parts.join(', ');
  }
</script>

{#snippet activityRow(item: Activity[number])}
  <li class="chat-note__activity-row">
    {#if item.detail}
      <details>
        <summary>
          {item.text}
          {#if item.added !== undefined && item.removed !== undefined}
            <span> → {item.added} added, {item.removed} removed</span>
          {/if}
          {#if item.durationMs !== undefined}<span class="chat-note__duration"
              >{formatDuration(item.durationMs)}</span
            >{/if}
        </summary>
        {#if item.kind === 'file'}
          <pre>{#each item.detail.split('\n') as line, index (index)}<span
                class={{
                  added: line.startsWith('+') && !line.startsWith('+++ '),
                  removed: line.startsWith('-') && !line.startsWith('--- '),
                }}>{line + '\n'}</span
              >{/each}</pre>
        {:else}
          <pre>{item.detail}</pre>
        {/if}
      </details>
    {:else}
      <span class="chat-note__activity-entry">
        {#if item.kind === 'message'}<MessageSquare
            class="chat-note__glyph"
            aria-hidden="true"
          />{/if}
        {#if item.running}<span class="chat-note__spinner" aria-hidden="true"></span>{/if}
        <span>{item.text}</span>
        {#if item.durationMs !== undefined}<span class="chat-note__duration"
            >{formatDuration(item.durationMs)}</span
          >{/if}
      </span>
    {/if}
  </li>
{/snippet}

{#if note.kind === 'child-run'}
  {const review = $derived(note.review)}
  {const reviewHref = $derived(safeHref(review?.href))}
  <div class="chat-note chat-note--card" data-kind="child-run" data-status={note.status}>
    <span class="chat-note__label">{note.agentName}</span>
    {#if note.agentName === 'Codex'}
      <Badge
        variant={review !== undefined
          ? 'warning'
          : note.status === 'running'
            ? 'info'
            : note.status === 'completed'
              ? 'success'
              : note.status === 'failed'
                ? 'danger'
                : 'neutral'}
        size="sm">{review === undefined ? childRunLabels[note.status] : 'Waiting on you'}</Badge
      >
    {:else}
      <span class="chat-note__status">{childRunLabels[note.status]}</span>
    {/if}
    {#if note.billing !== undefined}
      <span
        >{note.billing === 'plan-token' ? 'On your ChatGPT plan' : 'On your OpenAI API key'}</span
      >
    {/if}
    {#if note.startedAt !== undefined || href !== undefined}
      <span class={{ 'chat-note__run-meta': note.agentName === 'Codex' }}>
        {#if note.startedAt !== undefined}
          <span>{Math.max(0, Math.floor(((note.endedAt ?? now) - note.startedAt) / 1_000))}s</span>
        {/if}
        {#if href !== undefined}
          <a class="chat-note__link" {href} data-chat-note-link>View run</a>
        {/if}
      </span>
    {/if}
    {#if note.activity !== undefined && note.activity.length > 0}
      <div class="chat-note__activity">
        {#if note.status === 'running'}
          {#if note.activity.length > 6 && !showEarlier}
            <button
              type="button"
              class="chat-note__disclosure"
              onclick={() => (showEarlier = true)}
            >
              Show {note.activity.length - 6} earlier steps
            </button>
          {/if}
          <ul>
            {#each showEarlier ? note.activity : note.activity.slice(-6) as item (item.id)}
              {@render activityRow(item)}
            {/each}
          </ul>
        {:else}
          <details>
            <summary>{activitySummary(note.activity)}</summary>
            <ul>
              {#each note.activity as item (item.id)}
                {@render activityRow(item)}
              {/each}
            </ul>
          </details>
        {/if}
      </div>
    {/if}
    {#if review !== undefined}
      <div class="chat-note__review">
        <div>
          <span>{review.subject}</span>
          <Badge size="sm" variant="warning">Waiting for approval</Badge>
        </div>
        <div class="chat-note__review-action">
          <span>Codex continues once you decide.</span>
          {#if reviewHref !== undefined}
            <Button
              class="chat-note__review-button"
              href={reviewHref}
              size="sm"
              variant="secondary"
              label="Review"
            />
          {/if}
        </div>
      </div>
    {/if}
  </div>
{:else}
  <div
    class="chat-note"
    data-kind={note.kind}
    data-failed={note.kind === 'stopped' && note.failed === true ? '' : undefined}
    data-notice={note.kind === 'stopped' && note.failed !== true && note.notice === true
      ? ''
      : undefined}
  >
    {#if note.kind === 'memory'}
      <span class="chat-note__label">Remembered</span>
      <span class="chat-note__collection">{note.collection}</span>
      <span class="chat-note__memory-class">{note.memoryClass}</span>
      {#if href !== undefined}
        <a class="chat-note__link" {href} data-chat-note-link>View</a>
      {/if}
    {:else if note.kind === 'wakeup'}
      <span class="chat-note__label">Will continue at</span>
      <time datetime={new Date(note.wakeAt).toISOString()}>{wakeText(note.wakeAt)}</time>
      {#if note.note !== undefined && note.note !== ''}
        <span class="chat-note__detail">{note.note}</span>
      {/if}
    {:else if note.failed === true}
      <CircleAlert class="chat-note__glyph" aria-hidden="true" />
      <span class="chat-note__reason" role="status">{note.reason}</span>
    {:else if note.notice === true}
      <Info class="chat-note__glyph" aria-hidden="true" />
      <span class="chat-note__reason" role="status">{note.reason}</span>
    {:else}
      <span class="chat-note__label">Stopped</span>
      <span>{note.reason}</span>
    {/if}
    {#if action}
      <span class="chat-note__action">{@render action(note)}</span>
    {/if}
  </div>
{/if}

<style>
  .chat-note__activity {
    flex-basis: 100%;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .chat-note__run-meta {
    display: inline-flex;
    gap: var(--cinder-space-2);
    margin-inline-start: auto;
  }

  @media (width < 640px) {
    .chat-note__run-meta {
      flex-basis: 100%;
      margin-inline-start: 0;
    }
  }

  .chat-note__review {
    display: grid;
    gap: var(--cinder-space-2);
    flex-basis: 100%;
    min-inline-size: 0;
  }

  .chat-note__review-action {
    display: flex;
    gap: var(--cinder-space-2);
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
  }

  .chat-note__review-action :global(.chat-note__review-button) {
    margin-inline-start: auto;
  }

  .chat-note__activity ul {
    display: grid;
    gap: var(--cinder-space-1);
    list-style: none;
    padding-inline-start: 0;
    margin-block: var(--cinder-space-2) 0;
  }

  .chat-note__activity-row pre {
    border-inline-start: 1px solid var(--cinder-border);
    margin-block: var(--cinder-space-1) var(--cinder-space-2);
    padding-inline-start: var(--cinder-space-2);
    font-family: var(--cinder-font-mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .chat-note__duration {
    margin-inline-start: var(--cinder-space-2);
  }

  .chat-note__activity-row summary {
    cursor: pointer;
  }

  .chat-note__activity-entry {
    display: flex;
    align-items: baseline;
    gap: var(--cinder-space-1);
  }

  .chat-note__activity-entry :global(.chat-note__glyph) {
    align-self: flex-start;
  }

  .chat-note__activity-row .added {
    color: var(--cinder-status-success-text);
  }

  .chat-note__activity-row .removed {
    color: var(--cinder-status-danger-text);
  }

  .chat-note__spinner {
    display: inline-block;
    flex: none;
    inline-size: 0.8em;
    block-size: 0.8em;
    border: 1px solid currentColor;
    border-inline-end-color: transparent;
    border-radius: 50%;
    animation: chat-note-spin 1s linear infinite;
  }

  @keyframes chat-note-spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .chat-note__spinner {
      animation: none;
    }
  }

  .chat-note__disclosure {
    appearance: none;
    border: 0;
    padding: 0;
    color: inherit;
    font: inherit;
    background: transparent;
    text-decoration: underline;
    cursor: pointer;
  }

  .chat-note {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
    align-items: baseline;
    color: var(--cinder-text-muted);
    font-size: var(--_cinder-chat-text-sm, var(--cinder-text-sm));
    overflow-wrap: anywhere;
  }

  .chat-note--card {
    padding: var(--cinder-space-2) var(--cinder-space-3);
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
  }

  /* Keep a failure or notice beside its glyph. Let the action wrap before it crowds the reason. */
  .chat-note[data-kind='stopped'][data-failed],
  .chat-note[data-kind='stopped'][data-notice] {
    align-items: flex-start;
  }

  .chat-note[data-kind='stopped'][data-failed] {
    color: var(--cinder-status-danger-text);
  }

  .chat-note[data-kind='stopped'][data-failed] .chat-note__reason,
  .chat-note[data-kind='stopped'][data-notice] .chat-note__reason {
    flex: 1 1 min(30ch, calc(100% - 1rem - var(--cinder-space-2)));
    min-inline-size: 0;
  }

  :global(.chat-note__glyph) {
    flex: none;
    inline-size: 1rem;
    block-size: 1rem;
    margin-block-start: 0.125rem;
  }

  .chat-note__action {
    flex: none;
    margin-inline-start: auto;
  }

  .chat-note__label {
    flex: none;
    font-weight: var(--cinder-font-medium);
    color: var(--cinder-text-default);
  }

  .chat-note__link {
    color: inherit;
    text-decoration: underline;
  }
</style>
