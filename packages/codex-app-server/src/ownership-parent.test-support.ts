/**
 * A parent process for the ownership test: it starts a client on the fake App Server, tagging the
 * fake's command line with the marker it was given, reports `ready`, and then waits to be ended.
 */
import { CodexAppServerClient } from './client.ts';
import { FAKE_APP_SERVER, fakeEnvironment } from './fake-client.test-support.ts';

const marker = process.argv[2];
if (marker === undefined) throw new Error('The ownership parent needs a marker argument.');

await CodexAppServerClient.start({
  executable: process.execPath,
  prefixArguments: [FAKE_APP_SERVER],
  extraArguments: [marker],
  environment: fakeEnvironment(),
});
process.stdout.write('ready\n');
// The client's pipes keep the event loop alive until a signal ends this process.
await new Promise<never>(() => {});
