<script lang="ts">
  /*
   * The Export dialog (COR-486). It takes one snapshot of the committed revision when it
   * opens, checks it, and lists every format with what it is, whether it is available, and
   * why not. Each file can be downloaded or copied; a clipboard that fails downloads the file
   * instead. Opening it changes no draft and writes no history entry.
   */
  import { Button, Callout, Checkbox, Collapsible, Input, Modal } from '@lostgradient/cinder';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { copyOrDownload, downloadFile } from './theme-export-delivery.ts';
  import { planExports, type ExportArtifact } from './theme-export-plan.ts';
  import {
    snapshotIsCurrent,
    takeExportSnapshot,
    type ExportSnapshot,
  } from './theme-export-snapshot.ts';
  import { untrack } from 'svelte';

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
  /*
   * A rename makes the snapshot stale until its own re-check lands. The buttons stay live through
   * it, since a press during it waits for the re-check and delivers the renamed file; disabling
   * them between a press and its release swallowed the click.
   */
  const current = $derived(snapshot !== null && snapshotIsCurrent(snapshot, controller.draft));

  /*
   * A quiet refresh (after a rename) keeps the formats on screen while the new snapshot is
   * taken: replacing them with "Checking…" removed the button a person was clicking, since a
   * name typed and then a click on Download renames on the field's blur.
   */
  async function refresh(quiet = false): Promise<void> {
    const draft = controller.draft;
    if (draft === null) return;
    if (!quiet) {
      checking = true;
      status = 'Checking the theme before export.';
    }
    const taken = await takeExportSnapshot(draft, evaluator);
    snapshot = taken;
    checking = false;
    status = `Checked revision ${taken.revision}. Choose a format.`;
  }

  $effect(() => {
    if (open) {
      acknowledged = false;
      nameText = untrack(() => themeName);
      nameError = undefined;
      // Untracked: refresh reads the draft, and a rename here must not rerun the opening check.
      untrack(() => void refresh());
    } else {
      snapshot = null;
    }
  });

  /*
   * A commit that lands after Export opened (an Apply still settling when Export was chosen) is
   * checked too: the opening check took the revision before it. A rename takes its own quiet
   * snapshot, so nothing is checked again while one is in flight.
   */
  $effect(() => {
    if (!open || snapshot === null || checking || renaming !== null) return;
    const draft = controller.draft;
    if (draft === null || snapshotIsCurrent(snapshot, draft)) return;
    untrack(() => void refresh());
  });

  async function copy(kind: ExportArtifact['kind'], index: number): Promise<void> {
    const file = await settled(kind, index);
    if (file === undefined) return;
    const delivered = await copyOrDownload(file);
    status = delivered.message;
  }

  async function download(kind: ExportArtifact['kind'], index: number): Promise<void> {
    const file = await settled(kind, index);
    if (file !== undefined) status = downloadFile(file).message;
  }

  async function downloadAll(kind: ExportArtifact['kind']): Promise<void> {
    await rename();
    const artifact = plan?.artifacts.find((entry) => entry.kind === kind);
    if (artifact === undefined) return;
    for (const file of artifact.files) downloadFile(file);
    status = `Downloaded ${artifact.files.length} files.`;
  }

  const baseLine = $derived(
    snapshot === null
      ? ''
      : `Made from revision ${snapshot.revision} of “${snapshot.envelope.name}”, on Cinder ${snapshot.envelope.base.packageVersion}.`,
  );

  /*
   * The files are named after the theme, so Export asks for the name (UX audit C6: an edited
   * theme exported as "cinder-default-…" because nothing ever asked). Renaming here is the theme
   * menu's Rename; the snapshot is taken again so the files carry the new name.
   */
  const STARTING_NAME = 'Cinder default';
  let nameText = $state('');
  let nameError = $state<string | undefined>(undefined);
  const themeName = $derived(controller.draft?.envelope.name ?? '');

  /** The rename in flight, which a Download or Copy waits for so the file carries the new name. */
  let renaming = $state<Promise<void> | null>(null);

  function rename(): Promise<void> {
    renaming ??= (async () => {
      const id = controller.draft?.envelope.id;
      if (id === undefined || nameText.trim() === themeName) return;
      const result = controller.renameTheme(id, nameText);
      if (!result.ok) {
        nameError = result.message;
        return;
      }
      nameError = undefined;
      await refresh(true);
    })().finally(() => (renaming = null));
    return renaming;
  }

  /** The file at the same place once any rename has landed: its name may have changed. */
  async function settled(kind: ExportArtifact['kind'], index: number) {
    await rename();
    return plan?.artifacts.find((entry) => entry.kind === kind)?.files[index];
  }
</script>

