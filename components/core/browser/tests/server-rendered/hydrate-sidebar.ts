/**
 * Hydrates the server render of the `sidebar` fixture in place, as an application's client entry
 * does. The spec builds this file and adds it to the server page it measured before.
 */
import { hydrate } from 'svelte';

import Sidebar from '../../fixtures/sidebar.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
hydrate(Sidebar, { target });
document.body.dataset['hydrated'] = 'true';
