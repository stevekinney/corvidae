<!-- dev-only playground scaffold; immutable page data is injected server-side -->
<script lang="ts">
  import { hasContext, untrack, type Component, type Snippet } from 'svelte';
  import { afterNavigate, navigationStateContextKey } from '@lostgradient/velveteen/navigation';
  import {
    Accordion,
    AccordionItem,
    Alert,
    Badge,
    Button,
    Callout,
    CodeBlock,
    Collapsible,
    CopyButton,
    Input,
    Kbd,
    Link,
    Segment,
    SegmentedControl,
    Select,
    StatusDot,
    Table,
    Toggle,
    Tooltip,
  } from '@lostgradient/cinder';
  import Accessibility from '@lucide/svelte/icons/accessibility';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Maximize from '@lucide/svelte/icons/maximize-2';
  import Minimize from '@lucide/svelte/icons/minimize-2';
  import Moon from '@lucide/svelte/icons/moon';
  import Plug from '@lucide/svelte/icons/plug';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import SwatchBook from '@lucide/svelte/icons/swatch-book';
  import Sun from '@lucide/svelte/icons/sun';
  import CinderWordmark from './brand/cinder-wordmark.svelte';
  import CodeHighlighterRoot from './code-highlighter-root.svelte';
  import GithubMark from './github-mark.svelte';
  import { COMPOUND_COMPONENT_PARENTS } from './shell-app/compound-families.generated.ts';
  import ChatPreview from './shell-app/chat-preview.svelte';
  import {
    COMPONENT_CATALOG_PATH,
    catalogComponentHref,
    catalogComponentLabel,
    catalogEntry,
    catalogFamilyHref,
    catalogNavigation,
    catalogParts,
  } from './shell-app/component-catalog.ts';
  import ComponentSearch from './shell-app/component-search.svelte';
  import { componentLabel, humanizeComponentName } from './shell-app/humanize.ts';
  import type { ProseContent } from './native-document-data.ts';
  import { buildComponentHref, readFocusModeFromSearch } from './shell-app/routing.ts';
  import { persistScrollPosition, revealCurrentLink } from './shell-app/sidebar-scroll.ts';
  import { createEventSource } from './shell-app/event-source.svelte.ts';
  import { openFirstOwnerPopup } from './snapshot-open-owner-menu.ts';
  import { readAdvertisedLiveReloadUrl } from './shell-app/live-reload-advertisement.ts';
  import { splitReadmeHtml } from './split-readme-html.ts';
  import StaticCodeBlock from './component-page-static-code-block.svelte';
  import type { MountErrorDetail, SourceErrorDetail } from './example-error.ts';
  import { readComponentDocumentationDataIsland } from './component-documentation-reference.ts';
  import type {
    ComponentDocumentationPayload,
    JsonValue,
  } from './component-documentation-types.ts';
  import {
    renderPropDescription,
    splitUnionType,
    toPropReferenceRows,
  } from './manifest-reference.ts';
  import { computeActiveSection, type SectionOffset } from './component-page-scroll-spy.ts';
  import {
    buildPlaygroundModel,
    buildSnippet,
    type PlaygroundValue,
  } from './component-page-playground.ts';
  import { depictHighlighter, depictInlineHighlighter } from './depict-highlighter.ts';
  import { previewRecipeFor } from './component-page-preview-recipes.ts';
  import {
    canBareMount,
    createLivePreviewMount,
    LIVE_MOUNT_CONTAINER_ID,
    resolveBareComponent,
    toMountProps,
  } from './component-page-live-preview.ts';
  import {
    applyTheme,
    followSystemTheme,
    PREVIEW_WIDTHS,
    readInitialPreviewWidth,
    readInitialTheme,
    synchronizeFocusModeQuery,
    synchronizePreviewWidthQuery,
  } from './component-page-theme.ts';
  import {
    copyErrorToClipboard,
    createExampleMountHelpers,
    disclosureFor,
    fetchExampleSource,
    scrollOverflowSentinel,
  } from './component-page-example-mounts.ts';

  import { describeOverviewStage, selectOverviewExample } from './component-page-overview-stage.ts';

  type CinderExampleDescriptor = {
    scenario: string;
    title: string;
    description?: string;
    featured?: boolean;
  };
  type CinderWindow = Window &
    typeof globalThis & {
      __CINDER_EXAMPLES__?: CinderExampleDescriptor[];
      __CINDER_SNAPSHOT_READY__?: Promise<void>;
    };

  // The bare component's module namespace is loaded by the page-bundle entry
  // only after a reader opens Playground. Keeping the loader as a prop rather
  // than reading a global makes the deferred live preview explicit and keeps
  // SSR/tests on the no-loader path.
  type Props = {
    bareComponentModule?: unknown;
    scenarioLoaders?: Readonly<Record<string, () => Promise<unknown>>> | undefined;
    loadBareComponentModule?: (() => Promise<unknown>) | undefined;
    previewOnly?: boolean;
    /**
     * Request-known page inputs. The server passes these explicitly so the SSR
     * tree can be built without touching `window`; the client bundle passes the
     * same values it reads from the URL and data islands. When omitted, each
     * falls back to reading the browser environment (guarded for SSR), which is
     * what the unit tests rely on.
     */
    componentName?: string;
    examples?: CinderExampleDescriptor[];
    /**
     * The root component whose examples `examples` lists, when this page documents a compound part
     * with no example of its own. A snapshot then shows the part in use through its root's
     * examples and says so, instead of showing its name alone.
     */
    exampleOwner?: string | undefined;
    snapshotMode?: boolean;
    documentation?: ComponentDocumentationPayload | null;
    documentationError?: string | null;
    /**
     * Sidebar navigation entries. Supplied by both render paths so the nav is
     * part of THIS component's tree — one hydration root, no separate shell
     * bundle. Empty means no sidebar (snapshot and preview surfaces).
     */
    sidebarComponents?: string[];
    /** Featured example loaded with the document and hydrated by Velveteen. */
    overviewComponent?: Component | undefined;
    /**
     * The landing page's content, shown in place of component documentation: same
     * sidebar, same theme control.
     */
    landing?: Snippet | undefined;
    catalog?: boolean;
    /** A page written in Markdown (the guide, the MCP server page), shown in the prose column. */
    prose?: ProseContent | undefined;
    /** Extra top-bar actions, e.g. the landing page's colour-token trigger. */
    toolbarActions?: Snippet;
    /** Page-level overlays rendered inside the shell wrapper. */
    overlays?: Snippet;
    /**
     * Notified whenever the page's theme control changes the active theme. The
     * landing page uses this to keep the colour-token panel's store pointed at
     * the theme the reader is actually looking at — overrides are stored per
     * theme, so a stale store leaks light edits into dark.
     */
    onThemeChange?: (theme: 'light' | 'dark') => void;
  };

  let {
    bareComponentModule: bareComponentModuleProp,
    scenarioLoaders,
    loadBareComponentModule,
    previewOnly = false,
    componentName: componentNameProp,
    examples: examplesProp,
    exampleOwner,
    snapshotMode: snapshotModeProp,
    documentation: documentationProp,
    documentationError: documentationErrorProp,
    sidebarComponents = [],
    overviewComponent,
    landing,
    catalog = false,
    prose,
    toolbarActions,
    overlays,
    onThemeChange,
  }: Props = $props();

  let bareComponentModule = $state(untrack(() => bareComponentModuleProp));

  function readExamples(): CinderExampleDescriptor[] {
    if (typeof window === 'undefined') return [];
    const raw = (window as CinderWindow)['__CINDER_EXAMPLES__'];
    return Array.isArray(raw) ? raw : [];
  }

  const examples: CinderExampleDescriptor[] = untrack(() => examplesProp) ?? readExamples();

  // Snapshot mode (`?snapshot=1`) is how the visual-regression and a11y test
  // harness loads this route. Those tests assert global single-instance counts
  // (e.g. exactly one `.cinder-section-heading`), so we must not mount the
  // featured example twice. The Overview live preview is therefore suppressed in
  // snapshot mode — the Examples section still mounts each scenario exactly once.
  const snapshotMode =
    untrack(() => snapshotModeProp) ??
    (typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('snapshot') === '1');

  // The Overview live preview uses the first featured example, or the first
  // example overall (see `selectOverviewExample`). Undefined when there are no
  // examples at all, and suppressed in snapshot mode so it never double-mounts a
  // scenario the Examples section already shows. The stage's title, mount, and
  // code panel are all derived from this one descriptor via `overviewStage`.
  const overviewExample: CinderExampleDescriptor | undefined = selectOverviewExample(
    examples,
    snapshotMode,
  );
  const overviewStage =
    overviewExample === undefined ? undefined : describeOverviewStage(overviewExample);

  // The component this page documents. Supplied as a prop by both render paths;
  // falls back to parsing the current URL path (`/page/<name>`) when absent.
  function readComponentNameFromLocation(): string {
    if (typeof window === 'undefined') return '';
    return window.location.pathname.replace(/^\/page\//, '').split('/')[0] ?? '';
  }

  const componentName: string = untrack(() => componentNameProp) ?? readComponentNameFromLocation();

  // Snapshot consumers need the scenario mounts, not merely the outer page
  // chrome. Expose the actual completion promise so the browser harness can
  // await it directly: a rejected dynamic import reaches the test as its
  // original error instead of becoming a second polling timeout.
  const snapshotMountKeys = new Set(examples.map(({ scenario }) => `example-mount-${scenario}`));
  let settleSnapshotMount: (mountKey: string, error?: unknown) => void = () => undefined;
  if (snapshotMode && typeof window !== 'undefined') {
    let resolveSnapshotReady: () => void;
    let rejectSnapshotReady: (reason?: unknown) => void;
    const snapshotReady = new Promise<void>((resolve, reject) => {
      resolveSnapshotReady = resolve;
      rejectSnapshotReady = reject;
    });
    // A rejected promise is consumed by the test fixture; observe it here as
    // well so a loader failure does not surface as an unrelated browser-level
    // unhandled-rejection warning before that fixture evaluates the promise.
    void snapshotReady.catch(() => undefined);
    (window as CinderWindow)['__CINDER_SNAPSHOT_READY__'] = snapshotReady;
    if (snapshotMountKeys.size === 0) {
      resolveSnapshotReady!();
    } else {
      const settledMounts = new Set<string>();
      settleSnapshotMount = (mountKey, error) => {
        if (error !== undefined) {
          rejectSnapshotReady!(error);
          return;
        }
        if (!snapshotMountKeys.has(mountKey)) return;
        settledMounts.add(mountKey);
        if (settledMounts.size === snapshotMountKeys.size) resolveSnapshotReady!();
      };
    }
  }

  // The canonical page owns the preview now, so subscribe directly to the
  // dev-server stream. Snapshot pages deliberately stay quiet: automated
  // visual and focus suites share the dev server and a reload would interrupt
  // the test currently driving the page. So does any page whose server did not
  // advertise a stream, which is every page the static export writes: a static
  // host has no `/events` to answer with.
  const liveReloadUrl =
    !snapshotMode && typeof window !== 'undefined' ? readAdvertisedLiveReloadUrl(document) : null;
  function handleLiveReload(): void {
    window.location.reload();
  }
  let refreshError = $state<string | null>(null);
  function handleRefreshError(event: MessageEvent): void {
    const message: unknown = JSON.parse(event.data);
    refreshError = typeof message === 'string' ? message : 'The playground could not refresh.';
  }
  // The dev server sends `reload` for example-only edits and `shell-reload` when component or
  // shell source changes. A named event reaches only a listener registered under that name, so
  // every surface listens for both.
  const liveReloadEvents = {
    reload: handleLiveReload,
    'shell-reload': handleLiveReload,
    'refresh-error': handleRefreshError,
  };

  // --- Theme toggle -----------------------------------------------------
  // Cinder's built tokens switch on `data-theme` (Bun lowers their `light-dark()`
  // to toggles keyed on `prefers-color-scheme` and `:root[data-theme]`), and the
  // playground's own CSS reads `data-cinder-theme`. We read the active scheme on
  // mount and, on toggle, `applyTheme` writes `color-scheme`, `data-theme` and
  // `data-cinder-theme`, plus persists to localStorage under the pre-paint key.
  // Server rendering has no `document`, so the SSR tree seeds `light` — matching
  // the base `color-scheme: light dark` first argument — and the real preference
  // is adopted in `onMount`. Seeding from the document during init would make the
  // server and client first render disagree (a hydration mismatch); deferring the
  // read is the same discipline `shell.svelte` uses for its persisted theme.
  // Seeded to `light` on BOTH sides — never from the document — so the server's
  // markup and the client's hydration render agree on the toggle's icon and
  // label. The real preference (set by the pre-paint script from the URL or
  // localStorage) is adopted immediately after mount. Reading it during init
  // would render a Sun on the server and a Moon on the client for dark-mode
  // users: a hydration mismatch.
  let theme = $state<'light' | 'dark'>('light');

  // False during SSR and during the client's hydration render; true from mount
  // onward. Gates anything that cannot exist server-side (the live component
  // mount, which needs a module namespace the server never has) so both sides
  // render the same tree on first pass.
  let isHydrated = $state(false);
  // The phone's bottom bar wraps onto more rows at a large text size, so the page reserves
  // exactly the room the bar takes rather than a fixed 4rem.
  /** Visible width around the stage, which a stage at a wider simulated width scrolls inside. */
  let stageRoom = $state(0);
  let navBarHeight = $state(0);

  /*
   * Adopt the real theme and flip the hydration flag once the client is live.
   *
   * An `$effect` rather than `onMount`: effects simply do not run on the server,
   * whereas `onMount` THROWS there (`lifecycle_function_unavailable`). This
   * component is compiled for both targets now, so the lifecycle hook is not
   * safe here. Nothing reactive is read, so this runs exactly once.
   */
  $effect(() => {
    theme = readInitialTheme();
    onThemeChange?.(theme);
    isHydrated = true;
    // Adopted after hydration, not during init: the server cannot read the URL's
    // toolbar state without the two trees disagreeing.
    previewWidth = readInitialPreviewWidth();
    const search = new URLSearchParams(window.location.search);
    isFocusMode = readFocusModeFromSearch(search);
  });

  /**
   * Keep the toggle, its icon, and the theme-keyed stores in step with an operating-system theme
   * change while the reader has chosen none (see `followSystemTheme`). The effect reads nothing
   * reactive, so it subscribes once and unsubscribes when the page goes away.
   */
  $effect(() =>
    followSystemTheme((systemTheme) => {
      theme = systemTheme;
      onThemeChange?.(systemTheme);
    }),
  );

  // The page hydrates without the selected component's implementation: both SSR
  // and the initial client render keep the same `undefined` module value, and
  // the live preview's module is imported only once the client is live.
  $effect(() => {
    if (!isHydrated || bareComponentModule !== undefined || loadBareComponentModule === undefined) {
      return;
    }
    let cancelled = false;
    void loadBareComponentModule()
      .then((module) => {
        if (!cancelled) bareComponentModule = module;
        return undefined;
      })
      .catch((error) => {
        if (!cancelled) {
          console.error('[cinder playground] failed to load bare component:', error);
        }
      });
    return () => {
      cancelled = true;
    };
  });

  let previewWidth = $state<number | null>(null);

  /**
   * Choose a stage width and keep `?w=` in step with it. The width is seeded from
   * the URL and kept nowhere else, so changing only the in-memory state left the
   * old `w` behind and a reload or a shared link restored a stale width.
   */
  function selectPreviewWidth(width: number | null): void {
    previewWidth = width;
    synchronizePreviewWidthQuery(width);
  }

  /** Turn focus mode on or off and keep `?focus=` in step with it, for the same reason. */
  function setFocusMode(focused: boolean): void {
    isFocusMode = focused;
    synchronizeFocusModeQuery(focused);
  }

  /** Focus mode expands the stage over the viewport; Escape exits. */
  let isFocusMode = $state(false);

  const catalogCategories = $derived(catalogNavigation(sidebarComponents));
  const activeCatalogEntry = $derived(catalogEntry(componentName));
  const unmappedComponents = $derived(
    sidebarComponents.filter((name) => catalogEntry(name) === undefined),
  );
  const componentParts = $derived(catalogParts(componentName));

  /*
   * Escape exits focus mode.
   *
   * Registered through an effect rather than `<svelte:window>`: that tag has to
   * be top level, and a second top-level node makes happy-dom's fragment
   * handling throw on `firstChild` in the documentation tests. Effects also do
   * not run on the server, so there is no SSR guard to remember.
   */
  $effect(() => {
    if (!isFocusMode) return;

    const onKeydown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;

      setFocusMode(false);
    };

    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  });

  let themeToggleLabel = $derived(
    theme === 'dark' ? 'Preview theme: switch to light' : 'Preview theme: switch to dark',
  );

  function toggleTheme(): void {
    theme = theme === 'dark' ? 'light' : 'dark';
    onThemeChange?.(theme);
    applyTheme(theme);
  }

  // --- Source-fetch + per-scenario accordion (preserved from the tabbed page) -
  const fetchedSource: Record<string, string | null> = $state({});
  const loadingSource: Record<string, boolean> = $state({});
  // Keyed by mount-container DOM id (`overview-mount-<scenario>` /
  // `example-mount-<scenario>`), not by bare scenario, so a featured scenario
  // mounted in both the Overview and Examples locations keeps an independent
  // error slot per location. See `mountScenario`.
  const mountErrors: Record<string, MountErrorDetail | undefined> = $state({});
  const sourceErrors: Record<string, SourceErrorDetail | undefined> = $state({});
  const exampleDisclosures = $state(
    examples.map(({ scenario }) => ({ scenario, expandedIds: [] as string[] })),
  );

  // Lazily fetch each example's source the first time its disclosure opens.
  $effect(() => {
    for (const entry of exampleDisclosures) {
      if (
        entry.expandedIds.includes(`source-${entry.scenario}`) &&
        fetchedSource[entry.scenario] === undefined &&
        !loadingSource[entry.scenario]
      ) {
        void fetchExampleSource(componentName, entry.scenario, {
          fetchedSource,
          loadingSource,
          sourceErrors,
        });
      }
    }
  });

  // The Overview stage's own "Show code" disclosure. It is separate from the
  // Examples disclosure for the same scenario so opening one never toggles the
  // other, but both read the one `fetchedSource` entry for the scenario.
  let overviewExpandedIds: string[] = $state([]);

  $effect(() => {
    if (
      overviewStage !== undefined &&
      overviewExpandedIds.includes(overviewStage.sourceItemId) &&
      fetchedSource[overviewStage.scenario] === undefined &&
      !loadingSource[overviewStage.scenario]
    ) {
      void fetchExampleSource(componentName, overviewStage.scenario, {
        fetchedSource,
        loadingSource,
        sourceErrors,
      });
    }
  });

  // Mount each registered scenario into its preview container via an attachment.
  // An attachment runs exactly when its element is created and tears down when
  // the element is removed, so there is no effect-vs-DOM timing race (the old
  // effect-based approach mounted before the `{#if documentation}` subtree was
  // patched in). The featured scenario can appear twice — once in Overview, once
  // in Examples — and each container gets its own attachment + its own mount, so
  // the two instances stay independent with correct per-node cleanup. See
  // `component-page-example-mounts.ts` for the mount-error keying discipline.
  const { mountScenario, mountScenarioWhenVisible } = createExampleMountHelpers({
    mountErrors,
    get scenarioLoaders() {
      return scenarioLoaders;
    },
    onScenarioSettled: (mountKey, error) => {
      settleSnapshotMount(mountKey, error);
    },
  });
  const mountDocumentationScenario = snapshotMode ? mountScenario : mountScenarioWhenVisible;

  // Whether the props table currently overflows horizontally. Drives the
  // `is-scrollable` modifier on the scroll container so the `::after` fade
  // affordance renders ONLY while content actually overflows — a non-overflowing
  // table must not show a misleading fade over its right edge. Held in `$state`
  // (rather than toggled imperatively) so the binding is statically analysable.
  let propsTableOverflows = $state(false);

  // --- Documentation payload --------------------------------------------
  // Documentation is immutable for a deployed build, so the server embeds it
  // in the page HTML and the client reads it synchronously before first render.
  let documentation: ComponentDocumentationPayload | null = $state(null);
  let documentationError: string | null = $state(null);
  const initialDocumentation = untrack(() => documentationProp);
  const initialDocumentationError = untrack(() => documentationErrorProp);
  if (initialDocumentation !== undefined || initialDocumentationError !== undefined) {
    // Supplied by the render path (server SSR or the client bundle entry).
    documentation = initialDocumentation ?? null;
    documentationError = initialDocumentationError ?? null;
  } else if (typeof document !== 'undefined') {
    try {
      documentation = readComponentDocumentationDataIsland();
    } catch (error) {
      documentationError =
        error instanceof Error ? error.message : 'Failed to read component documentation.';
    }
  }

  const propRows = $derived(
    documentation === null ? [] : toPropReferenceRows(documentation.propsManifest),
  );

  /**
   * A union is "short" when it has ≤4 members and every member is ≤20
   * characters, so the whole type fits comfortably inline as `A | B | C`.
   */
  function isShortUnion(members: readonly string[]): boolean {
    return members.length <= 4 && members.every((member) => member.length <= 20);
  }

  /**
   * The props table's columns, in render order.
   *
   * The header cells, each body cell's `data-label`, and the stacked-layout
   * `::before` labels all read from this one list. They used to be three
   * independent things, with the stacked labels positioned by `nth-child` — so
   * dropping the Required and Bindable columns would have silently relabelled
   * Description as "Required" and left the real Description rule matching
   * nothing. Nothing errors; the narrow-container card just lies, and only below
   * a 34rem CONTAINER width where a desktop check never looks.
   */
  const PROP_COLUMNS = [
    { key: 'name', label: 'Name' },
    { key: 'type', label: 'Type' },
    { key: 'default', label: 'Default' },
    { key: 'description', label: 'Description' },
  ] as const;

  /**
   * Union members rendered before the remainder moves behind a disclosure.
   *
   * `PhoneInput.country` is a 245-member union — an unbounded vertical wall of
   * country codes in a table cell, at every width. There was already an
   * `isShortUnion` threshold on the short side and nothing on the long side.
   * Nothing is discarded: a reader checking whether `'GB'` is in the list can
   * still open it, and for a union there is no alias name to fall back on (the
   * analyzer resolves it to its options before the manifest is written).
   */
  const UNION_PREVIEW_COUNT = 8;

  /** How many members show at once. One more than the cap shows too: a control that hides one value takes the line the value would. */
  function unionPreviewCount(memberCount: number): number {
    return memberCount === UNION_PREVIEW_COUNT + 1 ? memberCount : UNION_PREVIEW_COUNT;
  }

  /**
   * Characters of a single (non-union) type rendered before it is truncated.
   *
   * The long-side twin of the union cap, for structural types: `Statistic.change`
   * is a 540-character inline object type — JSDoc comments and all — and
   * `DateRangeField.value` and `ApprovalCard.sandbox` are the same shape. One
   * policy for type complexity, not two.
   */
  const SINGLE_TYPE_PREVIEW_CHARS = 160;

  const importStatement = $derived(
    documentation === null
      ? ''
      : `import { ${documentation.component.exportName} } from '${documentation.component.importSpecifier}';`,
  );
  let highlightedImportStatement = $state('');

  // The hero import is a code surface, not a decorative monospace label. Use
  // the same depict Shiki pipeline as README fences and CodeBlock so imports
  // follow the active Cinder theme instead of becoming the last plaintext path.
  $effect(() => {
    let cancelled = false;
    void depictInlineHighlighter(importStatement, 'ts')
      .then((html) => {
        if (!cancelled) highlightedImportStatement = html;
        return undefined;
      })
      .catch(() => {
        // Keep the copyable plain-text fallback if the optional highlighter
        // cannot initialize. The code remains visible and correct.
        if (!cancelled) highlightedImportStatement = '';
      });
    return () => {
      cancelled = true;
    };
  });

  // --- Playground controls ----------------------------------------------
  const playgroundModel = $derived(
    documentation === null
      ? {
          controls: [],
          seeds: [],
          skipped: [],
          unsatisfiedRequired: [],
          hasUnsatisfiedRequired: false,
          requiresExamplePlayground: false,
        }
      : buildPlaygroundModel(documentation.propsManifest),
  );
  /**
   * Stage scaffolding for components no amount of prop seeding makes legible —
   * layout primitives, Surface, and the behavior-only wrappers. See
   * `component-page-preview-recipes.ts`.
   */
  const previewRecipe = $derived(
    documentation === null ? undefined : previewRecipeFor(documentation.propsManifest.kebabName),
  );
  // Live control values, keyed by prop name. A preview recipe's concrete props
  // seed matching controls, so what the reader sees in a control always matches
  // the rendered baseline; otherwise use the manifest-derived control value.
  const playgroundValues: Record<string, PlaygroundValue> = $state({});
  let playgroundSeeded = false;
  $effect(() => {
    if (playgroundSeeded || playgroundModel.controls.length === 0) return;
    for (const control of playgroundModel.controls) {
      const recipeValue = previewRecipe?.props?.[control.name];
      playgroundValues[control.name] =
        typeof recipeValue === 'boolean' ||
        typeof recipeValue === 'number' ||
        typeof recipeValue === 'string'
          ? recipeValue
          : control.value;
    }
    playgroundSeeded = true;
  });

  const playgroundSnippet = $derived(
    documentation === null
      ? ''
      : buildSnippet(
          documentation.component.exportName,
          playgroundModel.controls,
          playgroundValues,
          playgroundModel.seeds,
          documentation.propsManifest.importPath,
          previewRecipe?.props,
          previewRecipe?.snippetChildren,
          previewRecipe?.snippetImports,
        ),
  );
  /**
   * Whether the GENERATED artifacts — the live bare mount and the copyable
   * snippet — can be trusted for this component. False when a required prop has
   * no written value (the snippet would not compile) or when the component
   * is documented through its examples instead.
   *
   * This gates ONLY the generated pieces. It deliberately does NOT gate the
   * section: the featured example, the prop controls, and the surrounding chrome
   * stay. Gating the whole `.dx-play` block on this is what made a missing
   * value indistinguishable from a component that genuinely has no props —
   * ~20 components lost their entire Playground section and were told, falsely,
   * that they had nothing to adjust.
   */
  const canGenerateFromProps = $derived(
    !playgroundModel.hasUnsatisfiedRequired && !playgroundModel.requiresExamplePlayground,
  );
  const hasGeneratedControls = $derived(
    canGenerateFromProps && playgroundModel.controls.length > 0,
  );
  const playgroundChildrenText = $derived.by(() => {
    const childrenControl = playgroundModel.controls.find(
      (control) => control.kind === 'text' && control.isChildren === true,
    );
    return childrenControl === undefined
      ? ''
      : String(playgroundValues[childrenControl.name] ?? childrenControl.value);
  });

  /**
   * The compound root a part composes into, or `undefined` for anything that is
   * not a part. Drives the stage's compose-guidance branch: a part has no live
   * mount and no examples of its own, so without this its stage is a permanently
   * empty frame. Pointing at the root — which documents the real composition — is
   * the useful thing to put there.
   */
  const composesInto = $derived(
    documentation === null
      ? undefined
      : COMPOUND_COMPONENT_PARENTS[documentation.propsManifest.kebabName],
  );

  /**
   * The required props nobody wrote a value for, when no example can stand in for the preview.
   * A page that shows an example, or links a part to its whole, needs no second explanation.
   */
  const unsatisfiedWithoutExample = $derived(
    playgroundModel.requiresExamplePlayground ||
      overviewExample !== undefined ||
      composesInto !== undefined
      ? []
      : playgroundModel.unsatisfiedRequired,
  );
  /** Without anything in it the Props panel is left out, and the preview takes its room. */
  const hasPropsPanel = $derived(
    hasGeneratedControls ||
      (canGenerateFromProps && playgroundModel.seeds.length > 0) ||
      unsatisfiedWithoutExample.length > 0,
  );
  /** What the caption under a live preview adds: how to change it, or why that is not possible. */
  const livePreviewHint = $derived.by(() => {
    if (hasGeneratedControls) return 'Change a value in the Props panel to update it.';
    if (playgroundModel.skipped.length > 0) {
      return `Not adjustable here: ${playgroundModel.skipped.join(', ')}.`;
    }
    return playgroundModel.seeds.length > 0 ? '' : 'This component has no adjustable props.';
  });

  // The bare component constructor for the Playground section's LIVE preview
  // (#405): resolved from the module namespace passed in as a prop by the page
  // bundle, by the documented `exportName` (falling back to the default export).
  // `undefined` when the module wasn't provided or the export isn't a component,
  // in which case the section degrades to the static featured-example mount.
  //
  // Compound ROOTS (Accordion, Tabs, …) and context-requiring PARTS
  // (accordion-item, tab, table-header-cell, …) both resolve to `undefined` here
  // on purpose — see `canBareMount` for why neither can be mounted alone. Roots
  // take the featured-example fallback; parts have no examples of their own and
  // take the compose-guidance branch below.
  const canMountBare = $derived(
    documentation !== null &&
      canBareMount(
        documentation.propsManifest.kebabName,
        documentation.propsManifest.isCompound,
        previewRecipe,
      ),
  );
  /**
   * Whether this page's stage will hold a live preview generated from props. It reads only the
   * manifest and the preview recipe, so the server and the client agree on it before the bare
   * module loads.
   */
  const livePreviewPossible = $derived(
    canGenerateFromProps && canMountBare && previewRecipe?.prefersFeaturedExample !== true,
  );
  const hasResizableStage = $derived(
    hasGeneratedControls || overviewExample !== undefined || livePreviewPossible,
  );

  const bareComponent = $derived(
    documentation === null || !livePreviewPossible
      ? undefined
      : resolveBareComponent(bareComponentModule, documentation.component.exportName),
  );

  // The `{@attach …}` factory that mounts the bare component live. The props are
  // passed EAGERLY at the call site in the template
  // (`mountLivePreview(bareComponent, $state.snapshot(playgroundValues))`) so the
  // reactive read of `playgroundValues` happens in the attach EXPRESSION — that is
  // what makes Svelte re-run the attachment (teardown + fresh mount) on every
  // control change, so the preview tracks the controls. See
  // `component-page-live-preview.ts` for why the read must be in the expression and
  // the text-control focus-loss trade-off.
  const mountLivePreview = createLivePreviewMount({ mountErrors });

  // True once the live mount has recorded a failure. The Playground template
  // uses this to fall through to the featured example when the bare mount fails
  // and a featured example exists — a component whose bare mount throws (an
  // unsynthesized required snippet, a missing context provider, a portal target)
  // must not replace a working featured example with an error callout (#405).
  const liveMountFailed = $derived(mountErrors[LIVE_MOUNT_CONTAINER_ID] !== undefined);

  // --- Sections + scroll spy (data-driven) ------------------------------
  type SectionDescriptor = { id: string; label: string };

  const sections = $derived.by<SectionDescriptor[]>(() => {
    if (documentation === null) return [];
    const list: SectionDescriptor[] = [{ id: 'overview', label: 'Overview' }];
    if (
      documentation.component.useWhen.length > 0 ||
      documentation.component.avoidWhen.length > 0
    ) {
      list.push({ id: 'guidance', label: 'When to use' });
    }
    // No 'Playground' entry: the controls live in the persistent preview pane
    // beside the prose now, not as a section you scroll to. A TOC link would
    // point at an anchor that no longer exists.
    if (examples.length > 0) list.push({ id: 'examples', label: 'Examples' });
    if (propRows.length > 0) list.push({ id: 'props', label: 'Props' });
    if (documentation.component.a11y !== undefined) {
      list.push({ id: 'accessibility', label: 'Accessibility' });
    }
    if (componentParts.length > 0) list.push({ id: 'parts', label: 'Parts' });
    if (documentation.component.related.length > 0 || activeCatalogEntry !== undefined) {
      list.push({ id: 'related', label: 'Related' });
    }
    return list;
  });

  let activeSection: string | undefined = $state();
  // The section a pressed tab names, until the reader scrolls. A short section near the end of the
  // page cannot reach the top of the screen, so where the page stops does not say which was asked for.
  let chosenSection: string | null = null;
  // Whether the page is still on its way to that section.
  let travelling = false;
  let tabStrip: HTMLUListElement | undefined = $state();

  // On a phone the strip is wider than the screen, and the current tab would sit under its fade.
  $effect(() => {
    if (activeSection === undefined) return;
    const tab = tabStrip?.querySelector<HTMLElement>(`[href="#${activeSection}"]`);
    if (tabStrip === undefined || tab == null) return;
    const strip = tabStrip.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    tabStrip.scrollBy({
      left: box.left + box.width / 2 - (strip.left + strip.width / 2),
      behavior: prefersReducedMotion() ? 'instant' : 'smooth',
    });
  });

  function prefersReducedMotion(): boolean {
    return (
      typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  // The section's `scroll-margin-block-start` keeps it clear of the sticky index.
  // `behavior: 'smooth'` is JS-driven, so the CSS reduced-motion rule does
  // not gate it—honor the preference explicitly with an instant jump.
  function scrollToSection(id: string): void {
    document.getElementById(id)?.scrollIntoView({
      block: 'start',
      behavior: prefersReducedMotion() ? 'instant' : 'smooth',
    });
  }

  function goToSection(id: string): (event: MouseEvent) => void {
    return (event: MouseEvent) => {
      event.preventDefault();
      if (document.getElementById(id) === null) return;
      chosenSection = id;
      activeSection = id;
      travelling = true;
      scrollToSection(id);
    };
  }

  function sectionForFragment(hash: string): string | null {
    const fragment = document.getElementById(hash.slice(1));
    const section = fragment?.closest('section[id]')?.id;
    return sections.some(({ id }) => id === section) ? (section ?? null) : null;
  }

  if (hasContext(navigationStateContextKey)) {
    afterNavigate(({ from, to }) => {
      if (from.pathname !== to.pathname || from.hash === to.hash) return;
      chosenSection = sectionForFragment(to.hash);
      if (chosenSection !== null) activeSection = chosenSection;
    });
  }

  // Wire the scroll-spy listener. Reads the data-driven `sections` so it never
  // tracks a section that was omitted; the pure calculator does the math.
  $effect(() => {
    const ids = sections.map((section) => section.id);
    if (ids.length === 0) return;
    // A fragment within a short section may land at the bottom of the document.
    // Keep the requested section current until the reader starts navigating again.
    chosenSection = sectionForFragment(window.location.hash);
    let ticking = false;
    let rafHandle: ReturnType<typeof requestAnimationFrame> | undefined;

    const compute = (): void => {
      ticking = false;
      rafHandle = undefined;
      if (chosenSection !== null && ids.includes(chosenSection)) {
        activeSection = chosenSection;
        return;
      }
      const offsets: SectionOffset[] = [];
      for (const id of ids) {
        const element = document.getElementById(id);
        if (element === null) continue;
        offsets.push({ id, top: element.getBoundingClientRect().top + window.scrollY });
      }
      const next = computeActiveSection(
        offsets,
        window.scrollY,
        window.innerHeight,
        document.body.scrollHeight,
      );
      if (next !== null) activeSection = next;
    };

    const onScroll = (): void => {
      if (ticking) return;
      ticking = true;
      rafHandle = requestAnimationFrame(compute);
    };

    // The reader takes over from the tab they pressed by any of the ways a page is scrolled.
    const release = (): void => {
      chosenSection = null;
      travelling = false;
    };
    const releases = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    // Examples mount as the page scrolls past them, and each one pushes the chosen section further
    // down than the scroll set out for. The scroll sets out again each time, until it arrives or the
    // reader takes over; after that a page that grows leaves them where they are.
    const growth = new ResizeObserver(() => {
      if (travelling && chosenSection !== null) scrollToSection(chosenSection);
    });
    growth.observe(document.body);
    const arrive = (): void => {
      const section = chosenSection === null ? null : document.getElementById(chosenSection);
      if (section === null) return;
      const margin = Number.parseFloat(getComputedStyle(section).scrollMarginBlockStart);
      const atEnd =
        window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
      if (atEnd || Math.abs(section.getBoundingClientRect().top - margin) <= 1) travelling = false;
    };
    window.addEventListener('scrollend', arrive);

    compute();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    for (const type of releases) window.addEventListener(type, release, { passive: true });
    return () => {
      growth.disconnect();
      window.removeEventListener('scrollend', arrive);
      for (const type of releases) window.removeEventListener(type, release);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      // Cancel any frame still queued so a stale `compute` from this (now
      // torn-down) effect run can't write `activeSection` after re-run.
      if (rafHandle !== undefined) cancelAnimationFrame(rafHandle);
    };
  });

  // --- Raw artifacts (lazy, sticky-open) --------------------------------
  let hasOpenedRawArtifacts = $state(false);

  function jsonBlock(value: JsonValue | null): string {
    return JSON.stringify(value, null, 2);
  }
</script>

{#if previewOnly}
  <div
    class="canonical-preview"
    data-component-preview
    {@attach createEventSource(() => liveReloadUrl, {
      events: liveReloadEvents,
    })}
  >
    {#if refreshError}<p role="alert">Could not refresh: {refreshError}</p>{/if}
    {#if overviewExample === undefined}
      <h1 class="snapshot-empty-heading">{humanizeComponentName(componentName)}</h1>
    {:else}
      <div
        class="example-preview"
        id="canonical-preview-mount-{overviewExample.scenario}"
        {@attach mountScenario(overviewExample.scenario)}
      ></div>
    {/if}
  </div>
{:else if snapshotMode}
  <!-- Snapshot mode (`?snapshot=1`): the visual-regression / a11y test harness
       loads this route and screenshots / axe-scans the page, expecting a clean
       single mount of each example with no docs chrome (matching the prior
       examples-only snapshot). Rendering the full page here would add README
       Shiki code blocks (low-contrast tokens), the hero, scroll-spy, etc. to
       every component's snapshot — so we render only the example mounts. -->
  <div
    class="snapshot-examples"
    data-component-page
    {@attach createEventSource(() => liveReloadUrl, {
      events: liveReloadEvents,
    })}
    {@attach exampleOwner === undefined ? undefined : openFirstOwnerPopup()}
  >
    {#if examples.length === 0}
      <!-- Components without `*.example.svelte` files have nothing to mount. The
           test harness still waits for `#app > *` to be VISIBLE (non-zero box)
           before running axe, so an empty container would resolve to `hidden`
           and time out. Render a visible, axe-clean heading so the snapshot has
           deterministic, contrast-safe content. -->
      <h1 class="snapshot-empty-heading">{humanizeComponentName(componentName)}</h1>
    {:else}
      {#if exampleOwner !== undefined}
        <p class="snapshot-owner-note" data-snapshot-owner-note>
          {humanizeComponentName(componentName)} is a part of {humanizeComponentName(exampleOwner)}
          and has no examples of its own. The first {humanizeComponentName(exampleOwner)} example is drawn
          open so the part is visible in use.
        </p>
      {/if}
      {#each examples as { scenario } (scenario)}
        <div
          class="example-preview"
          id="example-mount-{scenario}"
          {@attach mountScenario(scenario)}
        ></div>
      {/each}
    {/if}
  </div>
{:else}
  <!-- Sidebar navigation. Lives inside the documentation page's own tree — this
       is the single canonical page, so there is no outer shell to own it, and
       keeping it here means one hydration root rather than coordinating a
       shared shell bundle with this per-component one.

       Rendered only when entries are supplied, which excludes the snapshot and
       preview surfaces (their harnesses assert on a bare `#app`). -->
  <!-- One wrapper so this branch has a single root. Two siblings here (nav +
       page) trip happy-dom's fragment handling in the documentation tests. -->
  <div
    class="dx-shell"
    {@attach createEventSource(() => liveReloadUrl, {
      events: liveReloadEvents,
    })}
  >
    {#if refreshError}<p role="alert">Could not refresh: {refreshError}</p>{/if}
    {@render overlays?.()}
    <div
      class={[
        'dx',
        sidebarComponents.length > 0 && 'dx--with-sidebar',
        isFocusMode && 'is-focus-mode',
      ]}
      data-component-page
      data-page-hydrated={isHydrated ? '' : undefined}
      style:--dx-nav-bar-height={navBarHeight > 0 ? `${navBarHeight}px` : undefined}
    >
      <!-- ===== Top bar ===== -->

      {#if landing !== undefined}
        {@render landing()}
      {:else if prose !== undefined}
        <!-- The guide and the MCP server page: Markdown in the prose column, same
             chrome as every component page. No index or preview pane, because there
             is no component to describe or mount. -->
        <div class="dx-hero">
          <div class="dx__inner">
            <h1 id="prose-title">{prose.title}</h1>
            <p class="dx-hero__lede">{prose.lede}</p>
          </div>
        </div>

        <div class="dx__inner">
          <main class="dx-content dx-content--guide">
            {@render markdownProse(prose)}
          </main>
        </div>
      {:else if documentationError !== null}
        <div class="dx__inner dx-error-region">
          <Alert variant="danger">
            Could not load documentation: {documentationError}
          </Alert>
        </div>
      {:else if documentation !== null}
        {@const component = documentation.component}

        <!-- ===== Hero ===== -->
        <div class="dx-hero">
          <div class="dx__inner">
            <p class="dx-category">{activeCatalogEntry?.category ?? component.categoryLabel}</p>
            <!-- A long name breaks between its words on a phone, never inside one. -->
            <h1 id="component-name">
              {#each component.name.split(/(?<=[a-z\d])(?=[A-Z])/) as word, index (index)}{#if index > 0}<wbr
                  />{/if}{word}{/each}
            </h1>
            <p class="dx-hero__lede">{component.purpose}</p>
            <div class="dx-import">
              <span class="dx-import__code">
                {#if highlightedImportStatement !== ''}
                  {@html highlightedImportStatement}
                {:else}
                  {importStatement}
                {/if}
              </span>
              <CopyButton value={importStatement} label="Copy import" copiedLabel="Copied import" />
            </div>
          </div>
        </div>

        <nav class="dx-toc" aria-label="On this page">
          <ul class="dx-toc__list dx__inner" bind:this={tabStrip}>
            {#each sections as section (section.id)}
              <li>
                <a
                  class="dx-toc__link"
                  href="#{section.id}"
                  data-active={activeSection === section.id ? '' : undefined}
                  aria-current={activeSection === section.id ? 'location' : undefined}
                  onclick={goToSection(section.id)}
                >
                  {section.label}
                </a>
              </li>
            {/each}
          </ul>
        </nav>

        <!-- ===== Layout: Playground, then Documentation ===== -->
        <div class="dx__inner">
          <!-- The Playground comes first, full width, with the props panel beside
               the stage; the documentation follows below it at full width. A
               38rem rail pinned beside the prose starved both, so the two stack
               rather than sit side by side. -->
          <div class="dx-playground" role={isFocusMode ? 'main' : 'region'} aria-label="Playground">
            <div
              class="dx-playground__stage"
              style:--dx-stage-w={previewWidth === null ? undefined : `${previewWidth}px`}
            >
              <!-- Stage controls. Width simulation and focus mode used to live on
                     the shell's top bar and act on an iframe; they now sit with the
                     stage they resize, and work by constraining a plain container. -->
              {#if hasResizableStage || isFocusMode}
                <div class="dx-viewport" role="group" aria-label="Preview controls">
                  {#if hasResizableStage}
                    <SegmentedControl
                      id="playground-stage-width"
                      label="Stage width"
                      labelVisible={false}
                      spacing="compact"
                      value={PREVIEW_WIDTHS.find(({ width }) => width === previewWidth)?.label}
                      onValueChange={(label) =>
                        selectPreviewWidth(
                          PREVIEW_WIDTHS.find((option) => option.label === label)?.width ?? null,
                        )}
                    >
                      {#each PREVIEW_WIDTHS as option (option.label)}
                        <Segment value={option.label}>{option.label}</Segment>
                      {/each}
                    </SegmentedControl>
                    <span class="dx-viewport__readout" aria-live="polite">
                      {previewWidth === null ? '' : `${previewWidth}px`}
                    </span>
                  {/if}
                  <div class="dx-viewport__expand">
                    <Button
                      variant="ghost"
                      aria-pressed={isFocusMode}
                      onclick={() => setFocusMode(!isFocusMode)}
                    >
                      {#snippet leadingIcon()}
                        {#if isFocusMode}
                          <Minimize size={15} strokeWidth={1.75} aria-hidden="true" />
                        {:else}
                          <Maximize size={15} strokeWidth={1.75} aria-hidden="true" />
                        {/if}
                      {/snippet}
                      <span class="dx-viewport__expand-label"
                        >{isFocusMode ? 'Exit' : 'Expand'}</span
                      >
                    </Button>
                  </div>
                </div>
              {/if}
              <div
                class={['dx-playground__scroll', previewWidth !== null && 'is-sized']}
                style:--dx-stage-room={stageRoom > 0 ? `${stageRoom}px` : undefined}
                bind:clientWidth={stageRoom}
              >
                <!-- Single wrapper: a branch with several top-level children trips
                       happy-dom's fragment handling in the documentation tests.

                       Rendered UNCONDITIONALLY. Whether a snippet can be
                       synthesized from the props is a question about the
                       SNIPPET — it is not a reason to withhold the preview or
                       featured example. Gating the whole block
                       on it is what deleted the entire Playground section for
                       ~20 components and told each of them, falsely, that it had
                       no adjustable props. See `canGenerateFromProps`. -->
                <!-- When the bare component resolves from the page bundle, mount it
               directly with the synthesized prop values so the preview
               re-renders as the controls change — a genuine "Live preview"
               (#405). `mountLivePreview` re-runs its attachment on every
               `playgroundValues` change. The stage is gated off under
               `?snapshot=1`: the browser tests count `example-mount-*`
               selectors and run axe against a fixed surface, so a live mount
               must not appear there (see snapshot-mode contract).

               If the bare mount FAILS and a featured example exists, the
               `liveMountFailed` guard falls through to the featured branch
               rather than show an error callout over what would otherwise be
               a working preview. With no featured fallback, the live branch
               stays and surfaces the error — better than a blank section. -->
                <!-- `isHydrated` keeps the live mount off the server's tree: it
               needs `bareComponentModule`, which only the client bundle
               supplies. Without the gate the server would render the
               featured-example branch and the client the live branch on
               its hydration pass — a mismatch. The live preview swaps in
               immediately after mount. -->
                {#if componentName !== 'chat' && isHydrated && bareComponent !== undefined && !snapshotMode && canGenerateFromProps && (!liveMountFailed || overviewExample === undefined)}
                  {#snippet previewChildren()}
                    {#if previewRecipe?.childrenHtml !== undefined}
                      <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                      {@html previewRecipe.childrenHtml}
                    {:else if playgroundChildrenText !== ''}
                      {playgroundChildrenText}
                    {/if}
                  {/snippet}
                  <div class="dx-stage">
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable previews need keyboard access to overflow content.) -->
                    <div class="dx-stage__canvas" role="region" aria-label="Preview" tabindex="0">
                      {#if previewRecipe?.referenceHtml !== undefined}
                        <!-- A styling primitive is invisible without something to
                               be compared against. -->
                        <!-- eslint-disable-next-line svelte/no-at-html-tags -->
                        {@html previewRecipe.referenceHtml}
                      {/if}
                      {#if mountErrors[LIVE_MOUNT_CONTAINER_ID] !== undefined}
                        {@const error = mountErrors[LIVE_MOUNT_CONTAINER_ID]}
                        <Callout variant="danger" title="This preview failed to render">
                          <p>{error?.message}</p>
                        </Callout>
                      {/if}
                      <div
                        class="example-preview"
                        id={LIVE_MOUNT_CONTAINER_ID}
                        {@attach mountLivePreview(
                          bareComponent,
                          toMountProps(
                            playgroundModel.controls,
                            $state.snapshot(playgroundValues),
                            playgroundModel.seeds,
                            previewRecipe,
                            previewChildren,
                          ),
                        )}
                      ></div>
                    </div>
                    <p class="dx-stage__note">
                      <span class="dx-stage__label">Live preview</span>
                      {livePreviewHint}
                    </p>
                  </div>
                {:else if overviewExample !== undefined && !snapshotMode}
                  <!-- Fallback when the bare component can't be resolved (older
                 page bundle, or a component whose default/named export isn't
                 a constructor): mount the static featured example so the
                 section still shows a rendered instance (#374), labelled
                 honestly since only the snippet is prop-driven here. -->
                  <div class="dx-stage">
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable previews need keyboard access to overflow content.) -->
                    <div class="dx-stage__canvas" role="region" aria-label="Preview" tabindex="0">
                      {#snippet mountedExample(scenario: string)}
                        {#if mountErrors[`playground-mount-${scenario}`] !== undefined}
                          {@const error = mountErrors[`playground-mount-${scenario}`]}
                          <Callout variant="danger" title="This preview failed to render">
                            <p>{error?.message}</p>
                          </Callout>
                        {/if}
                        <div
                          class="example-preview"
                          id="playground-mount-{scenario}"
                          {@attach mountScenario(scenario)}
                        ></div>
                      {/snippet}
                      {#if componentName === 'chat'}
                        <ChatPreview {examples} children={mountedExample} />
                      {:else}
                        {@render mountedExample(overviewExample.scenario)}
                      {/if}
                    </div>
                    <p class="dx-stage__note">
                      <span class="dx-stage__label"
                        >{componentName === 'chat' ? 'Live preview' : 'Featured example'}</span
                      >
                      {componentName === 'chat'
                        ? 'Choose a conversation to try. Restart clears changes to this example.'
                        : hasGeneratedControls
                          ? 'Adjust the props to update the code.'
                          : ''}
                    </p>
                  </div>
                {:else if !snapshotMode && composesInto !== undefined && !livePreviewPossible}
                  <!-- Compound PARTS that cannot mount alone (they throw
                 without their provider) ship no examples of their own,
                 so every other branch leaves them a permanently empty
                 frame. Point at the root instead: that page documents
                 the composition this component exists for.

                 A part that CAN mount alone (DropdownSeparator,
                 DropdownGroup, …) takes the reserved stage below
                 instead. Gating only on `composesInto` showed it this
                 guidance first and swapped in the live preview when the
                 lazily imported module resolved, so the stage changed
                 under anything that had already read it. -->
                  <div class="dx-stage" data-stage-composed>
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable previews need keyboard access to overflow content.) -->
                    <div class="dx-stage__canvas" role="region" aria-label="Preview" tabindex="0">
                      <p class="dx-stage__compose">
                        {documentation.component.name} is composed inside
                        <a href={buildComponentHref(composesInto)} target="_top">
                          {humanizeComponentName(composesInto)}
                        </a>, which supplies the context it reads. Its page shows the whole
                        composition running.
                      </p>
                    </div>
                  </div>
                {:else if !snapshotMode && livePreviewPossible}
                  <!-- Reserve the stage for components with NO examples (label,
                 statistic, …). Without this branch the server renders
                 nothing here, and hydration then INSERTS the whole live
                 stage into an already-painted page — a layout shift, and
                 the opposite of the reservation the server entry
                 promises.

                 Gated on `canMountBare`, which is exactly the set whose
                 bare mount the client will resolve. Compound roots and
                 context-requiring parts keep `bareComponent` undefined on
                 purpose, so reserving a box they never fill would leave
                 an empty frame. Both inputs come from the manifest, so
                 the server can make this call. -->
                  <div class="dx-stage" data-stage-reserved>
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable previews need keyboard access to overflow content.) -->
                    <div
                      class="dx-stage__canvas"
                      role="region"
                      aria-label="Preview"
                      tabindex="0"
                    ></div>
                    <p class="dx-stage__note">
                      <span class="dx-stage__label">Live preview</span>
                      {livePreviewHint}
                    </p>
                  </div>
                {/if}
              </div>
              <!-- The snippet is the one piece a missing value really does invalidate: with an
                   unsatisfiable required prop it would not compile if pasted. Withhold IT, and say
                   why in the props panel, rather than withholding the whole section. -->
              {#if componentName !== 'chat' && canGenerateFromProps && !isFocusMode}
                <div class="dx-playground__snippet">
                  <CodeBlock
                    highlighter={depictHighlighter}
                    code={playgroundSnippet}
                    language="svelte"
                    copyable
                  />
                </div>
              {/if}
            </div>
            {#if componentName !== 'chat' && hasPropsPanel}
              <aside
                class={[
                  'dx-playground__panel',
                  canGenerateFromProps && 'dx-playground__panel--interactive',
                ]}
                aria-label="Props"
              >
                {#if hasGeneratedControls}
                  <div class="dx-play__controls-head">Props</div>
                {/if}
                {#if unsatisfiedWithoutExample.length > 0}
                  <p class="dx-play__note">
                    No preview: <code>{unsatisfiedWithoutExample.join(', ')}</code>
                    {unsatisfiedWithoutExample.length === 1 ? 'needs' : 'need'} data the props panel can’t
                    edit.
                  </p>
                {/if}
                {#if hasGeneratedControls && playgroundModel.skipped.length > 0}
                  <p class="dx-play__skipped">
                    Not adjustable here: {playgroundModel.skipped.join(', ')}.
                  </p>
                {/if}
                {#if canGenerateFromProps && playgroundModel.seeds.length > 0}
                  <div class="dx-play__seeds">
                    <div class="dx-play__controls-head">Supplied values</div>
                    {#each playgroundModel.seeds as seed (seed.name)}
                      <div class="dx-seed">
                        <div class="dx-seed__name">{seed.name}</div>
                        <code class="dx-seed__value">{seed.source}</code>
                      </div>
                    {/each}
                    <p class="dx-play__note">Sample data. The code copies with these values.</p>
                  </div>
                {/if}
                {#if hasGeneratedControls}
                  <div class="dx-play__controls">
                    {#each playgroundModel.controls as control (control.name)}
                      <div class={['dx-ctl', control.kind === 'boolean' && 'dx-ctl--inline']}>
                        <div class="dx-ctl__text">
                          <div class="dx-ctl__name" title={control.name}>{control.name}</div>
                          {#if control.description !== undefined}
                            <div class="dx-ctl__desc">
                              {@html renderPropDescription(control.description)}
                            </div>
                          {/if}
                        </div>
                        {#if control.kind === 'boolean'}
                          <Toggle
                            id="pg-{control.name}"
                            label={control.name}
                            labelVisible={false}
                            bind:checked={
                              () => Boolean(playgroundValues[control.name]),
                              (next) => (playgroundValues[control.name] = next)
                            }
                          />
                        {:else if control.kind === 'select'}
                          <Select
                            id="pg-{control.name}"
                            label={control.name}
                            labelVisible={false}
                            options={[
                              ...(control.hasDefault || control.required === true
                                ? []
                                : [{ value: '', label: 'Not set' }]),
                              ...control.options.map((option) => ({
                                value: option,
                                label: option,
                              })),
                            ]}
                            bind:value={
                              () => String(playgroundValues[control.name] ?? control.value),
                              (next) => (playgroundValues[control.name] = next)
                            }
                          />
                        {:else if control.kind === 'number'}
                          <Input
                            id="pg-{control.name}"
                            type="number"
                            label={control.name}
                            labelVisible={false}
                            value={String(playgroundValues[control.name] ?? control.value)}
                            oninput={(event) =>
                              (playgroundValues[control.name] = Number(
                                (event.currentTarget as HTMLInputElement).value,
                              ))}
                          />
                        {:else}
                          <Input
                            id="pg-{control.name}"
                            type="text"
                            label={control.name}
                            labelVisible={false}
                            value={String(playgroundValues[control.name] ?? control.value)}
                            oninput={(event) =>
                              (playgroundValues[control.name] = (
                                event.currentTarget as HTMLInputElement
                              ).value)}
                          />
                        {/if}
                      </div>
                    {/each}
                  </div>
                {/if}
              </aside>
            {/if}
          </div>
          <div class="dx-layout">
            <main class="dx-content">
              <!-- -- Overview -- -->
              <section id="overview" class="dx-section">
                <h2 class="dx-section__title">Overview</h2>
                {#if overviewStage !== undefined}
                  <div class="dx-reference" role="region" aria-label="Reference usage">
                    <p class="dx-reference__label">Reference usage</p>
                    {@render markdownProse(documentation.readme)}
                  </div>
                {:else}
                  {@render markdownProse(documentation.readme)}
                {/if}
                {#if overviewStage !== undefined}
                  <div class="dx-stage">
                    <div class="dx-stage__bar">
                      <span class="dx-stage__label">Live preview</span>
                      <h3 class="dx-stage__title">{overviewStage.title}</h3>
                    </div>
                    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable previews need keyboard access to overflow content.) -->
                    <div
                      class="dx-stage__canvas"
                      role="region"
                      aria-label="Overview preview"
                      tabindex="0"
                    >
                      {#if mountErrors[overviewStage.mountId] !== undefined}
                        {@const error = mountErrors[overviewStage.mountId]}
                        <Callout variant="danger" title="This preview failed to render">
                          <p>{error?.message}</p>
                        </Callout>
                      {/if}
                      {#if overviewComponent !== undefined}
                        <div
                          class="example-preview"
                          id={overviewStage.mountId}
                          data-overview-preview-rendered
                          data-example-preview-ready={isHydrated ? '' : undefined}
                        >
                          <CodeHighlighterRoot
                            component={overviewComponent}
                            componentProps={{ mountIdPrefix: overviewStage.mountId }}
                          />
                        </div>
                      {:else}
                        <div
                          class="example-preview"
                          id={overviewStage.mountId}
                          {@attach mountScenario(overviewStage.scenario)}
                        >
                          <div class="preview-loading" role="status">
                            <StatusDot status="pending" labelVisible={false} />
                            <span>Loading preview…</span>
                          </div>
                        </div>
                      {/if}
                    </div>
                    <Accordion class="dx-stage__source" bind:expandedIds={overviewExpandedIds}>
                      <AccordionItem id={overviewStage.sourceItemId} title="Show code">
                        {@render exampleSourcePanel(overviewStage.scenario, overviewStage.title)}
                      </AccordionItem>
                    </Accordion>
                  </div>
                {/if}
              </section>

              <!-- -- Guidance -- -->
              {#if component.useWhen.length > 0 || component.avoidWhen.length > 0}
                <section id="guidance" class="dx-section">
                  <h2 class="dx-section__title">When to use</h2>
                  <div class="dx-guide">
                    {#if component.useWhen.length > 0}
                      <div>
                        <h3>Use it for</h3>
                        <ul>
                          {#each component.useWhen as item, index (index)}
                            <li>{item}</li>
                          {/each}
                        </ul>
                      </div>
                    {/if}
                    {#if component.avoidWhen.length > 0}
                      <div>
                        <h3>Reach for something else</h3>
                        <ul>
                          {#each component.avoidWhen as item, index (index)}
                            <li>
                              {item.reason}
                              {#if item.alternative !== undefined}
                                <a
                                  class="dx-guide__alt"
                                  href={buildComponentHref(item.alternative)}
                                  target="_top">Use {componentLabel(item.alternative)} instead</a
                                >
                              {/if}
                            </li>
                          {/each}
                        </ul>
                      </div>
                    {/if}
                  </div>
                </section>
              {/if}

              <!-- -- Examples -- -->
              {#if examples.length > 0}
                <section id="examples" class="dx-section">
                  <h2 class="dx-section__title">Examples</h2>
                  <div class="dx-examples">
                    {#each examples as { scenario, title, description } (scenario)}
                      {@const disclosure = disclosureFor(exampleDisclosures, scenario)}
                      {@const mountError = mountErrors[`example-mount-${scenario}`]}
                      {#if disclosure}
                        <section id="example-card-{scenario}" class="dx-example">
                          <div class="dx-example__head">
                            <div>
                              <h3 class="dx-example__title">{title}</h3>
                              {#if description !== undefined}
                                <p class="dx-example__desc">
                                  {@html renderPropDescription(description)}
                                </p>
                              {/if}
                            </div>
                          </div>
                          <div class="dx-example__body">
                            <div class="dx-stage">
                              <!-- svelte-ignore a11y_no_noninteractive_tabindex (Scrollable previews need keyboard access to overflow content.) -->
                              <div
                                class="dx-stage__canvas"
                                role="region"
                                aria-label={`${title} preview`}
                                tabindex="0"
                              >
                                <div
                                  class="example-preview"
                                  id="example-mount-{scenario}"
                                  {@attach mountDocumentationScenario(scenario)}
                                ></div>
                              </div>
                              <Accordion
                                class="dx-stage__source"
                                bind:expandedIds={disclosure.expandedIds}
                              >
                                <AccordionItem id={`source-${scenario}`} title="Show code">
                                  {@render exampleSourcePanel(scenario, title)}
                                </AccordionItem>
                              </Accordion>
                            </div>

                            {#if mountError !== undefined}
                              <Callout variant="danger" title="This example failed to render">
                                <p class="example-error__message">{mountError.message}</p>
                                {#if mountError.stack !== undefined}
                                  <pre
                                    class="example-error__stack"
                                    aria-label="Stack trace">{mountError.stack}</pre>
                                {/if}
                                <div class="example-error__actions">
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    aria-label="Copy error for {title}"
                                    onclick={() => copyErrorToClipboard(mountError)}
                                  >
                                    Copy error
                                  </Button>
                                </div>
                              </Callout>
                            {/if}
                          </div>
                        </section>
                      {/if}
                    {/each}
                  </div>
                </section>
              {/if}

              <!-- -- Props -- -->
              {#if propRows.length > 0}
                <section id="props" class="dx-section props-section">
                  <h2 class="dx-section__title">Props</h2>
                  <!-- tabindex makes the scroll region keyboard-accessible (WCAG 2.1.1). -->
                  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
                  <div
                    class={['props-table-scroll', { 'is-scrollable': propsTableOverflows }]}
                    role="region"
                    aria-label="Props for {componentName}"
                    tabindex="0"
                    {@attach (element) =>
                      scrollOverflowSentinel(
                        element,
                        (overflows) => (propsTableOverflows = overflows),
                      )}
                  >
                    <Table caption={`Props for ${componentName}`} density="condensed">
                      <Table.Header>
                        <Table.Row>
                          {#each PROP_COLUMNS as column (column.key)}
                            <Table.HeaderCell label={column.label} scope="col"
                              >{column.label}</Table.HeaderCell
                            >
                          {/each}
                        </Table.Row>
                      </Table.Header>
                      <Table.Body>
                        {#each propRows as prop (prop.name)}
                          <Table.Row>
                            <Table.Cell data-label="Name">
                              <span class="props-name-cell">
                                <code class="props-name">{prop.name}</code>
                                <!-- `required` and `bindable` are BADGES on the
                                       name now, not columns. As columns they cost
                                       two of six columns to say "no" with an
                                       em-dash on most rows, and in the stacked
                                       layout they became two more labelled lines
                                       per prop. Spelled in full because the
                                       column header that used to name them is
                                       gone — an unexplained "req" is a worse
                                       trade than four extra characters. -->
                                {#if prop.required}
                                  <Badge variant="danger" size="xs">required</Badge>
                                {/if}
                                {#if prop.bindable}
                                  <Badge variant="accent" size="xs">bindable</Badge>
                                {/if}
                              </span>
                            </Table.Cell>
                            <Table.Cell data-label="Type">
                              {@const typeMembers = splitUnionType(prop.type)}
                              {#if typeMembers.length === 1}
                                {@const full = typeMembers[0] ?? prop.type}
                                {#if full.length > SINGLE_TYPE_PREVIEW_CHARS}
                                  <code class="props-type"
                                    >{full.slice(0, SINGLE_TYPE_PREVIEW_CHARS)}…</code
                                  >
                                  <details class="props-type__more">
                                    <summary>Show full type</summary>
                                    <code class="props-type"
                                      ><span>{@render wrappedType(full)}</span></code
                                    >
                                  </details>
                                {:else}
                                  <code class="props-type"
                                    ><span>{@render wrappedType(full)}</span></code
                                  >
                                {/if}
                              {:else}
                                {@const previewCount = unionPreviewCount(typeMembers.length)}
                                {@const compact =
                                  isShortUnion(typeMembers) ||
                                  typeMembers.every((m) => m.length <= 12)}
                                <code
                                  class={[
                                    'props-type',
                                    'props-type--union',
                                    compact && 'props-type--union-compact',
                                  ]}
                                >
                                  {#each typeMembers.slice(0, previewCount) as member, index (index)}
                                    <span class="props-type__member"
                                      >{#if index > 0}<span
                                          class="props-type__sep"
                                          aria-hidden="true">|</span
                                        >{/if}<span class="props-type__value"
                                        >{@render wrappedType(member)}</span
                                      ></span
                                    >
                                  {/each}
                                </code>
                                {#if typeMembers.length > previewCount}
                                  <!-- A `<details>` SIBLING, never a child of
                                         `<code>`: `code` is phrasing content and
                                         `details` is flow content, so nesting it
                                         makes the parser reflow the tree. -->
                                  <details class="props-type__more">
                                    <summary>Show {typeMembers.length - previewCount} more</summary>
                                    <code class="props-type props-type--union">
                                      {#each typeMembers.slice(previewCount) as member, index (index)}
                                        <span class="props-type__member"
                                          ><span class="props-type__sep" aria-hidden="true">|</span
                                          ><span class="props-type__value"
                                            >{@render wrappedType(member)}</span
                                          ></span
                                        >
                                      {/each}
                                    </code>
                                  </details>
                                {/if}
                              {/if}
                            </Table.Cell>
                            <Table.Cell data-label="Default">
                              {#if prop.defaultValue !== undefined}
                                <code class="props-default">{prop.defaultValue}</code>
                              {:else}
                                <span class="props-dash" aria-hidden="true">—</span>
                              {/if}
                            </Table.Cell>
                            <Table.Cell data-label="Description">
                              {#if prop.description !== undefined}
                                <span class="props-description"
                                  >{@html renderPropDescription(prop.description)}</span
                                >
                              {:else}
                                <span class="props-dash" aria-hidden="true">—</span>
                              {/if}
                            </Table.Cell>
                          </Table.Row>
                        {/each}
                      </Table.Body>
                    </Table>
                  </div>
                </section>
              {/if}

              <!-- -- Accessibility -- -->
              {#if component.a11y !== undefined}
                {@const a11y = component.a11y}
                <section id="accessibility" class="dx-section">
                  <h2 class="dx-section__title">Accessibility</h2>
                  {#if a11y.pattern !== undefined}
                    <div class="dx-a11y-alert">
                      <Alert variant="info">
                        {#snippet icon()}
                          <Accessibility size={18} strokeWidth={1.5} aria-hidden="true" />
                        {/snippet}
                        Implements the {a11y.pattern} pattern.
                      </Alert>
                    </div>
                  {/if}
                  <div class="dx-a11y">
                    {#if a11y.keyboard !== undefined && a11y.keyboard.length > 0}
                      <div class="dx-keys">
                        {#each a11y.keyboard as shortcut, index (index)}
                          <div class="dx-keys__row">
                            <div class="dx-keys__key-list">
                              {#each shortcut.keys.split(/\s+\/\s+/) as key, keyIndex (keyIndex)}
                                {#if keyIndex === 0}
                                  <Kbd label={key} />
                                {:else}
                                  <span class="dx-keys__alternative">
                                    <span class="dx-keys__separator">/</span>
                                    <Kbd label={key} />
                                  </span>
                                {/if}
                              {/each}
                            </div>
                            <div class="dx-keys__action">{shortcut.action}</div>
                          </div>
                        {/each}
                      </div>
                    {/if}
                    {#if a11y.notes !== undefined && a11y.notes.length > 0}
                      <div class="dx-notes">
                        {#each a11y.notes as note, index (index)}
                          <div class="dx-note">
                            <ShieldCheck size={15} strokeWidth={1.5} aria-hidden="true" />
                            <span>{note}</span>
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                </section>
              {/if}

              {#if componentParts.length > 0}
                <section id="parts" class="dx-section">
                  <h2 class="dx-section__title">Parts</h2>
                  <dl class="dx-catalog-parts">
                    {#each componentParts as part (part.id)}
                      {@render catalogPart(part)}
                    {/each}
                  </dl>
                </section>
              {/if}

              <!-- -- Related -- -->
              {#if component.related.length > 0 || activeCatalogEntry !== undefined}
                <section id="related" class="dx-section">
                  <h2 class="dx-section__title">Related</h2>
                  {#if activeCatalogEntry !== undefined}
                    <p class="dx-family-comparison">
                      <Link href={catalogFamilyHref(activeCatalogEntry.family)}
                        >Compare {activeCatalogEntry.family.title.toLowerCase()}</Link
                      >
                    </p>
                    {#if activeCatalogEntry.component.parent !== undefined}
                      <p>
                        <Link href={catalogComponentHref(activeCatalogEntry.component.parent)}>
                          See {componentLabel(activeCatalogEntry.component.parent)} composition
                        </Link>
                      </p>
                    {/if}
                  {/if}
                  <div class="dx-related">
                    {#each component.related as related (related)}
                      <a class="dx-rel" href={buildComponentHref(related)} target="_top">
                        <span class="dx-rel__top">
                          <span class="dx-rel__name">{componentLabel(related)}</span>
                          <ArrowUpRight
                            class="dx-rel__arrow"
                            size={16}
                            strokeWidth={1.5}
                            aria-hidden="true"
                          />
                        </span>
                      </a>
                    {/each}
                  </div>
                </section>
              {/if}

              <!-- -- Raw artifacts (demoted from a primary tab) -- -->
              <section class="dx-section dx-raw">
                <Collapsible
                  lazy
                  trigger="Raw artifacts"
                  onOpenChange={(open) => {
                    if (open) hasOpenedRawArtifacts = true;
                  }}
                >
                  {#if hasOpenedRawArtifacts}
                    <div class="dx-raw__grid">
                      <div class="dx-raw__panel">
                        <h3>Manifest entry</h3>
                        <CodeBlock
                          highlighter={depictHighlighter}
                          code={jsonBlock(documentation.rawArtifacts.manifestEntry)}
                          language="json"
                          copyable
                        />
                      </div>
                      <div class="dx-raw__panel">
                        <h3>Schema</h3>
                        <CodeBlock
                          highlighter={depictHighlighter}
                          code={jsonBlock(documentation.rawArtifacts.schema)}
                          language="json"
                          copyable
                        />
                      </div>
                      <div class="dx-raw__panel">
                        <h3>Variables</h3>
                        <CodeBlock
                          highlighter={depictHighlighter}
                          code={jsonBlock(documentation.rawArtifacts.variables)}
                          language="json"
                          copyable
                        />
                      </div>
                      <div class="dx-raw__panel">
                        <h3>Constraints</h3>
                        <CodeBlock
                          highlighter={depictHighlighter}
                          code={jsonBlock(documentation.rawArtifacts.constraints)}
                          language="json"
                          copyable
                        />
                      </div>
                      <div class="dx-raw__panel">
                        <h3>Examples</h3>
                        <CodeBlock
                          highlighter={depictHighlighter}
                          code={jsonBlock(documentation.rawArtifacts.examples)}
                          language="json"
                          copyable
                        />
                      </div>
                    </div>
                  {/if}
                </Collapsible>
              </section>
            </main>
          </div>
        </div>
      {/if}
    </div>

    <!-- Rendered LAST in the DOM on purpose. The nav is `position: fixed`, so its
         visual placement is unaffected, but source order IS tab order — ahead of
         the content it put ~170 link stops between a keyboard user and the
         documentation they came for. -->
    {#if sidebarComponents.length > 0}
      <!--
        Restores its own scroll offset. Selecting a component is a full document
        navigation, so without this the 170-link column snapped back to the top
        every time and the reader lost their place.

-->
      <nav
        class="dx-nav"
        aria-label="Components"
        bind:offsetHeight={navBarHeight}
        {@attach persistScrollPosition}
        {@attach revealCurrentLink}
      >
        <a class="dx-nav__brand" href="/" aria-label="Cinder home"><CinderWordmark /></a>
        <ComponentSearch components={sidebarComponents} />
        <span id="component-destination" class="cinder-sr-only"
          >Component documentation and examples</span
        >
        <ul class="dx-nav__list">
          <li>
            <a
              class="dx-nav__link"
              href={COMPONENT_CATALOG_PATH}
              aria-current={catalog ? 'page' : undefined}
            >
              Component catalog
            </a>
          </li>
          {#each catalogCategories as category (category.id)}
            <li>
              <span class="cinder-sr-only" id={'navigation-category-' + category.id}
                >{category.title}</span
              >
              <ul class="dx-nav__group" aria-labelledby={'navigation-category-' + category.id}>
                {#each category.families as family (family.id)}
                  <li>
                    {#if family.options.length > 0}
                      <details
                        open={activeCatalogEntry?.family.id === family.id}
                        data-component-family={family.id}
                      >
                        <summary class="dx-nav__link dx-nav__family">{family.title}</summary>
                        <ul class="dx-nav__sublist">
                          <li>
                            <a
                              class="dx-nav__link dx-nav__link--child"
                              href={catalogFamilyHref(family)}>Compare options</a
                            >
                          </li>
                          {#each family.options as option (option.id)}
                            <li>{@render navigationLink(option.id, true)}</li>
                          {/each}
                          {#if activeCatalogEntry?.family.id === family.id && activeCatalogEntry.component.parent !== undefined}
                            <li>{@render navigationLink(componentName, true)}</li>
                          {/if}
                        </ul>
                      </details>
                    {:else}
                      <a class="dx-nav__link" href={catalogFamilyHref(family)}>{family.title}</a>
                    {/if}
                  </li>
                {/each}
              </ul>
            </li>
          {/each}
          {#each unmappedComponents as name (name)}
            <li>{@render navigationLink(name, false)}</li>
          {/each}
        </ul>
        <!-- The dock stays pinned to the bottom of the scrolling column, so the
             theme builder and the page controls never scroll out of reach. -->
        <div class="dx-nav__dock">
          <div class="dx-nav__actions">
            <!-- A document navigation, not a client-side route: the theme builder is its own
               document and bundle, so a documentation page imports none of it, and the browser
               holds its first paint for the builder's stylesheet. -->
            <a class="dx-nav__action" href="/theme-builder" data-velveteen-reload>
              <SwatchBook size={16} strokeWidth={1.5} aria-hidden="true" />
              <span class="dx-nav__action-label">Theme builder</span>
            </a>
            <a
              class="dx-nav__action dx-nav__action--secondary"
              href="/mcp-server"
              aria-current={prose?.path === '/mcp-server' ? 'page' : undefined}
            >
              <Plug size={16} strokeWidth={1.5} aria-hidden="true" />
              <span class="dx-nav__action-label">MCP server</span>
            </a>
          </div>
          <!-- The two page actions live here, not in a top bar. The band they
             came from restated the sidebar brand, the hero eyebrow, and the
             page `<h1>` — three duplications and one row of chrome for two
             buttons. The sidebar renders on the landing page too, so the
             theme toggle stays reachable there. -->
          <div class="dx-nav__footer" role="toolbar" aria-label="Page controls">
            <Tooltip text="View source on GitHub (opens in a new tab)" placement="bottom">
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                href="https://github.com/stevekinney/cinder"
                target="_blank"
                rel="noreferrer"
                aria-label="View source on GitHub (opens in a new tab)"
              >
                <GithubMark size={17} strokeWidth={1.5} aria-hidden="true" />
              </Button>
            </Tooltip>
            <Tooltip text={themeToggleLabel} placement="bottom">
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                onclick={toggleTheme}
                aria-label={themeToggleLabel}
              >
                {#if theme === 'dark'}
                  <Sun size={17} strokeWidth={1.5} aria-hidden="true" />
                {:else}
                  <Moon size={17} strokeWidth={1.5} aria-hidden="true" />
                {/if}
              </Button>
            </Tooltip>
            {@render toolbarActions?.()}
          </div>
        </div>
      </nav>
    {/if}
  </div>
{/if}

{#snippet markdownProse({ html, codeBlocks }: Pick<ProseContent, 'html' | 'codeBlocks'>)}
  <div class="dx-prose readme-content">
    {#each splitReadmeHtml(html) as segment, i (i)}
      {#if segment.type === 'html'}
        {@html segment.content}
      {:else}
        {@const block = codeBlocks[segment.index]}
        {#if block !== undefined}
          <StaticCodeBlock
            code={block.value}
            language={block.language ?? 'plaintext'}
            highlightedHtml={segment.fallbackHtml}
            copyable
          />
        {:else}
          <div class="readme-pre-fallback">{@html segment.fallbackHtml}</div>
        {/if}
      {/if}
    {/each}
  </div>
{/snippet}

{#snippet wrappedType(value: string)}
  {#each value.split(/(?<=[<,])/u) as segment, index (index)}{#if index > 0}<wbr
      />{/if}{segment}{/each}
{/snippet}

{#snippet catalogPart(part: ReturnType<typeof catalogParts>[number])}
  <div id={'part-' + part.id} class="dx-catalog-part">
    <dt>
      {#if part.inline}
        <code>{part.reference ?? catalogComponentLabel(part)}</code>
      {:else}
        <Link href={catalogComponentHref(part.id)}>{catalogComponentLabel(part)}</Link>
      {/if}
    </dt>
    <dd>
      {part.description}
      {#if part.importFrom !== undefined}<code class="dx-part-import"
          >import &#123; {part.reference} &#125; from '{part.importFrom}'</code
        >{/if}
      {#if part.inline && catalogParts(part.id).length > 0}
        <dl class="dx-catalog-parts">
          {#each catalogParts(part.id) as child (child.id)}
            {@render catalogPart(child)}
          {/each}
        </dl>
      {/if}
    </dd>
  </div>
{/snippet}

{#snippet navigationLink(name: string, isChild: boolean)}
  <a
    class={['dx-nav__link', isChild && 'dx-nav__link--child']}
    href={buildComponentHref(name)}
    aria-describedby="component-destination"
    aria-current={name === componentName ? 'page' : undefined}
  >
    {componentLabel(name)}
  </a>
{/snippet}

{#snippet exampleSourcePanel(scenario: string, title: string)}
  {@const source = fetchedSource[scenario]}
  {@const sourceError = sourceErrors[scenario]}
  {#if loadingSource[scenario]}
    <p class="source-loading">Loading…</p>
  {:else if source === null}
    <Callout variant="danger" title="Could not load source">
      <dl class="example-error__detail">
        <dt>Requested</dt>
        <dd>
          <code>
            {sourceError?.url ?? `/example-src/${componentName}/${scenario}`}
          </code>
        </dd>
        <dt>Reason</dt>
        <dd>{sourceError?.detail ?? 'Unknown error'}</dd>
      </dl>
      <div class="example-error__actions">
        <Button
          size="sm"
          variant="secondary"
          aria-label="Retry loading source for {title}"
          onclick={() =>
            fetchExampleSource(componentName, scenario, {
              fetchedSource,
              loadingSource,
              sourceErrors,
            })}
        >
          Retry
        </Button>
      </div>
    </Callout>
  {:else if source !== undefined}
    <CodeBlock highlighter={depictHighlighter} code={source} language="svelte" copyable />
  {/if}
{/snippet}

<style>
  :global(html:has(.dx-shell)) {
    scrollbar-gutter: stable;
  }
  /* A stable root gutter also clips the top layer. During scroll lock, reserve
     that same space on the body so the sheet and its backdrop span the viewport.
     Size the gutters from the reserved width in both states. */
  :global(html:has(.dx-shell):has(dialog:modal)) {
    overflow-y: hidden;
    scrollbar-gutter: auto;
  }
  :global(html:has(.dx-shell):has(dialog:modal) body) {
    scrollbar-gutter: stable;
    container-type: inline-size;
  }
  :global(html:has(dialog:modal)) .dx {
    --dx-gutter: clamp(1.25rem, 4cqi, 3.5rem);
  }

  /* Page surface: pure white in light mode, the system surface in dark. Set
     LOCALLY on the page root via `light-dark()` (which follows `color-scheme`,
     the same switch cinder tokens use) so the global --cinder-surface-canvas token — and
     every other playground iframe — stays untouched. */
  .dx {
    --dx-gutter: clamp(1.25rem, 4vw, 3.5rem);
    /* Wider than the old single-column cap: the page now carries a prose column
       AND a preview column, and 78rem left the prose at ~544px. */
    --dx-max: 104rem;
    --dx-rail: 14.5rem;
    /* Preview column. Wide enough for real component layouts — the previous
       inline stage was a fixed 360px box, far too small for tables, editors,
       and anything with a sidebar of its own. */
    /* The top bar is gone — see `.dx-nav__footer`. Kept as a variable at zero
       rather than deleted, because every sticky offset and scroll-margin on the
       page is expressed as a `calc()` against it. */
    --dx-topbar-h: 0rem;
    min-height: 100vh;
    background: light-dark(oklch(100% 0 0), var(--cinder-surface-canvas));
  }

  /*
   * Component navigation. A plain list of links, deliberately built from bare
   * elements rather than the shell's Sidebar component: this page ships a
   * per-component bundle, and pulling cinder's navigation components in dragged
   * a second Svelte runtime (and the whole component barrel) along with them.
   * Links need neither.
   */
  /* Single root for the documentation branch; see the template comment. */
  .dx-shell {
    /* Let the rail grow with the text without taking over a narrow tablet. */
    --dx-nav-width: min(15rem, 36vw);
    display: contents;
  }

  .dx-nav {
    position: fixed;
    inset-block: 0;
    inset-inline-start: 0;
    z-index: 20;
    width: var(--dx-nav-width);
    overflow-y: auto;
    --nav-brand-height: calc(1.75rem + var(--cinder-space-4) + 2 * var(--cinder-space-2));
    /* A link reached by keyboard stops clear of the pinned search above and dock below. */
    scroll-padding-block: calc(var(--nav-brand-height) + 4rem) 7rem;
    /* Scrolling past the end of the component list stops there instead of scrolling the page. */
    overscroll-behavior: contain;
    padding: 0;
    border-inline-end: 1px solid var(--cinder-border);
    background: var(--cinder-surface-raised);
    display: flex;
    flex-direction: column;
  }

  /* The way home and search stay in reach when the list opens scrolled to a component far down it. */
  .dx-nav__brand {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    display: block;
    flex: none;
    box-sizing: border-box;
    height: var(--nav-brand-height);
    padding: calc(var(--cinder-space-4) + var(--cinder-space-2)) var(--cinder-space-5)
      var(--cinder-space-2);
    background: var(--cinder-surface-raised);
    color: var(--cinder-text-default);
    font-size: 1.75rem;
    line-height: 1;
    text-decoration: none;
  }

  .dx-nav :global(.dx-nav__search) {
    position: sticky;
    inset-block-start: var(--nav-brand-height);
    z-index: 1;
    background: var(--cinder-surface-raised);
  }

  /* Sticks to the bottom of the nav's own scroll box. The list above it grows
     to fill the column, so on a short list the dock still sits at the bottom. */
  .dx-nav__dock {
    position: sticky;
    inset-block-end: 0;
    background: var(--cinder-surface-raised);
  }

  .dx-nav__actions {
    padding-block: var(--cinder-space-1);
    border-block-start: 1px solid var(--cinder-border-muted);
  }

  .dx-nav__action {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-2) var(--cinder-space-5);
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-medium);
    text-decoration: none;
  }
  .dx-nav__action[aria-current='page'] {
    color: var(--cinder-accent-text);
    font-weight: var(--cinder-font-semibold);
  }
  /* A long label wraps beside the icon; it never squeezes the icon. */
  .dx-nav__action :global(svg) {
    flex: none;
  }

  /* The brand and the action span the scrolling sidebar edge to edge, which clips an outset
     ring's sides, so their ring and outline are drawn inside them. */
  .dx-nav__brand:focus-visible,
  .dx-nav__action:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    outline-offset: calc(var(--cinder-ring-width) * -1);
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }

  @media (forced-colors: active) {
    .dx-nav__brand:focus-visible {
      outline-color: ButtonText;
    }
  }
  @media (hover: hover) {
    .dx-nav__action:hover {
      background: var(--cinder-surface-hover);
    }
  }
  .dx-nav__footer {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-1-5, 0.375rem);
    padding: var(--cinder-space-3) var(--cinder-space-4);
    border-block-start: 1px solid var(--cinder-border-muted);
  }
  .dx-nav__list {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-5);
    margin: 0;
    padding: var(--cinder-space-3) 0.875rem var(--cinder-space-5);
    list-style: none;
  }

  .dx-nav__group,
  .dx-nav__sublist {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .dx-nav__list li,
  .dx-toc__list li {
    margin: 0;
  }

  .dx-nav__link {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
    padding: 0.3125rem var(--cinder-space-2);
    border-radius: var(--cinder-radius-md);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    line-height: 1.25rem;
    text-decoration: none;
  }

  .dx-nav__family {
    display: list-item;
    list-style-position: inside;
    cursor: pointer;
  }

  .dx-catalog-parts {
    display: grid;
    gap: var(--cinder-space-3);
  }

  .dx-catalog-parts dd {
    margin: 0;
  }

  .dx-part-import {
    display: block;
    overflow-wrap: anywhere;
  }

  .dx-catalog-part {
    scroll-margin-block-start: calc(var(--dx-nav-bar-height, 0px) + var(--cinder-space-3));
  }

  .dx-nav__link--child {
    padding-inline-start: var(--cinder-space-5);
  }

  @media (hover: hover) {
    .dx-nav__link:hover {
      background: var(--cinder-surface-hover);
      color: var(--cinder-text-default);
    }
  }

  .dx-nav__link[aria-current='page'] {
    background: color-mix(in oklch, var(--cinder-accent-solid), transparent 90%);
    color: var(--cinder-text-default);
    font-weight: var(--cinder-font-semibold);
  }

  /* Lost Gradient's cyan dot marks the page you are on. The weight and the tint say it too. */
  .dx-nav__link[aria-current='page']::after {
    content: '';
    flex: none;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: var(--cinder-radius-full);
    background: light-dark(#1fa9dc, #58cef8);
  }

  /* Focus-ring policy: transparent outline + a ring shadow, so forced-colors mode can still
     paint a real outline. See docs/focus-ring-policy.md. A link spans the scrolling sidebar
     edge to edge, which clips an outset ring's sides, so the ring and the outline are drawn
     inside the link. */
  .dx-nav__link:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    outline-offset: calc(var(--cinder-ring-width) * -1);
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }

  @media (forced-colors: active) {
    /* Forced colors drop the tint and the dot, so the page you are on takes the system's
       selection colors. */
    .dx-nav__link[aria-current='page'],
    .dx-nav__action[aria-current='page'] {
      forced-color-adjust: none;
      background: Highlight;
      color: HighlightText;
    }
    .dx-nav__link[aria-current='page']::after {
      background: HighlightText;
    }
    .dx-nav__link:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
      box-shadow: none;
    }
    .dx-nav__link[aria-current='page']:focus-visible,
    .dx-nav__action[aria-current='page']:focus-visible {
      outline-color: HighlightText;
    }
  }

  /* The fixed navigation and the documentation column share one edge. */
  .dx--with-sidebar {
    margin-inline-start: var(--dx-nav-width);
  }

  /* Narrow viewports: the nav becomes a bar fixed to the bottom edge, so the
     documentation gets the full width and the nav stays in reach. It is last in
     the document, so a static block would sit below the whole page. The search
     palette lists every component, which is why the list leaves. */
  @media (max-width: 720px) {
    .dx-nav {
      inset-block: auto 0;
      inset-inline: 0;
      width: auto;
      flex-direction: row;
      /* Keep room for two rows at enlarged text sizes. Scale the text and controls,
         but cap the empty space so the fixed bar leaves the document readable. */
      flex-wrap: wrap;
      align-items: center;
      gap: min(12px, var(--cinder-space-4)) min(8px, var(--cinder-space-2));
      overflow: visible;
      --bar-padding: min(8px, var(--cinder-space-2));
      padding: var(--bar-padding) min(12px, var(--cinder-space-3))
        calc(var(--bar-padding) + env(safe-area-inset-bottom));
      border-inline-end: 0;
      border-block-start: 1px solid var(--cinder-border);
    }

    .dx-nav__brand {
      position: static;
      height: auto;
      padding: min(4px, var(--cinder-space-1)) 0;
      /* At enlarged text the wordmark stops growing before it pushes search to another row. */
      font-size: min(1.375rem, 10vw);
    }

    .dx-nav :global(.dx-nav__search) {
      /* Leave the wordmark on the search row when the trigger uses its short label. */
      position: static;
      flex: 1 0 min(10.5rem, 168px);
      max-inline-size: 100%;
      padding: 0;
    }

    .dx-nav__list {
      display: none;
    }

    /* Keep the four shortcuts together. When they get a row of their own,
       there is room to name the theme builder as well. */
    .dx-nav__dock {
      position: static;
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex: 1 0 12.5rem;
      max-inline-size: 100%;
      container-type: inline-size;
    }

    .dx-nav__actions {
      display: flex;
      align-items: center;
      gap: min(12px, var(--cinder-space-3));
      padding: 0;
      border-block-start: 0;
    }

    .dx-nav__action {
      position: relative;
      flex: none;
      justify-content: center;
      padding: var(--cinder-space-2);
    }
    /* Color marks the current page here: a heavier label would crowd the page controls. */
    .dx-nav__action[aria-current='page'] {
      font-weight: var(--cinder-font-medium);
    }

    .dx-nav__action::after {
      content: '';
      position: absolute;
      inset-block: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));
      inset-inline: min(0px, calc((100% - var(--cinder-touch-target-min)) / 2));
    }

    .dx-nav__action-label {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }

    /* The icon aligns with the brand even when the text beside it no longer fits. */
    @container (min-width: 272px) {
      .dx-nav__action {
        padding: var(--cinder-space-1) 0;
      }
      .dx-nav__action :global(svg) {
        width: max(16px, 1em);
        height: max(16px, 1em);
      }
    }

    @container (min-width: 17rem) {
      .dx-nav__action:not(.dx-nav__action--secondary) .dx-nav__action-label {
        position: static;
        width: auto;
        height: auto;
        overflow: visible;
        clip-path: none;
      }
    }

    /* The second label shows once the row has room for both beside the page controls. */
    @container (min-width: 21.5rem) {
      .dx-nav__action-label {
        position: static;
        width: auto;
        height: auto;
        overflow: visible;
        clip-path: none;
      }
    }

    .dx-nav__footer {
      gap: min(16px, var(--cinder-space-4));
      padding: 0;
      border-block-start: 0;
    }

    .dx--with-sidebar {
      margin-inline-start: 0;
      padding-block-end: calc(var(--dx-nav-bar-height, 6rem) + env(safe-area-inset-bottom));
    }

    /* Focus scrolls a control into view above the bar, not under it. The root scroller cannot
       read the bar's measured height, so each control keeps the margin itself. */
    .dx--with-sidebar
      :global(
        :is(a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex='-1']))
      ) {
      scroll-margin-block-end: calc(
        var(--dx-nav-bar-height, 6rem) + env(safe-area-inset-bottom) + var(--cinder-space-2)
      );
    }
  }

  .dx__inner {
    max-width: var(--dx-max);
    margin-inline: auto;
    padding-inline: var(--dx-gutter);
    min-width: 0;
  }

  .dx-error-region {
    padding-block: var(--cinder-space-8);
  }

  /* ===== Hero ===== */
  .dx-hero {
    padding-block: clamp(2rem, 3.5vw, 2.75rem) clamp(1.25rem, 2.5vw, 1.75rem);
  }
  .dx-category {
    margin: 0 0 var(--cinder-space-3);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  .dx-hero h1 {
    margin: 0;
    color: var(--cinder-text-default);
    font-family: var(--playground-font-brand);
    font-size: clamp(2.25rem, 6vw, 3.25rem);
    font-weight: 600;
    line-height: 1.05;
    letter-spacing: -0.03em;
    text-wrap: balance;
  }
  .dx-hero__lede {
    max-width: 52ch;
    margin: var(--cinder-space-4) 0 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-lg);
    line-height: 1.5;
    text-wrap: pretty;
  }

  .dx-import {
    display: inline-flex;
    align-items: center;
    gap: var(--cinder-space-2);
    max-width: 100%;
    margin-block-start: var(--cinder-space-5);
    padding: var(--cinder-space-1-5, 0.375rem) var(--cinder-space-2)
      var(--cinder-space-1-5, 0.375rem) var(--cinder-space-4);
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-surface-inset);
  }
  .dx-import__code {
    /* A block, not a flex container: its text and highlighted spans must flow
       and wrap as one run. The control centers it vertically. */
    display: block;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    /* Wraps inside the control at narrow widths so the whole statement stays
       visible without scrolling or widening the page. */
    min-inline-size: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  /* ===== Layout + TOC ===== */
  /*
   * Documentation: ONE column, full width, below the Playground. The preview no
   * longer takes a fixed 38rem out of every page — that rail is what crushed the accessibility
   * notes into a half-width sub-column, shredded the keyboard-shortcut table to
   * one word per line, and forced the props table into stacked six-line cards at
   * ordinary desktop widths.
   */
  .dx-layout {
    padding-block: clamp(1.25rem, 2vw, 1.75rem) clamp(3rem, 6vw, 5rem);
    min-width: 0;
  }

  /*
   * Playground: one card holding the width controls, the preview and the code that
   * draws it, with the props panel beside it. The card takes the space; the panel
   * takes what a form needs and no more. The documentation follows directly below.
   */
  .dx-playground {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 24.5rem);
    gap: var(--cinder-space-6);
    padding-block: var(--cinder-space-8) clamp(1rem, 2vw, 1.5rem);
    align-items: start;
  }
  .dx-playground__stage:only-child {
    grid-column: 1 / -1;
  }
  .dx-playground__stage,
  .dx-playground__panel {
    min-width: 0;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-surface);
  }
  .dx-playground__stage {
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  /* A note alone belongs in the page flow. Fractional line boxes can otherwise
     create a separate scroll region with no keyboard target. */
  @media (width > 1000px) {
    .dx-playground__panel--interactive {
      position: sticky;
      /* Clears the section tabs, which stick to the top of the page. */
      top: calc(var(--dx-topbar-h) + 4.5rem);
      max-height: calc(100vh - var(--dx-topbar-h) - 6rem);
      overflow: auto;
      overscroll-behavior: contain;
    }
  }
  @media (max-width: 1000px) {
    .dx-playground {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .dx-content--guide {
    padding-block: clamp(1.25rem, 2vw, 1.75rem) clamp(3rem, 6vw, 5rem);
    max-width: 78rem;
  }
  /* Preview controls: the card's first row. */
  .dx-viewport {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-2) var(--cinder-space-3);
    padding: var(--cinder-space-2-5, 0.625rem) var(--cinder-space-4);
    border-block-end: 1px solid var(--cinder-border-muted);
  }
  .dx-viewport__expand {
    margin-inline-start: auto;
  }
  .dx-viewport__readout {
    color: var(--cinder-text-subtle);
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    font-variant-numeric: tabular-nums;
  }
  .dx-viewport__readout:empty {
    position: absolute;
  }
  /* The widths and Expand share one line on the narrowest phone, where Expand wrapped alone. */
  @media (max-width: 359.98px) {
    .dx-viewport {
      column-gap: var(--cinder-space-1);
      padding-inline: var(--cinder-space-1-5);
    }
  }
  /* A phone has room for the widths and one icon, so the words and the readout stay for a screen
     reader only and the controls keep to one row. */
  @media (max-width: 30rem) {
    .dx-viewport__expand :global(.cinder-button) {
      gap: 0;
      padding-inline: var(--cinder-space-2);
    }
    .dx-viewport__expand-label,
    .dx-viewport__readout {
      position: absolute;
      overflow: hidden;
      inline-size: 1px;
      block-size: 1px;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }

  /*
   * The stage takes the simulated width, centred, so a narrow setting reads as a device. A width
   * wider than the card still has to be reachable, so the area around the stage scrolls to it.
   */
  .dx-playground__scroll {
    display: flex;
    flex: 1;
    overflow-x: auto;
  }
  .dx-playground__scroll.is-sized {
    background: var(--cinder-surface-inset);
  }
  .dx-playground__scroll .dx-stage {
    display: flex;
    flex: none;
    flex-direction: column;
    width: var(--dx-stage-w, 100%);
    margin: 0 auto;
    border: 0;
    border-radius: 0;
    box-shadow: none;
  }
  .dx-playground__stage .dx-stage__canvas {
    flex: 1;
    min-height: 8rem;
  }
  /* The code block's own inset, so the controls, the component, the caption and the code all start
     on one line. */
  .dx-playground__stage :is(.dx-stage__canvas, .dx-stage__note) {
    padding-inline: var(--cinder-space-4);
  }
  /* The code is the card's last row, so the card's border is the only one it has. */
  .dx-playground__snippet {
    border-block-start: 1px solid var(--cinder-border);
  }
  .dx-playground__snippet :global(.cinder-code-block) {
    --cinder-code-block-edge: transparent;
    border: 0;
    border-radius: 0;
  }
  /* Examples and demos may intentionally have a minimum usable width (a
     permission matrix or sortable row cannot collapse into 200px). Keep that
     width reachable inside its own stage instead of letting it widen the page. */
  .dx-stage__canvas {
    max-width: 100%;
    min-width: 0;
    overflow-x: auto;
  }
  .dx-stage__canvas:focus-visible {
    outline: var(--cinder-ring-width) solid var(--cinder-ring-color);
    outline-offset: calc(-1 * var(--cinder-ring-width));
  }
  /* A stage taller than the window scrolls whole; a shorter one still fills it. */
  .dx.is-focus-mode .dx-playground__stage .dx-stage {
    align-self: flex-start;
    min-height: 100%;
  }

  /* Synthesized structural values — shown read-only so the reader can see what
     the preview actually renders with, and that it matches the snippet. */
  .dx-play__seeds {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    padding: 0 var(--cinder-space-4) var(--cinder-space-3);
  }
  .dx-play__seeds .dx-play__controls-head {
    padding-inline: 0;
  }
  .dx-seed {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-1);
    min-width: 0;
  }
  .dx-seed__name {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-default);
  }
  .dx-seed__value {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-2xs);
    color: var(--cinder-text-muted);
    overflow-wrap: anywhere;
  }

  /* Compose-guidance copy, shown on a compound part's stage in place of a
     preview it structurally cannot have. */
  .dx-stage__compose {
    margin: 0;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    line-height: 1.5;
  }

  /* The honest replacement for the old blanket "no adjustable props" line. It
     sits INSIDE the playground block alongside whatever the section could still
     show, rather than standing in for the section. */
  .dx-play__note {
    margin: 0;
    overflow-wrap: anywhere;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    line-height: 1.5;
  }
  .dx-play__note code {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-default);
  }

  /*
   * Focus mode expands the stage over the whole viewport. Pure CSS on one
   * document — the old implementation needed an iframe and postMessage.
   */
  .dx.is-focus-mode .dx-playground__stage {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: flex;
    height: 100vh;
    height: 100dvh;
    padding: var(--cinder-space-5);
    background: var(--cinder-surface-canvas);
  }
  .dx.is-focus-mode .dx-playground__panel,
  .dx.is-focus-mode .dx-stage__note,
  .dx.is-focus-mode .dx-toc,
  .dx.is-focus-mode .dx-content,
  .dx.is-focus-mode .dx-hero {
    display: none;
  }

  /* The nav sits outside `.dx`, so the rule above cannot reach it. Left visible
     it stayed focusable underneath the full-viewport preview — keyboard users
     would tab into links they cannot see. */
  .dx-shell:has(.dx.is-focus-mode) .dx-nav {
    display: none;
  }
  .dx-toc {
    position: sticky;
    top: var(--dx-topbar-h);
    z-index: 30;
    border-block-end: 1px solid var(--cinder-border);
    /* Opaque: the page scrolls beneath it. */
    background: light-dark(oklch(100% 0 0), var(--cinder-surface-canvas));
    min-width: 0;
  }
  .dx-toc__list {
    list-style: none;
    margin-block: 0;
    padding-block: 0;
    display: flex;
    flex-direction: row;
    gap: var(--cinder-space-6);
    overflow-x: auto;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
  }
  .dx-toc__list::-webkit-scrollbar {
    display: none;
  }
  /* Tabs that run past an edge fade there, so a cut word reads as more to scroll to. A strip that
     fits has no scroll range, so nothing fades. Chromium holds the last value once a strip grows to
     fit, so the wide layout, where every strip fits, leaves the animation out. So does reduced
     motion, which cuts every animation to its end and would fade the wrong edge. */
  @media (max-width: 40rem) and (prefers-reduced-motion: no-preference) {
    @supports (animation-timeline: scroll()) {
      .dx-toc__list {
        mask-image: linear-gradient(
          to right,
          transparent,
          black var(--dx-toc-fade-start),
          black calc(100% - var(--dx-toc-fade-end)),
          transparent
        );
        animation: dx-toc-fade linear;
        animation-timeline: scroll(self inline);
      }
    }
  }
  @property --dx-toc-fade-start {
    syntax: '<length>';
    inherits: false;
    initial-value: 0px;
  }
  @property --dx-toc-fade-end {
    syntax: '<length>';
    inherits: false;
    initial-value: 0px;
  }
  @keyframes dx-toc-fade {
    from {
      --dx-toc-fade-end: 2.5rem;
    }
    to {
      --dx-toc-fade-start: 2.5rem;
    }
  }
  .dx-toc__link {
    display: block;
    padding-block: var(--cinder-space-3) calc(var(--cinder-space-3) - 2px);
    border-block-end: 2px solid transparent;
    white-space: nowrap;
    color: var(--cinder-text-muted);
    text-decoration: none;
    font-size: var(--cinder-text-sm);
    line-height: 1.4;
    transition:
      color 120ms ease,
      border-color 120ms ease;
  }
  @media (hover: hover) {
    .dx-toc__link:hover {
      color: var(--cinder-text-default);
    }
  }
  .dx-toc__link[data-active] {
    color: var(--cinder-text-default);
    font-weight: var(--cinder-font-semibold);
    border-block-end-color: var(--cinder-text-default);
  }
  /* The strip scrolls sideways, which clips an outset ring, so the ring is drawn inside. */
  .dx-toc__link:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }
  @media (forced-colors: active) {
    /* Forced colors paint a transparent border, which underlined every tab. */
    .dx-toc__link {
      border-block-end-color: Canvas;
    }
    .dx-toc__link[data-active] {
      border-block-end-color: Highlight;
    }
    .dx-toc__link:focus-visible {
      outline: var(--cinder-ring-width) solid LinkText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
      box-shadow: none;
    }
  }

  /* ===== Sections ===== */
  .dx-content {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: clamp(2.5rem, 4vw, 3.5rem);
  }
  .dx-section {
    scroll-margin-block-start: calc(var(--dx-topbar-h) + 4rem);
  }
  .dx-section__title {
    margin: 0 0 var(--cinder-space-5);
    color: var(--cinder-text-default);
    font-family: var(--playground-font-brand);
    font-size: 1.75rem;
    font-weight: 600;
    line-height: 1.15;
    letter-spacing: -0.02em;
  }

  .dx-prose {
    color: var(--cinder-text-muted);
    line-height: var(--cinder-leading-relaxed);
    text-wrap: pretty;
  }

  .dx-prose > :global(p),
  .dx-prose > :global(ul),
  .dx-prose > :global(ol) {
    /* A `ch` is the width of a zero, wider than this face's average letter: 70ch held about 94
       characters a line, and up to 1.5 letters fit a `ch` in plain lowercase. 50ch keeps every
       line within 75 characters, the longest comfortable line. */
    max-inline-size: 50ch;
  }

  /* README prose */
  .readme-content :global(h1),
  .readme-content :global(h2),
  .readme-content :global(h3) {
    color: var(--cinder-text-default);
    font-weight: var(--cinder-font-semibold);
    line-height: var(--cinder-leading-tight);
    margin: var(--cinder-space-6) 0 var(--cinder-space-3);
  }
  .readme-content :global(h1:first-child),
  .readme-content :global(h2:first-child),
  .readme-content :global(h3:first-child) {
    margin-top: 0;
  }
  /* A README heading is a link target (`/page/table#readme-usage`), so a jump to it must clear the
     sticky top bar, as a jump to a section does. */
  .readme-content :global(h1[id]),
  .readme-content :global(h2[id]),
  .readme-content :global(h3[id]),
  .readme-content :global(h4[id]),
  .readme-content :global(h5[id]),
  .readme-content :global(h6[id]) {
    scroll-margin-block-start: calc(var(--dx-topbar-h) + 4rem);
  }
  /* Component README titles are removed in the documentation transform; keep
     this defensive rule for fixture and malformed-content paths. The landing
     README title is instead omitted structurally in the server renderer, so it
     never contributes a duplicate H1 to exported or hydrated markup. */
  .readme-content :global(h1:first-child) {
    display: none;
  }
  /*
   * ONE prose scale, for both surfaces.
   *
   * These rules used to be split across four overlapping selector families —
   * `.dx-prose`, `.readme-content`, `.dx-content--guide`, and the
   * `.cinder-markdown-content` utility that is served on every page and applied
   * to neither of them. The landing page and the component README therefore
   * disagreed on `pre`, `table`, and inline `code` for no reason anyone had
   * chosen. The landing family now carries only its LAYOUT rules.
   */
  .readme-content :global(p),
  .readme-content :global(ul),
  .readme-content :global(ol),
  .readme-content :global(dl),
  .readme-content :global(table),
  .readme-content :global(blockquote),
  .readme-content :global(hr) {
    margin: 0 0 var(--cinder-space-4);
  }
  .readme-content :global(h4),
  .readme-content :global(h5),
  .readme-content :global(h6) {
    color: var(--cinder-text-default);
    font-weight: var(--cinder-font-semibold);
    line-height: var(--cinder-leading-tight);
    margin: var(--cinder-space-5) 0 var(--cinder-space-2);
  }
  /* Matches the CodeBlock component's light surface, and for the same reason: these
   * blocks carry Shiki-highlighted markup, and `github-light` is fitted to #ffffff
   * with almost no margin (its keyword red is 4.58:1 on white against a 4.5:1 AA
   * floor). A tinted field here fails WCAG exactly as it does in the component, so
   * the definition comes from the border rather than the fill. */
  .readme-content :global(pre) {
    margin-block-end: var(--cinder-space-4);
    padding: var(--cinder-space-4);
    overflow-x: auto;
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-surface-raised);
  }
  /* A CodeBlock renders its own <pre> INSIDE its own bordered, rounded, clipped
   * container, so the prose rule above was painting a second bordered rounded box
   * within the first — the doubled corners visible on every documentation code
   * sample. The component owns its frame; the prose rule applies only to bare
   * <pre> in README markdown.
   *
   * The same goes for scrolling: the block's focusable `.cinder-code-block__viewport`
   * owns horizontal overflow. Inheriting the prose rule's `overflow-x: auto` made the
   * inner <pre> a second, unfocusable scroll region whenever a line was wider than the
   * viewport (axe `scrollable-region-focusable`, on plaintext README blocks at 390px). */
  .readme-content :global(.cinder-code-block pre) {
    margin-block-end: 0;
    /* Under the block's own language row, as it spaces a highlighted sample. */
    padding-block-start: var(--cinder-space-2);
    overflow-x: visible;
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  @media (max-width: 720px) {
    .readme-content :global(pre),
    .readme-content :global(pre code) {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    /* A CodeBlock sizes its <pre> to its longest line, which would leave nothing to wrap. */
    .readme-content :global(.cinder-code-block pre) {
      width: auto;
    }
    .readme-content :global(:is(th, td)) {
      padding-inline: var(--cinder-space-2);
    }
  }
  /* Inline code in prose wraps rather than widening the page: an API name such as
   * `exportAggregateReviewJson()` in a README list item is wider than a phone column. */
  .readme-content :global(a),
  .readme-content :global(:not(pre) > code) {
    overflow-wrap: anywhere;
  }
  /* Let table columns budget for complete identifiers. The table already owns
     a keyboard-scrollable region if a path cannot fit even at a slash. */
  .readme-content :global(td > code) {
    overflow-wrap: normal;
  }
  .readme-content :global(pre code) {
    padding: 0;
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
  }
  .readme-content :global(th) {
    border-block-end-width: var(--cinder-border-width);
  }
  .readme-content :global(table) {
    width: 100%;
    border-collapse: collapse;
  }
  /* The table's own scroll region (see `readme-tables.ts`): a wide table scrolls here instead of
   * widening the page, and the region takes focus so keyboard users can scroll it. */
  .readme-content :global(.readme-table-scroll) {
    max-width: 100%;
    overflow-x: auto;
  }
  .readme-content :global(.readme-table-scroll:focus-visible) {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }
  @media (forced-colors: active) {
    /* Forced colors drop the box-shadow ring; draw the outline inside the region instead. */
    .readme-content :global(.readme-table-scroll:focus-visible) {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
    }
  }
  .readme-content :global(blockquote) {
    padding-inline-start: var(--cinder-space-4);
    border-inline-start: 2px solid var(--cinder-border);
    color: var(--cinder-text-muted);
  }
  /*
   * A block element needs MORE separation from the prose that follows it than
   * two paragraphs need from each other — otherwise a code block, table, or
   * callout reads as though the next sentence belongs to it. Everything above
   * shares one trailing margin; this adds the extra only where a block is
   * followed by prose.
   */
  .readme-content
    :global(
      :is(pre, table, blockquote, ul, ol, dl, .cinder-code-block, .cinder-callout)
        + :is(p, h1, h2, h3, h4, h5, h6)
    ) {
    margin-block-start: var(--cinder-space-6);
  }
  .readme-content :global(.cinder-code-block),
  .readme-pre-fallback {
    margin-block-end: var(--cinder-space-4);
  }
  .readme-pre-fallback {
    overflow-x: auto;
  }
  /* Same reason as the block above: an inline code span filled with white is
   * invisible against a white page. */
  .readme-content :global(code) {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-code);
    background: var(--cinder-surface-inset);
    padding-inline: 0.2em;
    border-radius: var(--cinder-radius-sm);
  }

  /* ===== Doc-page code-block overrides =====
     Keep the component-owned viewport visibly scrollable in documentation
     surfaces without creating nested scroll regions inside the highlighted
     or plain <pre> content. */
  .dx :global(.cinder-code-block__viewport) {
    scrollbar-width: auto;
  }

  /* ===== Preview stage ===== */
  .dx-stage {
    /* What stands on the stage, and "Show code" under it, share this inset. */
    --dx-stage-inset: clamp(1rem, 2.5vw, 1.75rem);
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-surface);
    overflow: hidden;
    box-shadow: var(--cinder-shadow-sm);
    margin-block-start: var(--cinder-space-6);
  }
  .dx-stage__bar {
    display: flex;
    align-items: center;
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-2) var(--cinder-space-3) var(--cinder-space-2) var(--cinder-space-4);
    border-block-end: 1px solid var(--cinder-border-muted);
    background: var(--cinder-surface-raised);
  }
  .dx-stage__label {
    margin-inline-end: var(--cinder-space-1);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-xs);
    font-weight: var(--cinder-font-semibold);
  }
  .dx-stage__title {
    margin: 0;
    font-size: var(--cinder-text-sm);
    font-weight: 600;
    color: var(--cinder-text);
  }
  .dx-reference__label {
    margin: 0 0 var(--cinder-space-2);
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
  }
  .dx-stage__canvas {
    padding: var(--dx-stage-inset);
  }
  /* "Show code" is the stage card's footer, not a second card inside it: the
     stage already draws the border, radius and shadow, so the Accordion keeps
     only a divider above it. */
  .dx-stage :global(.cinder-accordion.dx-stage__source) {
    --cinder-accordion-item-trigger-padding-inline: var(--dx-stage-inset);
    --cinder-accordion-item-panel-inner-padding-inline: var(--dx-stage-inset);
    border: 0;
    border-block-start: 1px solid var(--cinder-border-muted);
    border-radius: 0;
  }
  .dx-stage__note {
    margin: 0;
    /* The canvas's own inset, so the caption starts where the component above it does. */
    padding: var(--cinder-space-2) var(--dx-stage-inset);
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-subtle);
  }
  /* Snapshot-mode body: just the mounted examples, no docs chrome, so the
     visual-regression / a11y harness captures a clean component mount. The light
     surface is pure white (carried over from the docs page) so translucent
     component backgrounds — e.g. a selected tree row's 15%-accent fill —
     composite over the same white the visual baselines were captured against,
     rather than the body's grey `--cinder-surface-canvas`, which would shift the contrast. */
  .snapshot-examples {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-6);
    background: light-dark(oklch(100% 0 0), var(--cinder-surface-canvas));
  }

  .snapshot-empty-heading {
    margin: 0;
    font-family: var(--cinder-font-sans);
    font-size: var(--cinder-text-xl);
    font-weight: var(--cinder-font-weight-semibold);
    /* Explicit token (not `inherit`) so contrast is computed against the white
       snapshot surface, keeping axe's color-contrast check green. */
    color: var(--cinder-text-default);
  }

  .snapshot-owner-note {
    margin: 0;
    font-family: var(--cinder-font-sans);
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-default);
  }

  .example-preview {
    display: block;
    min-height: 2rem;
  }
  .dx-playground .dx-stage__canvas:has(> :global([data-example-preview-inline])) {
    display: flex;
    flex-direction: column;
    justify-content: safe center;
  }
  .example-preview:global([data-example-preview-inline]) {
    /* Centered in what is on screen, so a stage wider than the card doesn't cut it off. */
    max-inline-size: calc(var(--dx-stage-room, 100%) - 2 * var(--dx-stage-inset));
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
  }
  .preview-loading {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--cinder-space-2);
    min-height: 7rem;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
  }
  /* Frame chat examples so they read as a bounded chat surface — the way a
     consumer would drop the Chat into a card in a real app. Docs-only: the
     component itself stays unbordered so consumers control their own framing.
     Scoped to the live `.dx-stage__canvas` (NOT `.snapshot-examples`) so the
     visual-regression / axe snapshots keep capturing the bare component.
     `.chat-container` only appears on the Chat page. */
  .dx-stage__canvas .example-preview :global(.chat-container) {
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    overflow: hidden;
  }
  .example-preview :global(.example-preview-row) {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--cinder-space-4);
  }
  .example-preview :global(.example-preview-column) {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--cinder-space-4);
  }

  /* ===== Use / Avoid ===== */
  .dx-guide {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
    gap: var(--cinder-space-6) var(--cinder-space-8);
  }
  .dx-guide h3 {
    margin: 0 0 var(--cinder-space-2);
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
  }
  .dx-guide ul {
    max-width: 60ch;
    margin: 0;
    padding-inline-start: 1.125rem;
  }
  .dx-guide li {
    padding-block: 2px;
    color: var(--cinder-text-muted);
    font-size: var(--cinder-text-sm);
    line-height: 1.5;
  }
  .dx-guide li::marker {
    color: var(--cinder-text-subtle);
  }
  .dx-guide__alt {
    color: var(--cinder-accent-text);
    font-weight: var(--cinder-font-medium);
  }
  .dx-guide__alt:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
    border-radius: var(--cinder-radius-sm);
  }
  @media (forced-colors: active) {
    .dx-guide__alt:focus-visible {
      outline: var(--cinder-ring-width) solid LinkText;
      outline-offset: 3px;
      box-shadow: none;
    }
  }

  /* ===== Playground ===== */
  .dx-playground__panel > p {
    padding: var(--cinder-space-3) var(--cinder-space-4);
  }
  .dx-playground__panel > :not(:first-child) {
    border-block-start: 1px solid var(--cinder-border-muted);
  }
  .dx-play__skipped {
    margin: 0;
    font-size: var(--cinder-text-xs);
    color: var(--cinder-text-subtle);
  }
  .dx-play__controls-head {
    padding: var(--cinder-space-3) var(--cinder-space-4);
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
  }
  /* The label and description sit above the control, so a long prop name keeps
     its line. A switch is small enough to stay at the end of the label's row. */
  .dx-ctl {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-3-5, 0.875rem) var(--cinder-space-4);
    border-block-start: 1px solid var(--cinder-border-muted);
  }
  .dx-ctl:first-child {
    border-block-start: 0;
  }
  .dx-ctl__text {
    min-width: 0;
  }
  .dx-ctl__name {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-default);
    /* Break only when a token genuinely overflows the column, never per-character. */
    overflow-wrap: break-word;
  }
  .dx-ctl__desc {
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    margin-block-start: 2px;
    line-height: 1.45;
  }
  /* A boolean control keeps its label and toggle on one row (the toggle is small);
     the label text can shrink and the toggle pins to the inline end. */
  .dx-ctl--inline {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-3);
  }
  .dx-ctl--inline .dx-ctl__text {
    flex: 1;
  }

  /* ===== Examples ===== */
  .dx-examples {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: var(--cinder-space-10);
  }
  .dx-example {
    scroll-margin-block-start: calc(var(--dx-topbar-h) + 4rem);
  }
  .dx-example__head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--cinder-space-4);
    margin-block-end: var(--cinder-space-3);
  }
  .dx-example__title {
    font-size: var(--cinder-text-lg);
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-default);
    margin: 0;
  }
  .dx-example__desc {
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-subtle);
    margin: 2px 0 0;
    max-width: 60ch;
  }
  .dx-example__body {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
  }
  .dx-example__body .dx-stage {
    margin-block-start: 0;
  }
  .source-loading {
    margin: 0;
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-subtle);
    font-style: italic;
  }
  .example-error__message {
    margin: 0;
    font-weight: var(--cinder-font-medium);
  }
  .example-error__stack {
    margin: var(--cinder-space-3) 0 0;
    padding: var(--cinder-space-3);
    border-radius: var(--cinder-radius-sm);
    background: var(--cinder-surface-inset);
    color: var(--cinder-text-subtle);
    font-size: var(--cinder-text-xs);
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-x: auto;
    max-height: 16rem;
  }
  .example-error__detail {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: var(--cinder-space-1) var(--cinder-space-4);
    margin: 0;
    font-size: var(--cinder-text-sm);
  }
  .example-error__detail dt {
    font-weight: var(--cinder-font-medium);
    color: var(--cinder-text-subtle);
  }
  .example-error__detail dd {
    margin: 0;
    word-break: break-word;
  }
  .example-error__actions {
    display: flex;
    gap: var(--cinder-space-2);
    margin-block-start: var(--cinder-space-4);
  }

  /* ===== Props table ===== */
  .props-section {
    container: props-section / inline-size;
  }
  .props-table-scroll {
    overflow-x: auto;
    overscroll-behavior-x: contain;
    border-radius: var(--cinder-radius-sm);
  }
  .props-table-scroll:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: inset 0 0 0 var(--cinder-ring-width) var(--cinder-ring-color);
  }
  .props-section :global(.cinder-table__caption) {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  .props-name,
  .props-type,
  .props-default {
    font-family: var(--cinder-font-mono);
    font-size: var(--cinder-text-sm);
  }
  .props-default {
    white-space: nowrap;
  }
  .props-name {
    font-weight: var(--cinder-font-medium);
    color: var(--cinder-accent-text);
  }
  .props-type {
    display: inline-flex;
    flex-direction: column;
    gap: var(--cinder-space-0-5, 0.125rem);
    align-items: flex-start;
    max-inline-size: 40rem;
    min-inline-size: 0;
    overflow-wrap: break-word;
  }
  .props-type__member {
    white-space: pre-wrap;
    max-width: 28rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }
  .props-type--union .props-type__member {
    display: flex;
    align-items: baseline;
    gap: 0.35ch;
  }
  .props-type__sep {
    color: var(--cinder-text-subtle);
    user-select: none;
  }
  .props-name-cell {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-1-5, 0.375rem);
  }
  /* The cap's escape hatch. Nothing is discarded — a reader checking whether a
     given member exists can still open it. */
  .props-type__more {
    margin-block-start: var(--cinder-space-1);
  }
  .props-type__more > summary {
    display: inline-block;
    cursor: pointer;
    list-style: none;
    color: var(--cinder-accent-text);
    font-size: var(--cinder-text-xs);
  }
  .props-type__more > summary::-webkit-details-marker {
    display: none;
  }
  .props-type__more > summary:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
    border-radius: var(--cinder-radius-sm);
  }
  @media (forced-colors: active) {
    .props-type__more > summary:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: 2px;
      box-shadow: none;
    }
  }
  /* All-short members (country codes, HTML tag names) wrap as one line rather
     than a 245-row column. */
  .props-type--union-compact {
    flex-direction: row;
    flex-wrap: wrap;
    column-gap: 0.35ch;
  }
  .props-description {
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
  }
  /* A table asks for the width of its longest unwrapped cell, and a description is a whole sentence
     or more: Callout's table came out 5,196px wide in a 938px column. In columns, the table takes the
     page's width and its cells wrap. A description keeps a readable width at both ends, and a table
     that still cannot fit scrolls as before. */
  @container props-section (min-width: 34.01rem) {
    .props-section :global(.cinder-table-scroll > .cinder-table) {
      min-inline-size: 100%;
      inline-size: 100%;
    }
    .props-description {
      display: block;
      min-inline-size: 14rem;
      max-inline-size: 40rem;
    }
  }
  .props-dash {
    color: var(--cinder-text-subtle);
  }

  .props-table-scroll {
    position: relative;
  }
  /* The fade affordance renders ONLY when the table actually overflows
     horizontally — gated by the `is-scrollable` class that `scrollOverflowSentinel`
     toggles via ResizeObserver. Without this gate a non-overflowing table would
     show a misleading fade over its right edge (the always-on version reviewers
     flagged). */
  .props-table-scroll.is-scrollable::after {
    content: '';
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 3rem;
    pointer-events: none;
    background: linear-gradient(
      to right,
      transparent,
      var(--cinder-surface-raised, var(--cinder-surface)) 80%
    );
  }

  /* Narrow container → stacked cards (same ::before-label pattern as before). */
  @container props-section (max-width: 34rem) {
    .props-table-scroll {
      /* Some generated TypeScript signatures remain wider than a phone-sized
       * card. Keep that overflow on the table's own scroll surface instead of
       * allowing it to widen the whole documentation page. */
      overflow-x: auto;
    }
    .props-table-scroll.is-scrollable::after {
      display: none;
    }
    .props-section :global(.cinder-table) {
      display: block;
      inline-size: 100%;
      /* A table is at least as wide as its longest unwrapped cell; a card wraps instead. */
      min-inline-size: 0;
    }
    .props-section :global(.cinder-table thead) {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
    }
    .props-section :global(.cinder-table tbody),
    .props-section :global(.cinder-table tr) {
      display: block;
    }
    .props-section :global(.cinder-table tr) {
      padding-block: var(--cinder-space-3);
      border-block-end: 1px solid var(--cinder-border-muted);
    }
    /* A card reads like an entry: the name, then its type and default in code, then a description as
       wide as the card. Their faces tell them apart, so only the default is named: alone, a value
       such as `false` says nothing. */
    .props-section :global(.cinder-table td) {
      display: block;
      padding: var(--cinder-space-0-5) var(--cinder-space-3);
      border: none;
      text-align: start;
      overflow-wrap: anywhere;
    }
    .props-section :global(.cinder-table td:has(> .props-dash)) {
      display: none;
    }
    .props-section :global(.cinder-table td[data-label='Default'])::before {
      content: attr(data-label) ' ';
      color: var(--cinder-text-subtle);
      font-size: var(--cinder-text-sm);
    }
    .props-section :global(.cinder-table td[data-label='Description']) {
      padding-block-start: var(--cinder-space-1-5);
    }
    .props-name {
      font-size: var(--cinder-text-base);
      font-weight: var(--cinder-font-semibold);
    }
    .props-default {
      white-space: normal;
    }
    /* The values run on across the card. One to a line, they pushed the description down the page. */
    .props-type--union {
      flex-flow: row wrap;
      column-gap: 0.35ch;
    }
  }

  /* ===== Accessibility ===== */
  .dx-a11y-alert {
    margin-block-end: var(--cinder-space-5);
  }
  /*
   * One column. The two-column split existed only because the prose column was
   * ~38rem short — it is what crushed the accessibility notes into a half-width
   * sub-column beside the shortcut table. With the documentation view at full
   * width there is nothing to work around.
   */
  .dx-a11y {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--cinder-space-5);
    align-items: start;
  }
  .dx-keys {
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    overflow: hidden;
    background: var(--cinder-surface-raised);
    box-shadow: var(--cinder-shadow-sm);
  }
  .dx-keys__row {
    display: grid;
    grid-template-columns: 9rem 1fr;
    gap: var(--cinder-space-3);
    align-items: start;
    padding: var(--cinder-space-3) var(--cinder-space-4);
    font-size: var(--cinder-text-sm);
  }
  .dx-keys__key-list {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--cinder-space-1);
    min-inline-size: 0;
  }
  .dx-keys__separator {
    color: var(--cinder-text-muted);
  }
  .dx-keys__alternative {
    display: inline-flex;
    gap: var(--cinder-space-1);
    align-items: center;
  }
  .dx-keys__row + .dx-keys__row {
    border-block-start: 1px solid var(--cinder-border-muted);
  }
  .dx-keys__action {
    color: var(--cinder-text-muted);
    line-height: 1.4;
  }
  .dx-notes {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-3);
  }
  .dx-note {
    display: grid;
    grid-template-columns: 1.1rem 1fr;
    gap: var(--cinder-space-2-5, 0.625rem);
    font-size: var(--cinder-text-sm);
    color: var(--cinder-text-muted);
    line-height: var(--cinder-leading-snug);
  }
  .dx-note :global(svg) {
    color: var(--cinder-accent-text);
    margin-top: 1px;
  }

  /* ===== Related ===== */
  .dx-family-comparison {
    margin-block-end: var(--cinder-space-3);
  }

  .dx-related {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
    gap: var(--cinder-space-3);
  }
  .dx-rel {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-2);
    padding: var(--cinder-space-4);
    border: 1px solid var(--cinder-border);
    border-radius: var(--cinder-radius-lg);
    background: var(--cinder-surface-raised);
    text-decoration: none;
    color: inherit;
    box-shadow: var(--cinder-shadow-sm);
    transition:
      border-color 120ms ease,
      transform 120ms ease,
      box-shadow 120ms ease;
  }
  @media (hover: hover) {
    .dx-rel:hover {
      border-color: var(--cinder-border-control);
      transform: translateY(-2px);
      box-shadow: var(--cinder-shadow-md);
    }
  }
  .dx-rel:focus-visible {
    outline: var(--cinder-ring-width) solid transparent;
    box-shadow: var(--_cinder-focus-ring-shadow);
  }
  @media (forced-colors: active) {
    .dx-rel:focus-visible {
      outline: var(--cinder-ring-width) solid LinkText;
      outline-offset: 3px;
      box-shadow: none;
    }
  }
  .dx-rel__top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--cinder-space-2);
  }
  .dx-rel__name {
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-default);
    font-size: var(--cinder-text-sm);
  }
  .dx-rel :global(.dx-rel__arrow) {
    color: var(--cinder-text-disabled);
    transition:
      color 120ms ease,
      transform 120ms ease;
  }
  @media (hover: hover) {
    .dx-rel:hover :global(.dx-rel__arrow) {
      color: var(--cinder-accent-text);
      transform: translate(2px, -2px);
    }
  }

  /* ===== Raw artifacts ===== */
  .dx-raw__grid {
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-6);
    margin-block-start: var(--cinder-space-4);
  }
  .dx-raw__panel h3 {
    font-size: var(--cinder-text-base);
    font-weight: var(--cinder-font-semibold);
    color: var(--cinder-text-default);
    margin: 0 0 var(--cinder-space-2);
  }
  /* ===== Responsive ===== */
  @media (prefers-reduced-motion: reduce) {
    .dx * {
      transition-duration: 0s !important;
      animation-duration: 0s !important;
    }
    /* The hover lift is a position change, not a transition, so zeroing
       durations doesn't stop the instantaneous jump — suppress it outright. */
    .dx-rel:hover,
    .dx-rel:hover :global(.dx-rel__arrow) {
      transform: none;
    }
  }
  /* Forced-colors (Windows High Contrast): box-shadow focus rings are
     suppressed by the browser, so the inset/offset rings on every interactive
     element vanish. Restore a system-color outline so focus stays visible. */
  @media (forced-colors: active) {
    /* The props table is excluded here and handled below: it is an
       `overflow-x: auto` scroll region, so its outline must be drawn inside. */
    .dx :is(a, [tabindex]):not(.props-table-scroll):focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: 2px;
    }
    /* An outward outline (the generic +2px above) is clipped by the scroll
       box and effectively invisible, so draw the forced-colors outline INSIDE
       the container with a negative offset — mirroring the inset `box-shadow`
       the non-forced-colors `:focus-visible` rule already uses. */
    .props-table-scroll:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: calc(var(--cinder-ring-width) * -1);
    }
  }
  @media (forced-colors: active) {
    .dx-nav__action:focus-visible {
      outline: var(--cinder-ring-width) solid ButtonText;
      outline-offset: calc(-1 * var(--cinder-ring-width));
    }
  }
</style>
