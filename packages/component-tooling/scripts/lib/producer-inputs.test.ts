import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  componentProducerInputs,
  metadataOutputs,
  tokenProducerInputs,
} from './producer-inputs.ts';

const scratch = join(import.meta.dir, '../../../../tmp/chef/cinder-b');
mkdirSync(scratch, { recursive: true });
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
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
