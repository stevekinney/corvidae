import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { fromMcpClientTools } from 'armorer';
import { expect, test } from 'bun:test';
import { startSignedInRefundFixture } from './signed-in-refund.test-support.ts';

test('direct MCP and Armorer read the same Bureau review through the listener', async () => {
  const fixture = await startSignedInRefundFixture();
  const clients: Client[] = [];
  try {
    const reviewId = await fixture.requestRefund();
    async function connect(actor: string) {
      const cookie = await fixture.signIn(actor);
      const transport = new StreamableHTTPClientTransport(
        new URL('/bureau/mcp', fixture.host.url),
        {
          requestInit: {
            headers: { cookie, host: 'settings.example', origin: 'https://settings.example' },
          },
        },
      );
      const client = new Client({ name: 'review-tool-consumer', version: '1.0.0' });
      clients.push(client);
      await client.connect(transport);
      return client;
    }

    const admin = await connect('admin');
    const name = 'bureau.reviews.get';
    const { tools } = await admin.listTools();
    expect(tools.find((tool) => tool.name === name)).toMatchObject({
      inputSchema: { required: ['id'] },
      annotations: { readOnlyHint: true, destructiveHint: false },
    });
    const arguments_ = { id: reviewId };
    const review = { id: reviewId, round: 0, status: 'pending' };
    const result = await admin.callTool({ name, arguments: arguments_ });
    expect(result.structuredContent).toMatchObject(review);

    const imported = await fromMcpClientTools(admin);
    const read = imported.find((tool) => tool.name === name);
    expect(await read?.execute(arguments_)).toMatchObject(review);

    const member = await connect('member');
    for (const id of [reviewId, 'missing-review']) {
      const error = await member.callTool({ name, arguments: { id } });
      expect(error.isError).toBe(true);
      expect(error.structuredContent).toMatchObject({ code: 'NotFound' });
    }
  } finally {
    await Promise.all(clients.map((client) => client.close())).finally(() => fixture.close());
  }
});
