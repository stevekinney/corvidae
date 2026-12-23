import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  componentProducerInputs,
  createDiscoveryResolver,
  createProducerSnapshot,
  metadataOutputs,
  producerDiscovery,
  producerDiscoveryFresh,
  tokenProducerInputs,
} from './producer-inputs.ts';

const scratch = join(import.meta.dir, '../../../../tmp/chef/cinder-g');
mkdirSync(scratch, { recursive: true });
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('cached discovery rejects symlink ancestors and observes absent paths', async () => {
  const root = mkdtempSync(join(scratch, 'resolver-'));
  directories.push(root);
  mkdirSync(join(root, 'nested'));
  writeFileSync(join(root, 'nested/file'), 'content');
  symlinkSync(join(root, 'nested'), join(root, 'link'));
  const { lookup } = createDiscoveryResolver(root);
  const file = await lookup('nested/file');
  expect(file.exists).toBe(true);
  const missing = await lookup('nested/missing/child');
  expect(missing.exists).toBe(false);
  expect(await throwingRejectionOf(lookup('link/file'))).toThrow('symlink');
  expect(await throwingRejectionOf(lookup('../outside'))).toThrow('Invalid discovery path');
  for (const invalid of [
    'nested/../file',
    'nested/./file',
    'nested//file',
    'nested/',
    'nested\\file',
    '/nested/file',
    'C:outside',
  ]) {
    expect(await throwingRejectionOf(lookup(invalid))).toThrow('Invalid discovery path');
  }
  expect(await throwingRejectionOf(lookup('nested/file/child'))).toThrow(
    'Invalid discovery parent',
  );
});

test('discovery paths cannot escape through a symlink or traversal', async () => {
  const root = mkdtempSync(join(scratch, 'boundary-'));
  directories.push(root);
  symlinkSync(scratch, join(root, 'outside'));
  const { lookup } = createDiscoveryResolver(root);
  expect(await throwingRejectionOf(lookup('../outside'))).toThrow('Invalid discovery path');
  expect(await throwingRejectionOf(lookup('outside'))).toThrow('symlink');
});

test('concurrent discovery observes the same directory until the next validation', async () => {
  const root = mkdtempSync(join(scratch, 'directory-snapshot-'));
  directories.push(root);
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/first'), '');
  const resolver = createDiscoveryResolver(root);
  const [first, second] = await Promise.all([
    resolver.lookup('src/first'),
    resolver.lookup('src/second'),
  ]);
  expect(first.exists).toBe(true);
  expect(second.exists).toBe(false);
  writeFileSync(join(root, 'src/third'), '');
  const current = await resolver.lookup('src/third');
  expect(current.exists).toBe(false);
  const next = await createDiscoveryResolver(root).lookup('src/third');
  expect(next.exists).toBe(true);
});

test('discovery detects recursive membership and optional path changes', async () => {
  const root = mkdtempSync(join(scratch, 'membership-'));
  directories.push(root);
  const source = join(root, 'source');
  mkdirSync(source);
  writeFileSync(join(source, 'original'), 'content');
  const snapshot = createProducerSnapshot();
  snapshot.directories.set(source, [join(source, 'original')]);
  snapshot.optionalPaths.set(join(root, 'optional'), false);
  const discovery = producerDiscovery(root, snapshot);
  const fresh = () => producerDiscoveryFresh(root, discovery, {});
  expect(await fresh()).toBe(true);
  mkdirSync(join(source, 'node_modules'));
  writeFileSync(join(source, 'node_modules/ignored'), 'ignored');
  expect(await fresh()).toBe(true);
  mkdirSync(join(source, 'new'));
  expect(await fresh()).toBe(true);
  writeFileSync(join(source, 'new/member'), 'new');
  expect(await fresh()).toBe(false);
  rmSync(join(source, 'new'), { recursive: true });
  writeFileSync(join(root, 'optional'), 'created');
  expect(await fresh()).toBe(false);
  rmSync(join(root, 'optional'));
  symlinkSync(join(root, 'source/original'), join(source, 'link'));
  expect(await fresh()).toBe(false);
  rmSync(join(source, 'link'));
  rmSync(join(source, 'original'));
  expect(await fresh()).toBe(false);
});

test('metadata discovery includes top-level directories even when empty', async () => {
  const root = mkdtempSync(join(scratch, 'metadata-'));
  directories.push(root);
  const metadata = join(root, 'package/.metadata');
  mkdirSync(metadata, { recursive: true });
  const snapshot = createProducerSnapshot();
  snapshot.directories.set(metadata, []);
  const discovery = producerDiscovery(root, snapshot);
  expect(await producerDiscoveryFresh(root, discovery, {})).toBe(true);
  mkdirSync(join(metadata, 'new'));
  expect(await producerDiscoveryFresh(root, discovery, {})).toBe(false);
});

