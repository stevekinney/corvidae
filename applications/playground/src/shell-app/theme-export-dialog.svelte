<script lang="ts">
  /*
   * The Export dialog (COR-486). It takes one snapshot of the committed revision when it
   * opens, checks it, and lists every format with what it is, whether it is available, and
   * why not. Each file can be downloaded or copied; a clipboard that fails downloads the file
   * instead. Opening it changes no draft and writes no history entry.
   */
  import {
    Button,
    Callout,
    Checkbox,
    Collapsible,
    CopyButton,
    Input,
    Modal,
  } from '@lostgradient/cinder';

  import { downloadIcon, reviewIcon } from './theme-action-icons.svelte';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import ThemeCodeText from './theme-code-text.svelte';
  import {
    copyOrDownload,
    downloadAfterFailedCopy,
    downloadFile,
  } from './theme-export-delivery.ts';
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
  /** How long what a copy or a download did stays over the list. */
  const STATUS_MILLISECONDS = 6000;
  let snapshot = $state.raw<ExportSnapshot | null>(null);
  let acknowledged = $state(false);
  let status = $state('');
  let checking = $state(false);

  const plan = $derived(snapshot === null ? null : planExports(snapshot, acknowledged));
  /** The two files most people want, said plainly, with the button that downloads each. */
  function plainWords(kind: ExportArtifact['kind']): { lead: string; download: string } | null {
    if (kind === 'css')
      return {
        lead: 'The stylesheet that applies your theme. Load it after Cinder’s own.',
        download: 'Download CSS',
      };
    if (kind === 'source')
      return {
        lead: 'Your theme as a file. Import it here later to carry on where you left off.',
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
    if (!quiet) checking = true;
    status = '';
    const taken = await takeExportSnapshot(draft, evaluator);
    snapshot = taken;
    checking = false;
  }

  $effect(() => {
    if (status === '') return;
    const timer = setTimeout(() => (status = ''), STATUS_MILLISECONDS);
    return () => clearTimeout(timer);
  });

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

  /** The text each Copy button was given when it was pressed. */
  const pressedTexts = new Map<string, string>();

  /**
   * CopyButton has copied the text it was given, and says so where it was pressed: nothing to add.
   * A name typed just before the press is applied after it, so a file that has changed since the
   * press is copied again. The clipboard may take longer than the rename, so the texts are
   * compared rather than asking whether a rename is still running.
   */
  async function copied(kind: ExportArtifact['kind'], index: number): Promise<void> {
    status = '';
    const file = await settled(kind, index);
    if (file === undefined || file.text === pressedTexts.get(`${kind} ${index}`)) return;
    const delivered = await copyOrDownload(file);
    if (delivered.method === 'downloaded') status = delivered.message;
  }

  async function copyFailed(kind: ExportArtifact['kind'], index: number): Promise<void> {
    const file = await settled(kind, index);
    if (file !== undefined) status = downloadAfterFailedCopy(file).message;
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

<Modal {open} title="Export theme" onDismiss={onClose}>
  <div class="export" data-testid="export-dialog">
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
      <p role="status">Checking the theme…</p>
    {:else}
      <!-- A rename's own re-check is not a change to warn about: the callout would push the
           buttons down between a press and its release. -->
      {#if !current && renaming === null}
        <Callout variant="warning" title="The draft changed">
          These files are from before the last change. Close Export and open it again.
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
              leadingIcon={reviewIcon}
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
          description="This unlocks the CSS and design token files. It does not turn a finding into a pass."
          onCheckedChange={(next) => (acknowledged = next)}
        />
        {#if onReviewChecks !== undefined}
          <div class="export__review">
            <Button
              label="Read them in Checks"
              leadingIcon={reviewIcon}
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
        {@const detail = plain === null ? artifact.detail : artifact.description}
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
            <p><ThemeCodeText text={artifact.description} /></p>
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
                class="export__download-all"
                leadingIcon={downloadIcon}
                disabled={!current && renaming === null}
                onclick={() => void downloadAll(artifact.kind)}
              />
            {/if}
            <ul class="export__files" aria-label={`${artifact.title} files`}>
              <!-- Keyed by place, not name: a rename keeps the button being clicked. -->
              {#each artifact.files as file, index (index)}
                <li>
                  <!-- Files that differ only by a word in a long name are told apart by that word. -->
                  {#if file.label === undefined}
                    <code>{file.filename}</code>
                  {:else}
                    <span class="export__file-label">{file.label}</span>
                  {/if}
                  <span class="export__file-actions">
                    {#if plain === null}
                      <Button
                        iconOnly
                        variant="ghost"
                        size="sm"
                        class="export__download"
                        disabled={!current && renaming === null}
                        aria-label={`Download ${file.filename}`}
                        title={`Download ${file.filename}`}
                        onclick={() => void download(artifact.kind, index)}
                      >
                        {@render downloadIcon()}
                      </Button>
                    {:else}
                      <Button
                        label={plain.download}
                        leadingIcon={downloadIcon}
                        variant={artifact.kind === 'css' ? 'primary' : 'secondary'}
                        size="sm"
                        disabled={!current && renaming === null}
                        aria-label={`${plain.download}, ${file.filename}`}
                        onclick={() => void download(artifact.kind, index)}
                      />
                    {/if}
                    <CopyButton
                      value={file.text}
                      label={`Copy ${file.filename}`}
                      copiedLabel={`Copied ${file.filename}`}
                      disabled={!current && renaming === null}
                      onclickcapture={() =>
                        pressedTexts.set(`${artifact.kind} ${index}`, file.text)}
                      onCopiedChange={(done) => {
                        if (done) void copied(artifact.kind, index);
                      }}
                      onError={() => void copyFailed(artifact.kind, index)}
                    />
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
          {#if detail !== undefined}
            <Collapsible
              lazy
              variant="flat"
              trigger="Details"
              data-testid={`export-${artifact.kind}-details`}
            >
              {#snippet children()}
                <p class="export__detail"><ThemeCodeText text={detail} /></p>
              {/snippet}
            </Collapsible>
          {/if}
        </li>
      {/snippet}
      <!-- The CSS file is what most people came for, and the source file brings the theme back
           here later; the other formats are for a specific toolchain, so they fold away. -->
      <ul class="export__list" aria-label="Export formats" data-testid="export-formats">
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
    {/if}
    <!-- Over the foot of the list for a few seconds, so a copy or download pressed anywhere in it
         is confirmed in view, and the message takes no room and moves nothing. -->
    <div class="export__status" role="status" data-testid="export-status">
      {#if status !== ''}<p>{status}</p>{/if}
    </div>
  </div>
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
  .export__usage-label {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  .export__status {
    position: sticky;
    inset-block-end: 0;
    z-index: 1;
    block-size: 0;
  }
  .export__status p {
    position: absolute;
    inset-block-end: 0;
    inset-inline: 0;
    padding: var(--cinder-space-2) var(--cinder-space-3);
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface-raised);
    box-shadow: var(--cinder-shadow-md);
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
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
  /* "Other formats" is one more row of the list: the same hairline, without the grid's gap. */
  .export__list + :global([data-testid='export-other-formats']) {
    margin-block-start: -12px;
    border-block-start: 1px solid var(--cinder-border-muted);
    padding-block-start: var(--cinder-space-1);
  }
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
  /* Download and copy move to the next line together, never copy alone. */
  .export__file-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .export__files code,
  .export__file-label {
    flex: 1 1 12rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* Download sits beside Cinder's copy button, a bare icon at rest, and matches it. */
  .export__files :global(.export__download:not(:hover, :active)) {
    border-color: transparent;
    background: transparent;
    color: var(--cinder-text-default);
  }
  .export__files :global(.export__download svg) {
    inline-size: 1rem;
    block-size: 1rem;
  }
  .export__item > :global(.export__download-all) {
    justify-self: start;
  }
</style>
