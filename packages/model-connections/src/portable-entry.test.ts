import { describe, expect, it } from 'bun:test';
import packageManifest from '../package.json' with { type: 'json' };

const forbidden = [
  /bureau/i,
  /interborough/i,
  /temporal/i,
  /operative/i,
  /openai/i,
  /anthropic/i,
  /^@ai-sdk\//,
  /^ai$/,
  /@google\//,
  /@aws-sdk\//,
  /^openid-client$/,
];

describe('the portable entry', () => {
  it('declares no runtime dependency on an engine, application or provider SDK', () => {
    const manifest = packageManifest as Record<string, unknown>;
    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const names = Object.keys((manifest[section] as Record<string, string> | undefined) ?? {});
      for (const name of names) {
        expect(
          forbidden.some((pattern) => pattern.test(name)),
          `${section}: ${name}`,
        ).toBe(false);
      }
    }
  });

  it('registers no provider and discovers no account when imported', async () => {
    const before = Object.keys(globalThis).toSorted();
    const specifier = './index.ts?portable-entry-fresh';
    const entry: Record<string, unknown> = await import(specifier);
    expect(Object.keys(globalThis).toSorted()).toEqual(before);
    for (const [name, value] of Object.entries(entry)) {
      // The only non-function export is the static list of descriptor field names.
      if (name === 'modelConnectionFields') expect(Array.isArray(value)).toBe(true);
      else expect(typeof value, name).toBe('function');
    }
  });
});
