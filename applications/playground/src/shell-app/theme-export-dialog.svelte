<script lang="ts">
  /*
   * The Export dialog (COR-486). It takes one snapshot of the committed revision when it
   * opens, checks it, and lists every format with what it is, whether it is available, and
   * why not. Each file can be downloaded or copied; a clipboard that fails downloads the file
   * instead. Opening it changes no draft and writes no history entry.
   */
  import { Button, Callout, Checkbox, Collapsible, Modal } from '@lostgradient/cinder';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { copyOrDownload, downloadFile } from './theme-export-delivery.ts';
  import { planExports, type ExportArtifact } from './theme-export-plan.ts';
  import {
    snapshotIsCurrent,
    takeExportSnapshot,
    type ExportSnapshot,
  } from './theme-export-snapshot.ts';
  import { defaultThemeEvaluator } from './theme-runtime-evaluator.ts';

  type Props = {
    controller: ThemeBuilderController;
    open: boolean;
    onClose: () => void;
    /** Close Export and show the checks, so the items to acknowledge can be read first. */
    onReviewChecks?: (() => void) | undefined;
  };
  let { controller, open, onClose, onReviewChecks }: Props = $props();

  const evaluator = defaultThemeEvaluator();
  let snapshot = $state.raw<ExportSnapshot | null>(null);
  let acknowledged = $state(false);
  let status = $state('');
  let checking = $state(false);

  const plan = $derived(snapshot === null ? null : planExports(snapshot, acknowledged));
  /** The two files most people want, said plainly, with the button that downloads each. */
  function plainWords(kind: ExportArtifact['kind']): { lead: string; download: string } | null {
    if (kind === 'css')
      return {
        lead: 'The stylesheet that applies your theme. Load it after Cinder’s own stylesheet:',
        download: 'Download CSS',
      };
    if (kind === 'source')
      return {
        lead: 'Your theme as a file. Import it here later to carry on exactly where you left off.',
        download: 'Download source file',
      };
    return null;
  }

  /** CSS first, then the source file; every other format folds under "Other formats". */
  const PRIMARY_KINDS: readonly ExportArtifact['kind'][] = ['css', 'source'];
  const primary = $derived(
    PRIMARY_KINDS.flatMap((kind) => plan?.artifacts.filter((entry) => entry.kind === kind) ?? []),
  );
  const others = $derived(
    plan?.artifacts.filter((entry) => !PRIMARY_KINDS.includes(entry.kind)) ?? [],
  );
  const current = $derived(snapshot !== null && snapshotIsCurrent(snapshot, controller.draft));

  async function refresh(): Promise<void> {
    const draft = controller.draft;
    if (draft === null) return;
    checking = true;
    status = 'Checking the theme before export.';
    const taken = await takeExportSnapshot(draft, evaluator);
    snapshot = taken;
    checking = false;
    status = `Checked revision ${taken.revision}. Choose a format.`;
  }

  $effect(() => {
    if (open) {
      acknowledged = false;
      void refresh();
    } else {
      snapshot = null;
    }
  });

  async function copy(file: { filename: string; mime: string; text: string }): Promise<void> {
    const delivered = await copyOrDownload(file);
    status = delivered.message;
  }

  function download(file: { filename: string; mime: string; text: string }): void {
    status = downloadFile(file).message;
  }

  function downloadAll(artifact: ExportArtifact): void {
    for (const file of artifact.files) downloadFile(file);
    status = `Downloaded ${artifact.files.length} files.`;
  }

  const baseLine = $derived(
    snapshot === null
      ? ''
      : `Revision ${snapshot.revision} of “${snapshot.envelope.name}”, Cinder ${snapshot.envelope.base.packageVersion}, ${snapshot.envelope.base.sourceDigest}.`,
  );
</script>