test('discovery records absent paths, directory membership and roots portably', () => {
  const root = mkdtempSync(join(scratch, 'discovery-'));
  directories.push(root);
  const core = join(root, 'components/core');
  const family = join(root, 'components/button');
  mkdirSync(core, { recursive: true });
  mkdirSync(family, { recursive: true });
  writeFileSync(join(core, 'package.json'), JSON.stringify({ dependencies: {} }));
  writeFileSync(
    join(family, 'package.json'),
    JSON.stringify({ dependencies: { '@lostgradient/missing': 'workspace:*' } }),
  );
  const snapshot = createProducerSnapshot();
  componentProducerInputs(root, core, true, undefined, snapshot);
  componentProducerInputs(root, family, false, undefined, snapshot);
  metadataOutputs(family, snapshot);
  const discovery = producerDiscovery(root, snapshot);
  expect(discovery.optionalPaths).toContainEqual({
    path: 'components/missing/package.json',
    exists: false,
  });
  expect(discovery.optionalPaths).toContainEqual({
    path: 'components/button/rules.meta.json',
    exists: false,
  });
  expect(discovery.directories).toContainEqual({
    path: 'components/button/.metadata',
    members: [],
  });
  expect(discovery.roots).toContainEqual({ kind: 'core', paths: ['components/core'] });
  expect(discovery.roots).toContainEqual({ kind: 'tokens', paths: ['components/tokens'] });
  expect(discovery.roots).toContainEqual({ kind: 'families', paths: [] });
  mkdirSync(join(root, 'components/missing'), { recursive: true });
  writeFileSync(join(root, 'components/missing/package.json'), '{}');
  const updated = createProducerSnapshot();
  componentProducerInputs(root, family, false, undefined, updated);
  expect(producerDiscovery(root, updated).optionalPaths).toContainEqual({
    path: 'components/missing/package.json',
    exists: true,
  });
});

test('manifest observations are shared only within a producer snapshot', () => {
  const root = mkdtempSync(join(scratch, 'manifest-snapshot-'));
  directories.push(root);
  const family = join(root, 'components/button');
  const dependency = join(root, 'components/card');
  mkdirSync(family, { recursive: true });
  mkdirSync(join(dependency, 'src'), { recursive: true });
  writeFileSync(join(dependency, 'package.json'), '{}');
  const manifest = join(family, 'package.json');
  writeFileSync(
    manifest,
    JSON.stringify({ dependencies: { '@lostgradient/card': 'workspace:*' } }),
  );
  const source = join(dependency, 'src/card.ts');
  writeFileSync(source, 'export {}');
  const snapshot = createProducerSnapshot();
  expect(componentProducerInputs(root, family, false, undefined, snapshot)).toContain(source);
  writeFileSync(manifest, JSON.stringify({ dependencies: {} }));
  expect(componentProducerInputs(root, family, false, undefined, snapshot)).toContain(source);
  expect(componentProducerInputs(root, family, false)).not.toContain(source);
});

test('producer discovery scopes source, examples and outputs to their owners', () => {
  const root = mkdtempSync(join(scratch, 'inputs-'));
  directories.push(root);
  const file = (path: string, contents = '') => {
    const absolute = join(root, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, contents);
    return absolute;
  };
  const core = join(root, 'components/core');
  const family = join(root, 'components/button');
  const tokens = join(root, 'components/tokens');
  file(
    'components/core/package.json',
    JSON.stringify({ dependencies: { '@lostgradient/button': 'workspace:*' } }),
  );
  file('components/button/package.json', JSON.stringify({ name: '@lostgradient/button' }));
  file('components/examples/package.json', '{}');
  const component = file('components/button/src/components/button/button.svelte');
  const example = file('components/examples/src/components/button/examples/basic.example.svelte');
  const output = file('components/button/.metadata/button/schema.json');
  const helper = file('components/tokens/src/_internal/own-entry.ts');
  const token = file('components/tokens/src/tokens/source.json');
  const generated = file('components/tokens/src/tokens/registry.generated.json');
  const guidance = file('components/core/scripts/design-system/assets/brand-book.md');
  const archetype = file('components/core/scripts/design-system/assets/archetypes/browse.html');
  expect(componentProducerInputs(root, family, false)).toContain(component);
  expect(componentProducerInputs(root, family, false)).not.toContain(example);
  expect(componentProducerInputs(root, core, true)).toContain(example);
  expect(componentProducerInputs(root, core, true)).toContain(output);
  expect(componentProducerInputs(root, core, true)).toContain(guidance);
  expect(componentProducerInputs(root, core, true)).toContain(archetype);
  expect(metadataOutputs(family)).toEqual([output]);
  expect(tokenProducerInputs(root, tokens)).toContain(helper);
  expect(tokenProducerInputs(root, tokens)).toContain(token);
  expect(tokenProducerInputs(root, tokens)).not.toContain(generated);
});
