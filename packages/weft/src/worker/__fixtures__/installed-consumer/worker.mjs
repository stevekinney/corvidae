// Runs inside an installed consumer under Node or Bun. It reports what resolved and loaded, then,
// given a server, serves tasks until its standard input closes.
import { fileURLToPath } from 'node:url';

const [transport, url] = process.argv.slice(2);
const entryPoints = ['@lostgradient/weft', '@lostgradient/weft/worker'];
const report = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

let loaded;
const resolved = {};
try {
  for (const entry of entryPoints) resolved[entry] = fileURLToPath(import.meta.resolve(entry));
  loaded = await Promise.all(entryPoints.map((entry) => import(entry)));
} catch (error) {
  report({ resolved, loadError: error.code ?? error.message });
}

if (loaded) {
  const exported = (name) => loaded.every((module) => typeof module[name] === 'function');
  report({
    resolved,
    exported: {
      RemoteWorker: exported('RemoteWorker'),
      LongPollWorker: exported('LongPollWorker'),
    },
  });
}

if (loaded && url) {
  const { RemoteWorker, LongPollWorker } = loaded[1];
  const options = {
    deploymentName: 'installed-consumer',
    buildId: '1',
    workflows: {
      greeting: { name: 'greeting', activities: { greet: async ({ name }) => `remote ${name}` } },
    },
  };
  // The keys are obviously fake; the server started by `server.mjs` accepts only this one.
  const worker =
    transport === 'websocket'
      ? new RemoteWorker({
          ...options,
          serverUrl: url.replace('http', 'ws'),
          headers: { 'X-API-Key': 'fake-key-not-a-secret' },
        })
      : new LongPollWorker({
          ...options,
          serverUrl: url,
          headers: { Authorization: 'Bearer fake-key-not-a-secret' },
          pollTimeout: 500,
        });
  if (transport === 'websocket') await worker.connect();
  else worker.start();
  process.stdin.resume();
  await new Promise((resolve) => process.stdin.on('end', resolve));
  await (transport === 'websocket' ? worker.disconnect() : worker.stop());
}
