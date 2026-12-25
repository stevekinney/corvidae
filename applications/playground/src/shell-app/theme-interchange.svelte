<script lang="ts">
  /*
   * The app bar's Import and Export actions (COR-486). Export is the page's primary action. Each
   * opens a dialog that is mounted only while open, so the export plan and the import preflight
   * cost nothing until asked for, and focus returns to the button that opened it.
   */
  import { Button } from '@lostgradient/cinder';

  import Download from '@lucide/svelte/icons/download';
  import Upload from '@lucide/svelte/icons/upload';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import ThemeExportDialog from './theme-export-dialog.svelte';
  import ThemeImportDialog from './theme-import-dialog.svelte';

  type Props = {
    /** Undefined before the page starts: both buttons stand disabled, so the bar keeps its shape. */
    controller?: ThemeBuilderController | undefined;
    /** Show the checks, for the export dialog's "Read them in Checks" and "Fix them in Checks". */
    onReviewChecks?: (() => void) | undefined;
    /** Whether the import dialog is open; the phone's More menu opens it too. */
    importing?: boolean;
  };
  let { controller, onReviewChecks, importing = $bindable(false) }: Props = $props();

  let exporting = $state(false);
  const hasTheme = $derived((controller?.draft ?? null) !== null);
  // An older theme that can't update can't be exported either: the notice's own action leads, and
  // Export still opens and says why.
  const exportBlocked = $derived(
    controller?.baseNotice?.kind === 'blocked' &&
      controller.baseNotice.themeId === controller.library.activeId,
  );
</script>

{#snippet importIcon()}
  <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}
{#snippet exportIcon()}
  <Download size={16} strokeWidth={1.75} aria-hidden="true" />
{/snippet}

<div class="interchange" role="group" aria-label="Import and export">
  <Button
    label="Import"
    leadingIcon={importIcon}
    variant="secondary"
    size="sm"
    disabled={!hasTheme}
    onclick={() => (importing = true)}
    class="interchange__import"
    data-testid="open-import"
  />
  <Button
    label="Export"
    leadingIcon={exportIcon}
    variant={exportBlocked ? 'secondary' : 'primary'}
    size="sm"
    disabled={!hasTheme}
    onclick={() => (exporting = true)}
    data-testid="open-export"
  />
</div>

{#if exporting && controller !== undefined}
  <ThemeExportDialog
    {controller}
    open={exporting}
    onClose={() => (exporting = false)}
    onReviewChecks={onReviewChecks === undefined
      ? undefined
      : () => {
          exporting = false;
          onReviewChecks();
        }}
  />
{/if}
{#if importing && controller !== undefined}
  <ThemeImportDialog {controller} open={importing} onClose={() => (importing = false)} />
{/if}

<style>
  .interchange {
    display: flex;
    gap: 8px;
  }
  /* A phone's app bar keeps one row: Import moves into its More menu. */
  @media (max-width: 767.98px) {
    .interchange :global(.interchange__import) {
      display: none;
    }
  }
</style>
