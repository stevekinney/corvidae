/**
 * Hydrates the server render of `named-controls.svelte` in place, as an application's client entry
 * does. The spec builds this file and adds it to the served page.
 */
import { hydrate } from 'svelte';

import NamedControls from './named-controls.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
hydrate(NamedControls, { target });
document.body.dataset['hydrated'] = 'true';
