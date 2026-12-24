<script lang="ts" module>
  export type { SideNavigationGroupProps } from './side-navigation-group.types.ts';
</script>

<script lang="ts">
  import type { SideNavigationGroupProps } from './side-navigation-group.types.ts';
  import { BROWSER } from 'esm-env';
  import { classNames } from '@lostgradient/foundation/utilities/class-names.ts';
  import { devWarn } from '@lostgradient/foundation/utilities/dev-warn.ts';
  import {
    hydratedExpandedAttribute,
    nativeDisclosure,
    servedDisclosureAttributes,
  } from '@lostgradient/foundation/_internal/native-disclosure.svelte.ts';
  import { getSidebarContext } from '../../_internal/sidebar-context.ts';
  import {
    setSideNavigationGroupContext,
    tryGetSideNavigationGroupContext,
    type SideNavigationGroupRegistration,
  } from '../_internal/side-navigation-group-context.ts';
  import './side-navigation-group.css';

  let {
    label,
    id: idProp,
    collapsible = true,
    labelVisibility = 'visible',
    expanded = $bindable(true),
    onExpandedChange,
    disabled = false,
    disabledReason,
    icon,
    badge,
    class: className,
    children,
    ...rest
  }: SideNavigationGroupProps = $props();

  const generatedId = $props.id();
  const id = $derived(idProp ?? generatedId);

  const validatedLabel = $derived.by(() => {
    if (label.trim() === '') {
      devWarn('[cinder/SideNavigationGroup] label is empty — pass a non-empty label.');
      return undefined;
    }
    return label;
  });
  // Only a static group can go without a header: a collapsible one needs its trigger.
  const labelHidden = $derived(!collapsible && labelVisibility === 'hidden');
  const headerId = $derived(`${id}-trigger`);
  const panelId = $derived(`${id}-panel`);
  // One reason for the group's disabled rows, drawn once (COR-2680). The id is fixed at mount so a
  // row's description never points at a stale element.
  const reasonId = `${generatedId}-reason`;
  const reasonText = $derived(disabledReason?.trim() || undefined);
  const sidebar = getSidebarContext();

  function setExpanded(nextExpanded: boolean): void {
    if (expanded === nextExpanded) return;
    expanded = nextExpanded;
    onExpandedChange?.(nextExpanded);
  }

  function toggle(): void {
    if (disabled || !collapsible) return;
    // On the icon rail the group's items have no room to show, so the header opens the sidebar and
    // the group together instead of toggling a panel nobody can see.
    if (sidebar?.collapsed) {
      sidebar.expand();
      setExpanded(true);
      return;
    }
    setExpanded(!expanded);
  }

  function handleClick(event: MouseEvent): void {
    // The state drives the element, so the browser's own toggle never runs here.
    event.preventDefault();
    toggle();
  }

  const disclosure = nativeDisclosure({
    open: () => expanded,
    disabled: () => disabled,
    onBrowserToggle: setExpanded,
  });

  // Bubble active state from descendant items up to the trigger. The group is
  // "contains-active" when any registered child reports itself active.
  let activeCount = $state(0);
  const containsActive = $derived(activeCount > 0);

  function register(): SideNavigationGroupRegistration {
    let wasActive = false;
    let unregistered = false;
    return {
      setActive(active: boolean) {
        if (unregistered || active === wasActive) return;
        wasActive = active;
        activeCount += active ? 1 : -1;
      },
      unregister() {
        if (unregistered) return; // idempotent — never double-decrement
        unregistered = true;
        if (wasActive) activeCount -= 1;
      },
    };
  }

  const parentGroup = tryGetSideNavigationGroupContext();
  let parentHandle: SideNavigationGroupRegistration | undefined;

  $effect(() => {
    if (!parentGroup) return;
    parentHandle = parentGroup.register();
    return () => {
      parentHandle?.unregister();
      parentHandle = undefined;
    };
  });

  $effect(() => {
    parentHandle?.setActive(containsActive);
  });

  setSideNavigationGroupContext({
    register,
    get disabledReason() {
      return reasonText;
    },
    reasonId,
  });
</script>

{#snippet groupBody()}
  {#if reasonText !== undefined}
    <!-- The group's shared reason, said once for every disabled row in it. A collapsed rail clips
         it, and it stays their description. -->
    <p
      id={reasonId}
      class="cinder-side-navigation-group__reason"
      data-cinder-collapsed={sidebar?.collapsed ? '' : undefined}
    >
      {reasonText}
    </p>
  {/if}
  <ul
    id={panelId}
    class="cinder-side-navigation-group__panel"
    aria-labelledby={labelHidden ? undefined : headerId}
    aria-label={labelHidden ? validatedLabel : undefined}
  >
    {@render children()}
  </ul>
{/snippet}

<li
  {...rest}
  {id}
  class={classNames('cinder-side-navigation-group', className)}
  data-cinder-expanded={collapsible ? hydratedExpandedAttribute(expanded) : undefined}
  data-cinder-static={collapsible ? undefined : ''}
  data-cinder-label-hidden={labelHidden ? '' : undefined}
  data-cinder-contains-active={containsActive ? '' : undefined}
>
  {#if collapsible}
    <details {...servedDisclosureAttributes(expanded)} {@attach disclosure}>
      <!-- A browser reports the state itself. A hydrated page says it too, because on the icon rail
           the element can be open while its list is not drawn. -->
      <summary
        id={headerId}
        class="cinder-side-navigation-group__trigger"
        aria-expanded={BROWSER ? expanded && !sidebar?.collapsed : undefined}
        aria-controls={panelId}
        aria-disabled={disabled ? 'true' : undefined}
        tabindex={disabled ? -1 : undefined}
        onclickcapture={handleClick}
      >
        {#if icon}
          <span class="cinder-side-navigation-group__icon" aria-hidden="true">{@render icon()}</span
          >
        {:else}
          <!-- Drawn only on an icon rail (sidebar.css), where a header with no icon would otherwise
               be a blank square. -->
          <span class="cinder-side-navigation-group__monogram" aria-hidden="true"
            >{Array.from((validatedLabel ?? '').trim())[0]?.toUpperCase() ?? ''}</span
          >
        {/if}
        <span class="cinder-side-navigation-group__label">{validatedLabel}</span>
        {#if badge}
          <span class="cinder-side-navigation-group__badge">{@render badge()}</span>
        {/if}
        <svg
          class="cinder-side-navigation-group__chevron"
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path
            fill-rule="evenodd"
            d="M5.22 8.22a.75.75 0 0 1 1.06 0L10 11.94l3.72-3.72a.75.75 0 1 1 1.06 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0L5.22 9.28a.75.75 0 0 1 0-1.06z"
            clip-rule="evenodd"
          />
        </svg>
      </summary>
      {@render groupBody()}
    </details>
  {:else}
    {#if !labelHidden}
      <!-- A static section names its list; the label is not a control, so it is plain text. -->
      <span id={headerId} class="cinder-side-navigation-group__heading">{validatedLabel}</span>
    {/if}
    {@render groupBody()}
  {/if}
</li>
