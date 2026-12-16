<script lang="ts">
  /*
   * The checks drawer (COR-259, COR-487). The checks themselves run for the whole page from here,
   * whether the drawer is open or not, so the app bar's issue count is always current; the drawer
   * only shows the report. It is not modal: choosing a finding selects its token and scene, and
   * the editor and preview stay in view beside it. Mounted once the draft controller exists, so
   * the session is built on the worker evaluator the page installs, never the in-thread fallback.
   */
  import { Drawer } from '@lostgradient/cinder';
  import { untrack } from 'svelte';

  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import { runChecks, ThemeChecksSession } from './theme-check-session.svelte.ts';
  import ThemeChecksPanel from './theme-checks-panel.svelte';
  import { defaultThemeEvaluator } from './theme-runtime-evaluator.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = { workbench: ThemeWorkbenchState; controller: ThemeBuilderController };
  let { workbench, controller }: Props = $props();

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
</script>

<Drawer
  bind:open={() => workbench.checksOpen, (next) => (workbench.checksOpen = next)}
  title="Checks"
  placement="right"
  size="md"
  modal={false}
  focusOnOpen
  triggerRef={trigger()}
>
  <ThemeChecksPanel {workbench} {controller} {evaluator} {session} />
</Drawer>