<Modal {open} title="Export theme" onDismiss={onClose} describedById="theme-export-intro">
  <div class="export" data-testid="export-dialog">
    <p id="theme-export-intro" class="export__intro">
      To use your theme in an app, choose Download CSS. Keep the source file to open the theme here
      again later. Each file is made from the theme as it is now; after more changes, open Export
      again.
    </p>
    <form
      class="export__name"
      onsubmit={(event) => {
        event.preventDefault();
        void rename();
      }}
    >
      <Input
        id="theme-export-name"
        label="Theme name"
        description={themeName === STARTING_NAME
          ? 'The files are named after it. It is still called Cinder default; give it a name of your own.'
          : 'The files are named after it.'}
        autocomplete="off"
        value={nameText}
        {...nameError === undefined ? {} : { error: nameError }}
        onValueChange={(next) => {
          nameText = next;
          nameError = undefined;
        }}
        onblur={() => void rename()}
        data-testid="export-name"
      />
    </form>
    {#if checking || plan === null || snapshot === null}
      <p>Checking…</p>
    {:else}
      <!-- A rename's own re-check is not a change to warn about: the callout would push the
           buttons down between a press and its release. -->
      {#if !current && renaming === null}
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
          onCheckedChange={(next) => (acknowledged = next)}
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
            {#if artifact.kind === 'css' && artifact.blockedReason === null && artifact.files[0] !== undefined}
              <!-- The order is the whole instruction, so show it: Cinder first, then the theme. -->
              <!-- From JavaScript or from a stylesheet (UX audit C6: only the import showed). -->
              <p class="export__usage-label">From JavaScript:</p>
              <pre class="export__usage" data-testid="export-css-usage"><code
                  >import '@lostgradient/cinder';
import './{artifact.files[0].filename}';</code
                ></pre>
              <p class="export__usage-label">From a stylesheet:</p>
              <pre class="export__usage" data-testid="export-css-usage-stylesheet"><code
                  >@import '@lostgradient/cinder/<wbr />styles/<wbr />index.css';
@import './{artifact.files[0].filename}';</code
                ></pre>
              {#if (snapshot?.webFonts ?? []).length > 0}
                <p class="export__usage-label" data-testid="export-web-fonts">
                  The file starts by loading {(snapshot?.webFonts ?? []).join(', ')} from Google Fonts.
                </p>
              {/if}
            {/if}
            <Collapsible
              lazy
              variant="flat"
              trigger="Details"
              data-testid={`export-${artifact.kind}-details`}
            >
              {#snippet children()}
                <p class="export__detail">{artifact.description}</p>
              {/snippet}
            </Collapsible>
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
                disabled={!current && renaming === null}
                onclick={() => void downloadAll(artifact.kind)}
              />
            {/if}
            <ul class="export__files" aria-label={`${artifact.title} files`}>
              <!-- Keyed by place, not name: a rename keeps the button being clicked. -->
              {#each artifact.files as file, index (index)}
                <li>
                  <code>{file.filename}</code>
                  <Button
                    label={plain?.download ?? 'Download'}
                    variant={artifact.kind === 'css' ? 'primary' : 'secondary'}
                    size="sm"
                    disabled={!current && renaming === null}
                    aria-label={plain === null
                      ? `Download ${file.filename}`
                      : `${plain.download}, ${file.filename}`}
                    onclick={() => void download(artifact.kind, index)}
                  />
                  <Button
                    label="Copy"
                    variant="secondary"
                    size="sm"
                    disabled={!current && renaming === null}
                    aria-label={`Copy ${file.filename}`}
                    onclick={() => void copy(artifact.kind, index)}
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
        <Collapsible lazy variant="flat" trigger="Other formats" data-testid="export-other-formats">
          {#snippet children()}
            <ul class="export__list" aria-label="Other export formats">
              {#each others as artifact (artifact.kind)}
                {@render card(artifact)}
              {/each}
            </ul>
          {/snippet}
        </Collapsible>
      {/if}
      <p class="export__base" data-testid="export-base">
        {baseLine}
        <span class="export__digest">Base digest {snapshot.envelope.base.sourceDigest}</span>
      </p>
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
    /* A long path wraps rather than hiding past the edge on a phone: at a slash, where the
       markup offers a break, and anywhere only when a single part is wider than the box. */
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-inset);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
  }
  .export__intro,
  .export__usage-label {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  /* The digest is one long word: it breaks anywhere rather than running off the dialog. */
  .export__digest {
    display: block;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-code);
    overflow-wrap: anywhere;
  }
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
  /* The rows' own padding and hairline space them. */
  .export__list {
    gap: 0;
  }
  /* Flat rows split by a hairline, not cards inside the dialog (no boxes in boxes). */
  .export__item {
    display: grid;
    gap: 6px;
    padding-block: 12px;
  }
  .export__item + .export__item {
    border-block-start: 1px solid var(--cinder-border-muted);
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
