<script lang="ts" module>
  import type { DiffReviewResult } from '../../diff-review-state/index.ts';
  import type { DiffReviewExportGate } from './diff-review-export-gate.ts';

  export type DiffReviewExportScope = 'all' | 'unresolved';

  export interface DiffReviewToolbarProps {
    filterQuery: string;
    onfilterchange: (query: string) => void;
    gate: DiffReviewExportGate;
    /** Builds the export string for the requested format/scope, without side effects. */
    ongetcontent: (
      format: 'markdown' | 'json',
      scope: DiffReviewExportScope,
    ) => DiffReviewResult<string>;
    onopendrafts: () => void;
  }
</script>

<script lang="ts">
  import { Button, Input, Select } from '@lostgradient/cinder';

  import { copyToClipboard } from '@lostgradient/foundation/utilities/clipboard.ts';
  import { buildDiffReviewDownload, triggerDiffReviewDownload } from './diff-review-download.ts';

  let { filterQuery, onfilterchange, gate, ongetcontent, onopendrafts }: DiffReviewToolbarProps =
    $props();

  const instanceId = $props.id();
  const filterId = `diff-review-toolbar-filter-${instanceId}`;
  const scopeId = `diff-review-toolbar-scope-${instanceId}`;
  const scopeOptions = [
    // Worded as exports, because the comments panel beside the toolbar has a filter that says
    // "All comments" and "Unresolved only"; two controls with one label read as one control.
    { value: 'all', label: 'Export all comments' },
    { value: 'unresolved', label: 'Export unresolved only' },
  ] satisfies { value: DiffReviewExportScope; label: string }[];
  let scope = $state<DiffReviewExportScope>('all');
  let announcement = $state('');
  let copyError = $state<string | null>(null);

  async function copyReview(): Promise<void> {
    copyError = null;
    const result = ongetcontent('markdown', scope);
    if (!result.ok) {
      copyError = result.error.message;
      return;
    }
    const succeeded = await copyToClipboard(result.value);
    if (succeeded) {
      announcement = 'Copied review to clipboard.';
    } else {
      copyError =
        'Unable to copy the review to the clipboard. Your review and any unsaved work are unaffected.';
    }
  }

  function download(format: 'markdown' | 'json'): void {
    const result = ongetcontent(format, scope);
    if (!result.ok) {
      copyError = result.error.message;
      return;
    }
    triggerDiffReviewDownload(buildDiffReviewDownload(format, result.value));
  }
</script>

<div class="diff-review-toolbar">
  <Input
    id={filterId}
    type="search"
    class="diff-review-toolbar-filter"
    label="Filter files by path"
    labelVisible={false}
    placeholder="Filter files"
    value={filterQuery}
    oninput={(event) => onfilterchange(event.currentTarget.value)}
  />

  <Select
    id={scopeId}
    class="diff-review-toolbar-scope"
    label="Export scope"
    labelVisible={false}
    options={scopeOptions}
    bind:value={scope}
  />

  {#if gate.blocked}
    <p class="diff-review-toolbar-gate" role="status">
      {gate.pendingCount} unsaved draft{gate.pendingCount === 1 ? '' : 's'} must be saved or discarded
      before export.
      <Button variant="secondary" size="sm" onclick={onopendrafts}>Review drafts</Button>
    </p>
  {:else}
    <Button variant="secondary" size="sm" onclick={copyReview}>Copy review</Button>
    <Button variant="secondary" size="sm" onclick={() => download('markdown')}>
      Download Markdown
    </Button>
    <Button variant="secondary" size="sm" onclick={() => download('json')}>Download JSON</Button>
  {/if}

  <div class="cinder-sr-only" role="status" aria-live="polite" aria-atomic="true">
    {announcement}
  </div>
  {#if copyError}
    <p class="diff-review-toolbar-error" role="alert">{copyError}</p>
  {/if}
</div>
