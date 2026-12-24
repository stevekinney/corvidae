<script lang="ts" module>
  // `Tab.value` is treated as immutable after mount. The component reads
  // `value` via `untrack` at the top-level registration call and inside
  // every registration-related effect so that changing `value` at runtime
  // does not re-key the parent registry. Mutating `value` after mount is
  // unsupported and will leave the registry in a stale state.
  export type { TabProps } from './tab.types.ts';
</script>

<script lang="ts">
  import type { TabProps } from './tab.types.ts';
  import { untrack } from 'svelte';

  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import { rovingTabIndex } from '@lostgradient/foundation/_internal/collection.ts';
  import { getTabsContext } from '../tabs/tabs-context.ts';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import Badge from '@lostgradient/badge/components/badge/badge.svelte';
  import './tab.css';

  let {
    value,
    id,
    href,
    controls,
    label,
    disabled = false,
    class: className,
    children,
    trailing,
    count,
    countLabel,
    countTone = 'warning',
    ...rest
  }: TabProps = $props();

  const tabs = getTabsContext();

  // Derive both ids from the root's baseId and the tab's value so that two
  // Tabs instances sharing the same value produce distinct DOM ids. The default
  // panel id does not track a custom `id` prop on this Tab. `controls` can
  // intentionally override the controlled panel id for caller-owned panels.
  //
  // ⚠️  Custom-id wiring: if you supply a custom `id` prop to override this
  // Tab's element id, the paired TabPanel's default `aria-labelledby` still
  // points at the baseId-derived id (e.g. `${baseId}-tab-${value}`), which no
  // longer matches the button's id. Close the gap by passing the SAME custom id
  // to the paired TabPanel's `ariaLabelledby` prop. Removing the custom `id`
  // override restores fully automatic wiring.
  const tabId = $derived(id ?? `${tabs.baseId}-tab-${value}`);
  const panelId = $derived.by(() => {
    // Caller-owned panels can provide a non-empty aria-controls override.
    const controlsId = controls?.trim();
    return controlsId ? controlsId : `${tabs.baseId}-panel-${value}`;
  });

  // Zero, a negative number and NaN all mean "nothing to report", so a healthy tab never reads "0".
  const countValue = $derived(
    count !== undefined && Number.isFinite(count) && count > 0 ? count : undefined,
  );
  const countWords = $derived(countLabel?.trim() ? countLabel.trim() : undefined);
  const countPhrase = $derived(
    countValue === undefined
      ? undefined
      : countWords === undefined
        ? String(countValue)
        : `${countValue} ${countWords}`,
  );

  const isActive = $derived(tabs.isActive(value));
  const isFocusable = $derived(tabs.isFocusable(value));

  let buttonElement: HTMLAnchorElement | undefined = $state();

  // Without script every enabled tab is a link reachable with Tab; the roving tab stop starts once
  // the arrow keys that replace it can run.
  let attached = $state(false);
  $effect(() => {
    attached = true;
  });
  const tabIndex = $derived(attached ? rovingTabIndex(isFocusable) : isFocusable ? 0 : undefined);

  $effect(() => {
    if (tabs.links && !href) {
      devWarn(`[cinder Tab] Tabs has \`links\`, so the "${value}" tab needs an \`href\`.`);
    } else if (!tabs.links && href) {
      devWarn(
        `[cinder Tab] the "${value}" tab has an \`href\`, which needs \`links\` on its Tabs.`,
      );
    }
  });

  // Capture the registry key once. `Tab.value` is treated as immutable after
  // mount (see module-level note above); reading it via `untrack` here makes
  // the immutability mechanical — even if a consumer mutates the prop, the
  // registry keeps using the original key for registration, setDisabled, and
  // unregister, so the registry never drifts into an inconsistent state.
  const registeredValue = untrack(() => value);

  // Synchronous, top-level order registration — runs as part of this
  // component's own script execution, before this (or any sibling's)
  // `isFocusable` $derived is ever read. This is what makes SSR able to
  // compute the right tab stop: `registerOrder` mutates `tabs`' reactive
  // `version` state from inside the currently-running component's own
  // block-effect reaction, which Svelte's `state_unsafe_mutation` guard
  // would otherwise reject, so the call itself (not just the `disabled`
  // read) is wrapped in `untrack`.
  untrack(() => {
    tabs.registerOrder(registeredValue, disabled);
  });

  // Effect A — mount/unmount button attachment. Depends only on
  // `buttonElement`. `registerOrder` is idempotent, so calling it again here
  // is a no-op on the common path; it exists to make the effect body
  // rerun-safe: `$effect` cleanup runs both on unmount and before every
  // rerun of the same effect, and the cleanup below deletes this Tab's
  // entire registry entry (including the order info the top-level call
  // above set). If this effect ever reran instead of only unmounting, a
  // bare `attachButton` call would attach to a now-missing entry and this
  // Tab would silently lose its tab stop for good. Calling `registerOrder`
  // first always restores the order entry before attaching the button. The
  // mutation calls themselves are wrapped in `untrack` because
  // `registerOrder` and `unregister` write to a reactive `version` counter;
  // reading that inside an effect would self-trigger.
  $effect(() => {
    if (!buttonElement) return;
    const button = buttonElement;
    untrack(() => {
      tabs.registerOrder(registeredValue, disabled);
      tabs.attachButton(registeredValue, button);
    });
    return () => {
      untrack(() => {
        tabs.unregister(registeredValue);
      });
    };
  });

  // The label this tab has in the narrow form's select: the explicit `label`, else the tab's own
  // text without its count pill and trailing content. Read once the button is on the page, and
  // again when the label or the count's words change.
  $effect(() => {
    const button = buttonElement;
    if (!button) return;
    const name = label?.trim() || readTabText(button) || registeredValue;
    const note = countPhrase;
    untrack(() => {
      tabs.setLabel(registeredValue, name, note);
    });
  });

  function readTabText(button: HTMLElement): string {
    let text = '';
    for (const node of button.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
      else if (
        node instanceof HTMLElement &&
        !node.classList.contains('cinder-tab__count') &&
        !node.classList.contains('cinder-tab__trailing')
      ) {
        text += node.textContent ?? '';
      }
    }
    return text.replace(/\s+/g, ' ').trim();
  }

  // Effect B — sync subsequent `disabled` prop changes to the registry
  // without re-registering. Subscribes only to `disabled`; the mutation
  // call is wrapped in `untrack` for the same reason as Effect A.
  // `setDisabled` is a safe no-op when called before `registerOrder` has run.
  $effect(() => {
    const next = disabled;
    untrack(() => {
      tabs.setDisabled(registeredValue, next);
    });
  });

  function handleClick(event: MouseEvent): void {
    // A modified or middle click opens the link elsewhere.
    if (event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (disabled) return;
    tabs.select(value);
  }
</script>

{#snippet content()}
  {@render children()}
  {#if countValue !== undefined}
    <!-- Not aria-hidden: the pill is part of the tab's name ("Workers 1 needs attention"). -->
    <Badge
      variant={countTone}
      size="sm"
      class="cinder-tab__count"
      role={countWords === undefined ? undefined : 'img'}
      aria-label={countWords === undefined ? undefined : countPhrase}
    >
      {countValue}
    </Badge>
  {/if}
  {#if trailing}
    <span class="cinder-tab__trailing" aria-hidden="true">
      {@render trailing()}
    </span>
  {/if}
{/snippet}

{#if tabs.links}
  <li class="cinder-tab-list__item">
    <a
      {...rest}
      bind:this={buttonElement}
      href={disabled ? undefined : href}
      id={tabId}
      class={classNames('cinder-tab', className)}
      data-cinder-value={value}
      data-cinder-active={isActive ? '' : undefined}
      data-cinder-disabled={disabled || undefined}
      aria-disabled={disabled ? 'true' : undefined}
      data-variant={tabs.orientation}
      aria-current={isActive ? 'page' : undefined}
    >
      {@render content()}
    </a>
  </li>
{:else}
  <a
    {...rest}
    bind:this={buttonElement}
    href={disabled ? undefined : `#${panelId}`}
    role="tab"
    id={tabId}
    class={classNames('cinder-tab', className)}
    data-cinder-value={value}
    data-cinder-active={isActive ? '' : undefined}
    data-cinder-disabled={disabled || undefined}
    data-variant={tabs.orientation}
    aria-selected={isActive}
    aria-controls={panelId}
    aria-disabled={disabled ? 'true' : undefined}
    tabindex={tabIndex}
    onclickcapture={handleClick}
    onkeydown={tabs.handleKeydown}
  >
    {@render content()}
  </a>
{/if}
