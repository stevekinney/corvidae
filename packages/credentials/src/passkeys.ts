/**
 * Passkeys, invite codes and recovery codes, on Cloudflare D1 or Postgres. A person joins with an
 * invite, signs in with a passkey, and gets back in with a recovery code. This module says who
 * proved themselves; `startSession` alone starts a session.
 *
 * The tables, the record of ways in, the code format and the user handle outlive a release.
 *
 * @module credentials/passkeys
 */
import type { Storage } from '@lostgradient/storage';

import { requirePersonId } from './encoding.ts';
import {
  claimRecoveryCode,
  createCode,
  createInvite,
  deleteRecoveryCode,
  hashCode,
  inviteRefusal,
  putRecoveryCode,
  readRecoveryCode,
  releaseRecoveryCode,
  revokeInvite,
  spendRecoveryCode,
  useInvite,
  type RecoveryClaim,
} from './one-time-codes.ts';
import {
  beginAuthentication,
  beginRegistration,
  purgeChallenges,
  takeChallenge,
  verifyAuthentication,
  verifyRegistration,
  type CeremonyService,
  type NewPasskey,
  type RegistrationCredential,
} from './passkey-ceremonies.ts';
import {
  answerForm,
  answerJson,
  forbidden,
  readAuthentication,
  readForm,
  readJson,
  readRegistration,
} from './passkey-requests.ts';
import {
  deletePasskey,
  deletePersonRows,
  insertPasskey,
  isConflict,
  readPasskey,
  readPasskeys,
  recordUse,
  runBatch,
  type PasskeyRow,
} from './passkey-tables.ts';
import {
  isSameOriginWrite,
  originCookie,
  requireRecent,
  type Session,
  type Sessions,
} from './sessions.ts';
import { BatchRefused, type SqlDatabase, type SqlStatement } from './sql/index.ts';
import {
  addWayIn,
  eraseLoneMark,
  erasePasskeyEntries,
  passkeyEntry,
  removePasskeyEntry,
  requireAtomicStorage,
  withdrawPasskeyEntry,
} from './ways-in.ts';

export { migrations } from './passkey-tables.ts';
export { addWayIn, removeWayIn, type WayIn } from './ways-in.ts';

/** Why a sign-in or a change was refused, as every route and function names it. */
export type SignInError =
  | 'invalid-code'
  | 'expired'
  | 'wait'
  | 'refused'
  | 'use-existing-method'
  | 'provider-failed'
  | 'passkey-failed'
  | 'recent-sign-in-required'
  | 'last-way-in';

/**
 * What a function did: `Done` and `status: 'ok'`, or why not. Nothing was changed on an error, except
 * that `makeRecoveryCode` may have removed the old code.
 */
export type PasskeyOutcome<Done extends object = object> =
  ({ status: 'ok' } & Done) | { error: SignInError };

/** One of a person's passkeys, in the shape a passkey list shows. */
export type PasskeySummary = {
  /** The passkey's id, which removes it. It is its credential id. */
  id: string;
  /** The name `passkeyName` gives it. */
  name: string;
  /** Whether it is backed up and available on the person's other devices. */
  synced: boolean;
  /** Which kind of authenticator made it (its AAGUID). */
  authenticatorId: string;
  /** When it was added, as an ISO 8601 time. */
  createdAt: string;
  /** When it was last used, as an ISO 8601 time. Equal to `createdAt` until its first use. */
  lastUsedAt: string;
};

/** A person a method verified, who may now get a session. */
export type VerifiedPerson = {
  /** Who it is. */
  personId: string;
  /** How they proved it: `passkey` or `recovery-code` from this module. */
  method: string;
  /** `sign-in` starts a session, and `confirm` proves the present one again. */
  purpose: 'sign-in' | 'confirm';
  /** The request that proved it. Its body has been read. */
  request: Request;
};

/** The one place that starts sessions: a cookie to send, or why there is no session. */
export type StartSession = (
  verified: VerifiedPerson,
) => Promise<{ setCookie: string } | { refused: SignInError }>;

