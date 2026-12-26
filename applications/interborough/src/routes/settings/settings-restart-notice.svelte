<script lang="ts" generics="Snapshot">
  /**
   * The restart notice every section of Settings shares (board SettingsShell, "General", and the
   * "same restart banner" rows of each section): a sticky warning banner that counts the saved
   * changes waiting for a restart and offers Revert and Restart now, the question before a restart
   * and its progress, and the banner that says the host is back. Restart now is never one click: it
   * asks first, naming the effect on running work. Below 640px the two buttons sit side by side
   * under the words, sized to their labels, each with a 44px touch target (COR-2511), and the question opens as a
   * bottom sheet (board ResponsiveAndDark, "Phone").
   *
   * The page owns the {@link HostRestartFlow} and the {@link SettingsRevert}, because it also
   * words each row from them (a reverted row, "In effect since"); this draws what they say. It
   * draws into the page grid's `banner` area (`settings-frame.svelte`).
   *
   * Settings › Plugins shares it: its waiting changes are plugins as well as settings, so `extra`
   * adds them to the count and the words and to what Revert undoes, `onRestart` replaces the plain
   * restart with the page's own (which writes the switches it holds first), and `back` words the
   * banner after the restart.
   */
  import { Banner, Button } from '@lostgradient/cinder';
  import { ChevronRight, RotateCw, TriangleAlert } from '@lucide/svelte';

  import { RESTART_COPY } from '~/src/application/copy/restart.ts';
  import { SETTINGS_COPY } from '~/src/application/copy/settings.ts';
  import type { HostRestartFlow } from '~/src/application/restart/host-restart-flow.svelte.ts';
  import RestartBackBanner from '~/src/application/restart/restart-back-banner.svelte';
  import RestartConfirmDialog from '~/src/application/restart/restart-confirm-dialog.svelte';
  import RestartDialog from '~/src/application/restart/restart-dialog.svelte';
  import type { SettingsSnapshot } from '~/src/lib/bureau-settings.ts';
  import { phoneViewport } from '~/src/lib/phone-viewport.svelte.ts';
  import { settingLabel } from './settings-controls.ts';
  import type { SettingsRevert } from './settings-revert.svelte.ts';

  interface Props {
    /** The settings that wait for a restart, in the order the page lists them. */
    keys: readonly string[];
    /** The settings the page holds now, which Revert puts the waiting keys back to the running value of. */
    snapshot: SettingsSnapshot;
    /** The restart: its phases, its refusal and its progress. */
    flow: HostRestartFlow<Snapshot>;
    /** Revert and its Undo. */
    revert: SettingsRevert;
    /** Whether a save is in flight, which holds Revert back so it does not race the save. */
    saving?: boolean;
    /** The style of Restart now in the wide notice; the compact phone notice always draws it primary. */
    restartVariant?: 'primary' | 'secondary';
    /** Changes that are not settings, such as the plugins waiting for a restart, in the words a person reads them by. */
    extra?:
      | {
          readonly labels: readonly string[];
          /** Puts them back; settled once they are. Left out where the caller may not. */
          readonly revert?: (() => Promise<void>) | undefined;
          /** Whether putting them back is under way. */
          readonly busy: boolean;
        }
      | undefined;
    /** Starts the restart in place of the plain one, which only asks the host to restart. */
    onRestart?: (() => void) | undefined;
    /** The words of the banner once the host is back, in place of the settings' own. */
    back?: { readonly title: string; readonly text: string } | undefined;
  }

  let {
    keys,
    snapshot,
    flow,
    revert,
    saving = false,
    restartVariant = 'secondary',
    extra,
    onRestart,
    back,
  }: Props = $props();

  /** Every change that waits, in the words a person reads them by: the settings, then the rest. */
  const labels = $derived([...keys.map(settingLabel), ...(extra?.labels ?? [])]);
  const busy = $derived(revert.busy || extra?.busy === true);
  /** How many of the waiting changes Revert puts back. */
  const revertible = $derived(
    extra !== undefined && extra.revert === undefined ? keys.length : labels.length,
  );

  async function revertAll(): Promise<void> {
    if (keys.length > 0) await revert.revert(keys, snapshot);
    await extra?.revert?.();
  }

  let confirming = $state(false);
  const refusalWords = $derived(
    flow.refusal === undefined || flow.refusal === 'save-failed'
      ? ''
      : RESTART_COPY.refusal[flow.refusal],
  );
  const copy = SETTINGS_COPY.general.restartBanner;
  // On a phone every section draws the same compact notice: one line, its two actions on one row
  // (Restart now the stronger), and the detail behind the line.
  const collapsedLayout = $derived(
    phoneViewport.current && flow.phase !== 'back' && flow.phase !== 'unconfirmed',
  );
  let detailsOpen = $state(false);
  $effect(() => {
    if (labels.length === 0 || flow.phase === 'back' || flow.phase === 'unconfirmed') {
      detailsOpen = false;
    }
  });

  let notice: HTMLDivElement | undefined = $state();
  let noticeHeight = $state(0);
  $effect(() => {
    const outlet = notice?.closest<HTMLElement>('.weft-shell-outlet');
    if (outlet === undefined || outlet === null) return;
    const scrollOutlet = outlet;
    const previous = outlet.style.scrollPaddingBlockStart;
    outlet.style.scrollPaddingBlockStart = `${collapsedLayout ? 0 : noticeHeight}px`;
    let frame = 0;
    function revealSetting(event: FocusEvent): void {
      if (!(event.target instanceof HTMLElement)) return;
      const target = event.target;
      const setting = target.closest('.weft-setting');
      if (setting === null || notice === undefined) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (document.activeElement !== target || notice === undefined) return;
        const outletBox = scrollOutlet.getBoundingClientRect();
        const noticeBottom = collapsedLayout
          ? outletBox.top
          : notice.getBoundingClientRect().bottom;
        const targetBox = target.getBoundingClientRect();
        const settingTop = setting.getBoundingClientRect().top;
        const desired = Math.min(0, settingTop - noticeBottom);
        const minimumScroll = Math.ceil(targetBox.bottom - outletBox.bottom);
        const maximumScroll = Math.floor(targetBox.top - noticeBottom);
        scrollOutlet.scrollBy({
          top: Math.min(maximumScroll, Math.max(Math.floor(desired), minimumScroll)),
        });
      });
    }
    outlet.addEventListener('focusin', revealSetting);
    return () => {
      outlet.removeEventListener('focusin', revealSetting);
      cancelAnimationFrame(frame);
      outlet.style.scrollPaddingBlockStart = previous;
    };
  });
