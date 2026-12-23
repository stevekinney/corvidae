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
  /** The refresh token it was answered with, once it was. */
  readonly issuedToken?: string;
};

/** The refresh token a token response carries, read without consuming it. */
async function refreshTokenIn(response: Response): Promise<string | undefined> {
  const body = (await response
    .clone()
    .json()
    .catch(() => undefined)) as { refresh_token?: unknown } | null | undefined;
  return typeof body?.refresh_token === 'string' ? body.refresh_token : undefined;
}

export type IssuerExchanges = {
  /** `send`, with the note before each token request. `signal` bounds what it sends. */
  fetch(send: FetchImplementation): FetchImplementation;
  /** Ends every request still out, and any sent from now on. */
  abandon(): void;
  /** What this command is asking for under `client` and has not yet saved. */
  awaiting(client: string): Request['cause'] | undefined;
  /** Whether the issuer has confirmed that `token` is no longer live. */
  dead(token: string): boolean;
  /** Called once a registration's credential record is committed. */
  saved(client: string, revision: string): Promise<void>;
  /**
   * Before a write that takes a stored token out of the records with nothing to say it is dead.
   * `added` is whether this write is the one that noted it, and `token` is absent when the record
   * does not say which token it held.
   */
  dropping(token: string | undefined, added: boolean): void;
  /**
   * Called when a sign-in is over, however it ended, and its revocations have been answered: a note
   * this command added is removed once every token it stood for is confirmed dead.
   */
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
  /** The issuer confirmed the revocation of the token a sign-in was answered with. */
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
  signal: (revoking: boolean) => AbortSignal | undefined = () => undefined,
  onDrop: () => void = () => undefined,
): IssuerExchanges {
  const pending = new Map<string, Request>();
  const dead = new Set<string>();
  /** What the `dropped` note this command added stands for. */
  let dropped: { added: boolean; tokens: (string | undefined)[] } = { added: false, tokens: [] };
  const abandoned = new AbortController();
  let signInNoted = false;
  const seen = {
    lost: false,
    unnoted: false,
    issued: false,
    issuedToken: undefined as string | undefined,
    revocationSent: false,
    record: undefined as IssuerExchanges['record'],
  };

  return {
    fetch: (send) => async (input, init) => {
      const fields = new URLSearchParams(
        typeof init?.body === 'string' || init?.body instanceof URLSearchParams ? init.body : '',
      );
      const bound = signal(fields.has('token'));
      const sent = {
        ...init,
        signal: bound === undefined ? abandoned.signal : AbortSignal.any([bound, abandoned.signal]),
      };
      const grant = fields.get('grant_type');
      const client = fields.get('client_id');
      if (grant === null || client === null) {
        const token = fields.get('token');
        if (token !== null) seen.revocationSent = true;
        const response = await send(input, sent);
        if (token !== null && response.status === 200) dead.add(token);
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
      } else if (cause === 'sign-in') {
        seen.issuedToken = await refreshTokenIn(response);
        if (seen.issuedToken !== undefined)
          pending.set(client, { cause, added, issuedToken: seen.issuedToken });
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
    abandon: () => abandoned.abort(),
    dropping(token, added) {
      dropped.added ||= added;
      dropped.tokens.push(token);
    },
    async finish() {
      // Also a sign-in that was answered and saved nowhere, once what it was issued is dead.
      const unsavedIsDead = [...pending.values()].some(
        ({ added, issuedToken }) => added && issuedToken !== undefined && dead.has(issuedToken),
      );
      if (signInNoted || unsavedIsDead) await note(home, 'sign-in', false).catch(() => undefined);
      const { added, tokens } = dropped;
      // Forgotten either way, so a note a later step adds is never taken for this one.
      dropped = { added: false, tokens: [] };
      if (added && tokens.every((token) => token !== undefined && dead.has(token)))
        await note(home, 'dropped', false).catch(() => undefined);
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
      return seen.issuedToken !== undefined && dead.has(seen.issuedToken);
    },
    get revocationSent() {
      return seen.revocationSent;
    },
    get record() {
      return seen.record;
    },
  };
}
