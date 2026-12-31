<script lang="ts">
  import {
    Badge,
    Button,
    Card,
    Checkbox,
    DescriptionList,
    type DescriptionListItem,
    formatRelativeTime,
    Textarea,
  } from '@lostgradient/cinder';
  import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
  import type { BureauHumanWait } from '~/src/lib/bureau-reviews.ts';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import { router } from '~/src/lib/router.svelte.ts';
  import CodexFileChangePreview from '~/src/routes/reviews/codex-file-change-preview.svelte';
  import { spellUnseen } from '~/src/lib/plain-text.ts';
  import { fileChangeAmount } from '~/src/routes/reviews/file-change-amount.ts';
  import {
    fileChangePlace,
    fileChangeWords,
    reviewTitle,
  } from '~/src/routes/reviews/review-items.ts';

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
  const command = $derived(child?.command);
  const changes = $derived(child?.changes);
  const words = $derived(child?.action === 'file-change' ? fileChangeWords(child) : undefined);
  const question = $derived(
    words !== undefined && (child?.fileCount ?? 0) > 1
      ? `Change ${words.target}?`
      : reviewTitle(review),
  );
  const facts = $derived.by((): DescriptionListItem[] => {
    if (words !== undefined && child?.fileCount !== undefined && changes?.length) {
      const amount = fileChangeAmount(changes);
      return [
        {
          id: 'file',
          term: child.fileCount === 1 ? 'File' : 'Files',
          definition: child.fileCount === 1 ? { type: 'code', value: words.target } : words.target,
        },
        ...(words.movePath === undefined
          ? []
          : [
              {
                id: 'move',
                term: 'Moves to',
                definition: { type: 'code' as const, value: words.movePath },
              },
            ]),
        ...(amount === undefined ? [] : [{ id: 'change', term: 'Change', definition: amount }]),
      ];
    }
    // The sentence under the question names the folder.
    if (words !== undefined) return [];
    return [
      ...(child?.command === undefined
        ? []
        : [
            {
              id: 'command',
              term: 'Command',
              definition: { type: 'code' as const, value: child.command },
            },
          ]),
      ...(child?.cwd === undefined
        ? []
        : [
            {
              id: 'folder',
              term: 'Folder',
              definition: { type: 'code' as const, value: child.cwd },
            },
          ]),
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

<div class="codex-review">
  <details class="codex-review-step" open>
    <summary>1 step</summary>
    <div class="codex-review-step__row">
      <CircleAlert size={14} aria-hidden="true" />
      <span>
        {#if words !== undefined}
          Asked to {words.verb} <code>{words.target}</code>
        {:else}
          Asked to run <code>{command ?? 'a command'}</code>
        {/if}
      </span>
      <Badge variant="warning" size="sm">Waiting for approval</Badge>
    </div>
  </details>

  <Card variant="well" edge="border" role="alert">
    <div class="codex-review-body">
      <p class="codex-review-source">
        Approval from {agent}
        <time datetime={new Date(review.requestedAt).toISOString()}>
          {formatRelativeTime(review.requestedAt, {
            now: review.requestedAt + Math.max(0, review.ageMilliseconds),
            seconds: true,
          })}
        </time>
      </p>
      <h3 class="codex-review-question">{question}</h3>
      {#if child?.action === 'file-change' && child.insideFolder !== true}
        <p class="codex-review-place">
          {fileChangePlace(child)} <code>{spellUnseen(child.cwd ?? 'the working folder')}</code>.
        </p>
      {/if}
      {#if facts.length > 0}<DescriptionList variant="two-column" sideBySide items={facts} />{/if}
      {#if child?.action === 'file-change'}
        <CodexFileChangePreview
          changes={child.changes}
          fileCount={child.fileCount}
          grantRoot={child.grantRoot}
          inline
        />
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
            ? 'Allow this exact command for the rest of this chat'
            : 'Allow file changes for the rest of this chat'}
          bind:checked={remember}
          disabled={busy}
        />
      {:else if child?.hostFolder !== undefined}
        <p class="codex-review-host-folder">{REVIEWS_COPY.hostFolder(child.hostFolder)}</p>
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
    </div>
  </Card>
</div>

<style>
  .codex-review {
    flex: none;
    min-inline-size: 0;
  }
  .codex-review-step {
    margin-block-end: var(--cinder-space-2);
    font-size: var(--cinder-text-sm);
  }
  .codex-review-step summary {
    cursor: pointer;
  }
  .codex-review-step__row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
    margin-block-start: var(--cinder-space-2);
    overflow-wrap: anywhere;
  }
  .codex-review-step__row :global(svg) {
    flex: none;
    color: var(--cinder-status-warning-text);
  }
  .codex-review-step__row code {
    font-family: var(--cinder-font-mono);
  }
  .codex-review-body {
    display: grid;
    gap: var(--cinder-space-2);
    min-inline-size: 0;
  }
  .codex-review-source,
  .codex-review-host-folder {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .codex-review-place {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .codex-review-question {
    margin: 0;
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-medium);
    overflow-wrap: anywhere;
  }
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