<Modal {open} title="Export theme" onDismiss={onClose} describedById="theme-export-intro">
  <div class="export" data-testid="export-dialog">
    <p id="theme-export-intro" class="export__intro">
      To use your theme in an app, choose Download CSS. Keep the source file to open the theme here
      again later. Each file is made from the theme as it is now; after more changes, open Export
      again.
    </p>
    {#if checking || plan === null || snapshot === null}
      <p>Checking…</p>
    {:else}
      {#if !current}
        <Callout variant="warning" title="The draft changed">
          This snapshot is out of date. Close and reopen Export to check the current revision.
        </Callout>
      {/if}
      {#if snapshot.readiness === 'blocked-accessibility-errors'}
        <!-- Blocked is not a dead end: the errors are one step away, with a fix for most. -->
        <Callout variant="danger" title="Accessibility errors block the CSS files">
          <p class="export__callout-text">
            Fix them in Checks, where most have a suggested fix. The source file is still available
            below.
          </p>
          {#if onReviewChecks !== undefined}
            <Button
              label="Fix them in Checks"
              variant="primary"
              size="sm"
              onclick={onReviewChecks}
              data-testid="export-fix-in-checks"
            />
          {/if}
        </Callout>
      {/if}
      {#if plan.acknowledgeable > 0 && snapshot.readiness !== 'blocked-accessibility-errors'}
        <Checkbox
          id="theme-export-acknowledge"
          checked={acknowledged}
          label={`I have read the ${plan.acknowledgeable} ${plan.acknowledgeable === 1 ? 'item that needs' : 'items that need'} review`}
          description="Acknowledging releases the CSS and DTCG exports. It does not turn a finding into a pass."
          onValueChange={(next) => (acknowledged = next)}
        />
        {#if onReviewChecks !== undefined}
          <div class="export__review">
            <Button
              label="Read them in Checks"
              variant="secondary"
              size="sm"
              onclick={onReviewChecks}
              data-testid="export-review-checks"
            />
          </div>
        {/if}
      {/if}

      {#snippet card(artifact: ExportArtifact)}
        {@const plain = plainWords(artifact.kind)}
        <li class="export__item" data-testid={`export-${artifact.kind}`}>
          <h3>
            {artifact.title}
            {#if artifact.caveat !== null}
              <span class="export__caveat" data-testid={`export-${artifact.kind}-caveat`}>
                {artifact.caveat}
              </span>
            {/if}
          </h3>
          {#if plain === null}
            <p>{artifact.description}</p>
          {:else}
            <!-- What the file is for, in a sentence; the format's particulars fold away. -->
            <p>{plain.lead}</p>
            <Collapsible
              variant="flat"
              trigger="Details"
              data-testid={`export-${artifact.kind}-details`}
            >
              {#snippet children()}
                <p class="export__detail">{artifact.description}</p>
              {/snippet}
            </Collapsible>
          {/if}
          {#if artifact.kind === 'css' && artifact.blockedReason === null && artifact.files[0] !== undefined}
            <!-- The order is the whole instruction, so show it: Cinder first, then the theme. -->
            <pre class="export__usage" data-testid="export-css-usage"><code
                >import '@lostgradient/cinder';
import './{artifact.files[0].filename}';</code
              ></pre>
          {/if}
          {#if artifact.blockedReason !== null}
            <!-- The banner above already says why and leads to Checks; the card does not
                   repeat it. -->
            <p class="export__blocked" data-testid={`export-${artifact.kind}-blocked`}>
              {snapshot?.readiness === 'blocked-accessibility-errors'
                ? 'Unavailable until the accessibility errors are fixed.'
                : `Unavailable: ${artifact.blockedReason}`}
            </p>
          {:else}
            {#if artifact.files.length > 1}
              <Button
                label={`Download all ${artifact.files.length} files`}
                variant="secondary"
                size="sm"
                disabled={!current}
                onclick={() => downloadAll(artifact)}
              />
            {/if}
            <ul class="export__files" aria-label={`${artifact.title} files`}>
              {#each artifact.files as file (file.filename)}
                <li>
                  <code>{file.filename}</code>
                  <Button
                    label={plain?.download ?? 'Download'}
                    variant={artifact.kind === 'css' ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={!current}
                    aria-label={plain === null
                      ? `Download ${file.filename}`
                      : `${plain.download}, ${file.filename}`}
                    onclick={() => download(file)}
                  />
                  <Button
                    label="Copy"
                    variant="secondary"
                    size="sm"
                    disabled={!current}
                    aria-label={`Copy ${file.filename}`}
                    onclick={() => void copy(file)}
                  />
                </li>
              {/each}
            </ul>
          {/if}
        </li>
      {/snippet}
      <!-- The CSS file is what most people came for, and the source file brings the theme back
           here later; the other formats are for a specific toolchain, so they fold away. -->
      <ul class="export__list" aria-label="Export formats">
        {#each primary as artifact (artifact.kind)}
          {@render card(artifact)}
        {/each}
      </ul>
      {#if others.length > 0}
        <Collapsible variant="flat" trigger="Other formats" data-testid="export-other-formats">
          {#snippet children()}
            <ul class="export__list" aria-label="Other export formats">
              {#each others as artifact (artifact.kind)}
                {@render card(artifact)}
              {/each}
            </ul>
          {/snippet}
        </Collapsible>
      {/if}
      <p class="export__base" data-testid="export-base">{baseLine}</p>
    {/if}
  </div>
  {#snippet footer()}
    <!-- In the footer, a copy or download pressed far down the list is confirmed in view, and a
         message of any length moves none of the formats. -->
    <p class="export__status" role="status" data-testid="export-status">{status}</p>
    <Button label="Close" variant="secondary" onclick={onClose} />
  {/snippet}
</Modal>

<style>
  /* The foundation's 0.9em would put file names between two steps of the type scale. */
  code {
    font-size: var(--cinder-text-code);
  }
  .export {
    display: grid;
    gap: 12px;
    min-width: 0;
  }
  .export p,
  .export h3 {
    margin: 0;
  }
  .export__review {
    padding-inline-start: 1.5rem;
  }
  .export p.export__callout-text {
    margin-block-end: 8px;
  }
  .export__usage {
    margin: 0;
    padding: var(--cinder-space-2) var(--cinder-space-3);
    overflow-x: auto;
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-inset);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
  }
  .export__intro,
  .export__base,
  .export__status {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }
  /* Two lines held open: the dialog is centred, so a message that grew the footer would move
     the button just pressed. */
  .export__status {
    flex: 1 1 12rem;
    min-height: 2lh;
    margin: 0;
    line-height: 1.5;
  }
  .export__list,
  .export__files {
    display: grid;
    gap: 12px;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .export__item {
    display: grid;
    gap: 6px;
    padding: 12px;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
  }
  .export__item h3 {
    font-size: var(--cinder-text-md);
    font-weight: var(--cinder-font-semibold);
  }
  .export__caveat {
    margin-inline-start: 8px;
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-medium);
    color: var(--cinder-text-muted);
  }
  .export__detail {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .export__blocked {
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-sm);
  }
  .export__files {
    gap: 8px;
  }
  .export__files li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .export__files code {
    flex: 1 1 14rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
