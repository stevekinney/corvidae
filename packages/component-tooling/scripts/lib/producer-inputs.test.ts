import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  componentProducerInputs,
  createDiscoveryResolver,
  discoveryPath,
  metadataOutputs,
  producerDiscovery,
  tokenProducerInputs,
} from './producer-inputs.ts';
import { createProducerSnapshot } from './producer-receipt.ts';

const scratch = join(import.meta.dir, '../../../../tmp/chef/cinder-b');
mkdirSync(scratch, { recursive: true });
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

test('cached discovery rejects symlink ancestors and observes absent paths', () => {
  const root = mkdtempSync(join(scratch, 'resolver-'));
  directories.push(root);
  mkdirSync(join(root, 'nested'));
  writeFileSync(join(root, 'nested/file'), 'content');
  symlinkSync(join(root, 'nested'), join(root, 'link'));
  const resolvePath = createDiscoveryResolver(root);
  expect(resolvePath('nested/file')).toEqual({ path: join(root, 'nested/file'), exists: true });
  expect(resolvePath('nested/missing/child')).toEqual({
    path: join(root, 'nested/missing/child'),
    exists: false,
  });
  expect(() => resolvePath('link/file')).toThrow();
  expect(() => resolvePath('../outside')).toThrow();
});

test('discovery paths cannot escape through a symlink or traversal', () => {
  const root = mkdtempSync(join(scratch, 'boundary-'));
  directories.push(root);
  symlinkSync(scratch, join(root, 'outside'));
  expect(() => discoveryPath(root, '../outside')).toThrow();
  expect(() => discoveryPath(root, 'outside')).toThrow();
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
  const token = file('components/tokens/src/tokens/source.json');
  const generated = file('components/tokens/src/tokens/registry.generated.json');
  expect(componentProducerInputs(root, family, false)).toContain(component);
  expect(componentProducerInputs(root, family, false)).not.toContain(example);
  expect(componentProducerInputs(root, core, true)).toContain(example);
  expect(componentProducerInputs(root, core, true)).toContain(output);
  expect(metadataOutputs(family)).toEqual([output]);
  expect(tokenProducerInputs(root, tokens)).toContain(token);
  expect(tokenProducerInputs(root, tokens)).not.toContain(generated);
});
