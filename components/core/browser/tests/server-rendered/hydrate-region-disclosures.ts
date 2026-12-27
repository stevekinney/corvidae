/**
 * Hydrates the server render of `region-disclosures.svelte` in place, as an application's client
 * entry does, and records each change of bound state on the window for the spec to read (COR-3656).
 */
import { hydrate } from 'svelte';

import RegionDisclosures from './region-disclosures.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
const changes: [string, boolean][] = [];
Object.assign(window, { openChanges: changes });
hydrate(RegionDisclosures, {
  target,
  props: { onOpenChange: (name: string, open: boolean) => changes.push([name, open]) },
});
document.body.dataset['hydrated'] = 'true';
