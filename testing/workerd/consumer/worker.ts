import { createOperationHandler, defineOperation } from '@lostgradient/backchannel';
import { createOperationMcpMount } from '@lostgradient/backchannel-mcp';
import { createApiKeys } from '@lostgradient/credentials/api-keys';
import { OAuthStore, hostedOAuth } from '@lostgradient/mcp/oauth';
import { MemoryStorage } from '@lostgradient/storage';
import { D1Storage, migrate } from '@lostgradient/storage-d1';
import { createApplication, fetchAssetSource } from '@lostgradient/velveteen/server';
import { z } from 'zod';
import { manifest } from './velveteen-manifest.js';
import { registry } from './velveteen-registry.js';

// Corvidae does not type-check this project: its dependencies come from the registry, not the
// workspace.
type Environment = {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DB: Parameters<typeof migrate>[0];
};

const origin = 'https://consumer.test';
const authority = { workspaceId: 'workspace', subject: 'person', scopes: ['assets:read'] };

const echo = defineOperation({
  name: 'consumer.echo',
  mcpExposable: true,
  summary: 'Echo a message',
  destructive: false,
  inputSchema: z.object({ message: z.string() }),
  outputSchema: z.object({ message: z.string() }),
  access: { kind: 'public' },
  transports: { http: true, jsonRpcHttp: true, jsonRpcWebSocket: false, jsonRpcStdio: false },
  unknownKeyPolicy: { http: 'reject', jsonRpc: 'reject' },
  invoke: async ({ input }) => ({ message: input.message }),
});
const mcp = createOperationHandler({
  operations: [echo],
  host: {},
  mounts: [
    createOperationMcpMount({ serverInfo: { name: 'registry-consumer', version: '1.0.0' } }),
  ],
});

// API keys live in memory: the Worker proves verification, and D1 proves OAuth persistence.
const apiKeys = createApiKeys({
  storage: new MemoryStorage(),
  resolveAuthority: async () => authority,
  authorizeManagement: async () => true,
});

let ready: Promise<void> | undefined;
let issuer: ReturnType<typeof hostedOAuth> | undefined;
let application: ReturnType<typeof createApplication> | undefined;

function createIssuer(environment: Environment) {
  return hostedOAuth({
    issuer: origin,
    resource: `${origin}/mcp`,
    scopes: ['read'],
    startingScopes: ['read'],
    scopeDescriptions: { read: 'Read access' },
    store: new OAuthStore(new D1Storage(environment.DB)),
    identity: {
      session: async () => ({ subject: 'person', tenant: 'workspace', binding: 'session' }),
      signIn: async () => new Response(null, { status: 401 }),
      principalForGrant: async () => ({ delegableScopes: ['read'] }),
    },
  });
}

export default {
  async fetch(request: Request, environment: Environment): Promise<Response> {
    ready ??= migrate(environment.DB);
    await ready;
    const url = new URL(request.url);
    if (url.pathname === '/mcp') return mcp(request);
    if (url.pathname === '/keys/issue' && request.method === 'POST') {
      return Response.json(
        await apiKeys.issue('manager', {
          label: 'Registry consumer',
          workspaceId: authority.workspaceId,
          subject: authority.subject,
          scopes: authority.scopes,
        }),
      );
    }
    if (url.pathname === '/protected') {
      const verified = await apiKeys.verify(request.headers.get('x-api-key') ?? '');
      return verified ? Response.json(verified) : new Response('Unauthorized', { status: 401 });
    }
    if (url.pathname === '/stored-client') {
      // A fresh store reads D1 itself, never the issuer's memory.
      const store = new OAuthStore(new D1Storage(environment.DB));
      return Response.json(await store.getClient(url.searchParams.get('id') ?? ''));
    }
    if (url.pathname.startsWith('/oauth/') || url.pathname.startsWith('/.well-known/')) {
      issuer ??= createIssuer(environment);
      return issuer.handle(request);
    }
    // The test harness delivers every request at the runtime's own loopback address, whose port
    // is not known before it starts. A deployed Worker names its origin in its configuration.
    application ??= createApplication({
      publicOrigin: url.origin,
      generation: { directory: '', manifest },
      registry,
      assets: fetchAssetSource(environment.ASSETS),
      platform: environment,
    });
    return (await application).fetch(request);
  },
};
