import { describe, expect, test } from 'bun:test';

import { createAuditPeople, type AuditPeople, type AuditPeopleStorage } from './audit-people.ts';

function tab(stored: string | null = null): AuditPeopleStorage {
  let value = stored;
  return {
    getItem: () => value,
    setItem: (_key, next) => {
      value = next;
    },
  };
}

/** Names an owner as a read of the log does, and answers the label. */
function name(people: AuditPeople, owner: string, as = 'Sam Lee'): string | undefined {
  const filter = people.filterOf(owner);
  people.remember(filter, as);
  return people.nameOf(filter);
}

function labelOf(people: AuditPeople, owner: string): string | undefined {
  const filter = people.heldFilterOf(owner);
  return filter === undefined ? undefined : people.nameOf(filter);
}

describe('a namesake’s number', () => {
  /** A visit that numbered `team:b` first and `team:a` second, then was reloaded. */
  function reloaded(): AuditPeople {
    const storage = tab();
    const first = createAuditPeople(() => storage);
    name(first, 'team:b');
    name(first, 'team:a');
    return createAuditPeople(() => storage);
  }

  test.each([
    ['team:a', 'Sam Lee (2)', 'team:b', 'Sam Lee (1)'],
    ['team:b', 'Sam Lee (1)', 'team:a', 'Sam Lee (2)'],
  ])('survives a reload that loads %s before the other', (early, earlyLabel, late, lateLabel) => {
    const people = reloaded();

    expect(name(people, early)).toBe(earlyLabel);
    expect(name(people, late)).toBe(lateLabel);
  });

  test('stays with someone who has gone, and is never passed on', () => {
    const people = reloaded();

    expect(name(people, 'team:c')).toBe('Sam Lee (3)');
    expect(labelOf(people, 'team:b')).toBe('Sam Lee (1)');
    expect(people.seen().map(([, label]) => label)).toEqual(['Sam Lee (3)']);
  });

  test('is not passed on when its holder is renamed, and comes back with the name', () => {
    const storage = tab();
    const first = createAuditPeople(() => storage);
    name(first, 'team:a');
    name(first, 'team:b');
    expect(name(first, 'team:a', 'Alex Kim')).toBe('Alex Kim');
    const people = createAuditPeople(() => storage);

    expect(name(people, 'team:c')).toBe('Sam Lee (3)');
    expect(name(people, 'team:a')).toBe('Sam Lee (1)');
  });

  test.each([
    '[["team:a","0123456789abcdef"]]',
    '[["team:a","0123456789abcdef","Sam Lee (2)"]]',
    'not JSON',
  ])('ignores what an earlier shape stored: %s', (stored) => {
    const storage = tab(stored);
    const people = createAuditPeople(() => storage);

    expect(people.knows('person:0123456789abcdef')).toBe(false);
    expect(name(people, 'team:a')).toBe('Sam Lee');
  });
});