/**
 * The usual {@link StartSession}: `sessions.start` for a sign-in, and `sessions.proveAgain` for a
 * confirmation, which is refused when the request's session is someone else's or has ended.
 */
export function startVerifiedSession(sessions: Sessions): StartSession {
  return async ({ personId, method, purpose, request }) => {
    if (purpose === 'sign-in') {
      const { setCookie } = await sessions.start(personId, method);
      return { setCookie };
    }
    const proven = await sessions.proveAgain(request, personId, method);
    return proven ? { setCookie: proven.setCookie } : { refused: 'refused' };
  };
}

/** Options of {@link passkeys}. */
export type PasskeysOptions = {
  /** From `d1Database` or `postgresDatabase`, with {@link migrations} applied. */
  database: SqlDatabase;
  /**
   * Shared storage with atomic conditional batches and linearizable reads. It keeps challenges for
   * five minutes, and each person's ways in for as long as the person.
   */
  storage: Storage;
  /** The session service, which says who is signed in and when they last proved it. */
  sessions: Sessions;
  /** The one public origin. Request headers never decide it. */
  origin: string;
  /**
   * Whom passkeys belong to: `id` is the origin's host or a parent domain of it, and `name` is what
   * the browser shows. Passkeys made for one `id` never work for another.
   */
  relyingParty: { id: string; name: string };
  /** The name to show for a kind of passkey. */
  passkeyName: (passkey: { authenticatorId: string; synced: boolean }) => string;
  /**
   * The application's statements for a new person, in its own database's SQL. They run in the same
   * batch as the join, so either both happen or neither does.
   */
  onJoin?: (personId: string) => readonly SqlStatement[] | Promise<readonly SqlStatement[]>;
  /**
   * Decides whether a verified person gets a session. An application that deletes people needs one
   * that refuses them, since nothing else keeps out a request on its way during the deletion.
   * Defaults to {@link startVerifiedSession}, which refuses nobody who signs in.
   */
  startSession?: StartSession;
  /** Clock in epoch milliseconds. Defaults to `Date.now`. */
  now?: () => number;
};

/** The address of each route, below wherever the application mounts them. */
export type PasskeyRoute =
  | '/passkey/options'
  | '/passkey/verify'
  | '/passkey/join/options'
  | '/passkey/join/verify'
  | '/passkey/add/options'
  | '/passkey/add/verify'
  | '/passkeys/remove'
  | '/recovery';

/** The part of a session that a sensitive change needs: whose it is, and when they proved it. */
export type ProvenSession = Pick<Session, 'personId' | 'proofs'>;

/** A session as `sessions.lookup` returns it, with the id that says whether it has ended since. */
export type LiveSession = ProvenSession & Pick<Session, 'id'>;

