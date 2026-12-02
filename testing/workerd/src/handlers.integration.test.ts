import { runSuiteInWorkerd } from './runner.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;

// The cases of the handler suite register as this file's own cases: COR-2865 AC1 to AC4.
await runSuiteInWorkerd({
  suite: fixture('handlers.workerd-suite.ts'),
  d1Databases: ['DB'],
  kvNamespaces: ['KV'],
  queueProducers: { QUEUE: 'jobs' },
  serviceBindings: { AUX: 'auxiliary' },
  auxiliaryWorkers: {
    auxiliary: { entry: fixture('auxiliary-worker.ts'), bindings: { GREETING: 'hello' } },
  },
  outboundService: (request) => new Response(`stubbed ${new URL(request.url).pathname}`),
});
