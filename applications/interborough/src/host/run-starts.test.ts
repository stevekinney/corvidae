/**
 * The host's own starts of work, each of which says how it begins. What reaches Bureau's operations
 * is said there, and `startReserved` and `startIdleTurn` require it of whoever calls them.
 */
import { expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const STARTING_CALL =
  /\b(?:(?:tasks|execution)[?!]?\s*\.\s*start|workflows[?!]?\s*\.\s*(?:start|signal|retryRun)|hooks[?!]?\s*\.\s*retryDelivery|goals[?!]?\s*\.\s*(?:create|update)|schedules[?!]?\s*\.\s*(?:create|createWorkflow|update|resume|unskip|runNow)|agents[?!]?\s*\.\s*try|contexts[?!]?\s*\.\s*(?:fork|input|resumeTurn))\(/g;

const STARTING_CALLS: Readonly<Record<string, string>> = {
  'a2a-peer-recovery-caller.ts': 'a test’s own process, which acts as the person at the host',
  'api-routes.ts': '`ApiBureau` requires `startedBy`, always a person: the routes take no key',
};

it('every place where the host starts work is listed, with what says how it begins', () => {
  const found = readdirSync(import.meta.dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !/\.(?:test|test-support|d)\.ts$/.test(file))
    .flatMap((file) => {
      const source = readFileSync(join(import.meta.dir, file), 'utf8').replaceAll(
        /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
        '',
      );
      return [...source.matchAll(STARTING_CALL)].map(() => file);
    });
  expect(found.toSorted()).toEqual(Object.keys(STARTING_CALLS).toSorted());
});
