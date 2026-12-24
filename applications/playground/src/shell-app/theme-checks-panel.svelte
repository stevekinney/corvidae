<script lang="ts">
  /*
   * The checks panel (COR-259): the accessibility report for the committed revision. The result
   * leads, with its icon and how many there are; then come the things to fix, each with the two
   * colors drawn. Suggestions (by rule), what passed and what the checks cover fold away under
   * them. Scoped wording only. It never says "Accessible" or "certified": it says what was checked
   * (the color pairs of the example scenes, in every context) and what was not.
   *
   * Background revalidation never moves focus. The aggregate result is announced once, after a
   * committed change, through a polite live region. A report for an older revision is shown as
   * out of date and can never read as a Pass.
   */
  import { Button, Collapsible, Select } from '@lostgradient/cinder';
  import CircleCheck from '@lucide/svelte/icons/circle-check';
  import Eye from '@lucide/svelte/icons/eye';
  import History from '@lucide/svelte/icons/history';
  import Lightbulb from '@lucide/svelte/icons/lightbulb';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import OctagonAlert from '@lucide/svelte/icons/octagon-alert';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import { tick, untrack } from 'svelte';

  import { undoIcon } from './theme-action-icons.svelte';
  import {
    acrossMotionKey,
    clusterByToken,
    describeContexts,
    distinctOutcome,
    groupAcrossMotion,
    type FindingGroup,
  } from './theme-check-grouping.ts';
  import { themePreviewSceneById } from './theme-preview-scenes.ts';
  import type { OutputGamut } from './theme-chroma-grid.ts';
  import {
    allRecords,
    countReport,
    exportReadiness,
    isReportCurrent,
    reportFindings,
  } from './theme-check-engine.ts';
  import ThemeCheckFinding from './theme-check-finding.svelte';
  import {
    aggregateAnnouncement,
    runChecks,
    ThemeChecksSession,
  } from './theme-check-session.svelte.ts';
  import { SEVERITIES, type ReportRecord, type Severity } from './theme-check-types.ts';
  import type { ThemeBuilderController } from './theme-builder-controller.svelte.ts';
  import type { ThemeEvaluator } from './theme-draft-evaluation.ts';
  import {
    THEME_PREVIEW_COLOR_MODES,
    THEME_PREVIEW_MOTIONS,
    type ThemePreviewColorMode,
    type ThemePreviewMotion,
  } from './theme-preview-message.ts';
  import ThemeRemediationControl from './theme-remediation-control.svelte';
  import { diagnosticSubject, findingSubject } from './theme-remediation-subject.ts';
  import { ruleById } from './theme-check-rules.ts';
  import { defaultThemeEvaluator } from './theme-runtime-evaluator.ts';
  import type { ThemeWorkbenchState } from './theme-workbench-state.svelte.ts';

  type Props = {
    workbench: ThemeWorkbenchState;
    controller?: ThemeBuilderController;
    /** Supplies the evaluations; the real runtime unless a test passes another. */
    evaluator?: ThemeEvaluator;
    /**
     * A session the page already runs with `runChecks`, so the panel can mount and unmount (in
     * the checks drawer) without restarting the checks. Without it the panel runs its own.
     */
    session?: ThemeChecksSession;
    /** After a finding is shown: on a phone the drawer closes so the editor sheet can open. */
    onshown?: () => void;
  };
  let {
    workbench,
    controller,
    evaluator = defaultThemeEvaluator(),
    session: sharedSession,
    onshown,
  }: Props = $props();

  /** The evaluation target fixes are computed for; sRGB unless the author picks Display P3. */
  let gamut = $state<OutputGamut>('srgb');

  const session = untrack(() => sharedSession) ?? new ThemeChecksSession(untrack(() => evaluator));
  if (untrack(() => sharedSession) === undefined) {
    runChecks(
      session,
      untrack(() => workbench),
      () => controller?.draft ?? null,
    );
  }

  const SEVERITY_TITLES: Record<Severity, string> = {
    'invalid-source': 'Invalid values',
    'accessibility-error': 'Too faint to read',
    'needs-review': 'Needs review',
    advisory: 'Suggestions',
  };
  const SEVERITY_ICONS = {
    'invalid-source': OctagonAlert,
    'accessibility-error': TriangleAlert,
    'needs-review': Eye,
    advisory: Lightbulb,
  } as const;

  /** The suggestion rules opened: their findings render only then. There are many, and none holds an export. */
  let openRules = $state<Record<string, boolean>>({});

  const draft = $derived(controller?.draft ?? null);
  const report = $derived(session.report);
  const current = $derived(
    isReportCurrent(report, draft?.envelope.id ?? null, draft?.revision ?? null),
  );
  const counts = $derived(report === null ? null : countReport(report));
  const findings = $derived(report === null ? [] : reportFindings(report));
  const readiness = $derived(exportReadiness(report, current, session.running));
  // A finding that holds in every motion setting is one problem, listed once with its contexts.
  const grouped = $derived(
    SEVERITIES.map((severity) => ({
      severity,
      items: groupAcrossMotion(findings.filter((finding) => finding.severity === severity)),
    })).filter((group) => group.items.length > 0),
  );
  const records = $derived(report === null ? [] : allRecords(report));
  const passed = $derived(distinctOutcome(records, 'pass'));
  const itemsOf = (severity: Severity): FindingGroup[] =>
    grouped.find((group) => group.severity === severity)?.items ?? [];
  const toFix = $derived(grouped.filter((group) => group.severity !== 'advisory'));
  /** Items of one rule together, in the order the rules first appear. */
  function byRule(items: readonly FindingGroup[]): Array<{ title: string; items: FindingGroup[] }> {
    const rules = new Map<string, FindingGroup[]>();
    for (const item of items) {
      const { title } = ruleById(item.record.ruleId);
      rules.set(title, [...(rules.get(title) ?? []), item]);
    }
    return [...rules].map(([title, ruleItems]) => ({ title, items: ruleItems }));
  }
  const suggestions = $derived(byRule(itemsOf('advisory')));
  /** What passed, one line a rule, each check counted once across motion settings. */
  const passedByRule = $derived.by(() => {
    const rules = new Map<string, Set<string>>();
    for (const record of records) {
      if (record.severity !== null || record.outcome !== 'pass') continue;
      const { title } = ruleById(record.ruleId);
      rules.set(title, (rules.get(title) ?? new Set()).add(acrossMotionKey(record)));
    }
    return [...rules].map(([title, keys]) => ({ title, count: keys.size }));
  });
  const exempt = $derived(distinctOutcome(records, 'exempt'));
  /** The summary counts what the list shows; source diagnostics are listed one by one. */
  const shownCounts = $derived(
    Object.fromEntries(
      SEVERITIES.map((severity) => [
        severity,
        severity === 'invalid-source'
          ? (counts?.['invalid-source'] ?? 0)
          : (grouped.find((group) => group.severity === severity)?.items.length ?? 0),
      ]),
    ) as Record<Severity, number>,
  );

  type Result = { title: string; text: string; tone: string; icon: typeof CircleCheck };
  const pairs = (count: number): string => `${count} color ${count === 1 ? 'pair' : 'pairs'}`;
  const RESULTS: Record<typeof readiness, Result> = $derived({
    checking: {
      title: 'Checking your theme',
      text: 'Measuring every color pair in light and dark mode.',
      tone: 'neutral',
      icon: LoaderCircle,
    },
    stale: {
      title: 'Out of date',
      text: 'The theme changed after these results.',
      tone: 'neutral',
      icon: History,
    },
    'blocked-invalid-source': {
      title: 'Some values are not valid',
      text: 'Fix them first. The rest of the theme cannot be checked, or exported, until then.',
      tone: 'danger',
      icon: OctagonAlert,
    },
    'blocked-accessibility-errors': {
      // The list right below is headed with what is wrong and how many; this says what it means.
      title: 'Fix these before you export the CSS',
      text: 'You can export the source file any time.',
      tone: 'danger',
      icon: TriangleAlert,
    },
    'needs-review': {
      title: `${pairs(shownCounts['needs-review'])} to look at`,
      text: 'The checks could not measure these, usually because a color is see-through. Look at each one before you export the CSS.',
      tone: 'warning',
      icon: Eye,
    },
    ready: {
      title: 'Ready to export',
      text: 'Every checked color reads clearly in light and dark mode. The checks cover the example scenes, not every page you might build.',
      tone: 'success',
      icon: CircleCheck,
    },
  });
  const result = $derived(RESULTS[readiness]);

  function show(record: ReportRecord): void {
    const path = record.tokenPaths[0];
    if (path !== undefined) workbench.selectToken(path);
    const [colorMode, motion] = record.context.split('/');
    if (
      THEME_PREVIEW_COLOR_MODES.includes(colorMode as ThemePreviewColorMode) &&
      THEME_PREVIEW_MOTIONS.includes(motion as ThemePreviewMotion)
    ) {
      workbench.setContext({
        colorMode: colorMode as ThemePreviewColorMode,
        motion: motion as ThemePreviewMotion,
      });
    }
    const scene = record.scenes[0];
    if (scene !== undefined) workbench.selectScene(scene.sceneId);
    // The button keeps focus; the selection is reported once, politely.
    // Said in words, as the list names them: never a raw context or scene id.
    const sceneTitle =
      scene === undefined ? undefined : themePreviewSceneById(scene.sceneId)?.title;
    session.announcement = `Showing ${record.tokenPaths[0] ?? 'the affected tokens'} in the editor, ${describeContexts([record.context])}${sceneTitle === undefined ? '' : `, previewing ${sceneTitle}`}.`;
    onshown?.();
  }

  // --- navigation and focus ---------------------------------------------------------------

  let root: HTMLElement | undefined = $state();
  let statusLine: HTMLElement | undefined = $state();

  /** The finding ids that render, in reading order. */
  const renderedIds = (): string[] =>
    [
      ...toFix.flatMap((group) => clusterByToken(group.items).map(({ lead }) => lead)),
      ...suggestions.filter((rule) => openRules[rule.title] === true).flatMap((rule) => rule.items),
    ].map((item) => item.record.id);

  const findingElement = (id: string): HTMLElement | null =>
    [...(root?.querySelectorAll<HTMLElement>('[data-finding-id]') ?? [])].find(
      (node) => node.dataset['findingId'] === id,
    ) ?? null;

  /** Set only by Apply or Undo, so background revalidation can never move focus. */
  let pendingFocus = $state.raw<{
    id: string;
    order: readonly string[];
    revision: number;
    message: string;
  } | null>(null);
  let lastFix = $state.raw<{ id: string } | null>(null);

  function requestFocus(id: string, message: string, order: readonly string[]): void {
    pendingFocus = { id, order, revision: controller?.draft?.revision ?? 0, message };
  }

  function fixed(id: string, message: string): void {
    lastFix = { id };
    requestFocus(id, message, renderedIds());
  }

  const undoable = $derived(
    lastFix !== null &&
      controller !== undefined &&
      controller.history?.entries[controller.history.cursor - 1]?.kind === 'remediation',
  );

  async function undoFix(): Promise<void> {
    const target = lastFix;
    if (controller === undefined || target === null) return;
    const label = controller.undoLabel ?? 'the fix';
    const outcome = await controller.undo();
    lastFix = null;
    if (outcome.ok) requestFocus(target.id, `Undid ${label}.`, [target.id]);
  }

  // Once the report for the fixed (or restored) revision lands, focus the finding it was
  // about if it is still there, otherwise the next unresolved one, otherwise the status line.
  $effect(() => {
    const request = pendingFocus;
    if (request === null || !current || report === null) return;
    if (report.stamp.sourceRevision < request.revision) return;
    const ids = untrack(renderedIds);
    const landed = report;
    void (async () => {
      await tick();
      const index = request.order.indexOf(request.id);
      const after = request.order.slice(index + 1);
      const before = request.order.slice(0, Math.max(0, index)).toReversed();
      const target = [request.id, ...after, ...before].find((id) => ids.includes(id));
      const node = target === undefined ? statusLine : findingElement(target);
      node?.focus();
      session.announcement = `${request.message} ${aggregateAnnouncement(landed)}`;
    })();
    pendingFocus = null;
  });
