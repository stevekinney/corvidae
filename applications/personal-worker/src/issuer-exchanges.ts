/**
 * What one command has asked the issuer for and been told, so that it says nothing the issuer's
 * answers and the stored records do not bear out.
 *
 * One durable answer covers it, `unsettled` in the connection state: may a token issued to this
 * home still be live and named by no record? It is noted before anything that could make it so, a
 * token request leaving here or a stored token leaving the records, so no later write is needed to
 * keep a sign-out honest.
 */
import type { FetchImplementation } from '@lostgradient/chatgpt-sign-in';

import type { ConnectionHome } from './connection-home.ts';
import type { Unsettled } from './connection-records.ts';

type Request = {
  readonly cause: 'renewal' | 'sign-in';
  /** Whether this request added the note, which only its own operation may then remove. */
  readonly added: boolean;
};

export type IssuerExchanges = {
  /** `send`, with the note before each token request. `signal` bounds what it sends. */
  fetch(send: FetchImplementation): FetchImplementation;
  /** What this command is asking for under `client` and has not yet saved. */
  awaiting(client: string): Request['cause'] | undefined;
  /** Whether the issuer has confirmed that `token` is no longer live. */
  dead(token: string): boolean;
  /** Called once a registration's credential record is committed. */
  saved(client: string, revision: string): Promise<void>;
  /** Called when a sign-in is over, however it ended. */
  finish(): Promise<void>;
  /** Called once a stored credential, or the connection it made, is gone. */
  drop(): void;
  /** Records that an issued credential could not be saved. */
  lose(): void;
  /** An answer was not saved, so the stored credential is not the newest one issued. */
  readonly lost: boolean;
  /** A token request could not be noted, so it was not sent. */
  readonly unnoted: boolean;
  /** A token request was answered with a token, or never answered. */
  readonly issued: boolean;
  /** The issuer confirmed a revocation. */
  readonly revoked: boolean;
  /** A revocation request left this process. */
  readonly revocationSent: boolean;
  /** The registration and record revision the last issued credential was saved as. */
  readonly record: { readonly client: string; readonly revision: string } | undefined;
};

/** Adds or removes one cause, without changing the revision a sign-in was admitted under. */
async function note(home: ConnectionHome, cause: Unsettled, present: boolean): Promise<void> {
  const state = home.state();
  if (state.unsettled.includes(cause) === present) return;
  await home.save({
    ...state,
    unsettled: present
      ? [...state.unsettled, cause]
      : state.unsettled.filter((each) => each !== cause),
  });
}

export function createIssuerExchanges(
  home: ConnectionHome,
  signal: () => AbortSignal | undefined = () => undefined,
  onDrop: () => void = () => undefined,
): IssuerExchanges {
  const pending = new Map<string, Request>();
  const dead = new Set<string>();
  let signInNoted = false;
  const seen = {
    lost: false,
    unnoted: false,
    issued: false,
    revoked: false,
    revocationSent: false,
    record: undefined as IssuerExchanges['record'],
  };

  return {
    fetch: (send) => async (input, init) => {
      const bound = signal();
      const sent = bound === undefined ? init : { ...init, signal: bound };
      const fields = new URLSearchParams(
        typeof init?.body === 'string' || init?.body instanceof URLSearchParams ? init.body : '',
      );
      const grant = fields.get('grant_type');
      const client = fields.get('client_id');
      if (grant === null || client === null) {
        const token = fields.get('token');
        if (token !== null) seen.revocationSent = true;
        const response = await send(input, sent);
        if (token !== null && response.status === 200) {
          seen.revoked = true;
          dead.add(token);
        }
        return response;
      }
      const cause = grant === 'refresh_token' ? 'renewal' : 'sign-in';
      const added = !home.state().unsettled.includes(cause);
      try {
        await note(home, cause, true);
      } catch (error) {
        // The workflow reads any throw here as the issuer not answering, so it is remembered.
        seen.unnoted = true;
        throw error;
      }
      pending.set(client, { cause, added });
      seen.issued = true;
      const response = await send(input, sent);
      // A refusal issued nothing, so the note says what it said before. Anything else may have.
      if (response.status >= 400 && response.status < 500) {
        pending.delete(client);
        seen.issued = false;
        const refused = fields.get('refresh_token');
        if (refused !== null) dead.add(refused);
        if (added) await note(home, cause, false);
      }
      return response;
    },
    awaiting: (client) => pending.get(client)?.cause,
    dead: (token) => dead.has(token),
    async saved(client, revision) {
      const request = pending.get(client);
      if (request === undefined) return;
      pending.delete(client);
      seen.record = { client, revision };
      // A note that cannot be removed stays, which claims less.
      if (request.cause === 'sign-in') signInNoted = request.added;
      else if (request.added) await note(home, 'renewal', false).catch(() => undefined);
    },
    async finish() {
      if (signInNoted) await note(home, 'sign-in', false).catch(() => undefined);
    },
    drop: onDrop,
    lose: () => {
      seen.lost = true;
    },
    get lost() {
      return seen.lost;
    },
    get unnoted() {
      return seen.unnoted;
    },
    get issued() {
      return seen.issued;
    },
    get revoked() {
      return seen.revoked;
    },
    get revocationSent() {
      return seen.revocationSent;
    },
    get record() {
      return seen.record;
    },
  };
}