/** The passkey service. */
export interface Passkeys {
  /**
   * A handler for each route, by its address below the mount. All take `POST`. The application
   * limits requests before they get here.
   */
  readonly handlers: Readonly<Record<PasskeyRoute, (request: Request) => Promise<Response>>>;
  /** A person's passkeys, oldest first. */
  listPasskeys(personId: string): Promise<PasskeySummary[]>;
  /**
   * Adds a passkey to the session's person, who must have signed in recently. `credential` is the
   * browser's JSON for options that `/passkey/add/options` gave, and `request` carries that
   * route's cookie. When the session ends meanwhile, the passkey is taken out again, unless it has
   * become the person's last way in.
   */
  addPasskey(session: LiveSession, request: Request, credential: unknown): Promise<PasskeyOutcome>;
  /**
   * Removes a passkey of the session's person, who must have signed in recently. Refused with
   * `last-way-in` when nothing else in the record of ways in would let them in.
   */
  removePasskey(session: ProvenSession, id: string): Promise<PasskeyOutcome>;
  /**
   * Deletes every row of a person's, then their passkeys and all marks of removed ways in from the
   * record. It is one step of deleting a person, and lets nobody back in only in this order: record
   * that the person is deleted, so that `startSession` refuses them, then `sessions.endAll`,
   * `deleteAll`, `sessions.endAll` and `deleteAll` again. After an error it can be called again.
   */
  deleteAll(personId: string): Promise<void>;
  /**
   * Gives the session's person a new recovery code, which replaces the old one. They must have
   * signed in recently. Nothing returns the code again. A session that has ended gets no code and
   * leaves the old one. When it ends during the call, the new code is deleted and the old one is
   * gone too. After a rejection or `wait` the old one may be gone, and the new one was given to
   * nobody.
   */
  makeRecoveryCode(session: LiveSession): Promise<PasskeyOutcome<{ recoveryCode: string }>>;
  /** When a person's recovery code was made and used, as ISO 8601 times. `null` without a code. */
  recoveryCodeStatus(
    personId: string,
  ): Promise<{ createdAt: string; usedAt: string | null } | null>;
  /**
   * Makes an invite that lets one person join before `expiresAt`, in epoch milliseconds. Nothing
   * returns the code again; `id` revokes it.
   */
  createInvite(invite: { expiresAt: number }): Promise<{ id: string; code: string }>;
  /** Makes an invite's code unknown. Someone who already joined with it stays. */
  revokeInvite(id: string): Promise<void>;
  /** Deletes challenges that expired unanswered. Run it now and then. */
  purge(): Promise<void>;
}

type Service = CeremonyService & {
  database: SqlDatabase;
  sessions: Sessions;
  passkeyName: PasskeysOptions['passkeyName'];
  onJoin: NonNullable<PasskeysOptions['onJoin']>;
  startSession: StartSession;
};

const done = { status: 'ok' } as const;
const isoTime = (milliseconds: number) => new Date(milliseconds).toISOString();
const isRecent = (service: Service, session: ProvenSession) =>
  requireRecent(session, undefined, service.now());

/** The entry a passkey has in the record of ways in. */
const entryOf = (service: Service, passkey: NewPasskey) => ({
  id: passkey.credentialId,
  label: nameOf(service, passkey),
});
const nameOf = (
  service: Service,
  { authenticatorId, synced }: Pick<PasskeyRow, 'authenticatorId' | 'synced'>,
) => service.passkeyName({ authenticatorId, synced });

/**
 * Turns a batch that Postgres gave up on into `answer`, which asks the person to try again:
 * `passkey-failed` where they used or changed a passkey, and `wait` for a recovery code.
 */
async function unlessConflict<Answer>(
  answer: 'passkey-failed' | 'wait',
  run: () => Promise<Answer>,
): Promise<Answer | { error: SignInError }> {
  try {
    return await run();
  } catch (error) {
    if (isConflict(error)) return { error: answer };
    throw error;
  }
}

/**
 * Starts or proves a session for someone who used a passkey. The passkey is read again once the
 * session is stored, and without it the cookie is kept back. A deletion takes the passkeys first
 * and ends the sessions last, so it either ends this session or is seen here. The time tells the
 * passkey from one with the same id that was added after the deletion.
 */
async function startPasskeySession(
  service: Service,
  request: Request,
  purpose: VerifiedPerson['purpose'],
  { personId, credentialId, createdAt }: PasskeyRow,
): Promise<PasskeyOutcome<{ setCookie: string }>> {
  const started = await service.startSession({ personId, method: 'passkey', purpose, request });
  if ('refused' in started) return { error: started.refused };
  const stored = await readPasskey(service.database, credentialId);
  if (stored?.createdAt !== createdAt) return { error: 'passkey-failed' };
  return { ...done, setCookie: started.setCookie };
}

/**
 * Writes a stored passkey into the record of ways in. `false` when it was removed or deleted at
 * the same moment, and then nothing of it stays: a deletion takes the row before the entry, so an
 * entry written after both is found by looking at the row again.
 */
