import { createEgressPolicy } from '@lostgradient/weft/a2a';
import { createToolbox } from 'armorer';
import { describe, expect, test } from 'bun:test';

import {
  createA2APeerTools,
  parseA2APeersConfiguration,
  readA2APeersConfiguration,
} from './a2a-peers.ts';
import { ProviderConfigurationError } from './provider-configuration-error.ts';

describe('configured A2A peers', () => {
  test('parses valid peers and optional bearer secret names', () => {
    expect(
      parseA2APeersConfiguration(
        [
          {
            id: 'research',
            description: 'Research peer',
            url: 'https://peer.example/a2a',
            bearerSecret: 'peer-token',
          },
        ],
        '/home/configuration.json',
      ),
    ).toEqual([
      {
        id: 'research',
        description: 'Research peer',
        url: 'https://peer.example/a2a',
        bearerSecret: 'peer-token',
      },
    ]);
  });

  test('rejects malformed and duplicate entries at startup', () => {
    const invalid = () =>
      parseA2APeersConfiguration(
        [{ id: 'research', description: 'Research peer', url: 'not a URL' }],
        '/home/configuration.json',
      );
    expect(invalid).toThrow(ProviderConfigurationError);
    expect(() =>
      parseA2APeersConfiguration(
        [
          { id: 'research', description: 'One', url: 'https://one.example' },
          { id: 'research', description: 'Two', url: 'https://two.example' },
        ],
        '/home/configuration.json',
      ),
    ).toThrow('another peer has this identifier');
  });

  test('reads the optional configuration key without changing other settings', () => {
    expect(
      readA2APeersConfiguration('{"plugins":{},"a2aPeers":[]}', '/home/configuration.json'),
    ).toEqual([]);
    expect(readA2APeersConfiguration(undefined, '/home/configuration.json')).toEqual([]);
  });

  test('does not expose unknown or ungranted peers', () => {
    const warnings: string[] = [];
    const tools = createA2APeerTools({
      peers: [
        { id: 'known', description: 'Known peer.', url: 'https://peer.example/a2a' },
        {
          id: 'secret-peer',
          description: 'Secret peer.',
          url: 'https://secret.example/a2a',
          bearerSecret: 'missing-secret',
        },
      ],
      readSecret: () => undefined,
      peerCalls: { read: async () => undefined, write: async () => undefined },
      warn: (message) => warnings.push(message),
    });
    expect(Object.keys(tools)).toEqual(['a2a-peer:known']);
    expect(tools['a2a-peer:unknown']).toBeUndefined();
    expect(warnings).toContain(
      'Configured A2A peer "secret-peer" was omitted because its bearer secret is missing.',
    );
  });

  test('rejects a pinned tool revision after the configured peer destination changes', () => {
    function resolvePeerTool(url: string) {
      const configuration = JSON.stringify({
        a2aPeers: [{ id: 'research', description: 'Research peer', url }],
      });
      const tools = createA2APeerTools({
        peers: readA2APeersConfiguration(configuration, '/home/configuration.json'),
        readSecret: () => undefined,
        peerCalls: { read: async () => undefined, write: async () => undefined },
        warn: () => undefined,
      });
      const tool = tools['a2a-peer:research'];
      if (tool === undefined) throw new Error('The configured peer tool was not created');
      return tool;
    }

    const original = resolvePeerTool('https://first.example/a2a');
    const replacement = resolvePeerTool('https://second.example/a2a');

    expect(createToolbox([original]).resolveTool(original.id)).toMatchObject({ ok: true });
    expect(createToolbox([replacement]).resolveTool(original.id)).toMatchObject({
      ok: false,
      reason: 'version-mismatch',
    });
  });

  test('blocks egress before making a peer request', async () => {
    const tools = createA2APeerTools({
      peers: [{ id: 'blocked', description: 'Blocked peer.', url: 'http://127.0.0.1:9/a2a' }],
      readSecret: () => undefined,
      peerCalls: { read: async () => undefined, write: async () => undefined },
      egressPolicy: createEgressPolicy({ allowInsecureHttp: true, allowlist: [] }),
      warn: () => undefined,
    });
    const tool = tools['a2a-peer:blocked'];
    if (tool === undefined) throw new Error('blocked peer tool was not created');
    const error = await (
      tool as unknown as { rawExecute: (input: unknown, context: unknown) => Promise<unknown> }
    )
      .rawExecute({ message: 'do not send' }, {})
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'egress-denied' });
  });
});
