/**
 * A refresh token works once, so clients that share a store take turns. Before a client sends one it
 * writes a claim into the host record, conditionally, and another that finds the claim does not send
 * the same token. The claim names digests, so it ends by itself once the sign-in holds a new token.
 *
 * The claims sit in the host record so that the store is asked nothing new: a host's store already
 * keeps that key. They only fence the sending of a token. What fences the saved sign-in is still the
 * conditional write of its own record, so a claim that cannot be read or written stops no renewal.
 *
 * A caller reads the claims **before** the credential record: a claim made since then moves the host
 * record's revision, so `take` cannot write over it unseen.
 *
 * Every account shares the one record, so a refused write mostly says that another account's claim
 * got there first. Such a write is made again over what is there now, for as long as the record
 * keeps moving, and this client's own writes wait their turn.
 */
import { randomToken } from './encoding.ts';
import { parseHostRecord } from './records.ts';
import type { CredentialStore, HostRecord, RenewalClaim } from './types.ts';

/** How far ahead a claim is written. A request still unanswered then can meet a second one. */
const claimLifetime = 110_000;

/**
 * A claim ending further ahead than this was written by a clock that is ahead, and holds nothing
 * off. What it leaves over `claimLifetime` is how far ahead a writer's clock may be and still count.
 */
const longestClaim = 2 * 60_000;

interface ClaimsView {
  record: HostRecord;
  revision: string;
}

/**
 * `moved`: the sign-in or its claim changed since they were read, so nothing is sent. `unclaimed`:
 * the store would not keep a claim, and shows none in the way.
 */
type Taken = { is: 'claimed'; until: number } | { is: 'moved' | 'unclaimed' };

function claimOf(record: HostRecord, clientId: string): RenewalClaim | undefined {
  const { renewals } = record;
  return renewals !== undefined && Object.hasOwn(renewals, clientId)
    ? renewals[clientId]
    : undefined;
}

const overlaps = (claim: RenewalClaim, tokens: readonly string[]) =>
  claim.tokens.some((token) => tokens.includes(token));

/**
 * How many refused writes in a row may leave the host record reading the same before they are given
 * up. A store that drops claims, and says a write that landed failed, moves the revision every time.
 */
const unmovedLimit = 3;

const sameRecord = (one: HostRecord, other: HostRecord) =>
  JSON.stringify(one) === JSON.stringify(other);

export const sameClaims = (one: HostRecord, other: HostRecord) =>
  JSON.stringify(one.renewals ?? {}) === JSON.stringify(other.renewals ?? {});

/** What to make of an account's claim: a new one, none, or no write. */
type Revision = RenewalClaim | undefined | 'leave';

