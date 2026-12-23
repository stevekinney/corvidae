<script lang="ts">
  /**
   * The frame every section that edits settings shares: the section navigation, the page header, the
   * settings read from the Bureau (`bureau.settings.get` and `.schema`), and the editor over them.
   * The page subscribes to `bureau.settings.events` over Server-Sent Events (`settings-follower.ts`)
   * and reads the settings again on each event, so a change made elsewhere shows here as it
   * happens. It also reads them again when the window regains focus, which is how it catches up
   * when the stream is down.
   *
   * It words its own failure, so the navigation and the heading stay (design row 50m): with nothing
   * to show, an error state replaces the section's content, and when a read fails after the
   * settings were shown, one refresh-failed banner sits over the old values, which stay at full
   * contrast. Never both.
   *
   * Owner scoping does not apply: the settings are deployment-wide, and the caller holds the scopes
   * that read and change them (`bureau.settings:read`, `:write`). Whether the Bureau is failing or
   * refusing is the view frame's to say (`application/view-probes.ts`).
   */
  import {
    Alert,
    Banner,
    Button,
    PageHeader,
    Skeleton,
    VisuallyHidden,
  } from '@lostgradient/cinder';
  import { CircleCheck } from '@lucide/svelte';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { onMount, type Snippet } from 'svelte';
  import { MediaQuery } from 'svelte/reactivity';

  import { RETRY_LABEL } from '~/src/application/copy/views.ts';
  import FaultErrorState from '~/src/application/fault-error-state.svelte';
  import { SETTINGS_COPY } from '~/src/application/copy/settings.ts';
  import {
    getSettings,
    getSettingsSchema,
    type SettingsSchema,
    type SettingsSnapshot,
  } from '~/src/lib/bureau-settings.ts';
  import { faultAdvisingRetry, faultTreatment } from '~/src/lib/faults.ts';
  import { queryKeys } from '~/src/lib/query.ts';
  import SettingsSectionNav from './settings-section-nav.svelte';
  import SettingsStaticRestartNotice from './settings-static-restart-notice.svelte';
  import { SettingsFollower } from './settings-follower.ts';
  import { SettingsReader } from './settings-reader.ts';

  interface FrameHeading {
    /** The page's heading. */
    title: string;
    /** The sentence under the heading. */
    intro: string;
    /** Names the page for tests and the responsive specification. */
    page: string;
    documentPath?: string | undefined;
    headingId?: string;
    staticState?: 'loading' | 'ready' | 'error';
  }

  type SettingsBody = Snippet<
    [
      {
        schema: SettingsSchema;
        snapshot: SettingsSnapshot;
        setHeaderStatus: (status: string | undefined) => void;
      },
    ]
  >;

  type FrameProps = FrameHeading &
    ({ body: SettingsBody; staticBody?: never } | { body?: never; staticBody: Snippet });

  let { title, intro, page, body, staticBody, documentPath, headingId, staticState }: FrameProps =
    $props();

  /** Whether the section navigation sits beside the content: 640px and wider. */
  const wide = new MediaQuery('(min-width: 40rem)', true);
  const queryClient = useQueryClient();
  /** How long the page waits for the settings before it draws without them: the placeholders' delay. */
  const HOLD_MILLISECONDS = 300;
  /** Whether that wait is over. */
  let waited = $state(false);
  /** Whether the page has mounted, so its width is the window's and not the server's guess. */
  let mounted = $state(false);
  /** Whether the person gave up on a read that took longer than usual. */
  let canceled = $state(false);
  /** The status a section put at the right of the heading, if any. */
  let headerStatus = $state<string | undefined>(undefined);

  /** What the page is showing: the settings, a failed read, a read given up on, or the placeholders. */
  const phase = $derived.by(() => {
    if (
      (schema.isError && schema.data === undefined) ||
      (snapshot.isError && snapshot.data === undefined)
    ) {
      return 'error' as const;
    }
    if (schema.data === undefined || snapshot.data === undefined) {
      return canceled ? ('canceled' as const) : ('loading' as const);
    }
    return 'ready' as const;
  });

  /**
   * A restart notice sits above the navigation and the heading, and only the settings say whether
   * there is one. Drawing the page first would push both down as the notice arrives.
   */
  const held = $derived(staticBody === undefined && phase === 'loading' && !waited);

  onMount(() => {
    mounted = true;
    // poll-reason: timer
    const timer = setTimeout(() => (waited = true), HOLD_MILLISECONDS);
    return () => clearTimeout(timer);
  });

  function cancelLoading(): void {
    canceled = true;
    void queryClient.cancelQueries({ queryKey: queryKeys.settings.schema() });
    void queryClient.cancelQueries({ queryKey: queryKeys.settings.snapshot() });
  }

  function tryAgain(): void {
    canceled = false;
    void schema.refetch();
    void snapshot.refetch();
  }

  const schema = createQuery(
    () => ({
      queryKey: queryKeys.settings.schema(),
      queryFn: ({ signal }) => getSettingsSchema({ signal }),
      staleTime: Number.POSITIVE_INFINITY,
      retry: false,
      enabled: staticBody === undefined,
    }),
    undefined,
  );

  const snapshot = createQuery(
    () => ({
      queryKey: queryKeys.settings.snapshot(),
      queryFn: ({ signal }) => getSettings({ signal }),
      retry: false,
      enabled: staticBody === undefined,
    }),
    undefined,
  );

  /** Whether a read of the settings failed after they were shown: the old values stay, under a banner. */
  const refreshFailed = $derived(snapshot.isRefetchError && snapshot.data !== undefined);
  /** The read fault becomes the shared diagnosed recovery state when no settings were loaded. */
  const readFault = $derived(faultTreatment(faultAdvisingRetry([schema.error, snapshot.error])));

  // A refetch of a query that holds no data joins the fetch in flight, which may have read the
  // settings before the change; the reader reads again when the read it got is not known to be new
  // enough (`settings-reader.ts`).
  const reader = new SettingsReader({
    read: async () => {
      const joined = snapshot.isFetching && snapshot.data === undefined;
      const result = await snapshot.refetch();
      return result.isSuccess ? { revision: result.data.revision, fresh: !joined } : undefined;
    },
  });

  // A change made elsewhere reaches the page as an event; the settings are read again on each one,
  // and once the Bureau accepts the subscription, so none is missed in between.
  onMount(() => {
    if (staticBody !== undefined) return;
    const follower = new SettingsFollower({
      onChange: (revision) => void reader.notify(revision),
    });
    void follower.start();
    return () => follower.dispose();
  });
