<script lang="ts">
  /**
   * Left sidebar (design rows 03a to 03m, 04a to 04c, 05r, 07h, 07k): the product's name as text,
   * Home on its own, then Work, Build and System, which sits at the bottom of the column. Each
   * destination is one Cinder `SideNavigationItem`, so its rows, its active state, its count and
   * its dot are Cinder's (`(destinations.ts)` lists them, in order).
   *
   * Reviews carries Needs you: the reviews waiting on the caller, which disappears at zero and never
   * counts system problems. Health carries a dot that follows `bureau.health.attention`: amber while
   * anything needs attention, green when nothing does, and left out while the count is unknown (a
   * caller without `bureau.diagnostics:read` is refused it). The dot is hidden from assistive
   * technology; the row's name says it ("Health, 3 need attention").
   *
   * The sidebar is a tonal surface with no rule beside it (Cinder's own, COR-2315): the product's
   * name and the fold button sit in Cinder's `brand` slot, New chat is the `primaryAction`, and the
   * current destination is a raised white pill.
   *
   * The sidebar is an inline column on desktop and a 280px drawer on smaller screens.
   */
  import {
    Button,
    Sidebar,
    SideNavigation,
    SideNavigationGroup,
    SideNavigationItem,
    Tooltip,
  } from '@lostgradient/cinder';
  import { PanelLeftClose, PanelLeftOpen } from '@lucide/svelte';

  import { buildCommit } from '~/src/lib/build-commit.ts';
  import { usePluginPages } from '~/src/lib/plugin-page-queries.svelte.ts';
  import { reviewsNavigation } from '~/src/lib/reviews-navigation.ts';
  import { usePendingReviewsCount } from '~/src/routes/reviews/pending-reviews-count.svelte.ts';
  import { PLUGIN_PAGE_COPY } from '../copy/plugin-pages.ts';
  import { NAVIGATION_COPY, SHORTCUT_COPY } from '../copy/shell.ts';
  import { VIEW_COPY } from '../copy/view-pages.ts';
  import { getKeyboardPreferences } from '../keyboard-preferences.svelte.ts';
  import { getLayoutPreferences, LayoutPreferences } from '../layout-preferences.svelte.ts';
  import { useAttentionCount } from './attention-count.svelte.ts';
  import {
    DESTINATIONS,
    DESTINATION_GROUPS,
    isActiveDestinationPath,
    NEW_CHAT_KEY,
    NEW_CHAT_PATH,
    pluginDestinations,
    type Destination,
    type DestinationGroup,
    type PluginDestination,
  } from './destinations.ts';
  import {
    DRAWER_BREAKPOINT,
    getShellNavigation,
    ShellNavigation,
  } from './shell-navigation.svelte.ts';

  // The shell provides one object that the top bar's menu button shares. A sidebar mounted without
  // the shell, as the standalone views and most tests are, keeps its own.
  const router = reviewsNavigation();
  const shell: ShellNavigation =
    getShellNavigation() ?? new ShellNavigation(getLayoutPreferences() ?? new LayoutPreferences());

  // What is waiting on the caller: the same number the Health overview shows as Needs you.
  const reviewsPending = usePendingReviewsCount();
  // What needs attention: system problems, never reviews.
  const attention = useAttentionCount();

  const mode = $derived(shell.mode);
  const collapsed = $derived(shell.collapsed);

  $effect(() => {
    if (mode === 'expanded') shell.close();
  });

  /** The class that gives the sidebar's one element its form, for the shell's stylesheet. */
  const sidebarClass = $derived(
    `weft-shell-sidebar weft-shell-sidebar--${mode}${collapsed ? ' weft-shell-sidebar--collapsed' : ''}`,
  );

  function destinationsIn(group: DestinationGroup): readonly Destination[] {
    return DESTINATIONS.filter((destination) => destination.group === group);
  }

  // The pages plugins add, each after the built-ins of the group it names, in the order the host
  // lists them (COR-2213). They have no shortcut, and the sidebar draws each as a Cinder row with
  // the badge Cinder gives it, never a badge or a tooltip of its own.
  const plugins = usePluginPages();
  const pluginEntries = $derived(pluginDestinations(plugins.pages()));
  function pluginsIn(group: DestinationGroup): readonly PluginDestination[] {
    return pluginEntries.filter((entry) => entry.group === group);
  }

  function isActivePath(path: string): boolean {
    return isActiveDestinationPath(router.pathname, path);
  }

  // The keyboard preferences are the shell's; a sidebar mounted without it shows the key, which is
  // what the registry does by default. With single-key shortcuts off the key does nothing, so the
  // glyph beside New chat is left out rather than promise it.
  const keyboard = getKeyboardPreferences();
  const showNewChatKey = $derived(keyboard?.singleKeyShortcuts ?? true);

  function onNavClick(event: MouseEvent): void {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    )
      return;
    shell.close();
  }

  /** The Reviews row's count: the reviews waiting on the caller, which never includes a problem. */
  const reviewsCount = $derived(reviewsPending.count() ?? 0);

  /**
   * The Health row's signal: an amber dot while anything needs attention, a green one when nothing
   * does, and nothing while the count is unknown, so a dot never claims what was not read.
   */
  const healthSignal = $derived.by(() => {
    const count = attention.count();
    if (count === undefined) return {};
    return {
      count,
      countLabel: NAVIGATION_COPY.healthCountLabel,
      emptyLabel: NAVIGATION_COPY.healthEmptyLabel,
      dot: count === 0 ? ('success' as const) : ('warning' as const),
    };
  });

  // The commit this build was made from is not part of the sidebar's words (owner, 2026-12-02): it
  // is the product name's tooltip and the sidebar landmark's accessible description, so a person
  // who wants it can find it and nobody reads a stray hash beside the name.
  const commitDescriptionId = 'weft-shell-sidebar-build-commit';
  const commit = $derived(buildCommit());
  const commitText = $derived(commit === '' ? '' : `${NAVIGATION_COPY.builtFromCommit}: ${commit}`);

  function toggleCollapsed(): void {
    shell.collapsed = !shell.collapsed;
  }

  function onNewChat(): void {
    router.navigate(NEW_CHAT_PATH);
    shell.close();
  }
