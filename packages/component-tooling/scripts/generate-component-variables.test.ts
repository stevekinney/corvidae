import { describe, expect, test } from 'bun:test';

import { readCorpusVariables, resolveRegistryPath } from './generate-component-variables.ts';

describe('component variable corpus lookup', () => {
  test('uses the staged registry instead of an earlier disk cache', async () => {
    const directory = '/workspace/components/button/src/components/button';
    const registry = {
      entries: [
        { component: 'button', cssProperty: '--cinder-new', public: true },
        { component: 'button', cssProperty: '--cinder-private', public: false },
        { component: 'other', cssProperty: '--cinder-other', public: true },
      ],
    };
    expect(await readCorpusVariables(directory, 'button', registry)).toEqual(
      new Set(['--cinder-new']),
    );
  });
  test('resolves the component registry', () => {
    expect(resolveRegistryPath('/workspace/components/button/src/components/button')).toBe(
      '/workspace/components/tokens/src/tokens/registry.generated.json',
    );
  });

  test('caches the parsed registry and supports packages without one', async () => {
    const componentDirectory = new URL(
      '../../../components/accordion/src/components/accordion-item/',
      import.meta.url,
    ).pathname;
    const first = await readCorpusVariables(componentDirectory, 'accordion-item');
    expect(first).toContain('--cinder-accordion-item-trigger-gap');
    const second = await readCorpusVariables(componentDirectory, 'action-row');
    expect(second).toContain('--cinder-action-row-body-gap');
    expect(second).not.toContain('--cinder-accordion-item-trigger-gap');

    const missing = await readCorpusVariables(
      '/workspace/components/chat/src/components/chat',
      'chat',
    );
    expect(missing).toEqual(new Set());
  });
});