async function recordPasskey(
  service: Service,
  personId: string,
  passkey: NewPasskey,
): Promise<boolean> {
  const { database, storage } = service;
  const entry = entryOf(service, passkey);
  if (!(await addWayIn(storage, personId, { kind: 'passkey', ...entry }))) {
    await deletePasskey(database, personId, entry.id);
    return false;
  }
  if (await readPasskey(database, entry.id)) return true;
  await erasePasskeyEntries(storage, personId, entry.id);
  return false;
}

// Signing in

async function verifyPasskey(
  service: Service,
  request: Request,
  answered: NonNullable<ReturnType<typeof readAuthentication>>,
  purpose: VerifiedPerson['purpose'],
): Promise<PasskeyOutcome<{ passkey: PasskeyRow }>> {
  const { credential, challenge } = answered;
  const begun = await takeChallenge(service, request, challenge, purpose);
  if (!begun) return { error: 'expired' };
  const failed = { error: 'passkey-failed' } as const;
  const passkey = await readPasskey(service.database, credential.id);
  if (!passkey || (purpose === 'confirm' && passkey.personId !== begun.personId)) return failed;
  const use = await verifyAuthentication(service, credential, challenge, passkey);
  if (!use) return failed;
  const { personId } = passkey;
  const entry = await passkeyEntry(service.storage, personId, passkey.credentialId);
  if (entry === 'removed') return failed;
  const recorded = await recordUse(service.database, passkey.credentialId, {
    ...use,
    at: service.now(),
  });
  if (!recorded) return failed;
  // A join or an addition stopped before it wrote the entry.
  if (entry === 'missing' && !(await recordPasskey(service, personId, passkey))) return failed;
  return { ...done, passkey };
}

// Joining

type Joined = { passkey: PasskeyRow; recoveryCode: string };

async function join(
  service: Service,
  request: Request,
  answered: NonNullable<ReturnType<typeof readRegistration>>,
  inviteCode: string,
): Promise<PasskeyOutcome<Joined>> {
  const invite = await hashCode(inviteCode);
  if (invite === null) return { error: 'invalid-code' };
  const { credential, challenge } = answered;
  const begun = await takeChallenge(service, request, challenge, 'join');
  if (!begun?.userHandle) return { error: 'expired' };
  const made = await verifyRegistration(service, credential, challenge);
  if (!made) return { error: 'passkey-failed' };

  const { database } = service;
  const { dialect } = database;
  const personId = crypto.randomUUID();
  const recoveryCode = createCode();
  const recoveryHash = (await hashCode(recoveryCode))!;
  const application = await service.onJoin(personId);
  const now = service.now();
  const passkey: PasskeyRow = {
    ...made,
    personId,
    userHandle: begun.userHandle,
    createdAt: now,
    lastUsedAt: now,
  };
  try {
    await runBatch(
      database,
      [
        ...useInvite(dialect, invite, personId, now),
        insertPasskey(dialect, passkey),
        putRecoveryCode(dialect, personId, recoveryHash, now),
      ],
      application,
    );
  } catch (error) {
    const refusal = await joinRefusal(service, error, invite, passkey);
    if (refusal) return { error: refusal };
  }
  return { ...done, passkey, recoveryCode };
}

/**
 * Why a join's batch failed, read back from the tables because neither database says it in words
 * the other shares. `null` when the batch was kept after all and only its answer was lost. Throws
 * the error itself when it isn't about the invite or the passkey, such as one of the application's
 * own statements.
 */
async function joinRefusal(
  service: Service,
  error: unknown,
  invite: string,
  passkey: PasskeyRow,
): Promise<SignInError | null> {
  const lost = () => {
    throw error;
  };
  if (error instanceof BatchRefused) {
    const refusal = await inviteRefusal(service.database, invite, passkey.createdAt).catch(lost);
    if (refusal) return refusal;
    throw error;
  }
  const stored = await readPasskey(service.database, passkey.credentialId).catch(lost);
  if (!stored) throw error;
  return stored.personId === passkey.personId ? null : 'passkey-failed';
}

