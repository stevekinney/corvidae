import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '@lostgradient/testing';

import { loadSuite, type RunSuiteOptions } from './load-suite.ts';

const fixture = (name: string): string => new URL(`./fixtures/${name}`, import.meta.url).pathname;
const suite = fixture('nested.workerd-suite.ts');

// Each of these fails while validating, before anything is bundled or started.
async function messageOf(options: Omit<RunSuiteOptions, 'suite'>): Promise<string> {
  return ((await rejectionOf(loadSuite({ suite, ...options }))) as Error).message;
}

describe('a reserved binding name', () => {
  const reservedNames = ['__WORKERD_TESTING_RUNNER', 'x-workerd-testing-callback'];
  for (const reserved of reservedNames) {
    const kinds: [string, Omit<RunSuiteOptions, 'suite'>][] = [
      ['durableObjects', { durableObjects: { [reserved]: 'Taken' } }],
      ['d1Databases', { d1Databases: [reserved] }],
      ['r2Buckets', { r2Buckets: [reserved] }],
      ['hyperdrives', { hyperdrives: { [reserved]: 'postgresql://localhost/db' } }],
      ['bindings', { bindings: { [reserved]: 'taken' } }],
      ['kvNamespaces', { kvNamespaces: [reserved] }],
      ['queueProducers', { queueProducers: { [reserved]: 'jobs' } }],
      ['serviceBindings', { serviceBindings: { [reserved]: 'auxiliary' } }],
      ['workflows', { workflows: { [reserved]: { name: 'flow', className: 'Flow' } } }],
    ];
    for (const [kind, options] of kinds) {
      test(`${reserved} in ${kind} fails and names it`, async () => {
        expect(await messageOf(options)).toContain(reserved);
      });
    }
  }

  test('one that comes from a wrangler file fails too', async () => {
    expect(await messageOf({ wrangler: fixture('wrangler/reserved-name.jsonc') })).toContain(
      '__WORKERD_TESTING_RUNNER',
    );
  });
});

describe('a Workflow', () => {
  test('needs a class name that is an identifier of its own', async () => {
    for (const className of ['not an identifier', 'WorkerdTestingRunner', 'Shared']) {
      expect(
        await messageOf({
          workflows: { FLOW: { name: 'flow', className } },
          durableObjectClasses: { Shared: fixture('counter-durable-object.ts') },
        }),
      ).toContain(className);
    }
  });

  test('needs a name', async () => {
    expect(await messageOf({ workflows: { FLOW: { name: '', className: 'Flow' } } })).toContain(
      'workflows.FLOW.name',
    );
  });
});

describe('an auxiliary Worker', () => {
  test('may not take the name of the main Worker', async () => {
    expect(
      await messageOf({ auxiliaryWorkers: { 'test-worker': { entry: fixture('x.ts') } } }),
    ).toContain('test-worker');
  });

  test('needs an absolute entry', async () => {
    expect(await messageOf({ auxiliaryWorkers: { other: { entry: 'relative.ts' } } })).toContain(
      'auxiliaryWorkers.other.entry',
    );
  });
});
