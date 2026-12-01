/**
 * COR-2829 — a catalog served by `serveOperationMcpStdio` from a child process under Bun and
 * under Node 22, driven by the SDK client over the child's stdin and stdout.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { rmSync } from 'node:fs';

import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { Client, type ClientOptions } from '@modelcontextprotocol/client';
import { afterAll, describe, expect, it } from 'bun:test';

import { streamClientTransport } from './stdio-catalog.test-support.ts';

type NegotiationMode = NonNullable<NonNullable<ClientOptions['versionNegotiation']>['mode']>;
const fixture = new URL('./stdio-fixture.ts', import.meta.url).pathname;
const bundle = await bundleForNode([fixture]);
afterAll(() => rmSync(bundle.directory, { recursive: true, force: true }));

const runtimes = [
  { runtime: 'Bun', command: process.execPath, entry: fixture },
  { runtime: 'Node', command: await resolveNativeNode(), entry: bundle.files[0]! },
];
const eras: Array<{ era: string; mode: NegotiationMode; version: string }> = [
  { era: '2025-11-25', mode: 'legacy', version: '2025-11-25' },
  { era: '2026-07-28', mode: { pin: '2026-07-28' }, version: '2026-07-28' },
];

describe.each(runtimes)('a stdio catalog under $runtime', ({ command, entry }) => {
  it.each(eras)('initializes, lists and calls tools ($era)', async ({ mode, version }) => {
    const child = spawn(command, [entry], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const exited = once(child, 'exit');
    const client = new Client(
      { name: 'stdio-integration', version: '1.0.0' },
      { versionNegotiation: { mode } },
    );
    await client.connect(streamClientTransport(child.stdin, child.stdout));
    expect(client.getNegotiatedProtocolVersion()).toBe(version);
    expect(client.getServerVersion()).toMatchObject({ name: 'probe', version: '1.0.0' });

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).toSorted()).toEqual(['probe.echo', 'probe.guarded']);
    const echoed = await client.callTool({ name: 'probe.echo', arguments: { message: 'hi' } });
    expect(echoed.structuredContent).toEqual({ message: 'hi' });
    const refused = await client.callTool({ name: 'probe.guarded', arguments: {} });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({ code: 'Forbidden' });

    // Closing the client ends the child's stdin, which ends the server and lets the process exit.
    await client.close();
    const [exitCode] = await exited;
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
  });
});
