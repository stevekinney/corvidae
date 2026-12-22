/**
 * What one command has asked the issuer for and been told, so that it says nothing the issuer's
 * answers and the stored records do not bear out. A token request is noted durably before it
 * leaves. The note goes only when the issuer refused the request, or its answer was saved.
 */
import type { FetchImplementation } from '@lostgradient/chatgpt-sign-in';

import type { ConnectionHome } from './connection-home.ts';

type PendingRequest = { readonly renewal: boolean; readonly noted: boolean };

export type IssuerExchanges = {
  /** `send`, with the note around each token request. `signal` bounds what it sends. */
  fetch(send: FetchImplementation): FetchImplementation;
  /** Called once a registration's credential record is committed. */
  saved(client: string, revision: string): Promise<void>;
  /** Whether this command's token request for `client` still has an answer to save. */
  awaits(client: string): boolean;
  /** Records that an issued credential could not be saved. */
  lose(): void;
  /** Notes that the provider may hold a token for `clients` that this home does not. */
  note(clients: readonly string[]): Promise<void>;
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

export function createIssuerExchanges(
  home: ConnectionHome,
  signal: () => AbortSignal | undefined = () => undefined,
): IssuerExchanges {
  const pending = new Map<string, PendingRequest>();
  const seen = {
    lost: false,
    unnoted: false,
    issued: false,
    revoked: false,
    revocationSent: false,
    record: undefined as IssuerExchanges['record'],
  };

  async function mark(client: string, unsettled: boolean): Promise<void> {
    const state = home.state();
    if (state.unsettled.includes(client) === unsettled) return;
    await home.save({
      ...state,
      unsettled: unsettled
        ? [...state.unsettled, client]
        : state.unsettled.filter((each) => each !== client),
    });
  }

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
        const revocation = fields.has('token');
        if (revocation) seen.revocationSent = true;
        const response = await send(input, sent);
        if (revocation && response.status === 200) seen.revoked = true;
        return response;
      }
      const noted = home.state().unsettled.includes(client);
      try {
        await mark(client, true);
      } catch (error) {
        // The workflow reads any throw here as the issuer not answering, so it is remembered.
        seen.unnoted = true;
        throw error;
      }
      pending.set(client, { renewal: grant === 'refresh_token', noted });
      seen.issued = true;
      const response = await send(input, sent);
      // A refusal issued nothing, so the note says what it said before. Anything else may have.
      if (response.status >= 400 && response.status < 500) {
        pending.delete(client);
        seen.issued = false;
        await mark(client, noted);
      }
      return response;
    },
    async saved(client, revision) {
      const request = pending.get(client);
      if (request === undefined) return;
      pending.delete(client);
      seen.record = { client, revision };
      // A renewal's answer replaces the token it was asked with, so what is stored is the newest.
      // A sign-in starts another grant, which says nothing about an answer lost earlier. A note
      // that cannot be cleared stays, which claims less.
      await mark(client, !request.renewal && request.noted).catch(() => undefined);
    },
    awaits: (client) => pending.has(client),
    lose: () => {
      seen.lost = true;
    },
    async note(clients) {
      for (const client of clients) await mark(client, true);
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
