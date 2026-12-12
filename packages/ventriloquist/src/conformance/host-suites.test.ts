import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import {
  CONFORMANCE_RULES,
  checkCompatibility,
  checkEnvironmentVerifier,
  checkInterruption,
  checkProcessBackend,
  checkSessionRecordStore,
  describeCompatibility,
  describeEnvironmentVerifier,
  describeInterruption,
  describeProcessBackend,
  describeSessionRecordStore,
  type EnvironmentVerifierSubject,
  type InterruptionSubject,
} from '../conformance.ts';
import { MemorySessionRecordStore } from '../session/session-record-store.ts';
import { ReferenceStore, scriptedProcess, scriptedSubject } from './host-suites.test-support.ts';

const runner = { describe, test };
const memoryStore = ({
  retainPerSubject,
}: {
  retainPerSubject: number;
}): MemorySessionRecordStore => new MemorySessionRecordStore({ retainPerSubject });
const referenceStore = ({ retainPerSubject }: { retainPerSubject: number }): ReferenceStore =>
  new ReferenceStore(retainPerSubject);

const interruption: InterruptionSubject = {
  createStore: memoryStore,
  createBackend: (scenario, launch) => scriptedProcess(scenario, launch),
};
const verifier: EnvironmentVerifierSubject = {
  verify: (ref) => ref === 'environment/accepted@sha256:1',
  acceptedRef: 'environment/accepted@sha256:1',
  rejectedRef: 'environment/rejected@sha256:2',
};

describe('the reference implementations pass the exported suites', () => {
  describeSessionRecordStore(runner, { create: memoryStore });
  describeSessionRecordStore(runner, { create: referenceStore });
  describeProcessBackend(runner, scriptedSubject({ reportsHeldEnvironment: false }));
  describeProcessBackend(runner, scriptedSubject({ reportsHeldEnvironment: true }));
  describeInterruption(runner, interruption);
  describeInterruption(runner, { ...interruption, createStore: referenceStore });
  describeEnvironmentVerifier(runner, verifier);
  describeCompatibility(runner, { createStore: memoryStore });
  describeCompatibility(runner, { createStore: referenceStore });
});

// CLN-1 lets a backend report that its cleanup was incomplete or unknown, as long as it says so and
// the quarantine follows, so a host whose backend does is not made to fail PB-1, PB-2 or INT-6.
for (const cleanupOutcome of ['incomplete', 'unknown'] as const) {
  describe(`a backend that reports its cleanup ${cleanupOutcome} passes the exported suites`, () => {
    describeProcessBackend(
      runner,
      scriptedSubject({ reportsHeldEnvironment: true, cleanupOutcome }),
    );
    describeInterruption(runner, {
      ...interruption,
      createBackend: (scenario, launch) =>
        scriptedProcess(scenario, launch, undefined, cleanupOutcome),
    });
  });
}

describe('check functions', () => {
  test('resolve with one passed report for each rule of the seam', async () => {
    const report = await checkSessionRecordStore({ create: memoryStore });
    expect(report.map(({ id }) => id)).toEqual([
      'SRS-1',
      'SRS-2',
      'SRS-3',
      'SRS-4',
      'SRS-5',
      'SRS-6',
    ]);
    expect(report.every(({ status }) => status === 'passed')).toBe(true);
    expect(await checkInterruption(interruption)).toHaveLength(8);
    expect(await checkEnvironmentVerifier(verifier)).toHaveLength(3);
    expect(await checkCompatibility({ createStore: memoryStore })).toHaveLength(3);
  });

  test('report the profile-drop rule not-applicable without heldEnvironment, and supported with it', async () => {
    const without = await checkProcessBackend(scriptedSubject({ reportsHeldEnvironment: false }));
    expect(without.find(({ id }) => id === 'PB-5')).toMatchObject({ status: 'not-applicable' });
    // The scripted backend reports no process identity either, so PB-4 does not apply to it.
    expect(without.filter(({ status }) => status === 'not-applicable').map(({ id }) => id)).toEqual(
      ['PB-4', 'PB-5'],
    );
    const held = await checkProcessBackend(scriptedSubject({ reportsHeldEnvironment: true }));
    expect(held.find(({ id }) => id === 'PB-5')).toEqual({ id: 'PB-5', status: 'passed' });
  });

  test('report a backend that states support for mounts and limits as not-applicable for PB-3', async () => {
    const report = await checkProcessBackend({
      create: (scenario, launch) => {
        const process = scriptedProcess(scenario, launch);
        Object.assign(process.backend, { supportsMounts: true, enforcedLimits: ['memoryBytes'] });
        return process;
      },
    });
    expect(report.find(({ id }) => id === 'PB-3')).toMatchObject({ status: 'not-applicable' });
  });

  test('reject with the id and statement of the rule broken, and nothing the subject held', async () => {
    const secret = 'secret-value-that-must-not-leak';
    const failure = await checkSessionRecordStore({
      create: () => {
        throw new Error(secret);
      },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    const { message } = failure as Error;
    expect(message).toMatch(/^The store breaks rule SRS-1: /);
    expect(message).not.toContain(secret);
    expect((failure as Error).cause).toBeUndefined();
  });
});

describe('the exported suites import only neutral source', () => {
  test('through relative paths, and never a test-support file', async () => {
    const sourceRoot = join(import.meta.dir, '..');
    const scanned = await Array.fromAsync(
      new Bun.Glob('conformance/*.ts').scan({ cwd: sourceRoot }),
    );
    const files = [
      join(sourceRoot, 'conformance.ts'),
      ...scanned.map((file) => join(sourceRoot, file)),
    ].filter((file) => !/\.(test|test-support)\.ts$/.test(file));
    expect(files.length).toBeGreaterThan(8);
    for (const file of files) {
      const text = await Bun.file(file).text();
      const specifiers = [...text.matchAll(/from '([^']+)'/g)].map((match) => match[1] ?? '');
      for (const specifier of specifiers) {
        expect(
          specifier.startsWith('./') || specifier.startsWith('../'),
          `${file}: ${specifier}`,
        ).toBe(true);
        expect(specifier, file).not.toContain('test-support');
        expect(specifier, file).not.toMatch(/applications\/|plugins\//);
      }
    }
  });
});

describe('the rule inventory', () => {
  test('gives every rule a unique id with its seam prefix and a contract clause', () => {
    const prefixes = {
      store: 'SRS-',
      backend: 'PB-',
      interruption: 'INT-',
      environment: 'ENV-',
      compatibility: 'CMP-',
    } as const;
    const ids = CONFORMANCE_RULES.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of CONFORMANCE_RULES) {
      expect(rule.id.startsWith(prefixes[rule.seam])).toBe(true);
      expect(rule.clauses.length).toBeGreaterThan(0);
    }
  });

  test('is mapped in the host conformance document, each id with every clause it checks', async () => {
    const documentPath = join(
      import.meta.dir,
      '../../../../documentation/workspace/host-conformance.md',
    );
    const document = await Bun.file(documentPath).text();
    const rows = document.split('\n').filter((line) => line.startsWith('|'));
    for (const rule of CONFORMANCE_RULES) {
      const row = rows.find((line) => line.startsWith(`| ${rule.id} |`));
      expect(row, `${rule.id} has a row`).toBeDefined();
      for (const clause of rule.clauses)
        expect(row, `${rule.id} names ${clause}`).toContain(clause);
    }
  });
});
