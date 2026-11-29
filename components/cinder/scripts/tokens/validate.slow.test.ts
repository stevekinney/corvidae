import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { TokenValidationError } from '../../src/tokens/runtime/types.ts';
import { assertValidTokenDocument } from '../../src/tokens/runtime/validate.ts';

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const fixturesDirectory = join(scriptDirectory, 'fixtures');

function readFixture(subdirectory: 'valid' | 'invalid', name: string): unknown {
  return JSON.parse(readFileSync(join(fixturesDirectory, subdirectory, name), 'utf8'));
}

function fixtureNames(subdirectory: 'valid' | 'invalid'): string[] {
  return readdirSync(join(fixturesDirectory, subdirectory))
    .filter((name) => name.endsWith('.tokens.json'))
    .toSorted();
}

const validFixtureNames = fixtureNames('valid');
const invalidFixtureNames = fixtureNames('invalid');
const DTCG_TOKEN_TYPES = [
  'color',
  'dimension',
  'fontFamily',
  'fontWeight',
  'duration',
  'cubicBezier',
  'number',
  'strokeStyle',
  'border',
  'transition',
  'shadow',
  'gradient',
  'typography',
];

describe('DTCG semantic validation (fixture directories)', () => {
  test('fixtures/valid covers every DTCG type Cinder claims to support', () => {
    expect(validFixtureNames).toEqual(
      DTCG_TOKEN_TYPES.map((type) => `${type}.tokens.json`).toSorted(),
    );
  });

  test.each(validFixtureNames)(
    'accepts fixtures/valid/%s through the full load-time gate',
    (name) => {
      expect(() =>
        assertValidTokenDocument(readFixture('valid', name), `fixtures/valid/${name}`),
      ).not.toThrow();
    },
  );

  test.each(invalidFixtureNames)(
    'rejects fixtures/invalid/%s with a named path and reason',
    (name) => {
      let caught: unknown;
      try {
        assertValidTokenDocument(readFixture('invalid', name), `fixtures/invalid/${name}`);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(TokenValidationError);
      const issues = (caught as TokenValidationError).issues;
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) {
        expect(issue.path.length).toBeGreaterThan(0);
        expect(issue.reason.length).toBeGreaterThan(0);
      }
    },
  );
});
