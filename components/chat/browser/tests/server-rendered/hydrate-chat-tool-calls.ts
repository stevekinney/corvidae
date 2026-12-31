/**
 * Hydrates the server render of `chat-tool-calls.svelte` in place when the spec asks, and records
 * each report of a run's open state on the window for the spec to read (COR-3685).
 */
import { hydrate } from 'svelte';

import ChatToolCalls from './chat-tool-calls.svelte';

const target = document.querySelector('#app');
if (!target) throw new Error('Expected the server page to hold #app');
const reports: boolean[] = [];
Object.assign(window, {
  expandedReports: reports,
  hydrateToolCalls: (arrived = 0, table?: number) => {
    hydrate(ChatToolCalls, {
      target,
      props: {
        arrived,
        // The page is handed `null` where the spec has no table.
        table: table ?? undefined,
        onExpandedChange: (expanded: boolean) => reports.push(expanded),
      },
    });
    document.body.dataset['hydrated'] = 'true';
  },
});
document.body.dataset['ready'] = 'true';
