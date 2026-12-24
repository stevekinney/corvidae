/**
 * COR-3525: once a new sign-in has saved, an earlier one is never described or served, whenever a
 * renewal of it finishes and whatever its own write does. Every ordering is forced by where the
 * held renewal is released; nothing sleeps.
 */
import { describe, expect, test } from 'bun:test';

import { createHarness, redirectPort, rejection } from './harness.test-support.ts';
import type { CredentialRecord, CredentialStore } from './index.ts';
import { createChatgptSignIn } from './index.ts';

const minute = 60_000;

async function createRace() {
  const harness = await createHarness();
  const { clientId } = await harness.signInNewAccount();
  const { inner } = harness.flaky;
  const behavior = { failWrites: false, failReads: false, diagnostics: 0 };
  const hooks: {
    /** Takes the place of the next write of the account record. */
    save?: (
      commit: () => ReturnType<CredentialStore['write']>,
    ) => ReturnType<CredentialStore['write']>;
    /** Runs before the next read of the account record. */
    read?: () => Promise<void>;
  } = {};
  const store: CredentialStore = {
    async read(key) {
      if (key !== clientId) return inner.read(key);
      const hook = hooks.read;
      delete hooks.read;
      await hook?.();
      if (behavior.failReads) throw new Error('the store is unavailable');
      return inner.read(key);
    },
    write(key, value, expectedRevision) {
      const commit = () => inner.write(key, value, expectedRevision);
      if (key !== clientId) return commit();
      const hook = hooks.save;
      delete hooks.save;
      if (hook !== undefined) return hook(commit);
      if (behavior.failWrites) return Promise.reject(new Error('the store is unavailable'));
      return commit();
    },
    savePending: (state, value, expiresAt) => inner.savePending(state, value, expiresAt),
    takePending: (state) => inner.takePending(state),
  };

  let holding: { reached: () => void; released: Promise<void> } | undefined;
  const signIn = createChatgptSignIn({
    store,
    applicationName: 'Test Application',
    now: () => harness.clock.time,
    wait: () => Promise.resolve(),
    onDiagnostic: (diagnostic) => {
      if (diagnostic.kind === 'dropped_token_unconfirmed') behavior.diagnostics += 1;
    },
    fetch: async (input, init) => {
      const answer = harness.issuer.fetch(input, init);
      // The issuer records a request as it takes it, so the last one is this call's.
      const grantType = harness.issuer.requests.at(-1)?.form.get('grant_type');
      const response = await answer;
      const held = holding;
      if (held !== undefined && grantType === 'refresh_token') {
        holding = undefined;
        held.reached();
        await held.released;
      }
      return response;
    },
  });

  /** Starts a renewal and stops it once the issuer has answered; `finish` lets it go on. */
  async function startRenewal() {
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    holding = { reached: reached.resolve, released: released.promise };
    harness.clock.time += 56 * minute;
    const answer = signIn.getAccessToken(clientId);
    // Handled here, since a test reads it only after it has finished.
    const settled = answer.catch(() => undefined);
    await reached.promise;
    const token = harness.issuer.issuedTokens.filter((each) => each.startsWith('refresh')).at(-1)!;
    async function finish() {
      // A later expiry than the new sign-in's, so a session says which of the two it describes.
      harness.clock.time += minute;
      released.resolve();
      await settled;
    }
    return { token, answer, finish };
  }

  async function signInAgain(client = signIn) {
    const { authorizationUrl } = await client.begin({ redirectPort, clientId });
    return client.complete(harness.issuer.authorize(authorizationUrl));
  }

  const saved = () => harness.readRecord(clientId);

  async function savedAccessToken() {
    const { tokens } = await saved();
    return tokens!.accessToken;
  }

  async function served() {
    const { accessToken } = await signIn.getAccessToken(clientId);
    return accessToken;
  }

  async function describedExpiry() {
    const session = await signIn.getSession(clientId);
    return session?.expiresAt;
  }

  const sentFor = (token: string) =>
    harness.issuer.requestsTo('/oauth/revoke').filter((each) => each.form.get('token') === token)
      .length;

  return {
    harness,
    clientId,
    behavior,
    hooks,
    signIn,
    startRenewal,
    signInAgain,
    saved,
    savedAccessToken,
    served,
    describedExpiry,
    sentFor,
  };
}

type Race = Awaited<ReturnType<typeof createRace>>;

