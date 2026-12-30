/**
 * The people one visit to the audit log has named. The Who filter keeps someone's name and number
 * whatever the period and action list, and the address says who by a token: an owner can be an
 * email address or a name, so it never reaches the history, a shared link or the server. The tab
 * keeps each token's owner, name and numbers, so a reload still knows whom the address means when
 * the directory no longer does, and counts namesakes as before.
 */
import { AUDIT_EVENT_COPY } from '~/src/application/copy/audit.ts';

/** One named person or service, as the address says them. */
type PersonFilter = `person:${string}`;

/** What keeps a token's owner across a reload of this tab. */
export type AuditPeopleStorage = Pick<Storage, 'getItem' | 'setItem'>;

const STORAGE_KEY = 'audit-people';

const NO_STORAGE: AuditPeopleStorage = { getItem: () => null, setItem: () => {} };

export interface AuditPeople {
  /** The owner's filter, with a token of its own. */
  filterOf(owner: string): PersonFilter;
  /** The filter of an owner this tab has already named, or `undefined`. */
  heldFilterOf(owner: string): PersonFilter | undefined;
  /** Whether this tab gave the filter's token to someone; a link opened elsewhere names nobody. */
  knows(filter: PersonFilter): boolean;
  remember(filter: PersonFilter, name: string): void;
  /**
   * The name, numbered when the tab has seen it on two people, or `undefined` if it never named
   * the filter.
   */
  nameOf(filter: PersonFilter): string | undefined;
  /** Everyone named since the page opened. */
  seen(): readonly (readonly [PersonFilter, string])[];
}

function newToken(): string {
  // `randomUUID` needs a secure context, which a host reached by its address is not.
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** What the tab holds of one owner. */
interface Person {
  token: string;
  /** The name last shown, without a number. */
  name: string | undefined;
  /** The number this owner got under each name it has held; a number is never passed on. */
  readonly numbers: Map<string, number>;
}

/** A person as the tab's storage holds them; an entry in any other shape is ignored. */
interface StoredPerson {
  readonly owner: string;
  readonly token: string;
  readonly name: string | undefined;
  readonly numbers: readonly (readonly [string, number])[];
}

function storedNumbers(value: unknown): [string, number][] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((pair: unknown): [string, number][] => {
    if (!Array.isArray(pair)) return [];
    const [name, number]: unknown[] = pair;
    return typeof name === 'string' && typeof number === 'number' ? [[name, number]] : [];
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function storedPeople(stored: string | null): StoredPerson[] {
  if (stored === null) return [];
  try {
    const read: unknown = JSON.parse(stored);
    if (!Array.isArray(read)) return [];
    return read.flatMap((entry: unknown): StoredPerson[] => {
      if (!isRecord(entry)) return [];
      const { owner, token, name, numbers } = entry;
      if (typeof owner !== 'string' || typeof token !== 'string') return [];
      return [
        {
          owner,
          token,
          name: typeof name === 'string' ? name : undefined,
          numbers: storedNumbers(numbers),
        },
      ];
    });
  } catch {
    return [];
  }
}

export function createAuditPeople(
  storage: () => AuditPeopleStorage = () => NO_STORAGE,
): AuditPeople {
  const people = new Map<string, Person>();
  /** Those named since the page opened, in the order they were. */
  const named = new Set<PersonFilter>();

  /**
   * Takes what the tab holds, which wins over what was made in memory: whose storage it is may be
   * known only after the page opens, so it is read at each use. Answers the owners it holds.
   */
  function restore(): ReadonlySet<string> {
    const held = new Set<string>();
    try {
      for (const stored of storedPeople(storage().getItem(STORAGE_KEY))) {
        const person: Person = people.get(stored.owner) ?? {
          token: stored.token,
          name: stored.name,
          numbers: new Map(),
        };
        person.token = stored.token;
        person.name ??= stored.name;
        for (const [name, number] of stored.numbers) person.numbers.set(name, number);
        people.set(stored.owner, person);
        held.add(stored.owner);
      }
    } catch {
      // A browser that refuses storage keeps the people of this visit in memory.
    }
    return held;
  }

  function save(): void {
    const entries: StoredPerson[] = [...people].map(([owner, { token, name, numbers }]) => ({
      owner,
      token,
      name,
      numbers: [...numbers],
    }));
    try {
      storage().setItem(STORAGE_KEY, JSON.stringify(entries));
    } catch {
      // A reload then shows everyone, as a link opened elsewhere does.
    }
  }

  function personOf(filter: PersonFilter): Person | undefined {
    const token = filter.slice('person:'.length);
    return [...people.values()].find((person) => person.token === token);
  }

  function labelOf(filter: PersonFilter): string | undefined {
    const person = personOf(filter);
    if (person?.name === undefined) return undefined;
    const { name, numbers } = person;
    const number = numbers.get(name);
    const holders = [...people.values()].filter((other) => other.numbers.has(name));
    if (number === undefined || holders.length < 2) return name;
    return AUDIT_EVENT_COPY.namesake(name, number);
  }

  return {
    filterOf(owner) {
      const stored = restore();
      const person = people.get(owner) ?? {
        token: newToken(),
        name: undefined,
        numbers: new Map<string, number>(),
      };
      people.set(owner, person);
      if (!stored.has(owner)) save();
      return `person:${person.token}`;
    },
    heldFilterOf(owner) {
      restore();
      const person = people.get(owner);
      return person === undefined ? undefined : `person:${person.token}`;
    },
    knows(filter) {
      restore();
      return personOf(filter) !== undefined;
    },
    remember(filter, name) {
      restore();
      const person = personOf(filter);
      if (person === undefined) return;
      named.add(filter);
      if (person.name === name && person.numbers.has(name)) return;
      person.name = name;
      if (!person.numbers.has(name)) {
        const taken = [...people.values()].map((other) => other.numbers.get(name) ?? 0);
        person.numbers.set(name, Math.max(0, ...taken) + 1);
      }
      save();
    },
    nameOf(filter) {
      restore();
      return labelOf(filter);
    },
    seen: () => [...named].map((filter) => [filter, labelOf(filter) ?? ''] as const),
  };
}
