/** Hydrates the server render of `disclosure-order.svelte` in place (COR-3656). */
import { hydrate } from 'svelte';

import DisclosureOrder from './disclosure-order.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
hydrate(DisclosureOrder, { target });
document.body.dataset['hydrated'] = 'true';
