/**
 * Hydrates the server render of `carousel-and-segments.svelte` in place, as an application's client
 * entry does. The spec builds this file and adds it to the server page the person has already used.
 */
import { hydrate } from 'svelte';

import CarouselAndSegments from './carousel-and-segments.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
hydrate(CarouselAndSegments, { target });
document.body.dataset['hydrated'] = 'true';