export function createRenewalClaims(store: CredentialStore, key: string, now: () => number) {
  const holder = randomToken(16);
  let last: Promise<unknown> = Promise.resolve();

  /** Runs one change of the host record after the last of this client's, so they never conflict. */
  function inTurn<T>(operation: () => Promise<T>): Promise<T> {
    const next = last.then(operation, operation);
    last = next.catch(() => undefined);
    return next;
  }

  /** Whether a claim's time still holds others off. */
  const inForce = (claim: RenewalClaim) =>
    now() < claim.until && claim.until - now() <= longestClaim;

  /**
   * `record` without the claims whose time is over. A spent one is kept: it still says which token
   * no client may send.
   */
  function withoutLapsed(record: HostRecord): HostRecord {
    if (record.renewals === undefined) return record;
    const kept = Object.entries(record.renewals).filter(
      ([, claim]) => claim.spent === true || inForce(claim),
    );
    return { ...record, renewals: Object.fromEntries(kept) };
  }

  /**
   * The claims as they stand. `undefined`: there is no host record to keep them in. `unreadable`:
   * the store did not answer, so another client's claim may be there.
   */
  async function view(): Promise<ClaimsView | 'unreadable' | undefined> {
    let stored;
    try {
      stored = await store.read(key);
    } catch {
      return 'unreadable';
    }
    if (stored === undefined) return undefined;
    try {
      return { record: parseHostRecord(stored.value), revision: stored.revision };
    } catch {
      return undefined;
    }
  }

  /** Another client's claim that forbids sending any of `tokens`. */
  function inTheWay(
    seen: ClaimsView,
    clientId: string,
    tokens: readonly string[],
  ): RenewalClaim | undefined {
    const claim = claimOf(seen.record, clientId);
    if (claim === undefined || claim.holder === holder || !overlaps(claim, tokens))
      return undefined;
    return claim.spent === true || inForce(claim) ? claim : undefined;
  }

  function write(seen: ClaimsView, clientId: string, claim: RenewalClaim | undefined) {
    const record = withoutLapsed(seen.record);
    const others = Object.entries(record.renewals ?? {}).filter(([each]) => each !== clientId);
    const renewals = Object.fromEntries(
      claim === undefined ? others : [...others, [clientId, claim]],
    );
    return store.write(key, { ...record, renewals }, seen.revision);
  }

  /** `unchanged` says whether the credential record `tokens` came from is still the saved one. */
  function take(
    seen: ClaimsView,
    clientId: string,
    tokens: string[],
    unchanged: () => Promise<boolean>,
  ): Promise<Taken> {
    return inTurn(async (): Promise<Taken> => {
      let current = seen;
      let unmoved = 0;
      while (unmoved < unmovedLimit) {
        const until = now() + claimLifetime;
        try {
          // Not marked spent, though some of `tokens` may be: the one about to be sent is not.
          const written = await write(current, clientId, { holder, tokens, until });
          if (written.ok) return { is: 'claimed', until };
        } catch {
          // The write may have lost to another and thrown, so the claims are read again.
        }
        const after = await view();
        if (after === 'unreadable') return { is: 'moved' };
        if (after === undefined) return { is: 'unclaimed' };
        // A store may report that a write failed when it landed.
        const kept = claimOf(after.record, clientId);
        if (kept?.holder === holder && kept.until === until && overlaps(kept, tokens))
          return { is: 'claimed', until };
        if (inTheWay(after, clientId, tokens) !== undefined) return { is: 'moved' };
        // A refusal that moved nothing is the store's, not another's.
        if (after.revision === current.revision) return { is: 'unclaimed' };
        if (!(await unchanged())) return { is: 'moved' };
        unmoved = sameRecord(after.record, current.record) ? unmoved + 1 : 0;
        current = after;
      }
      return { is: 'unclaimed' };
    });
  }

  /**
   * Writes what `decide` makes of the account's claim, over what is there now, until it is kept.
   * `'leave'` writes nothing. Best effort: it gives up on a store that throws, or refuses a write
   * while the record stands still.
   */
  function revise(
    clientId: string,
    decide: (claim: RenewalClaim | undefined) => Revision | Promise<Revision>,
  ): Promise<void> {
    return inTurn(async () => {
      let refused: ClaimsView | undefined;
      let unmoved = 0;
      while (unmoved < unmovedLimit) {
        const seen = await view();
        if (seen === undefined || seen === 'unreadable' || seen.revision === refused?.revision)
          return;
        if (refused !== undefined)
          unmoved = sameRecord(seen.record, refused.record) ? unmoved + 1 : 0;
        const next = await decide(claimOf(seen.record, clientId));
        if (next === 'leave') return;
        try {
          const written = await write(seen, clientId, next);
          if (written.ok) return;
        } catch {
          return;
        }
        refused = seen;
      }
    });
  }

  /**
   * Ends this client's claim once its request is over. `spent` names the tokens it has used up and
   * not saved past, which stay claimed; when it is empty the claim is removed. A claim left behind
   * lapses.
   */
  function settle(clientId: string, spent: readonly string[]): Promise<void> {
    return revise(clientId, (claim) => {
      const mine = claim?.holder === holder;
      if (spent.length === 0) return mine ? undefined : 'leave';
      // Already said. Writing it again would move the revision under a `take` about to use it.
      if (mine && claim.spent === true && spent.every((token) => claim.tokens.includes(token)))
        return 'leave';
      // A claim on other tokens is of a later state of the record, which this says nothing about.
      if (claim !== undefined && !mine && !overlaps(claim, spent)) return 'leave';
      return { holder, tokens: [...spent], until: now() + claimLifetime, spent: true };
    });
  }

  /**
   * Removes the account's claim, whoever's it is, once its sign-in is over. `over` reads the saved
   * sign-in **after** the claims were read: the account may have signed in again since the caller
   * cleared it. A claim made on a newer sign-in after that read moves the host record, so the
   * removal is refused and `over` asked again.
   */
  function drop(clientId: string, over: () => Promise<boolean>): Promise<void> {
    return revise(clientId, async (claim) =>
      claim !== undefined && (await over()) ? undefined : 'leave',
    );
  }

  return { view, inForce, inTheWay, take, settle, drop, inTurn, withoutLapsed };
}
