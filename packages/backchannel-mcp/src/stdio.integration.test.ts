/**
 * COR-2829 — a catalog served by `serveOperationMcpStdio` from a child process under Bun and
 * under Node 22, driven by the SDK client over the child's stdin and stdout. The sessions run at
 * module scope, off the per-test clock; the tests assert on what they recorded.
 */
import { rmSync } from 'node:fs';
import { Readable } from 'node:stream';

import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import { bundleForNode, resolveNativeNode } from '@lostgradient/testing/node-runtime';
import { Client, type ClientOptions } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'bun:test';

import { streamClientTransport } from './stdio-catalog.test-support.ts';

type NegotiationMode = NonNullable<NonNullable<ClientOptions['versionNegotiation']>['mode']>;
const fixture = new URL('./stdio-fixture.ts', import.meta.url).pathname;
const eras: Array<{ era: string; mode: NegotiationMode }> = [
  { era: '2025-11-25', mode: 'legacy' },
  { era: '2026-07-28', mode: { pin: '2026-07-28' } },
];

async function session(command: string, entry: string, mode: NegotiationMode) {
  const child = spawnWithHangGuard([command, entry], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stderr = new Response(child.stderr).text();
  const client = new Client(
    { name: 'stdio-integration', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  await client.connect(streamClientTransport(child.stdin, Readable.fromWeb(child.stdout as never)));
  const { tools } = await client.listTools();
  const recorded = {
    protocolVersion: client.getNegotiatedProtocolVersion(),
    server: client.getServerVersion(),
    tools: tools.map((tool) => tool.name).toSorted(),
    echoed: await client.callTool({ name: 'probe.echo', arguments: { message: 'hi' } }),
    refused: await client.callTool({ name: 'probe.guarded', arguments: {} }),
  };
  // Closing the client ends the child's stdin, which ends the server and lets the process exit.
  await client.close();
  return { ...recorded, exitCode: await child.exited, stderr: await stderr };
}

const bundle = await bundleForNode([fixture]);
const runtimes = [
  { runtime: 'Bun', command: process.execPath, entry: fixture },
  { runtime: 'Node', command: await resolveNativeNode(), entry: bundle.files[0]! },
];
const sessions = new Map<string, Awaited<ReturnType<typeof session>>>();
try {
  for (const { runtime, command, entry } of runtimes) {
    for (const { era, mode } of eras)
      sessions.set(`${runtime} ${era}`, await session(command, entry, mode));
  }
} finally {
  rmSync(bundle.directory, { recursive: true, force: true });
}

describe.each(runtimes)('a stdio catalog under $runtime', ({ runtime }) => {
  it.each(eras)('initializes, lists and calls tools ($era)', ({ era }) => {
    const recorded = sessions.get(`${runtime} ${era}`)!;
    expect(recorded.protocolVersion).toBe(era);
    expect(recorded.server).toMatchObject({ name: 'probe', version: '1.0.0' });
    expect(recorded.tools).toEqual(['probe.echo', 'probe.guarded']);
    expect(recorded.echoed.structuredContent).toEqual({ message: 'hi' });
    expect(recorded.refused.isError).toBe(true);
    expect(recorded.refused.structuredContent).toMatchObject({ code: 'Forbidden' });
    expect({ exitCode: recorded.exitCode, stderr: recorded.stderr }).toEqual({
      exitCode: 0,
      stderr: '',
    });
  });
});
