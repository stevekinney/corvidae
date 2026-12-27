/**
 * Hydrates the server render of `named-segmented-control.svelte` in place, as an application's
 * client entry does. The spec builds this file and adds it to the server page the person has
 * already used.
 */
import { hydrate } from 'svelte';

import NamedSegmentedControl from './named-segmented-control.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
hydrate(NamedSegmentedControl, { target });
document.body.dataset['hydrated'] = 'true';
