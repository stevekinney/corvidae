/**
 * Every Bureau operation that may write is classified in the scope gate: under a scope of
 * Interborough's API (`BUREAU_METHOD_SCOPES`) or as an explicit exemption
 * (`BUREAU_UNSCOPED_MUTATIONS`). COR-2928: `bureau.agents.definitions.addreference` reached review
 * with no `agents:write` row, so an `agents:read` session could upload a reference document.
 */
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import {
  type BureauOperationSource,
  mayWrite,
  readBureauOperationSources,
  readServedBureauMethods,
  unclassifiedMutations,
  withServedOperations,
} from './bureau-operation-sources.test-support.ts';
import { BUREAU_METHOD_SCOPES, BUREAU_UNSCOPED_MUTATIONS } from './scope-gate.ts';

const ADDREFERENCE = 'bureau.agents.definitions.addreference';
const repositoryRoot = join(import.meta.dir, '../../../..');
const sources = await readBureauOperationSources(repositoryRoot);
const served = await readServedBureauMethods(repositoryRoot);
const operations = withServedOperations(sources, served);
const byName = new Map(operations.map((operation) => [operation.name, operation]));

describe('the Bureau operation inventory', () => {
  test('names every method the Bureau serves, including those defined with a computed name', () => {
    const names = new Set(operations.map(({ name }) => name));
    for (const method of served) expect(names.has(method), method).toBe(true);
    expect(operations.find(({ name }) => name === 'bureau.workflows.pause')?.file).toContain(
      'local.openrpc.json',
    );
  });

  test('a served write defined with a computed name is an unclassified write', () => {
    const added = withServedOperations([], ['bureau.example.pause', 'bureau.example.get']);
    expect(unclassifiedMutations(added, BUREAU_METHOD_SCOPES, BUREAU_UNSCOPED_MUTATIONS)).toEqual([
      'bureau.example.pause',
    ]);
  });

  test('finds the operations the Bureau serves, and reads the reference upload as a write', () => {
    expect(operations.length).toBeGreaterThan(100);
    expect(byName.get(ADDREFERENCE)?.destructive).toBe(true);
    expect(byName.get('bureau.agents.definitions.list')?.destructive).toBe(false);
  });
});

describe('the scope gate classifies every Bureau write', () => {
  test('each operation that may write has a scope or an explicit exemption', () => {
    expect(
      unclassifiedMutations(operations, BUREAU_METHOD_SCOPES, BUREAU_UNSCOPED_MUTATIONS),
    ).toEqual([]);
  });

  test('a reference upload with no agents:write row is an unclassified write (COR-2928)', () => {
    const without = new Map(BUREAU_METHOD_SCOPES);
    expect(without.get(ADDREFERENCE)).toBe('agents:write');
    without.delete(ADDREFERENCE);
    expect(unclassifiedMutations(operations, without, BUREAU_UNSCOPED_MUTATIONS)).toEqual([
      ADDREFERENCE,
    ]);
  });

  test('a new write the gate does not name is found, a new get is not', () => {
    const added: BureauOperationSource[] = [
      { name: 'bureau.example.write', destructive: true, file: 'a-operations.ts' },
      { name: 'bureau.example.get', destructive: false, file: 'a-operations.ts' },
    ];
    expect(unclassifiedMutations(added, BUREAU_METHOD_SCOPES, BUREAU_UNSCOPED_MUTATIONS)).toEqual([
      'bureau.example.write',
    ]);
  });

  test('every exemption is an operation the Bureau still serves, and none is also scoped', () => {
    for (const name of BUREAU_UNSCOPED_MUTATIONS.keys()) {
      const operation = byName.get(name);
      expect(operation !== undefined && mayWrite(operation), name).toBe(true);
      expect(BUREAU_METHOD_SCOPES.has(name), name).toBe(false);
    }
  });
});
