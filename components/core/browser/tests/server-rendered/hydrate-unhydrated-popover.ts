/**
 * Hydrates the server render of `unhydrated-popover.svelte` in place, when the spec asks: it calls
 * `hydratePopovers()` after a person has already acted on the page, or in the same task.
 */
import { hydrate } from 'svelte';

import Popovers from './unhydrated-popover.svelte';

declare global {
  interface Window {
    /** `scenario` is the one the server rendered; see the fixture. */
    hydratePopovers?: (
      scenario?: 'pair' | 'anchored' | 'glyph' | 'long' | 'options' | 'modal' | 'deferred',
    ) => void;
  }
}

window.hydratePopovers = (scenario = 'pair') => {
  const target = document.querySelector('#app');
  if (!target) throw new Error('Expected the server page to hold #app');
  hydrate(Popovers, { target, props: { scenario } });
  document.body.dataset['hydrated'] = 'true';
};
