import { describe, expect, it } from 'bun:test';

import type { ModelConnection } from './descriptor.ts';
import {
  createReferenceAdapter,
  runProviderConformance,
  type AdapterFactory,
  type ProviderWire,
} from './testing.ts';

/** The reference adapter, noting every connection and credential the suite hands it. */
function observed(): {
  readonly factory: AdapterFactory;
  readonly connections: ModelConnection[];
  readonly credentials: string[];
} {
  const connections: ModelConnection[] = [];
  const credentials: string[] = [];
  const reference = createReferenceAdapter();
  const factory: AdapterFactory = (wire: ProviderWire) => {
    const adapter = reference({
      stream: (call) => {
        if (call.credential !== undefined) credentials.push(call.credential);
        return wire.stream(call);
      },
      discover: (call) => wire.discover(call),
    });
    const harness = adapter.harness;
    if (harness === undefined) return adapter;
    return {
      ...adapter,
      harness: (context, input) => {
        connections.push(context.connection);
        return harness(context, input);
      },
    };
  };
  return { factory, connections, credentials };
}

const keyedRuntimes = (connections: readonly ModelConnection[]): string[] => [
  ...new Set(connections.filter((each) => each.auth !== 'none').map((each) => each.runtime)),
];

describe('runProviderConformance options', () => {
  it('keeps keyed connections hosted and credentials unprefixed by default', async () => {
    const { factory, connections, credentials } = observed();
    const report = await runProviderConformance(factory);
    expect(report.failed).toEqual([]);
    expect(keyedRuntimes(connections)).toEqual(['hosted']);
    expect(credentials.length).toBeGreaterThan(0);
    expect(credentials.every((credential) => credential.startsWith('secret-canary-'))).toBe(true);
  });

  it('runs keyed connections on the runtime and with the credential prefix it is given', async () => {
    const { factory, connections, credentials } = observed();
    const report = await runProviderConformance(factory, {
      runtime: 'local',
      secretPrefix: 'sk-ant-api',
    });
    expect(report.failed).toEqual([]);
    expect(keyedRuntimes(connections)).toEqual(['local']);
    expect(credentials.length).toBeGreaterThan(0);
    expect(credentials.every((each) => each.startsWith('sk-ant-apisecret-canary-'))).toBe(true);
  });

  it('keeps the keyless local mode local under another runtime', async () => {
    const { factory, connections } = observed();
    await runProviderConformance(factory, { runtime: 'customer-managed' });
    const keyless = connections.filter((each) => each.auth === 'none');
    expect(keyless.length).toBeGreaterThan(0);
    expect(keyless.every((each) => each.runtime === 'local')).toBe(true);
    expect(keyedRuntimes(connections)).toEqual(['customer-managed']);
  });

  it('still finds a credential leak under a prefix', async () => {
    const report = await runProviderConformance(
      createReferenceAdapter({ defect: 'leaks-credential' }),
      { secretPrefix: 'gho_' },
    );
    expect(report.failed).toContain('inference/api/secret-leak');
  });
});
