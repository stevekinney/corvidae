import { runSuiteInWorkerd } from './runner.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;

// What the Worker fetched from upstream. The suite asks for the list on a reserved path that the
// stub answers without recording it.
const requested: string[] = [];

// The cases of the Workflow suite register as this file's own cases: COR-2866 AC1 to AC7.
await runSuiteInWorkerd({
  suite: fixture('workflows.workerd-suite.ts'),
  workflows: {
    FLOW: { name: 'upstream-flow', className: 'UpstreamFlow' },
    QUICK: { name: 'quick-flow', className: 'QuickFlow' },
  },
  outboundService: (request) => {
    if (new URL(request.url).pathname === '/__recorded') return Response.json(requested);
    requested.push(request.url);
    return new Response('upstream answer');
  },
});