/** Describes and serves the saved sign-in, with writes that fail and with writes that work. */
async function expectOnlyTheSaved(race: Race, record: CredentialRecord) {
  expect(await race.describedExpiry()).toBe(record.tokens!.expiresAt);
  race.behavior.failWrites = true;
  expect(await race.served()).toBe(record.tokens!.accessToken);
  race.behavior.failWrites = false;
  expect(await race.served()).toBe(record.tokens!.accessToken);
}

/** The renewed token, which nothing keeps, was sent for revocation or reported: one of the two. */
async function expectSettledOnce(race: Race, token: string, how: 'sent' | 'reported' = 'sent') {
  await race.signIn.settleRevocations();
  expect({ sent: race.sentFor(token), reported: race.behavior.diagnostics }).toEqual(
    how === 'sent' ? { sent: 1, reported: 0 } : { sent: 0, reported: 1 },
  );
}

/** Saves the new sign-in, finishing the renewal at `when`. The renewal's own write fails. */
async function signInAround(
  race: Race,
  when: 'before the save' | 'between the save and its read-back' | 'after both',
  finish: () => Promise<void>,
) {
  const { behavior, hooks, signInAgain } = race;
  const finishUnsaved = async () => {
    behavior.failWrites = true;
    await finish();
    behavior.failWrites = false;
  };
  if (when === 'after both') {
    await signInAgain();
    await finishUnsaved();
    return;
  }
  hooks.save = async (commit) => {
    if (when === 'before the save') {
      await finishUnsaved();
      return commit();
    }
    await commit();
    await finishUnsaved();
    throw new Error('the answer was lost');
  };
  if (when === 'before the save') await signInAgain();
  else expect(await rejection(signInAgain())).toMatchObject({ code: 'store_failed' });
}

const moments = ['before the save', 'between the save and its read-back', 'after both'] as const;

describe('a renewal whose write fails around a new sign-in', () => {
  test.each(moments)('of the replaced sign-in, finishing %s', async (when) => {
    const race = await createRace();
    const renewal = await race.startRenewal();

    await signInAround(race, when, renewal.finish);

    const record = await race.saved();
    await expectOnlyTheSaved(race, record);
    await expectSettledOnce(race, renewal.token);
    // Only a renewal that finished before anything new was saved may answer with its own token.
    const { accessToken } = await renewal.answer;
    expect(accessToken === record.tokens!.accessToken).toBe(when !== 'before the save');
  });

  test.each(moments)('of an older sign-in, finishing %s', async (when) => {
    const race = await createRace();
    const renewal = await race.startRenewal();
    // Another client signs in while the renewal is out, so the next sign-in replaces that one.
    await race.signInAgain(race.harness.signIn);
    const replaced = await race.savedAccessToken();
    let answered: string | undefined;

    await signInAround(race, when, async () => {
      await renewal.finish();
      const answer = await renewal.answer;
      answered = answer.accessToken;
    });

    const record = await race.saved();
    expect(answered).toBe(when === 'before the save' ? replaced : record.tokens!.accessToken);
    await expectOnlyTheSaved(race, record);
    await expectSettledOnce(race, renewal.token);
  });

  test('a held renewal of an older sign-in is not described once another is saved', async () => {
    const race = await createRace();
    const renewal = await race.startRenewal();
    race.behavior.failWrites = true;
    await renewal.finish();
    race.behavior.failWrites = false;
    await race.signInAgain(race.harness.signIn);

    const record = await race.saved();
    await expectOnlyTheSaved(race, record);
    await expectSettledOnce(race, renewal.token);
  });

  test('a held renewal is not saved over, served or sent twice when calls meet it', async () => {
    const race = await createRace();
    const renewal = await race.startRenewal();
    race.behavior.failWrites = true;
    await renewal.finish();
    await race.signInAgain(race.harness.signIn);
    const record = await race.saved();

    const [expiresAt, accessToken] = await Promise.all([race.describedExpiry(), race.served()]);

    expect(expiresAt).toBe(record.tokens!.expiresAt);
    expect(accessToken).toBe(record.tokens!.accessToken);
    await expectSettledOnce(race, renewal.token);
  });

  test.each(['the replaced', 'an older'])(
    'of %s sign-in, finishing after a read-back that failed',
    async (which) => {
      const race = await createRace();
      const renewal = await race.startRenewal();
      if (which === 'an older') await race.signInAgain(race.harness.signIn);
      race.hooks.save = async (commit) => {
        await commit();
        race.hooks.read = () => Promise.reject(new Error('the store is unavailable'));
        throw new Error('the answer was lost');
      };
      expect(await rejection(race.signInAgain())).toMatchObject({ code: 'store_failed' });
      // The unread save reports its own tokens; only the renewal's are counted from here.
      race.behavior.diagnostics = 0;
      race.behavior.failWrites = true;
      await renewal.finish();
      race.behavior.failWrites = false;

      const record = await race.saved();
      await expectOnlyTheSaved(race, record);
      await expectSettledOnce(race, renewal.token);
    },
  );

  test('finishing while the store cannot be read after a sign-in it saw saved', async () => {
    const race = await createRace();
    const renewal = await race.startRenewal();
    await race.signInAgain();
    race.behavior.failWrites = true;
    race.behavior.failReads = true;
    await renewal.finish();

    expect(await rejection(renewal.answer)).toMatchObject({ code: 'store_failed' });
    expect(await rejection(race.signIn.getSession(race.clientId))).toMatchObject({
      code: 'store_failed',
    });
    await expectSettledOnce(race, renewal.token, 'reported');
  });

  test('held before the store could not be read, then a sign-in saved', async () => {
    const race = await createRace();
    const renewal = await race.startRenewal();
    race.behavior.failWrites = true;
    await renewal.finish();
    race.behavior.failWrites = false;
    race.hooks.save = async (commit) => {
      const written = await commit();
      race.behavior.failReads = true;
      return written;
    };
    await race.signInAgain();

    expect(await rejection(race.signIn.getSession(race.clientId))).toMatchObject({
      code: 'store_failed',
    });
    race.behavior.failReads = false;
    await expectOnlyTheSaved(race, await race.saved());
  });
});

