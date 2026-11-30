import { buildProduction } from '@lostgradient/velveteen/build';
import { withWorker } from '@lostgradient/workerd-testing';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

// This project installs only from the npm registry. Run `bun verify.ts` from its root:
// Miniflare resolves the Worker entry against the working directory.
const project = import.meta.dir;
process.chdir(project);

const generation = await buildProduction({
  projectDirectory: project,
  routesDirectory: join(project, 'routes'),
  staticDirectory: join(project, 'static'),
  outputDirectory: join(project, 'output'),
});
// The Worker imports the generated manifest and registry from beside it.
const entry = join(generation.directory, 'worker.ts');
await copyFile(join(project, 'worker.ts'), entry);

await withWorker(
  { entry, assets: join(generation.directory, 'static'), d1Databases: ['DB'] },
  async ({ dispatchFetch, getD1Database }) => {
    const origin = 'https://consumer.test';

    // A Velveteen page, and the static asset beside it.
    const page = await dispatchFetch(`${origin}/`);
    strictEqual(page.status, 200);
    ok((await page.text()).includes('Velveteen from the registry'));
    const asset = await dispatchFetch(`${origin}/consumer-asset.txt`);
    strictEqual(asset.status, 200);
    strictEqual(await asset.text(), 'asset bytes from the registry consumer\n');

    // One MCP tools/call through the official client and @lostgradient/backchannel-mcp.
    const client = new Client({ name: 'registry-consumer', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
        fetch: (url, init) => dispatchFetch(url, init) as unknown as Promise<Response>,
      }),
    );
    try {
      const result = await client.callTool({
        name: 'consumer.echo',
        arguments: { message: 'hello' },
      });
      deepStrictEqual(result.structuredContent, { message: 'hello' });
      strictEqual(result.isError ?? false, false);
    } finally {
      await client.close();
    }

    // One API key, issued and then verified by @lostgradient/credentials.
    const issued = (await dispatchFetch(`${origin}/keys/issue`, { method: 'POST' }).then(
      (response) => response.json(),
    )) as { secret: string };
    ok(issued.secret.startsWith('lgk_'));
    const verified = await dispatchFetch(`${origin}/protected`, {
      headers: { 'x-api-key': issued.secret },
    });
    strictEqual(verified.status, 200);
    const rejected = await dispatchFetch(`${origin}/protected`, {
      headers: { 'x-api-key': `${issued.secret}x` },
    });
    strictEqual(rejected.status, 401);

    // One OAuth client, registered through the hosted issuer and persisted through storage-d1.
    const registration = await dispatchFetch(`${origin}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Registry consumer client',
        redirect_uris: [`${origin}/callback`],
        token_endpoint_auth_method: 'none',
      }),
    });
    strictEqual(registration.status, 201);
    const { client_id: clientId } = (await registration.json()) as { client_id: string };
    ok(clientId);
    const stored = await dispatchFetch(
      `${origin}/stored-client?id=${encodeURIComponent(clientId)}`,
    ).then((response) => response.json());
    deepStrictEqual(
      {
        clientId: (stored as { clientId: string }).clientId,
        name: (stored as { name: string }).name,
      },
      { clientId, name: 'Registry consumer client' },
    );
    const database = await getD1Database('DB');
    // The store keys a client by the hash of its identifier, and the database is new to this run.
    const rows = await database
      .prepare("SELECT key FROM storage_d1_kv WHERE key LIKE 'oauth:client:%'")
      .all();
    strictEqual(rows.results.length, 1);
  },
);

console.log('registry consumer verified');
