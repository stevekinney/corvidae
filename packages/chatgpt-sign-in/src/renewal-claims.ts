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
 * record's revision, so `take` fails and both are read again.
 */
import { randomToken } from './encoding.ts';
import { parseHostRecord } from './records.ts';
import type { CredentialStore, HostRecord, RenewalClaim } from './types.ts';

/**
 * How long a claim holds off other clients when its holder says nothing more. A request still
 * unanswered after this can meet a second one for the same token.
 */
const claimLifetime = 2 * 60_000;

interface ClaimsView {
  record: HostRecord;
  revision: string;
}

/**
 * `moved`: the claims changed since they were read, so nothing is sent. `unclaimed`: the store would
 * not keep a claim, and shows none in the way.
 */
type Taken = { is: 'claimed'; until: number } | { is: 'moved' | 'unclaimed' };

function claimOf(view: ClaimsView, clientId: string): RenewalClaim | undefined {
  const { renewals } = view.record;
  return renewals !== undefined && Object.hasOwn(renewals, clientId)
    ? renewals[clientId]
    : undefined;
}

const overlaps = (claim: RenewalClaim, tokens: readonly string[]) =>
  claim.tokens.some((token) => tokens.includes(token));

export function createRenewalClaims(store: CredentialStore, key: string, now: () => number) {
  const holder = randomToken(16);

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
    const claim = claimOf(seen, clientId);
    if (claim === undefined || claim.holder === holder || !overlaps(claim, tokens))
      return undefined;
    return claim.spent === true || now() < claim.until ? claim : undefined;
  }

  function write(seen: ClaimsView, clientId: string, claim: RenewalClaim | undefined) {
    const others = Object.entries(seen.record.renewals ?? {}).filter(([each]) => each !== clientId);
    const renewals = Object.fromEntries(
      claim === undefined ? others : [...others, [clientId, claim]],
    );
    return store.write(key, { ...seen.record, renewals }, seen.revision);
  }

  /** `spent` says one of `tokens` is already known to be used up. */
  async function take(
    seen: ClaimsView,
    clientId: string,
    tokens: string[],
    spent: boolean,
  ): Promise<Taken> {
    const until = now() + claimLifetime;
    try {
      const claim = { holder, tokens, until, ...(spent ? { spent } : {}) };
      const written = await write(seen, clientId, claim);
      if (written.ok) return { is: 'claimed', until };
    } catch {
      // The write may have lost to another client's and thrown, so the claims are read again.
    }
    const after = await view();
    if (after === 'unreadable') return { is: 'moved' };
    if (after === undefined) return { is: 'unclaimed' };
    // A store may report that a write failed when it landed.
    const kept = claimOf(after, clientId);
    if (kept?.holder === holder && kept.until === until && overlaps(kept, tokens))
      return { is: 'claimed', until };
    // A refusal that moved nothing is the store's, not another client's.
    const moved =
      after.revision !== seen.revision || inTheWay(after, clientId, tokens) !== undefined;
    return { is: moved ? 'moved' : 'unclaimed' };
  }

  /**
   * Ends this client's claim once its request is over. `spent` names the tokens it has used up and
   * not saved past, which stay claimed; when it is empty the claim is removed. Best effort: a claim
   * left behind lapses.
   */
  async function settle(clientId: string, spent: readonly string[]): Promise<void> {
    for (let round = 0; round < 3; round += 1) {
      const seen = await view();
      if (seen === undefined || seen === 'unreadable') return;
      const claim = claimOf(seen, clientId);
      const mine = claim?.holder === holder;
      let next: RenewalClaim | undefined;
      if (spent.length === 0) {
        if (!mine) return;
      } else {
        // Already said. Writing it again would move the revision under a `take` about to use it.
        if (mine && claim.spent === true && spent.every((token) => claim.tokens.includes(token)))
          return;
        // A claim on other tokens is of a later state of the record, which this says nothing about.
        if (claim !== undefined && !mine && !overlaps(claim, spent)) return;
        next = { holder, tokens: [...spent], until: now() + claimLifetime, spent: true };
      }
      try {
        const written = await write(seen, clientId, next);
        if (written.ok) return;
      } catch {
        return;
      }
    }
  }

  return { view, inTheWay, take, settle };
}
