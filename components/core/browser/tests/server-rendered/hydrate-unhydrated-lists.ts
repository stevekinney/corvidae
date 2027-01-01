/**
 * Hydrates the server render of `unhydrated-lists.svelte` in place, when the spec asks: it calls
 * `hydrateLists()` after a person has already acted on the page.
 */
import { flushSync, hydrate, type ComponentProps } from 'svelte';

import Lists from './unhydrated-lists.svelte';

declare global {
  interface Window {
    /** The props are the ones the server rendered; see the fixture. */
    hydrateLists?: (props: ComponentProps<typeof Lists>) => void;
  }
}

window.hydrateLists = (props) => {
  const target = document.querySelector('#app');
  if (!target) throw new Error('Expected the server page to hold #app');
  hydrate(Lists, { target, props });
  flushSync();
  document.body.dataset['hydrated'] = 'true';
};