/**
 * Answers a join that is committed. Its recovery code exists nowhere else, so whatever fails from
 * here on, the answer still carries it. The next sign-in adds a missing entry.
 */
async function answerJoin(
  service: Service,
  request: Request,
  { passkey, recoveryCode }: Joined,
): Promise<Response> {
  const { personId } = passkey;
  const notSignedIn = { ...done, recoveryCode, signedIn: false };
  try {
    await recordPasskey(service, personId, passkey);
  } catch (error) {
    console.error('A new passkey is not in the record of ways in until its next sign-in', error);
  }
  try {
    const started = await startPasskeySession(service, request, 'sign-in', passkey);
    if ('error' in started) return answerJson(notSignedIn);
    return answerJson({ ...done, recoveryCode }, [started.setCookie]);
  } catch (error) {
    console.error('A person joined, but no session could be started', error);
    return answerJson(notSignedIn);
  }
}

// Adding and removing

/** Whether the session has not ended since the caller looked it up. */
async function isStillThere(service: Service, { personId, id }: LiveSession): Promise<boolean> {
  const live = await service.sessions.list(personId);
  return live.some((session) => session.id === id);
}

async function addPasskey(
  service: Service,
  session: LiveSession,
  request: Request,
  answered: { credential: RegistrationCredential; challenge: string },
): Promise<PasskeyOutcome> {
  if (!isRecent(service, session)) return { error: 'recent-sign-in-required' };
  const { personId } = session;
  const { credential, challenge } = answered;
  const begun = await takeChallenge(service, request, challenge, 'add');
  if (!begun?.userHandle || begun.personId !== personId) return { error: 'expired' };
  const failed = { error: 'passkey-failed' } as const;
  const made = await verifyRegistration(service, credential, challenge);
  if (!made) return failed;
  const { database, storage } = service;
  if ((await passkeyEntry(storage, personId, made.credentialId)) === 'removed') return failed;
  if (await readPasskey(database, made.credentialId)) return failed;
  const now = service.now();
  const passkey: PasskeyRow = {
    ...made,
    personId,
    userHandle: begun.userHandle,
    createdAt: now,
    lastUsedAt: now,
  };
  try {
    await runBatch(database, [insertPasskey(database.dialect, passkey)]);
  } catch (error) {
    // Someone stored this id since it was read, or the batch was kept and its answer was lost.
    const stored = await readPasskey(database, passkey.credentialId).catch(() => null);
    if (!stored) throw error;
    if (stored.personId !== personId || stored.publicKey !== passkey.publicKey) return failed;
  }
  if (!(await recordPasskey(service, personId, passkey))) return failed;
  // The session may have ended since it was read, because the person was deleted or signed out
  // elsewhere. Then the passkey goes too, or it would let the session's holder back in.
  if (await isStillThere(service, session)) return done;
  // It stays when another way in was removed meanwhile because this one counted.
  if (!(await withdrawPasskeyEntry(storage, personId, passkey.credentialId))) return done;
  await deletePasskey(database, personId, passkey.credentialId);
  await eraseLoneMark(storage, personId, passkey.credentialId);
  return { error: 'recent-sign-in-required' };
}

async function removePasskey(
  service: Service,
  session: ProvenSession,
  id: string,
): Promise<PasskeyOutcome> {
  if (!isRecent(service, session)) return { error: 'recent-sign-in-required' };
  const { personId } = session;
  const { database, storage } = service;
  const rows = await readPasskeys(database, personId);
  const passkey = rows.find(({ credentialId }) => credentialId === id);
  if (!passkey)
    return (await passkeyEntry(storage, personId, id)) === 'removed' ? done : { error: 'refused' };
  const stored = new Set(rows.map(({ credentialId }) => credentialId));
  // The mark first: a passkey that is marked can't sign in, even if the deletion never happens.
  const removal = await removePasskeyEntry(storage, personId, entryOf(service, passkey), stored);
  if ('error' in removal) return removal;
  await deletePasskey(database, personId, id);
  return done;
}