</script>

<Sidebar
  label={NAVIGATION_COPY.productName}
  closeLabel={NAVIGATION_COPY.closeNavigation}
  aria-describedby={commitText === '' ? undefined : commitDescriptionId}
  mobileBreakpoint={DRAWER_BREAKPOINT}
  bind:collapsed={() => shell.collapsed, (value) => (shell.collapsed = value)}
  class={sidebarClass}
>
  {#snippet navigation()}
    {#snippet brandRow()}
      <div class="weft-shell-sidebar__brand">
        {#if commitText === ''}
          <span class="weft-shell-sidebar__name">{NAVIGATION_COPY.productName}</span>
        {:else}
          <Tooltip
            text={commitText}
            placement="bottom"
            describe={false}
            class="weft-shell-sidebar__name-tip"
          >
            <span class="weft-shell-sidebar__name">{NAVIGATION_COPY.productName}</span>
          </Tooltip>
          <span id={commitDescriptionId} class="weft-shell-sidebar__commit cinder-sr-only"
            >{commitText}</span
          >
        {/if}
        <Button
          variant="ghost"
          iconOnly
          size="sm"
          aria-label={collapsed ? NAVIGATION_COPY.expandSidebar : NAVIGATION_COPY.collapseSidebar}
          aria-expanded={!collapsed}
          onclick={toggleCollapsed}
        >
          {#if collapsed}
            <PanelLeftOpen aria-hidden="true" size={16} />
          {:else}
            <PanelLeftClose aria-hidden="true" size={16} />
          {/if}
        </Button>
      </div>
    {/snippet}
    {#snippet newChatAction()}
      <!-- Cinder draws the control: a neutral, sidebar-wide row with an accent plus, this label,
             and the key as plain text. The key's name is `aria-keyshortcuts`, so the glyph is
             decoration. -->
      <button
        type="button"
        aria-keyshortcuts={showNewChatKey ? NEW_CHAT_KEY.toUpperCase() : undefined}
        onclick={onNewChat}
      >
        {SHORTCUT_COPY.newChat}
        {#if showNewChatKey}
          <span data-cinder-shortcut aria-hidden="true">{NEW_CHAT_KEY.toUpperCase()}</span>
        {/if}
      </button>
    {/snippet}
    {#snippet destinationItem(destination: Destination)}
      {@const Icon = destination.icon}
      {@const label = VIEW_COPY[destination.view].label}
      {#if destination.view === 'reviews'}
        <SideNavigationItem
          href={router.href(destination.path)}
          {label}
          count={reviewsCount}
          countLabel={NAVIGATION_COPY.reviewsCountLabel}
          active={isActivePath(destination.path)}
          onclick={onNavClick}
        >
          {#snippet icon()}<Icon size="1rem" />{/snippet}
          {label}
        </SideNavigationItem>
      {:else if destination.view === 'health'}
        <SideNavigationItem
          href={router.href(destination.path)}
          {label}
          {...healthSignal}
          active={isActivePath(destination.path)}
          onclick={onNavClick}
        >
          {#snippet icon()}<Icon size="1rem" />{/snippet}
          {label}
        </SideNavigationItem>
      {:else}
        <SideNavigationItem
          href={router.href(destination.path)}
          {label}
          active={isActivePath(destination.path)}
          onclick={onNavClick}
        >
          {#snippet icon()}<Icon size="1rem" />{/snippet}
          {label}
        </SideNavigationItem>
      {/if}
    {/snippet}
    {#snippet pluginItem(entry: PluginDestination)}
      {@const Icon = entry.icon}
      <SideNavigationItem
        href={router.href(entry.path)}
        label={entry.title}
        badge={PLUGIN_PAGE_COPY.badge}
        active={router.pathname === entry.path}
        onclick={onNavClick}
      >
        {#snippet icon()}<Icon size="1rem" />{/snippet}
        {entry.title}
      </SideNavigationItem>
    {/snippet}
    <SideNavigation
      ariaLabel={NAVIGATION_COPY.destinations}
      class="weft-shell-side-navigation"
      brand={mode === 'drawer' ? undefined : brandRow}
      primaryAction={newChatAction}
    >
      {#each DESTINATION_GROUPS as group (group)}
        {#if group === 'home'}
          {#each destinationsIn(group) as destination (destination.path)}
            {@render destinationItem(destination)}
          {/each}
        {:else}
          <SideNavigationGroup
            label={NAVIGATION_COPY.groups[group]}
            collapsible={false}
            labelVisibility="hidden"
            class={group === 'system' ? 'weft-shell-nav-system' : ''}
          >
            {#each destinationsIn(group) as destination (destination.path)}
              {@render destinationItem(destination)}
            {/each}
            {#each pluginsIn(group) as entry (entry.path)}
              {@render pluginItem(entry)}
            {/each}
          </SideNavigationGroup>
        {/if}
      {/each}
    </SideNavigation>
  {/snippet}
</Sidebar>
