/**
 * Hydrates the server render of `unhydrated-speed-dial.svelte` in place, when the spec asks: it
 * calls `hydrateSpeedDial()` after a person has already acted on the page, or in the same task.
 */
import { hydrate } from 'svelte';

import SpeedDials from './unhydrated-speed-dial.svelte';

declare global {
  interface Window {
    /** `scenario` is the one the server rendered; see the fixture. */
    hydrateSpeedDial?: (scenario?: 'directions' | 'corners' | 'open' | 'long' | 'five') => void;
  }
}

window.hydrateSpeedDial = (scenario = 'directions') => {
  const target = document.querySelector('#app');
  if (!target) throw new Error('Expected the server page to hold #app');
  hydrate(SpeedDials, { target, props: { scenario } });
  document.body.dataset['hydrated'] = 'true';
};