/**
 * The session is looked for twice. Before the write, so that one that has ended leaves the old code
 * alone. After it, because it may have ended in between, and then the new code is deleted. The code
 * itself is returned only after the second look, so whatever fails before that, nobody was given it.
 */
async function makeRecoveryCode(
  service: Service,
  session: LiveSession,
): Promise<PasskeyOutcome<{ recoveryCode: string }>> {
  const refused = { error: 'recent-sign-in-required' } as const;
  if (!isRecent(service, session)) return refused;
  const { personId } = session;
  requirePersonId(personId);
  if (!(await isStillThere(service, session))) return refused;
  const { database } = service;
  const recoveryCode = createCode();
  const hash = (await hashCode(recoveryCode))!;
  await runBatch(database, [putRecoveryCode(database.dialect, personId, hash, service.now())]);
  if (await isStillThere(service, session)) return { ...done, recoveryCode };
  await deleteRecoveryCode(database, personId, hash);
  return refused;
}

// Getting back in

/**
 * Signs a person in with a recovery code. The code is held first, spent only once a session has
 * started, and given back when none did. A use that stops part way loses its hold in a minute.
 */
async function useRecoveryCode(
  service: Service,
  request: Request,
  typed: string,
): Promise<PasskeyOutcome<{ setCookie: string }>> {
  const hash = await hashCode(typed);
  if (hash === null) return { error: 'invalid-code' };
  const { database } = service;
  const claim = await claimRecoveryCode(database, hash, service.now());
  if (claim === 'unknown') return { error: 'invalid-code' };
  // The code is good and may work again in a minute, so it must not read as a wrong one.
  if (claim === 'held') return { error: 'wait' };
  // A release that fails is no loss: the hold ends by itself.
  const release = () => releaseRecoveryCode(database, claim).catch(() => undefined);
  let started: Awaited<ReturnType<StartSession>>;
  try {
    started = await service.startSession({
      personId: claim.personId,
      method: 'recovery-code',
      purpose: 'sign-in',
      request,
    });
  } catch (error) {
    await release();
    throw error;
  }
  if ('refused' in started) {
    await release();
    return { error: started.refused };
  }
  const { setCookie } = started;
  return (await spend(service, claim)) ? { ...done, setCookie } : { error: 'wait' };
}

/**
 * Marks the held code used. `false` when the hold was lost meanwhile, and then the session's cookie
 * must not be sent, since the code may have started another, or the person was deleted. When the
 * database fails twice nobody can say, and the person keeps the session: with neither, they would
 * be locked out.
 */
async function spend(service: Service, claim: RecoveryClaim): Promise<boolean> {
  const run = () => spendRecoveryCode(service.database, claim, service.now());
  try {
    return await run().catch(run);
  } catch (error) {
    console.error('A recovery code started a session but could not be marked used', error);
    return true;
  }
}

// Routes

function purposeOf(value: unknown): VerifiedPerson['purpose'] | null {
  if (value === undefined) return 'sign-in';
  return value === 'sign-in' || value === 'confirm' ? value : null;
}

type JsonAnswer = { body: object; cookies?: (string | null)[] };
const refuse = (error: SignInError): JsonAnswer => ({ body: { error } });

/** A JSON route: a write of this origin, with an object for its body. */
function jsonRoute(
  service: Service,
  handle: (request: Request, fields: Record<string, unknown>) => Promise<JsonAnswer | Response>,
) {
  return async (request: Request): Promise<Response> => {
    if (!isSameOriginWrite(request, service.origin)) return forbidden();
    const fields = await readJson(request);
    if (!fields) return answerJson({ error: 'refused' });
    const answer = await unlessConflict('passkey-failed', () => handle(request, fields));
    if (answer instanceof Response) return answer;
    return 'error' in answer ? answerJson(answer) : answerJson(answer.body, answer.cookies);
  };
}

