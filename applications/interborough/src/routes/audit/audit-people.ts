/**
 * The people one visit to the audit log has named. The Who filter keeps someone's name and number
 * whatever the period and action list, and the address says who by a token: an owner can be an
 * email address or a name, so it never reaches the history, a shared link or the server. The tab
 * keeps each token's owner and name, so a reload still knows whom the address means when the
 * directory no longer does.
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
   * The name, numbered when the visit has seen it on two people, or the one the tab kept from an
   * earlier load; `undefined` if unseen.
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

/** An owner, its token and, once it has been named, the name the page showed. */
type Held = [owner: string, token: string, name: string | undefined];

function storedPeople(stored: string | null): Held[] {
  if (stored === null) return [];
  try {
    const read: unknown = JSON.parse(stored);
    if (!Array.isArray(read)) return [];
    return read.flatMap((entry: unknown): Held[] => {
      if (!Array.isArray(entry)) return [];
      const [owner, token, name]: unknown[] = entry;
      if (typeof owner !== 'string' || typeof token !== 'string') return [];
      return [[owner, token, typeof name === 'string' ? name : undefined]];
    });
  } catch {
    return [];
  }
}

export function createAuditPeople(
  storage: () => AuditPeopleStorage = () => NO_STORAGE,
): AuditPeople {
  const tokens = new Map<string, string>();
  const names = new Map<PersonFilter, string>();
  /** The names the tab kept, for those not named since the page opened. */
  const kept = new Map<PersonFilter, string>();
  /** Who has held each name, in the order their numbers were given; a number is never passed on. */
  const holders = new Map<string, PersonFilter[]>();

  /**
   * Takes the tab's tokens, which win over any made in memory: whose storage it is may be known
   * only after the page opens, so it is read at each use. Answers the owners the tab holds.
   */
  function restore(): ReadonlySet<string> {
    const held = new Set<string>();
    try {
      for (const [owner, token, name] of storedPeople(storage().getItem(STORAGE_KEY))) {
        tokens.set(owner, token);
        held.add(owner);
        if (name !== undefined) kept.set(`person:${token}`, name);
      }
    } catch {
      // A browser that refuses storage keeps the tokens of this visit in memory.
    }
    return held;
  }

  function nameOf(filter: PersonFilter): string | undefined {
    const name = names.get(filter);
    if (name === undefined) return kept.get(filter);
    const held = holders.get(name);
    if (held === undefined || held.length < 2) return name;
    return AUDIT_EVENT_COPY.namesake(name, held.indexOf(filter) + 1);
  }

  function save(): void {
    const people = [...tokens].map(([owner, token]) => [owner, token, nameOf(`person:${token}`)]);
    try {
      storage().setItem(STORAGE_KEY, JSON.stringify(people));
    } catch {
      // A reload then shows everyone, as a link opened elsewhere does.
    }
  }

  return {
    filterOf(owner) {
      const stored = restore();
      const token = tokens.get(owner) ?? newToken();
      tokens.set(owner, token);
      if (!stored.has(owner)) save();
      return `person:${token}`;
    },
    heldFilterOf(owner) {
      restore();
      const token = tokens.get(owner);
      return token === undefined ? undefined : `person:${token}`;
    },
    knows(filter) {
      restore();
      return [...tokens.values()].includes(filter.slice('person:'.length));
    },
    remember(filter, name) {
      names.set(filter, name);
      const held = holders.get(name) ?? [];
      if (!held.includes(filter)) holders.set(name, [...held, filter]);
      // A second namesake changes the first one's number, so every name is written again.
      if (kept.get(filter) !== nameOf(filter)) save();
    },
    nameOf(filter) {
      restore();
      return nameOf(filter);
    },
    seen: () => [...names.keys()].map((filter) => [filter, nameOf(filter) ?? ''] as const),
  };
}
