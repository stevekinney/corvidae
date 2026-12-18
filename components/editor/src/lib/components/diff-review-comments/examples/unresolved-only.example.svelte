<script lang="ts" module>
  export const title = 'Reviewing only open feedback';
  export const description =
    'Toggling to the unresolved-only filter hides resolved comments without discarding them: the seeded review holds one open comment and one resolved one, so the filter visibly changes the list.';
</script>

<script lang="ts">
  import {
    createDiffReviewState,
    DiffReviewComments,
    reduceDiffReviewState,
  } from '@lostgradient/editor';

  // A fixed clock, so the comments carry the same timestamp on every render of this example,
  // including the static export's, instead of the moment it was drawn.
  const options = { clock: () => '2026-01-15T09:30:00.000Z' };

  const created = createDiffReviewState([
    {
      targetId: 'doc',
      kind: 'markdown',
      label: 'notes.md',
      original: 'a',
      current: 'b',
      normalizeInputs: false,
    },
  ]);
  const initial = created.ok ? created.value : undefined;
  const withComment = initial
    ? reduceDiffReviewState(
        initial,
        {
          type: 'create-comment',
          id: 'open-comment',
          targetId: 'doc',
          anchor: { kind: 'file', fileOccurrence: 0 },
          body: 'Please double check this paragraph.',
        },
        options,
      )
    : undefined;
  const withSecond = withComment?.ok
    ? reduceDiffReviewState(
        withComment.value,
        {
          type: 'create-comment',
          id: 'resolved-comment',
          targetId: 'doc',
          anchor: { kind: 'file', fileOccurrence: 0 },
          body: 'The typo in the intro is fixed.',
        },
        options,
      )
    : undefined;
  const withResolved = withSecond?.ok
    ? reduceDiffReviewState(
        withSecond.value,
        { type: 'resolve-comment', id: 'resolved-comment' },
        options,
      )
    : undefined;
  let state = $state(withResolved?.ok ? withResolved.value : initial);
</script>

{#if state}
  <DiffReviewComments {state} onStateChange={(next) => (state = next)} />
{/if}
