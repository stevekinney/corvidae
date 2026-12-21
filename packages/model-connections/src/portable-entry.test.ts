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

/** Every source file reachable from an entry by static relative imports. */
async function reachableFrom(entry: string): Promise<string[]> {
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  const seen = new Set<string>();
  const queue = [entry];
  const externals = new Set<string>();
  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await Bun.file(new URL(file, import.meta.url)).text();
    for (const { path } of transpiler.scanImports(source)) {
      if (path.startsWith('./')) queue.push(path);
      else externals.add(path);
    }
  }
  return [...seen, ...[...externals].map((name) => `external:${name}`)].toSorted();
}

describe('the testing entry', () => {
  it('is reachable from no production module, and the walker does see it from the testing entry', async () => {
    const production = await reachableFrom('./index.ts');
    expect(production.length).toBeGreaterThan(5);
    expect(production.filter((name) => /testing|conformance/.test(name))).toEqual([]);
    const testing = await reachableFrom('./testing.ts');
    expect(testing).toContain('./conformance.ts');
    expect(testing).toContain('./testing-fixtures.ts');
  });

  it('pulls no test runner and no workspace test package into either entry', async () => {
    for (const entry of ['./index.ts', './testing.ts']) {
      const reachable = await reachableFrom(entry);
      const externals = reachable.filter((name) => name.startsWith('external:'));
      expect(externals).toEqual([]);
    }
  });

  it('imports cleanly by its package specifier and registers nothing', async () => {
    const before = Object.keys(globalThis).toSorted();
    const entry: Record<string, unknown> = await import('@lostgradient/model-connections/testing');
    expect(Object.keys(globalThis).toSorted()).toEqual(before);
    expect(typeof entry['runProviderConformance']).toBe('function');
    const production: Record<string, unknown> = await import('@lostgradient/model-connections');
    expect(Object.keys(production)).not.toContain('runProviderConformance');
    expect(Object.keys(production)).not.toContain('createReferenceAdapter');
  });
});

describe('the credential store entries (COR-3225)', () => {
  it('are reachable from neither portable entry, so a host that skips them loads none of it', async () => {
    for (const entry of ['./index.ts', './testing.ts']) {
      const reachable = await reachableFrom(entry);
      expect(
        reachable.filter((name) => /credential-store/.test(name)),
        entry,
      ).toEqual([]);
    }
    // The walker does see the store's own files from its entry.
    const store = await reachableFrom('./credential-store.ts');
    expect(store).toContain('./credential-store-format.ts');
    expect(store).toContain('./credential-store-bungalow.ts');
  });

  it('leave Bungalow depending on neither this package nor any provider SDK', async () => {
    const bungalow = (await Bun.file(
      new URL('../../bungalow/package.json', import.meta.url),
    ).json()) as Record<string, Record<string, string> | undefined>;
    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      expect(Object.keys(bungalow[section] ?? {}).toSorted(), section).toEqual(
        section === 'dependencies' ? ['@lostgradient/cryptography', '@lostgradient/hoard'] : [],
      );
    }
  });

  it('import only the cryptography package: no Bungalow, provider SDK or application', async () => {
    for (const entry of ['./credential-store.ts', './credential-store-testing.ts']) {
      const reachable = await reachableFrom(entry);
      const externals = reachable.filter((name) => name.startsWith('external:'));
      expect(externals, entry).toEqual(['external:@lostgradient/cryptography']);
    }
  });
});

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
