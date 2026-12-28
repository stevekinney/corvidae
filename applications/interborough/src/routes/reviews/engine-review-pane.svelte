<script lang="ts">
  /**
   * One workflow review, open: what the workflow asks a person to look at (its artifact, by
   * section when it has them) and the decision, or, once it is decided, what was decided and by
   * whom. A review with sections is decided section by section in the decision form; one without
   * is the draft (with a copy button) over a note and "Send back" and "Approve" in the footer
   * (`workflow-review-bar.svelte`). Either needs `reviews:write` and holds its submit without it.
   */
  import { Badge, CopyButton, DescriptionList, RelativeTime } from '@lostgradient/cinder';

  import { REVIEWS_COPY } from '~/src/application/copy/reviews.ts';
  import type { EngineReview } from '~/src/lib/bureau-reviews.ts';
  import type { ScopeGate } from '~/src/lib/scopes.svelte.ts';
  import ArtifactView from './artifact-view.svelte';
  import ReviewDecisionForm, { type ReviewDecisionSubmission } from './review-decision-form.svelte';
  import WorkflowReviewBar from './workflow-review-bar.svelte';
  import {
    classifyArtifactValue,
    extractReviewMetadataEntries,
    extractReviewSections,
    humanizeKey,
  } from './review-domain.ts';
  import { decidedByName, resolutionLabel, reviewTitle } from './review-items.ts';
  import ReviewSource from './review-source.svelte';

  interface EngineReviewPaneProps {
    readonly review: EngineReview;
    /** Whether a decision on this review is being sent. */
    readonly submitting: boolean;
    /** `reviews:write` gate for the decision form; open when omitted. */
    readonly submitGate?: ScopeGate | undefined;
    /** Who the caller is, recorded as the reviewer of a decision made without the form. */
    readonly viewer?: string | undefined;
    readonly onSubmit: (reviewId: string, submission: ReviewDecisionSubmission) => void;
    /** The page's clock, in epoch milliseconds. */
    readonly now: number;
  }

  let { review, submitting, submitGate, viewer, onSubmit, now }: EngineReviewPaneProps = $props();

  const waiting = $derived(review.status === 'pending');
  const sections = $derived(extractReviewSections(review.artifact));
  /** The artifact as text for the Draft's copy button: a string as it is, anything else as JSON. */
  const draftText = $derived.by(() => {
    const artifact = review.artifact;
    if (artifact === undefined) return '';
    return typeof artifact === 'string' ? artifact : JSON.stringify(artifact, null, 2);
  });
  const metadataEntries = $derived(extractReviewMetadataEntries(review.artifact));
  const resolution = $derived(review.resolution);
  /**
   * The draft as a flat record, when every field holds one value (text, a number, yes or no): it is
   * drawn as plain rows inside the Draft block, with no inspector card inside the pane (row 25p).
   */
  const flatFields = $derived.by(() => {
    if (sections !== null && sections !== undefined) return undefined;
    const artifact = review.artifact;
    if (typeof artifact !== 'object' || artifact === null || Array.isArray(artifact)) {
      return undefined;
    }
    // A `{ markdown }`, `{ imageUrl }` or `{ htmlContent }` artifact is a document, not a record:
    // ArtifactView renders it, so its source is never shown as a field row.
    if (classifyArtifactValue(artifact).kind !== 'inspector') return undefined;
    const entries = Object.entries(artifact);
    if (entries.length === 0) return undefined;
    const flat = entries.every(
      ([, value]) =>
        typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean',
    );
    return flat
      ? entries.map(([key, value]) => ({ term: humanizeKey(key), definition: String(value) }))
      : undefined;
  });
  /** The heading, as the list row says it: the draft's own title when it has one (row 25o). */
  const heading = $derived(reviewTitle(review));
</script>

<div class="ib-review-detail" data-kind="engine-review" data-review={review.id}>
  <p class="ib-review-detail__eyebrow">{REVIEWS_COPY.workflowEyebrow}</p>
  <h2 class="ib-review-detail__question">{heading}</h2>
  <ReviewSource {review} {waiting} {now} />
  {#if review.message !== undefined}
    <!-- COR-2426, row 25o: what the workflow's author says to the reviewer. -->
    <p class="ib-review-detail__intro" data-testid="review-intro">{review.message}</p>
  {/if}

  {#if resolution !== undefined}
    <div class="ib-review-resolution" data-testid="review-resolution">
      <p class="ib-review-resolution__line">
        <Badge variant="neutral" size="sm">{resolutionLabel(review)}</Badge>
        <span>{REVIEWS_COPY.by} {decidedByName(resolution.decidedBy, viewer)}</span>
        <RelativeTime date={resolution.decidedAt} />
      </p>
      {#if resolution.reason !== undefined && resolution.reason !== ''}
        <p class="ib-review-resolution__reason">
          <span class="ib-review-resolution__label">{REVIEWS_COPY.reasonIs}</span>
          {resolution.reason}
        </p>
      {/if}
    </div>
  {/if}

  {#if sections && metadataEntries.length > 0}
    <!-- A review decided by section keeps what else its artifact says above the sections; a draft
         says it once, in the Draft block (row 25p). -->
    <DescriptionList
      variant="two-column"
      items={metadataEntries.map(([key, value]) => ({
        term: humanizeKey(key),
        definition: typeof value === 'string' ? value : JSON.stringify(value),
      }))}
    />
  {/if}

  {#if sections}
    <div class="weft-review-artifact-sections">
      {#each Object.entries(sections) as [key, value] (key)}
        <div class="weft-review-artifact-section">
          <h3 class="weft-review-artifact-section__title">{humanizeKey(key)}</h3>
          <ArtifactView {value} label={humanizeKey(key)} />
        </div>
      {/each}
    </div>
  {:else}
    <div class="ib-review-draft">
      <div class="ib-review-draft__title-row">
        <h3 class="ib-review-draft__title">{REVIEWS_COPY.workflow.draftLabel}</h3>
        {#if draftText !== ''}
          <CopyButton
            value={draftText}
            label={REVIEWS_COPY.workflow.copyDraft}
            copiedLabel={REVIEWS_COPY.workflow.draftCopied}
          />
        {/if}
      </div>
      {#if flatFields !== undefined}
        <!-- One flat block: the draft's fields as rows, no card inside the pane (row 25p). -->
        <DescriptionList variant="fields" items={flatFields} data-testid="review-draft-fields" />
      {:else}
        <ArtifactView value={review.artifact} label={REVIEWS_COPY.artifactLabel} />
      {/if}
    </div>
  {/if}

  {#if waiting}
    {#if sections}
      <div class="ib-review-detail__decision">
        <ReviewDecisionForm
          reviewId={review.id}
          sectionKeys={Object.keys(sections)}
          {submitting}
          {submitGate}
          onSubmit={(submission) => onSubmit(review.id, submission)}
        />
      </div>
    {:else}
      <WorkflowReviewBar
        reviewId={review.id}
        {submitting}
        {viewer}
        {submitGate}
        onSubmit={(submission) => onSubmit(review.id, submission)}
      />
    {/if}
  {/if}
</div>
