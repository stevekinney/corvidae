/**
 * Keeps a focused action button from becoming a different action when a component's list of
 * actions changes (COR-3457). An action with a `key` keeps its element while the key stays; when a
 * focused action goes away, focus moves to something in the same component that does nothing when
 * pressed: the open menu that held it, the menu's trigger, or the component itself.
 */
import { tick } from 'svelte';

/** Marks an element that holds an action, so it can be found again after the list is patched. */
export const ACTION_FOCUS_ATTRIBUTE = 'data-cinder-action';

export type KeyedAction<Action> = {
  action: Action;
  /** A string for a key, a number for a position, so the two can never be the same `{#each}` key. */
  eachKey: string | number;
};

/**
 * Pairs each action with its `{#each}` key: its own `key`, or its position when it has none. A key
 * that two actions share identifies neither, so both are tied to their positions; keeping it for one
 * of them could hand a focused button to the other. `all` is every action of the component, when
 * `actions` is only the part of it drawn in one place.
 */
export function keyActions<Action extends { key?: string }>(
  actions: readonly Action[],
  all: readonly Action[] = actions,
): KeyedAction<Action>[] {
  const counts = new Map<string, number>();
  for (const { key } of all) {
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return actions.map((action, index) => ({
    action,
    eachKey: action.key !== undefined && counts.get(action.key) === 1 ? action.key : index,
  }));
}

/**
 * The value of {@link ACTION_FOCUS_ATTRIBUTE} for an action. `scope` is the component instance.
 * `list` tells apart the positions of two lists one component draws; a key needs no list.
 */
export function actionIdentity(scope: string, eachKey: string | number, list = ''): string {
  return typeof eachKey === 'string' ? `${scope}:key:${eachKey}` : `${scope}:at:${list}${eachKey}`;
}

/** The value of {@link ACTION_FOCUS_ATTRIBUTE} for the trigger of a component's actions menu. */
export function actionMenuTriggerIdentity(scope: string): string {
  return `${scope}:trigger`;
}

type ActionFocusOptions = {
  /** The component instance: the prefix of every identity it draws. */
  scope: string;
  /** Reads everything that decides which action elements are drawn, and where. */
  track: () => void;
  /** The component's own element, which takes focus when nothing closer can. */
  owner: () => HTMLElement | undefined;
  /** Whether an action is now in a menu, which may be closed. */
  inMenu?: (identity: string) => boolean;
};

/** Focuses an element, and says whether it took: a hidden, inert or removed one does not. */
function takeFocus(element: HTMLElement): boolean {
  if (!element.isConnected || element.closest('[inert]') !== null) return false;
  element.focus({ preventScroll: true });
  return element.ownerDocument.activeElement === element;
}

function marked(identity: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[${ACTION_FOCUS_ATTRIBUTE}]`)].filter(
    (element) => element.getAttribute(ACTION_FOCUS_ATTRIBUTE) === identity,
  );
}

/**
 * Focuses the component itself, which is focusable only until focus leaves it. The attribute draws
 * the ring for this case alone, so a host that focuses the component for its own reasons is not
 * restyled.
 */
function holdFocus(element: HTMLElement): void {
  const added = !element.hasAttribute('tabindex');
  if (added) element.tabIndex = -1;
  element.setAttribute('data-cinder-action-fallback', '');
  element.addEventListener(
    'blur',
    () => {
      element.removeAttribute('data-cinder-action-fallback');
      if (added) element.removeAttribute('tabindex');
    },
    { once: true },
  );
  element.focus({ preventScroll: true });
}

/** Call during component initialisation, so it reads focus before the template is patched. */
export function followActionFocus({ scope, track, owner, inMenu }: ActionFocusOptions): void {
  function restore(focused: HTMLElement, identity: string, menu: HTMLElement | null): void {
    // Focus that has since gone elsewhere stays there.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    // A moved element takes focus back.
    if (takeFocus(focused)) return;
    // A keyed action drawn anew (as a link, or out of the menu) takes it on its new element. A
    // position says nothing about which action is there now, so it is never followed.
    if (identity.startsWith(`${scope}:key:`) && marked(identity).some(takeFocus)) return;
    if (menu !== null || inMenu?.(identity) === true) {
      // Still open: the menu itself does nothing on Enter, and the arrow keys go on from it.
      if (menu !== null && takeFocus(menu)) {
        menu.setAttribute(ACTION_FOCUS_ATTRIBUTE, `${scope}:menu`);
        return;
      }
      if (marked(actionMenuTriggerIdentity(scope)).some(takeFocus)) return;
    }
    const element = owner();
    if (element?.isConnected === true) holdFocus(element);
  }

  // Read what holds focus before the actions are patched: afterwards, a removed one has lost it.
  $effect.pre(() => {
    track();
    const focused = document.activeElement;
    const identity = focused?.getAttribute(ACTION_FOCUS_ATTRIBUTE);
    if (!(focused instanceof HTMLElement) || identity?.startsWith(`${scope}:`) !== true) return;
    const menu = focused.closest<HTMLElement>('[role="menu"]');
    void tick().then(() => restore(focused, identity, menu));
  });
}
