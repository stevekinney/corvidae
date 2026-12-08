import {
  COMPONENT_SEARCH_LISTENING_ATTRIBUTE,
  COMPONENT_SEARCH_PENDING_ATTRIBUTE,
  COMPONENT_SEARCH_TRIGGER_ATTRIBUTE,
  isComponentSearchShortcut,
} from './component-search-shortcut.ts';

function installEarlySearch(
  matchesShortcut: typeof isComponentSearchShortcut,
  triggerAttribute: string,
  listeningAttribute: string,
  pendingAttribute: string,
) {
  const selector = `button[${triggerAttribute}]`;

  function queue(event: Event, trigger: Element | null) {
    if (!trigger || trigger.hasAttribute(listeningAttribute)) return;
    event.preventDefault();
    event.stopPropagation();
    trigger.setAttribute(pendingAttribute, '');
  }

  document.addEventListener(
    'click',
    (event) => {
      if (event.target instanceof Element) queue(event, event.target.closest(selector));
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (event) => {
      if (matchesShortcut(event, document)) queue(event, document.querySelector(selector));
    },
    true,
  );
}

// Both functions are self-contained so the inline script can execute before any module loads.
export const EARLY_COMPONENT_SEARCH = `<script>(${installEarlySearch.toString()})(
  (${isComponentSearchShortcut.toString()}),
  ${JSON.stringify(COMPONENT_SEARCH_TRIGGER_ATTRIBUTE)},
  ${JSON.stringify(COMPONENT_SEARCH_LISTENING_ATTRIBUTE)},
  ${JSON.stringify(COMPONENT_SEARCH_PENDING_ATTRIBUTE)}
);</script>`;
