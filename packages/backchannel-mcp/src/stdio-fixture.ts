/** A catalog served over this process's stdin and stdout, for `stdio.integration.test.ts`. */
import { stdioOperations } from './stdio-catalog.test-support.ts';
import { serveOperationMcpStdio } from './stdio.ts';

const server = serveOperationMcpStdio({
  operations: stdioOperations,
  host: {},
  serverInfo: { name: 'probe', version: '1.0.0' },
});
await server.closed;