</script>

{#snippet message()}
  {copy.detail(labels)}
  {#if refusalWords !== ''}
    <span data-testid="settings-restart-refused">{refusalWords}</span>
  {/if}
{/snippet}

{#snippet actions()}
  {#if revertible > 0}
    <Button
      variant="secondary"
      size="sm"
      disabled={flow.running || busy || saving}
      data-testid="settings-revert"
      onclick={() => void revertAll()}
    >
      {copy.revert(revertible)}
    </Button>
  {/if}
  <Button
    variant={collapsedLayout ? 'primary' : restartVariant}
    size="sm"
    disabled={flow.running || busy}
    onclick={() => (confirming = true)}
  >
    {#snippet leadingIcon()}<RotateCw size={14} aria-hidden="true" />{/snippet}
    {RESTART_COPY.confirm.confirm}
  </Button>
{/snippet}

{#if flow.phase === 'back' || flow.phase === 'unconfirmed' || labels.length > 0}
  <div
    bind:this={notice}
    bind:clientHeight={noticeHeight}
    class="weft-settings-restart"
    data-compact={collapsedLayout ? '' : undefined}
    data-testid="settings-banner"
  >
    {#if flow.phase === 'back'}
      <RestartBackBanner
        title={back?.title ?? RESTART_COPY.back.title}
        text={back?.text ?? RESTART_COPY.back.applied(flow.intent.changes)}
        onDismiss={() => flow.close()}
      />
    {:else if flow.phase === 'unconfirmed'}
      <Banner
        variant="warning"
        dismissible
        onDismiss={() => flow.close()}
        title={RESTART_COPY.unconfirmed.title}
        titleLayout="stacked"
        data-testid="settings-restart-unconfirmed"
      >
        {RESTART_COPY.unconfirmed.description}
      </Banner>
    {:else if collapsedLayout}
      <div class="weft-settings-restart__disclosure" data-testid="settings-restart-summary">
        <details bind:open={detailsOpen}>
          <summary>
            <ChevronRight
              class="weft-settings-restart__chevron"
              aria-hidden="true"
              size={14}
            />{copy.title(labels.length)}
          </summary>
          <p>{@render message()}</p>
        </details>
        <div class="weft-settings-restart__actions">{@render actions()}</div>
      </div>
    {:else}
      <Banner
        variant="warning"
        sticky
        dismissible={false}
        title={copy.title(labels.length)}
        titleLayout="stacked"
        data-testid="settings-restart-summary"
        {actions}
      >
        {#snippet icon()}<TriangleAlert size={16} aria-hidden="true" />{/snippet}
        {@render message()}
      </Banner>
    {/if}
  </div>
{/if}

<RestartConfirmDialog
  bind:open={confirming}
  changes={labels.length}
  onConfirm={() => (onRestart === undefined ? void flow.restart({ changes: labels }) : onRestart())}
/>
<RestartDialog {flow} />

<style>
  .weft-settings-restart {
    grid-area: banner;
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    min-inline-size: 0;
    margin-block-end: var(--cinder-space-4);
  }

  @media (max-width: 39.99rem) {
    .weft-settings-restart {
      /* The sticky Banner covers space-4 above itself. Add the missing space-1 to the mobile
         frame's space-3 row gap so the cover clears the Section selector at the top of the page. */
      margin-block-start: var(--cinder-space-1);
    }
  }

  /* The compact notice sits in a frame whose rows are space-2 apart on a phone; the space below it
     makes up the section gap the expanded notice has, so the next heading is never flush. */
  .weft-settings-restart[data-compact] {
    position: static;
    margin-block: 0 var(--cinder-space-2);
  }

  .weft-settings-restart__disclosure {
    padding: var(--cinder-space-2) var(--cinder-space-3);
    border-radius: var(--cinder-radius-md);
    color: var(--cinder-status-warning-text);
    background: var(--cinder-status-warning-background);
    font-size: var(--cinder-text-sm);
    overflow-wrap: anywhere;
  }

  .weft-settings-restart__disclosure summary {
    position: relative;
    display: flex;
    gap: var(--cinder-space-1-5);
    align-items: center;
    list-style: none;
    min-block-size: var(--cinder-space-6);
    cursor: pointer;
    font-weight: var(--cinder-font-semibold);
  }

  .weft-settings-restart__disclosure summary::-webkit-details-marker {
    display: none;
  }

  .weft-settings-restart__disclosure
    details[open]
    > summary
    > :global(.weft-settings-restart__chevron) {
    transform: rotate(90deg);
  }

  @media (pointer: coarse) {
    .weft-settings-restart__disclosure summary::after {
      position: absolute;
      inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));
      inset-inline: 0;
      content: '';
    }
  }

  .weft-settings-restart__disclosure p {
    margin: 0 0 var(--cinder-space-2);
  }

  .weft-settings-restart__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--cinder-space-2);
    padding-block-start: var(--cinder-space-2);
  }

  /* On a phone the two buttons are compact, sized to their labels and side by side under the words,
     because the notice does not ask the Banner to stack its actions (`stackActions` makes each a
     full-width bar). A Button reaches a 44px touch target through its own hit area on a touch
     screen, so its painted face stays compact. */
</style>
