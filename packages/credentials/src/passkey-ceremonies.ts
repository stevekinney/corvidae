/**
 * One WebAuthn ceremony: its options, its challenge, and the check of the browser's answer. The
 * library is loaded on the first use, so an application without passkeys needn't install it.
 */
import { storageConditionalBatch, type Storage } from '@lostgradient/storage';

import { base64Url, equalHash, fromBase64Url, hashText, randomToken } from './encoding.ts';
import type { PasskeyRow } from './passkey-tables.ts';
import type { OriginCookie } from './sessions.ts';

const loadLibrary = () => import('@simplewebauthn/server');
type Library = Awaited<ReturnType<typeof loadLibrary>>;
/** The browser's JSON for a new passkey. */
export type RegistrationCredential = Parameters<
  Library['verifyRegistrationResponse']
>[0]['response'];
/** The browser's JSON for a sign-in. */
export type AuthenticationCredential = Parameters<
  Library['verifyAuthenticationResponse']
>[0]['response'];

/** How long a person has from the options to the answer. */
const challengeLifetime = 5 * 60_000;
const challengePrefix = 'passkeys:challenges:';
/** ES256 and RS256. Every platform makes one of them, and every runtime can check both. */
const algorithms = [-7, -257];
const knownTransports = new Set<unknown>([
  'ble',
  'cable',
  'hybrid',
  'internal',
  'nfc',
  'smart-card',
  'usb',
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** What a challenge was made for. An answer for one ceremony is refused for every other. */
export type Ceremony = 'sign-in' | 'confirm' | 'join' | 'add';

/** What the server remembers between the options and the answer. */
type Begun = {
  ceremony: Ceremony;
  /** Hash of the cookie of the browser that began it. */
  browserHash: string;
  expiresAt: number;
  /** Who confirms or adds. */
  personId?: string;
  /** The user handle a new passkey was given. */
  userHandle?: string;
};

/** What a ceremony needs of the service. */
export type CeremonyService = {
  storage: Storage;
  cookie: OriginCookie;
  origin: string;
  relyingParty: { id: string; name: string };
  now: () => number;
};

// Challenges

/**
 * Remembers a challenge and returns the cookie that ties it to this browser. The cookie names the
 * browser, not the challenge, so sign-in pages open in several tabs don't undo each other.
 */
async function begin(
  service: CeremonyService,
  request: Request,
  challenge: string,
  begun: Omit<Begun, 'browserHash' | 'expiresAt'>,
): Promise<string> {
  const sent = service.cookie.read(request);
  const browser = sent !== null && /^[\w-]{43}$/.test(sent) ? sent : randomToken(32);
  const record: Begun = {
    ...begun,
    browserHash: await hashText(browser),
    expiresAt: service.now() + challengeLifetime,
  };
  await service.storage.put(
    `${challengePrefix}${challenge}`,
    encoder.encode(JSON.stringify(record)),
  );
  return service.cookie.set(browser, challengeLifetime / 1000);
}

function parseBegun(bytes: Uint8Array): Begun | null {
  try {
    const record = JSON.parse(decoder.decode(bytes)) as Begun | null;
    return typeof record?.browserHash === 'string' && Number.isFinite(record.expiresAt)
      ? record
      : null;
  } catch {
    return null;
  }
}

/**
 * Takes the challenge a credential answers, once. `null` when it was never made, was taken before,
 * is over five minutes old, or was made for another ceremony or another browser.
 */
export async function takeChallenge(
  service: CeremonyService,
  request: Request,
  challenge: string,
  ceremony: Ceremony,
): Promise<Begun | null> {
  const browser = service.cookie.read(request);
  if (browser === null) return null;
  const key = `${challengePrefix}${challenge}`;
  const bytes = await service.storage.get(key);
  const begun = bytes && parseBegun(bytes);
  if (
    !begun ||
    begun.ceremony !== ceremony ||
    begun.expiresAt <= service.now() ||
    !equalHash(begun.browserHash, await hashText(browser))
  )
    return null;
  // Whoever deletes the record it read has the challenge. Nobody else does.
  const taken = await storageConditionalBatch(
    service.storage,
    [{ key, expectedValue: bytes }],
    [{ type: 'delete', key }],
  );
  return taken ? begun : null;
}

/** Deletes the challenges that expired unanswered. */
export async function purgeChallenges(storage: Storage, now: number): Promise<void> {
  const expired: string[] = [];
  for await (const [key, bytes] of storage.scan(challengePrefix)) {
    const begun = parseBegun(bytes);
    if (begun && begun.expiresAt <= now) expired.push(key);
  }
  for (const key of expired) await storage.delete(key);
}

/** The challenge a credential says it answers. `null` unless it can be one of ours. */
export function answeredChallenge(clientDataJson: string): string | null {
  try {
    const { challenge } = JSON.parse(decoder.decode(fromBase64Url(clientDataJson))) as {
      challenge?: unknown;
    };
    return typeof challenge === 'string' && /^[\w-]{1,128}$/.test(challenge) ? challenge : null;
  } catch {
    return null;
  }
}

// Options

const descriptor = ({ credentialId, transports }: PasskeyRow) => ({
  id: credentialId,
  transports,
});

/** Options and a cookie for making a passkey, which carries its own handle and never a person id. */
export async function beginRegistration(
  service: CeremonyService,
  request: Request,
  person: { ceremony: 'join' } | { ceremony: 'add'; personId: string },
  existing: readonly PasskeyRow[],
) {
  const { generateRegistrationOptions } = await loadLibrary();
  const userHandle = existing[0]?.userHandle ?? randomToken(32);
  const options = await generateRegistrationOptions({
    rpID: service.relyingParty.id,
    rpName: service.relyingParty.name,
    userID: fromBase64Url(userHandle),
    // Shown in the browser's list of passkeys. The package knows no name for the person.
    userName: service.relyingParty.name,
    userDisplayName: service.relyingParty.name,
    timeout: challengeLifetime,
    attestationType: 'none',
    excludeCredentials: existing.map(descriptor),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    supportedAlgorithmIDs: algorithms,
  });
  const setCookie = await begin(service, request, options.challenge, { ...person, userHandle });
  return { options, setCookie };
}

/** Options and a cookie for signing in with any passkey, or for confirming with one of a person's. */
export async function beginAuthentication(
  service: CeremonyService,
  request: Request,
  person?: { personId: string; passkeys: readonly PasskeyRow[] },
) {
  const { generateAuthenticationOptions } = await loadLibrary();
  const options = await generateAuthenticationOptions({
    rpID: service.relyingParty.id,
    timeout: challengeLifetime,
    userVerification: 'required',
    ...(person ? { allowCredentials: person.passkeys.map(descriptor) } : {}),
  });
  const setCookie = await begin(
    service,
    request,
    options.challenge,
    person ? { ceremony: 'confirm', personId: person.personId } : { ceremony: 'sign-in' },
  );
  return { options, setCookie };
}

// Answers

/** What a passkey says about itself when it is made. */
export type NewPasskey = Pick<
  PasskeyRow,
  'credentialId' | 'publicKey' | 'signCount' | 'transports' | 'synced' | 'authenticatorId'
>;

/** Checks a new passkey against the configured origin and relying party. `null` when it fails. */
export async function verifyRegistration(
  service: CeremonyService,
  credential: RegistrationCredential,
  challenge: string,
): Promise<NewPasskey | null> {
  const { verifyRegistrationResponse } = await loadLibrary();
  let verified: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verified = await verifyRegistrationResponse({
      response: credential,
      expectedChallenge: challenge,
      expectedOrigin: service.origin,
      expectedRPID: service.relyingParty.id,
      requireUserVerification: true,
      supportedAlgorithmIDs: algorithms,
    });
  } catch {
    // The library throws for every value that is wrong.
    return null;
  }
  if (!verified.verified) return null;
  const { credential: made, aaguid, credentialBackedUp } = verified.registrationInfo;
  // The library doesn't compare them. The request's id is checked for its length, this one isn't.
  if (made.id !== credential.id) return null;
  return {
    credentialId: made.id,
    publicKey: base64Url(made.publicKey),
    signCount: made.counter,
    transports: (credential.response.transports ?? []).filter((name) => knownTransports.has(name)),
    synced: credentialBackedUp,
    authenticatorId: aaguid,
  };
}

/** Checks a sign-in with a stored passkey. `null` when it fails. */
export async function verifyAuthentication(
  service: CeremonyService,
  credential: AuthenticationCredential,
  challenge: string,
  passkey: PasskeyRow,
): Promise<{ signCount: number; synced: boolean } | null> {
  const { verifyAuthenticationResponse } = await loadLibrary();
  const { userHandle } = credential.response;
  // Nothing signs the handle, so it proves nothing; one that names someone else is still wrong.
  if (userHandle && userHandle !== passkey.userHandle) return null;
  try {
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: credential,
      expectedChallenge: challenge,
      expectedOrigin: service.origin,
      expectedRPID: service.relyingParty.id,
      requireUserVerification: true,
      credential: {
        id: passkey.credentialId,
        publicKey: fromBase64Url(passkey.publicKey),
        counter: passkey.signCount,
      },
    });
    return verified
      ? { signCount: authenticationInfo.newCounter, synced: authenticationInfo.credentialBackedUp }
      : null;
  } catch {
    return null;
  }
}
