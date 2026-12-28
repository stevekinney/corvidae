/**
 * Hydrates the server render of `schema-form-controls.svelte` in place, as an application's client
 * entry does.
 */
import { hydrate } from 'svelte';

import SchemaFormControls from './schema-form-controls.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
hydrate(SchemaFormControls, { target });
document.body.dataset['hydrated'] = 'true';
