// Runs under Bun inside an installed consumer: a real server from the same artifact, one worker
// process per runtime and transport, and the refusals a consumer can observe.
import {
  activity,
  Engine,
  REMOTE_WORKER_PROTOCOL_VERSION,
  serve,
  workflow,
} from '@lostgradient/weft';
import { bunServerHost } from '@lostgradient/weft/bun';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const runtimes = JSON.parse(process.argv[2]);

const greet = activity({ name: 'greet', execute: async ({ name }) => `local ${name}` });
const greeting = workflow({ name: 'greeting' })
  .activities({ greet })
  .execute(async function* (context, input) {
    return yield* context.run(greet, input);
  });

async function withServer(scopes, use) {
  const engine = new Engine({ activityExecution: { mode: 'remote', queue: 'default' } });
  engine.register(greeting);
  const server = serve({
    host: bunServerHost,
    engine,
    port: 0,
    hostname: '127.0.0.1',
    trustedHosts: ['127.0.0.1'],
    auth: { apiKeys: ['fake-key-not-a-secret'], defaultApiKeyScopes: scopes },
  });
  try {
    return await use(engine, `http://127.0.0.1:${server.port}`);
  } finally {
    await server[Symbol.asyncDispose]();
    await engine[Symbol.asyncDispose]();
  }
}

/** One worker process against one server: what it loaded, and whether it completed the task. */
function exercise(runtime, transport) {
  return withServer(['workers:write'], async (engine, url) => {
    const handle = await engine.start('greeting', { name: 'fixture' });
    const flags = runtime.name === 'bun' ? ['--no-install'] : [];
    const child = spawn(runtime.path, [...flags, 'worker.mjs', transport, url], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const exited = new Promise((resolve) => child.on('close', resolve));
    let loaded;
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line.startsWith('{"resolved"')) loaded = JSON.parse(line);
    });
    const completed = await Promise.race([handle.result(), exited.then(() => undefined)]);
    child.stdin.end();
    const exitCode = await exited;
    return { ...loaded, completed, exitCode };
  });
}

const workers = {};
for (const runtime of runtimes) {
  workers[runtime.name] = {
    websocket: await exercise(runtime, 'websocket'),
    'long-poll': await exercise(runtime, 'long-poll'),
  };
}

async function register(url, headers) {
  const response = await fetch(`${url}/api/v1/worker-sessions`, {
    method: 'POST',
    headers,
    body: '{}',
  });
  return response.status;
}
const credentials = await withServer(['workers:write'], async (_, url) => ({
  missing: await register(url, {}),
  wrong: await register(url, { 'X-API-Key': 'another-fake-key' }),
}));
credentials.withoutScope = await withServer(['workflows:read'], (_, url) =>
  register(url, { 'X-API-Key': 'fake-key-not-a-secret' }),
);

const engine = new Engine();
const capabilities = engine.storage.capabilities();
engine.storage.capabilities = () => ({ ...capabilities, conditionalBatch: false });
let storageRefusal;
try {
  await serve({ host: bunServerHost, engine, port: 0 })[Symbol.asyncDispose]();
} catch (error) {
  storageRefusal = error.message;
}
await engine[Symbol.asyncDispose]();

process.stdout.write(
  `${JSON.stringify({ report: { wireVersion: REMOTE_WORKER_PROTOCOL_VERSION, workers, credentials, storageRefusal } })}\n`,
);
