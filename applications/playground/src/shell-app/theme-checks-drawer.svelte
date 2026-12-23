<script lang="ts">
  /*
   * The checks drawer (COR-259, COR-487). The checks themselves run for the whole page from here,
   * whether the drawer is open or not, so the app bar's issue count is always current; the drawer
   * only shows the report. Past phone widths it is not modal: choosing a finding selects its token and scene, and
   * the editor and preview stay in view beside it, because the drawer opens on the left, over the
   * token list, not over the editor column on the right (UX audit C5). Mounted once the draft controller exists, so
   * the session is built on the worker evaluator the page installs, never the in-thread fallback.
   */
  import { Drawer, type DrawerDetent } from '@lostgradient/cinder';
  import { untrack } from 'svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { runChecks, ThemeChecksSession } from './theme-check-session.svelte.ts';
  import ThemeChecksPanel from './theme-checks-panel.svelte';
  import { defaultThemeEvaluator } from './theme-runtime-evaluator.ts';
  import type { WorkbenchLayout } from './theme-workbench-layout.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    workbench: ThemeWorkbenchState;
    controller: ThemeBuilderController;
    layout: WorkbenchLayout;
  };
  let { workbench, controller, layout }: Props = $props();

  /*
   * Only the three-column layout keeps the editor clear of the drawer. In two columns the editor
   * sits under the preview, starting where the drawer covers it, and on a phone the drawer fills
   * the screen: there a finding shown in the editor closes the drawer, and on a phone the editor
   * sheet opens on the token (UX audit C5).
   */
  function shown(): void {
    if (layout === 'desktop') return;
    workbench.checksOpen = false;
    if (layout === 'mobile') workbench.openEditorSheet();
  }

  let detent = $state<DrawerDetent>('large');
  $effect(() => {
    if (!workbench.checksOpen) detent = 'large';
  });

  const evaluator = defaultThemeEvaluator();
  const session = new ThemeChecksSession(evaluator);
  // The workbench and controller are fixed for the drawer's life; the draft is read on each run.
  runChecks(
    session,
    untrack(() => workbench),
    () => controller.draft,
  );

  const trigger = (): HTMLElement | null =>
    typeof document === 'undefined'
      ? null
      : document.querySelector<HTMLElement>('[data-testid="open-checks"]');

  /*
   * The drawer opens below the app bar, so the save state and Export stay in view while the
   * checks say what to fix before exporting (owner decision, 2026-12-16). It follows the bar's
   * lower edge: on a phone, once the page has scrolled the bar away, the drawer reaches the top.
   */
  let barBottom = $state(0);
  $effect(() => {
    if (!workbench.checksOpen) return;
    const bar = document.querySelector<HTMLElement>('[aria-label="Theme builder toolbar"]');
    if (bar === null) return;
    const update = (): void => {
      barBottom = Math.max(0, Math.round(bar.getBoundingClientRect().bottom));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  });
</script>

<div class="checks-region" style:--_theme-checks-top={`${barBottom}px`}>
  <!-- On a phone it is the same bottom sheet as the editors, at full height and modal, so the
       page behind is locked and out of a screen reader's reach. -->
  {#if layout === 'mobile'}
    <Drawer
      bind:open={() => workbench.checksOpen, (next) => (workbench.checksOpen = next)}
      bind:detent
      detents={['medium', 'large']}
      title="Checks"
      placement="bottom"
      triggerRef={trigger()}
    >
      <ThemeChecksPanel {workbench} {controller} {evaluator} {session} onshown={shown} />
    </Drawer>
  {:else}
    <Drawer
      bind:open={() => workbench.checksOpen, (next) => (workbench.checksOpen = next)}
      title="Checks"
      placement="left"
      size={layout === 'desktop' ? 'sm' : 'md'}
      modal={false}
      focusOnOpen
      triggerRef={trigger()}
      class="theme-checks-drawer"
    >
      <ThemeChecksPanel {workbench} {controller} {evaluator} {session} onshown={shown} />
    </Drawer>
  {/if}
</div>

<style>
  .checks-region {
    display: contents;
  }
  /* The drawer's own region, which fills the screen by default, starts under the app bar. */
  .checks-region :global(.cinder-drawer.theme-checks-drawer) {
    top: var(--_theme-checks-top, 0px);
    height: calc(100dvh - var(--_theme-checks-top, 0px));
  }
</style>