</script>

{#snippet remediation(record: ReportRecord)}
  {#if controller !== undefined}
    <ThemeRemediationControl
      {controller}
      subject={findingSubject(controller, record, ruleById(record.ruleId).title, evaluator, gamut)}
      inputsKey={gamut}
      onfixed={fixed}
    />
  {/if}
{/snippet}

<div
  class="panel"
  data-testid="checks-panel"
  data-readiness={readiness}
  aria-busy={!current}
  bind:this={root}
>
  <div
    class="result"
    data-tone={result.tone}
    data-testid="checks-status"
    tabindex="-1"
    bind:this={statusLine}
  >
    <result.icon size={20} strokeWidth={2} aria-hidden="true" />
    <div class="result__words">
      <p class="result__title">{result.title}</p>
      <p>{result.text}</p>
    </div>
  </div>
  <div class="sr-only" role="status" aria-live="polite" data-testid="checks-announcer">
    {session.announcement}
  </div>

  {#if report !== null}
    {#if undoable}
      <div>
        <Button
          label="Undo last fix"
          leadingIcon={undoIcon}
          variant="secondary"
          size="sm"
          aria-label={`Undo last fix: ${controller?.undoLabel ?? ''}`}
          onclick={() => void undoFix()}
        />
      </div>
    {/if}

    {#if report.sourceValidity.status === 'invalid'}
      <section class="group" data-tone="danger" aria-labelledby="checks-invalid-heading">
        <h3 id="checks-invalid-heading" tabindex="-1">
          <OctagonAlert size={16} strokeWidth={2} aria-hidden="true" />
          {SEVERITY_TITLES['invalid-source']}
        </h3>
        <ul class="list">
          {#each report.sourceValidity.diagnostics as diagnostic (`${diagnostic.context}:${diagnostic.path}:${diagnostic.message}`)}
            <li class="invalid">
              <p>
                <code>{diagnostic.path}</code>
                <span class="muted">{describeContexts([diagnostic.context])}</span>
              </p>
              <p>{diagnostic.message}</p>
              {#if controller !== undefined}
                <ThemeRemediationControl
                  {controller}
                  subject={diagnosticSubject(controller, diagnostic, evaluator)}
                  inputsKey="source"
                  onfixed={fixed}
                />
              {/if}
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#each toFix as group (group.severity)}
      {@const Icon = SEVERITY_ICONS[group.severity]}
      <section
        class="group"
        data-tone={group.severity === 'needs-review' ? 'warning' : 'danger'}
        data-testid={`group-${group.severity}`}
        aria-labelledby={`checks-${group.severity}-heading`}
      >
        <h3 id={`checks-${group.severity}-heading`}>
          <Icon size={16} strokeWidth={2} aria-hidden="true" />
          <span data-testid={`count-${group.severity}`}
            >{SEVERITY_TITLES[group.severity]} ({group.items.length})</span
          >
        </h3>
        {#if group.severity !== 'needs-review'}
          <!-- Beside the fixes it applies to, and only when there is something to fix. -->
          <Select
            id="checks-fix-gamut"
            label="Colors a fix may use"
            options={[
              { value: 'srgb', label: 'sRGB, for every screen' },
              { value: 'display-p3', label: 'Display P3, for wide-color screens' },
            ]}
            value={gamut}
            onchange={(event) => (gamut = event.currentTarget.value as OutputGamut)}
          />
        {/if}
        <ul class="list">
          {#each clusterByToken(group.items) as { lead, others } (lead.record.id)}
            <ThemeCheckFinding
              record={lead.record}
              contexts={lead.contexts}
              others={others.map((other) => other.record)}
              onshow={show}
              actions={remediation}
            />
          {/each}
        </ul>
      </section>
    {/each}

    <div class="more">
      {#if suggestions.length > 0}
        <Collapsible
          lazy
          variant="flat"
          animated={false}
          trigger={`Suggestions (${shownCounts.advisory})`}
          data-testid="group-advisory"
        >
          <p class="muted">From Cinder’s own guidelines. They never hold an export.</p>
          {#each suggestions as rule (rule.title)}
            <Collapsible
              lazy
              variant="flat"
              animated={false}
              bind:open={
                () => openRules[rule.title] ?? false, (open) => (openRules[rule.title] = open)
              }
              labelClass="more__rule"
              trigger={`${rule.title} (${rule.items.length})`}
              data-testid="suggestion-rule"
            >
              {#if openRules[rule.title]}
                <ul class="list">
                  {#each rule.items as item (item.record.id)}
                    <ThemeCheckFinding
                      record={item.record}
                      contexts={item.contexts}
                      titled={false}
                      onshow={show}
                      actions={remediation}
                    />
                  {/each}
                </ul>
              {/if}
            </Collapsible>
          {/each}
        </Collapsible>
      {/if}
      {#if passedByRule.length > 0}
        <Collapsible
          lazy
          variant="flat"
          animated={false}
          trigger={`Passed (${passed})`}
          data-testid="checks-passed"
        >
          <ul class="passed">
            {#each passedByRule as rule (rule.title)}
              <li>
                <CircleCheck size={16} strokeWidth={2} aria-hidden="true" />
                <span>{rule.title}</span>
                <span class="passed__count">{rule.count}</span>
              </li>
            {/each}
          </ul>
        </Collapsible>
      {/if}
      <Collapsible
        lazy
        variant="flat"
        animated={false}
        trigger="What the checks cover"
        data-testid="checks-scope"
      >
        <p>
          Every color pair in the example scenes, in light and dark mode and with every motion
          setting.{#if exempt > 0}
            Another {exempt} pairs, such as disabled controls, have no minimum to meet.{/if}
        </p>
        <p class="more__label">Test these yourself:</p>
        <ul class="untested">
          {#each report.untested as area (area)}
            <li>{area}</li>
          {/each}
        </ul>
      </Collapsible>
    </div>
  {/if}
</div>

<style>
  .panel {
    display: grid;
    gap: 16px;
    min-width: 0;
  }
  p,
  h3 {
    margin: 0;
  }
  code {
    font-size: var(--cinder-text-code);
    overflow-wrap: anywhere;
  }
  .muted {
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  /* The result: a status surface, so a tint and an icon, never a stripe down its edge. */
  .result {
    display: flex;
    align-items: start;
    gap: 12px;
    padding: 12px;
    border-radius: var(--cinder-radius-md);
    background: var(--cinder-surface-inset);
    font-size: var(--cinder-text-sm);
  }
  .result[data-tone='success'] {
    background: var(--cinder-status-success-background);
  }
  .result[data-tone='warning'] {
    background: var(--cinder-status-warning-background);
  }
  .result[data-tone='danger'] {
    background: var(--cinder-status-danger-background);
  }
  .result > :global(svg) {
    flex: none;
  }
  [data-tone='success'] > :global(svg),
  .passed :global(svg) {
    color: var(--cinder-status-success-text);
  }
  [data-tone='warning'] > :global(svg),
  [data-tone='warning'] > h3 :global(svg) {
    color: var(--cinder-status-warning-text);
  }
  [data-tone='danger'] > :global(svg),
  [data-tone='danger'] > h3 :global(svg) {
    color: var(--cinder-status-danger-text);
  }
  .result__words {
    display: grid;
    gap: 2px;
    min-width: 0;
  }
  .result__title {
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
  }
  .result:focus-visible,
  #checks-invalid-heading:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow:
      0 0 0 var(--cinder-ring-offset) var(--cinder-ring-offset-color),
      0 0 0 calc(var(--cinder-ring-offset) + var(--cinder-ring-width)) var(--cinder-ring-color);
  }
  @media (forced-colors: active) {
    .result {
      border: 1px solid CanvasText;
    }
    .result:focus-visible,
    #checks-invalid-heading:focus-visible {
      outline: var(--cinder-ring-width) solid Highlight;
      outline-offset: 3px;
    }
  }
  .group {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  h3 {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
  }
  .list,
  .passed {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .invalid {
    display: grid;
    gap: 6px;
    padding-block: 12px;
    border-block-start: 1px solid var(--cinder-border-muted);
    font-size: var(--cinder-text-sm);
  }
  .more {
    border-block-start: 1px solid var(--cinder-border-muted);
    font-size: var(--cinder-text-sm);
  }
  /* A rule sits inside Suggestions, so it reads as a row of it, not as another section. */
  .more :global(.more__rule) {
    font-weight: var(--cinder-font-normal);
  }
  .more__label {
    margin-block: 8px 4px;
    font-weight: var(--cinder-font-medium);
  }
  .passed {
    display: grid;
    gap: 8px;
  }
  .passed li {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .passed__count {
    margin-inline-start: auto;
    color: var(--cinder-text-muted);
    font-variant-numeric: tabular-nums;
  }
  .untested {
    margin: 0;
    padding-inline-start: 1.25rem;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