/** A form route: it always goes back to `returnTo`. `conflict` is its answer to a lost batch. */
function formRoute(
  service: Service,
  field: string,
  conflict: 'passkey-failed' | 'wait',
  handle: (
    request: Request,
    value: string,
  ) => Promise<{ outcome: PasskeyOutcome; cookies: (string | null)[] }>,
) {
  return async (request: Request): Promise<Response> => {
    if (!isSameOriginWrite(request, service.origin)) return forbidden();
    const { value, returnTo } = await readForm(request, field);
    if (value === null) return answerForm(service.origin, returnTo, 'refused');
    const answer = await unlessConflict(conflict, () => handle(request, value));
    if ('error' in answer) return answerForm(service.origin, returnTo, answer.error);
    const { outcome, cookies } = answer;
    return answerForm(service.origin, returnTo, 'error' in outcome ? outcome.error : null, cookies);
  };
}

function createHandlers(service: Service): Passkeys['handlers'] {
  const { sessions, database } = service;
  return Object.freeze({
    '/passkey/options': jsonRoute(service, async (request, fields) => {
      const purpose = purposeOf(fields['purpose']);
      if (!purpose) return refuse('refused');
      if (purpose === 'sign-in') {
        const { options, setCookie } = await beginAuthentication(service, request);
        return { body: { ...done, options }, cookies: [setCookie] };
      }
      const found = await sessions.lookup(request);
      if (!found) return refuse('refused');
      const { personId } = found.session;
      const { options, setCookie } = await beginAuthentication(service, request, {
        personId,
        passkeys: await readPasskeys(database, personId),
      });
      return { body: { ...done, options }, cookies: [setCookie, found.setCookie] };
    }),

    '/passkey/verify': jsonRoute(service, async (request, fields) => {
      const purpose = purposeOf(fields['purpose']);
      const answered = readAuthentication(fields['credential']);
      if (!purpose || !answered) return refuse('refused');
      const verified = await verifyPasskey(service, request, answered, purpose);
      if ('error' in verified) return refuse(verified.error);
      const started = await startPasskeySession(service, request, purpose, verified.passkey);
      if ('error' in started) return refuse(started.error);
      return { body: done, cookies: [started.setCookie] };
    }),

    '/passkey/join/options': jsonRoute(service, async (request, { inviteCode }) => {
      if (typeof inviteCode !== 'string') return refuse('refused');
      // Asked early so that nobody makes a passkey for nothing. The join itself decides.
      const hash = await hashCode(inviteCode);
      const refusal =
        hash === null ? 'invalid-code' : await inviteRefusal(database, hash, service.now());
      if (refusal) return refuse(refusal);
      const { options, setCookie } = await beginRegistration(
        service,
        request,
        { ceremony: 'join' },
        [],
      );
      return { body: { ...done, options }, cookies: [setCookie] };
    }),

    '/passkey/join/verify': jsonRoute(service, async (request, { inviteCode, credential }) => {
      const answered = readRegistration(credential);
      if (typeof inviteCode !== 'string' || !answered) return refuse('refused');
      const joined = await join(service, request, answered, inviteCode);
      return 'error' in joined ? refuse(joined.error) : answerJoin(service, request, joined);
    }),

    '/passkey/add/options': jsonRoute(service, async (request) => {
      const found = await sessions.lookup(request);
      if (!found || !isRecent(service, found.session)) return refuse('recent-sign-in-required');
      const { personId } = found.session;
      const { options, setCookie } = await beginRegistration(
        service,
        request,
        { ceremony: 'add', personId },
        await readPasskeys(database, personId),
      );
      return { body: { ...done, options }, cookies: [setCookie, found.setCookie] };
    }),

    '/passkey/add/verify': jsonRoute(service, async (request, { credential }) => {
      const answered = readRegistration(credential);
      if (!answered) return refuse('refused');
      const found = await sessions.lookup(request);
      if (!found) return refuse('recent-sign-in-required');
      const body = await addPasskey(service, found.session, request, answered);
      return { body, cookies: [found.setCookie] };
    }),

    '/passkeys/remove': formRoute(service, 'id', 'passkey-failed', async (request, id) => {
      const found = await sessions.lookup(request);
      if (!found) return { outcome: { error: 'recent-sign-in-required' }, cookies: [] };
      const outcome = await removePasskey(service, found.session, id);
      return { outcome, cookies: [found.setCookie] };
    }),

    '/recovery': formRoute(service, 'code', 'wait', async (request, code) => {
      const outcome = await useRecoveryCode(service, request, code);
      return { outcome, cookies: 'error' in outcome ? [] : [outcome.setCookie] };
    }),
  });
}

