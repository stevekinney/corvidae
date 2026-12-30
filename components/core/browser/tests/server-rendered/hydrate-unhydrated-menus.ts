/**
 * Hydrates the server render of `unhydrated-menus.svelte` in place, when the spec asks: it calls
 * `hydrateMenus()` in the same task as a person's gesture, so that the gesture's `toggle` event is
 * still waiting when the components start.
 */
import { hydrate } from 'svelte';

import Menus from './unhydrated-menus.svelte';

declare global {
  interface Window {
    hydrateMenus?: () => void;
  }
}

window.hydrateMenus = () => {
  const target = document.querySelector('#app');
  if (!target) throw new Error('Expected the server page to hold #app');
  hydrate(Menus, { target });
  document.body.dataset['hydrated'] = 'true';
};
