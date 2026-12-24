// The acceptance consumer for the candidate package: type-checked against the installed sources,
// then run under Bun. It imports only package entries, serves one workflow, and takes one Activity
// through each transport of `@lostgradient/weft/worker`.
import { activity, Engine, serve, workflow } from '@lostgradient/weft';
import { bunServerHost } from '@lostgradient/weft/bun';
import {
  defineWorker,
  implementWorkflow,
  LongPollWorker,
  RemoteWorker,
  type ActivityInterceptor,
  type RemoteWorkerOptions,
} from '@lostgradient/weft/worker';

const greet = activity({
  name: 'greet',
  execute: async ({ name }: { name: string }) => `local ${name}`,
});
const greeting = workflow({ name: 'greeting' })
  .activities({ greet })
  .execute(async function* (context, input: { name: string }) {
    return yield* context.run(greet, input);
  });

const intercepted: string[] = [];
const interceptor: ActivityInterceptor = {
  execute(interception, next) {
    intercepted.push(interception.activityName);
    return next(interception);
  },
};

// `defineWorker` turns typed implementations into the map both Worker classes take.
const { deployment, workflows } = defineWorker({
  deployment: 'installed-consumer',
  workflows: {
    greeting: implementWorkflow(greeting, {
      activities: { greet: async ({ name }) => `remote ${name}` },
    }),
  },
});

const options = {
  deploymentName: deployment,
  buildId: '1',
  workflows,
  interceptors: [interceptor],
} satisfies Omit<RemoteWorkerOptions, 'serverUrl'>;

async function run(transport: 'websocket' | 'long-poll') {
  const engine = new Engine({ activityExecution: { mode: 'remote', queue: 'default' } });
  engine.register(greeting);
  const server = serve({
    host: bunServerHost,
    engine,
    port: 0,
    auth: { apiKeys: ['fake-key-not-a-secret'], defaultApiKeyScopes: ['workers:write'] },
  });
  const host = `localhost:${server.port}`;
  const headers = { 'X-API-Key': 'fake-key-not-a-secret' };
  const worker =
    transport === 'websocket'
      ? new RemoteWorker({ ...options, serverUrl: `ws://${host}`, headers })
      : new LongPollWorker({
          ...options,
          serverUrl: `http://${host}`,
          headers,
          pollTimeout: 500,
        });
  try {
    const handle = await engine.start('greeting', { name: 'candidate' });
    await worker.connect();
    const ready = worker.ready;
    const completed = await handle.result();
    // The server applies a result before the worker hears so; leave only once it has.
    while (worker.unacknowledgedResultCount > 0) await new Promise(setImmediate);
    const drained =
      worker instanceof RemoteWorker ? await worker.disconnect() : await worker.stop();
    return { ready, completed, drained, readyAfter: worker.ready };
  } finally {
    worker[Symbol.dispose]();
    await server[Symbol.asyncDispose]();
    await engine[Symbol.asyncDispose]();
  }
}

const websocket = await run('websocket');
const longPoll = await run('long-poll');
process.stdout.write(
  `${JSON.stringify({ report: { websocket, longPoll, intercepted: intercepted.length } })}\n`,
);