/** Checks the options, so that a wrong one fails when the application starts. */
function createService(options: PasskeysOptions): Service {
  const { database, storage, sessions, origin, passkeyName, onJoin, startSession, now } = options;
  const { id, name } = options.relyingParty;
  requireAtomicStorage(storage);
  // The session cookie's name keeps applications apart on `localhost`, where ports share cookies.
  const sessionName = sessions.cookie.name.replace(/^__Host-/, '');
  const cookie = originCookie(origin, `${sessionName.slice(0, 56)}_passkey`);
  const { hostname } = new URL(origin);
  if (typeof id !== 'string' || (hostname !== id && !hostname.endsWith(`.${id}`)) || id === '')
    throw new TypeError("relyingParty.id must be the origin's host or a parent domain of it");
  if (typeof name !== 'string' || name === '') throw new TypeError('relyingParty.name is required');
  if (typeof passkeyName !== 'function') throw new TypeError('passkeyName is required');
  return {
    database,
    storage,
    sessions,
    origin,
    cookie,
    relyingParty: { id, name },
    passkeyName,
    onJoin: onJoin ?? (() => []),
    startSession: startSession ?? startVerifiedSession(sessions),
    now: now ?? Date.now,
  };
}

/** A copy of what a caller's session says, so that a later change to it decides nothing. */
const copySession = ({ personId, proofs }: ProvenSession): ProvenSession => ({
  personId,
  proofs: proofs.map((proof) => ({ ...proof })),
});

/** Creates the passkey service. */
export function passkeys(options: PasskeysOptions): Passkeys {
  const service = createService(options);
  const { database, storage } = service;
  return {
    handlers: createHandlers(service),
    async listPasskeys(personId) {
      const rows = await readPasskeys(database, personId);
      return rows.map((row) => ({
        id: row.credentialId,
        name: nameOf(service, row),
        synced: row.synced,
        authenticatorId: row.authenticatorId,
        createdAt: isoTime(row.createdAt),
        lastUsedAt: isoTime(row.lastUsedAt),
      }));
    },
    async addPasskey(session, request, credential) {
      const answered = readRegistration(structuredClone(credential));
      if (!answered) return { error: 'refused' };
      const copy = { ...copySession(session), id: session.id };
      return unlessConflict('passkey-failed', () => addPasskey(service, copy, request, answered));
    },
    async removePasskey(session, id) {
      const copy = copySession(session);
      return unlessConflict('passkey-failed', () => removePasskey(service, copy, id));
    },
    async deleteAll(personId) {
      requirePersonId(personId);
      await deletePersonRows(database, personId);
      await erasePasskeyEntries(storage, personId);
    },
    async makeRecoveryCode(session) {
      const copy = { ...copySession(session), id: session.id };
      return unlessConflict('wait', () => makeRecoveryCode(service, copy));
    },
    async recoveryCodeStatus(personId) {
      const code = await readRecoveryCode(database, personId);
      return (
        code && {
          createdAt: isoTime(code.createdAt),
          usedAt: code.usedAt === null ? null : isoTime(code.usedAt),
        }
      );
    },
    async createInvite({ expiresAt }) {
      const now = service.now();
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= now)
        throw new TypeError('expiresAt must be a later time in epoch milliseconds');
      return createInvite(database, expiresAt, now);
    },
    async revokeInvite(id) {
      await revokeInvite(database, id);
    },
    async purge() {
      await purgeChallenges(storage, service.now());
    },
  };
}
