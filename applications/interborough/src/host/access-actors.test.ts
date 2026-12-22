import { afterEach, describe, expect, test } from 'bun:test';

import { readAccessActors } from './access-actors.ts';
import {
  actorsDocument,
  actorsFile,
  ISSUER,
  removeHostedFixtureFiles,
} from './hosted-access.test-support.ts';

afterEach(removeHostedFixtureFiles);

const entry = { issuer: ISSUER, subject: 'SECRET-SUBJECT', actorId: 'SECRET-ACTOR' };
const file = (...actors: unknown[]) => JSON.stringify({ version: 1, actors });

describe('the Access actors file', () => {
  test('maps an issuer and subject to an actor, and nothing else', async () => {
    const actors = readAccessActors(await actorsFile(actorsDocument()), ISSUER);
    expect(actors.actorFor(ISSUER, 'subject-of-member')).toBe('member');
    expect(actors.actorFor(ISSUER, 'unmapped')).toBeUndefined();
    expect(
      actors.actorFor('https://other.cloudflareaccess.com', 'subject-of-member'),
    ).toBeUndefined();
    expect(actors.actorFor(ISSUER, '__proto__')).toBeUndefined();
    expect(actors.actorIds).toEqual(['member', 'administrator']);
  });

  test.each([
    ['text that is not JSON', '{"subject":"SECRET-SUBJECT"'],
    ['an array', '[]'],
    ['no version', JSON.stringify({ actors: [entry] })],
    ['another version', JSON.stringify({ version: 2, actors: [entry] })],
    ['an extra member', JSON.stringify({ version: 1, actors: [entry], roles: {} })],
    ['no actors', file()],
    ['a null entry', file(null)],
    ['an entry with a role', file({ ...entry, role: 'administrator' })],
    ['an entry without a subject', file({ issuer: ISSUER, actorId: 'a' })],
    ['an empty subject', file({ ...entry, subject: '' })],
    ['a padded actor', file({ ...entry, actorId: ' a ' })],
    ['a number for an actor', file({ ...entry, actorId: 7 })],
    [
      'an inherited-key member',
      `{"version":1,"actors":[{"issuer":"${ISSUER}","__proto__":{},"actorId":"a"}]}`,
    ],
    ['another issuer', file({ ...entry, issuer: 'https://other.cloudflareaccess.com' })],
    ['a repeated identity', file(entry, { ...entry, actorId: 'SECRET-OTHER' })],
  ])('is refused with %s, quoting nothing from it', async (_name, source) => {
    const path = await actorsFile(source);
    let message = '';
    try {
      readAccessActors(path, ISSUER);
    } catch (error) {
      const { message: reason, cause } = error as Error;
      message = `${reason} ${Bun.inspect(cause)}`;
    }
    expect(message).toContain('Access actors file');
    expect(message).not.toContain('SECRET');
  });

  test('is refused when it is missing, a directory, or too large', async () => {
    const path = await actorsFile(`${' '.repeat(1024 * 1024)}${file(entry)}`);
    for (const unreadable of [path, `${path}.missing`, '/'])
      expect(() => readAccessActors(unreadable, ISSUER)).toThrow('could not be read');
  });
});
