/**
 * COR-3235: a recall can refuse records by where they came from, and a refused one costs no place
 * in the limit; what the model's own tools store names the run that stored it.
 */
import { beforeEach, describe, expect, it } from 'bun:test';

import { createGovernedMemoryTools } from '../../src/governance/governed-tools';
import { createGovernedFixture, type GovernedFixture, principalA } from './governed-memory-harness';

describe('recall admission by provenance', () => {
  let fixture: GovernedFixture;

  beforeEach(async () => {
    fixture = await createGovernedFixture('in-memory');
  });

  const write = (content: string, runId: string) =>
    fixture.memory.write(principalA, content, {
      collection: 'house',
      source: 'conversation',
      runId,
    });

  it('returns as many admitted records as the limit allows, however many it refuses', async () => {
    await write('The spare key is under the mat.', 'mine-1');
    await write('The spare key is in the shed.', 'mine-2');
    for (let index = 0; index < 6; index += 1) {
      await write(`The spare key moved to drawer ${index}.`, 'theirs');
    }

    const bundle = await fixture.memory.recallForModel(principalA, 'spare key', {
      collection: 'house',
      limit: 2,
      admit: ({ runId }) => runId !== 'theirs',
    });

    expect(bundle.evidence).toHaveLength(2);
    expect(bundle.rendered).not.toContain('drawer');
    expect(bundle.exclusions.filter(({ reason }) => reason === 'run-mismatch')).toHaveLength(6);
  });

  it('does not reach a refused record through what was derived from it', async () => {
    const source = await fixture.memory.write(principalA, 'The spare key is in the shed.', {
      collection: 'cellar',
      source: 'conversation',
      runId: 'theirs',
    });
    await fixture.memory.write(principalA, 'A spare key summary: it is kept outdoors.', {
      collection: 'house',
      source: 'conversation',
      runId: 'mine',
      derivedFrom: { kind: 'summary', sources: [{ id: source.recordId!, collection: 'cellar' }] },
    });

    const bundle = await fixture.memory.recallForModel(principalA, 'spare key', {
      collection: 'house',
      admit: ({ runId }) => runId !== 'theirs',
    });

    expect(bundle.rendered).toContain('outdoors');
    expect(bundle.rendered).not.toContain('shed');
  });

  it('stores a correction the model makes under the run that made it', async () => {
    const tools = createGovernedMemoryTools(fixture.memory, {
      collection: 'house',
      resolveAuthority: () => principalA,
    });
    const written = await write('The garage code is old.', 'run-that-stored');
    await tools.correct.execute(
      { id: written.recordId!, content: 'The garage code is new.' },
      {
        requestContext: {
          runId: 'run-that-corrected',
          authority: {
            principalId: 'a',
            tenantId: 'tenant-a',
            ownerId: 'owner-a',
            capabilities: ['tools:execute'],
            authorizationRevision: 'authorization:1',
          },
        },
      },
    );
    const asked: (string | undefined)[] = [];
    await fixture.memory.recallForModel(principalA, 'garage code', {
      collection: 'house',
      admit: ({ runId }) => {
        asked.push(runId);
        return true;
      },
    });

    // The superseded original is asked about too, as what disagrees with the correction.
    expect(asked).toContain('run-that-corrected');
  });

  it('stores what the model writes under the run that wrote it', async () => {
    const tools = createGovernedMemoryTools(fixture.memory, {
      collection: 'house',
      resolveAuthority: () => principalA,
    });
    await tools.store.execute(
      { content: 'The garage code changed last week.' },
      {
        requestContext: {
          runId: 'run-that-stored',
          authority: {
            principalId: 'a',
            tenantId: 'tenant-a',
            ownerId: 'owner-a',
            capabilities: ['tools:execute'],
            authorizationRevision: 'authorization:1',
          },
        },
      },
    );
    const asked: (string | undefined)[] = [];
    await fixture.memory.recallForModel(principalA, 'garage code', {
      collection: 'house',
      admit: ({ runId }) => {
        asked.push(runId);
        return true;
      },
    });

    expect(asked).toEqual(['run-that-stored']);
  });
});