</script>

{#snippet headerStatusLine()}
  <span class="weft-settings__status" role="status" data-testid="settings-header-status">
    <CircleCheck size={14} aria-hidden="true" />
    {headerStatus}
  </span>
{/snippet}

{#snippet labelledHeading()}<span id={headingId}>{title}</span>{/snippet}

<section
  class="weft-settings"
  aria-label={title}
  data-page={page}
  data-view={staticBody === undefined ? undefined : 'settings'}
  data-state={staticState}
  data-held={held ? '' : undefined}
  data-mounted={mounted ? '' : undefined}
>
  <div class="weft-settings__nav"><SettingsSectionNav {documentPath} /></div>
  {#if staticBody !== undefined}
    <!-- A section that reads no settings of its own still shows the restart notice, in the place
         every other section's body puts it, so the notice shows on every tab. -->
    <SettingsStaticRestartNotice />
  {/if}
  <div class="weft-settings__title-area">
    {#if wide.current}
      <PageHeader
        title={headingId === undefined ? title : labelledHeading}
        titleText={title}
        description={intro}
        {...headerStatus === undefined ? {} : { actions: headerStatusLine }}
      />
    {:else}
      <VisuallyHidden as="h1" id={headingId}>{title}</VisuallyHidden>
      {#if headerStatus !== undefined}
        {@render headerStatusLine()}
      {/if}
    {/if}
    {#if staticBody === undefined && phase === 'ready' && refreshFailed}
      <div class="weft-settings__refresh-failed">
        <Banner
          preset="refresh-failed"
          title={SETTINGS_COPY.refreshFailed.title}
          dataUpdatedAt={snapshot.dataUpdatedAt}
          retryLabel={RETRY_LABEL}
          onRetry={tryAgain}
          data-testid="settings-refresh-failed"
        />
      </div>
    {/if}
  </div>

  {#if staticBody}
    <div class="weft-settings__content weft-settings__content--whole">
      {@render staticBody()}
    </div>
  {:else if phase === 'ready' && schema.data !== undefined && snapshot.data !== undefined}
    {#if !snapshot.data.persisted}
      <div class="weft-settings__content">
        <Alert variant="info" data-testid="settings-not-persisted">
          <p class="weft-settings__alert-body">{SETTINGS_COPY.notPersisted}</p>
        </Alert>
      </div>
    {/if}
    {@render body?.({
      schema: schema.data,
      snapshot: snapshot.data,
      setHeaderStatus: (status) => (headerStatus = status),
    })}
  {:else}
    <div class="weft-settings__content">
      {#if phase === 'error'}
        <FaultErrorState treatment={readFault} subject="settings" onRetry={tryAgain} />
      {:else if phase === 'canceled'}
        <div data-testid="settings-canceled">
          <p class="weft-settings__alert-body">{SETTINGS_COPY.general.loading.canceled}</p>
          <Button
            variant="secondary"
            size="sm"
            onclick={tryAgain}
            label={SETTINGS_COPY.general.loading.tryAgain}
          />
        </div>
      {:else if phase === 'loading'}
        <!-- The navigation and heading are real; the rows are placeholders after 300 ms, then say it is slow (row 14l). -->
        <Skeleton
          variant="list"
          rows={4}
          statusMarker="dot"
          delay={300}
          stillLoadingAfter={10_000}
          stillLoadingLabel={SETTINGS_COPY.general.loading.stillLoading}
          label={SETTINGS_COPY.general.loading.label}
          onCancel={cancelLoading}
        />
      {/if}
    </div>
  {/if}
</section>

<style>
  /*
   * One page: the section navigation in a 170px column beside one reading column, from 640px up
   * (design rows 05f, 47a). Below it the section select, any notices and the content
   * stack. A section can add a sticky notice in the `banner` area.
   */
  .weft-settings {
    /* One reading width for every section, so the column ends at the same edge on each of them. */
    --ib-settings-content-width: 46rem;
    /* The measure the heading area and the content share. */
    --ib-settings-measure: var(--ib-settings-content-width);
    display: grid;
    grid-template-columns: 170px minmax(0, 1fr);
    grid-template-areas:
      'banner banner'
      'nav header'
      'nav content';
    grid-template-rows: auto auto 1fr;
    column-gap: var(--cinder-space-8);
    row-gap: 0;
    align-items: start;
  }

  /* Clear, not hidden, so the heading can still take focus when the page opens. */
  .weft-settings[data-held] {
    opacity: 0;
  }

  /* The restart notice describes all Settings. Its strip spans both columns and meets the
     top bar, while the navigation and page content keep the outlet's gutters. */
  @media (min-width: 40rem) {
    .weft-settings > :global(.weft-settings-restart) {
      margin-inline: calc(-1 * var(--weft-outlet-gutter));
    }
  }

  .weft-settings__nav {
    grid-area: nav;
    min-inline-size: 0;
  }

  .weft-settings__title-area {
    grid-area: header;
    max-inline-size: var(--ib-settings-measure);
    min-inline-size: 0;
    margin-block-end: var(--cinder-space-6);
  }

  .weft-settings__content {
    grid-area: content;
    display: flex;
    flex-direction: column;
    gap: var(--cinder-space-4);
    max-inline-size: var(--ib-settings-measure);
    min-inline-size: 0;
  }

  /* A section drawn whole by one body fills its row, the rest of the page's height, so its empty
     state centres in the room under the heading. */
  .weft-settings__content--whole {
    align-self: stretch;
  }

  .weft-settings__status {
    display: inline-flex;
    gap: var(--cinder-space-1);
    align-items: center;
    color: var(--cinder-status-success-text);
    font-size: var(--cinder-text-sm);
  }

  .weft-settings__refresh-failed {
    margin-block-start: var(--cinder-space-3);
  }

  .weft-settings__alert-body {
    margin: var(--cinder-space-1) 0 var(--cinder-space-2);
  }

  @media (max-width: 39.99rem) {
    .weft-settings {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas:
        'nav'
        'header'
        'banner'
        'content';
      grid-template-rows: auto auto auto 1fr;
    }

    .weft-settings__nav {
      margin-block-end: var(--cinder-space-3);
    }

    .weft-settings__title-area {
      margin-block-end: 0;
    }

    /* A server draws a page for a wide window. Until the page mounts, a phone keeps the select's
       room (its label, its gap and a control) and leaves out the list and the heading it never shows. */
    .weft-settings:not([data-mounted]) > .weft-settings__nav {
      block-size: 3.5rem;
      overflow: hidden;
      visibility: hidden;
    }

    .weft-settings:not([data-mounted]) > .weft-settings__title-area {
      display: none;
    }

    .weft-settings:has(> :global(.weft-settings-restart[data-compact])) {
      row-gap: var(--cinder-space-2);
    }
  }
</style>