describe('a renewal whose write fails of the current sign-in', () => {
  test('made while a new sign-in is read back, it is kept and served', async () => {
    const race = await createRace();
    let renewed: string | undefined;
    race.hooks.save = async (commit) => {
      await commit();
      race.hooks.read = async () => {
        race.harness.clock.time += 56 * minute;
        race.behavior.failWrites = true;
        renewed = await race.served();
      };
      throw new Error('the answer was lost');
    };
    expect(await rejection(race.signInAgain())).toMatchObject({ code: 'store_failed' });

    expect(await race.served()).toBe(renewed!);
    expect(await race.signIn.settleRevocations()).toHaveLength(1);
    race.behavior.failWrites = false;
    expect(await race.served()).toBe(renewed!);
    expect(await race.savedAccessToken()).toBe(renewed!);
  });

  test('of a sign-in another client saved after this one, it is served', async () => {
    const race = await createRace();
    await race.signInAgain();
    await race.signInAgain(race.harness.signIn);
    race.harness.clock.time += 56 * minute;
    race.behavior.failWrites = true;

    const token = await race.signIn.getAccessToken(race.clientId);

    expect(token.accessToken).not.toBe(await race.savedAccessToken());
    expect(await race.describedExpiry()).toBe(token.expiresAt);
  });
});

/**
 * A renewal refused while the store could not be read: another writer may have won, so it is
 * neither served nor described until a write succeeds or a readable record settles it.
 */
describe('a renewal refused and not yet explained', () => {
  /** The other sign-in lands while the renewal is out, and its refusal cannot be read back. */
  async function refuseUnexplained() {
    const race = await createRace();
    const renewal = await race.startRenewal();
    await race.signInAgain(race.harness.signIn);
    race.behavior.failReads = true;
    await renewal.finish();
    expect(await rejection(renewal.answer)).toMatchObject({ code: 'store_failed' });
    return { race, renewal };
  }

  test('is not served by a later call whose write only throws', async () => {
    const { race } = await refuseUnexplained();
    race.behavior.failWrites = true;

    for (let call = 0; call < 2; call += 1)
      expect(await rejection(race.served())).toMatchObject({ code: 'store_failed' });
  });

  test('is not described while the store cannot be read', async () => {
    const { race } = await refuseUnexplained();

    expect(await rejection(race.signIn.getSession(race.clientId))).toMatchObject({
      code: 'store_failed',
    });
  });

  test('is dropped once the store shows the sign-in that replaced it', async () => {
    const { race, renewal } = await refuseUnexplained();
    race.behavior.failWrites = true;
    await rejection(race.served());
    race.behavior.failWrites = false;
    race.behavior.failReads = false;
    // Only the dropped renewal is counted from here.
    race.behavior.diagnostics = 0;

    await expectOnlyTheSaved(race, await race.saved());
    await expectSettledOnce(race, renewal.token);
  });
});
