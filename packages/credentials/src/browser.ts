/**
 * The browser's part of the passkey routes: ask for options, let the person use their passkey, and
 * send the answer. Each function takes the addresses the application mounted, and none of them
 * changes the page: the caller does that with the result.
 *
 * @module credentials/browser
 */

/**
 * What came of an attempt. `cancelled` means no passkey was sent: the person closed the prompt, the
 * browser gave up, or another attempt took over. `error` is the server's error name. An attempt
 * throws when the server can't be reached or the browser has no passkeys.
 */
export type PasskeyResult<Done extends object = object> =
  ({ status: 'ok' } & Done) | { status: 'cancelled' } | { error: string };

/** The two addresses of a ceremony. */
export type PasskeyActions = {
  /** Address of the `options` route. */
  optionsAction: string;
  /** Address of the `verify` route. */
  verifyAction: string;
  /** Ends the attempt, which then answers `cancelled`. */
  signal?: AbortSignal;
};

/** Offered passkeys expire on the server after five minutes, so they are asked for again sooner. */
const autofillRefresh = 4 * 60_000;

/** The attempt that has the browser's one place for a passkey prompt. */
let current: AbortController | undefined;

const toBytes = (text: string) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (character) =>
    character.charCodeAt(0),
  );
const toText = (buffer: ArrayBuffer) =>
  btoa(Array.from(new Uint8Array(buffer), (byte) => String.fromCharCode(byte)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

type Descriptor = { id: string; type: 'public-key'; transports?: AuthenticatorTransport[] };
const descriptors = (list: readonly Descriptor[] = []) =>
  list.map((descriptor) => ({ ...descriptor, id: toBytes(descriptor.id) }));

/** Options as the server sends them, with base64url text in place of bytes. */
type RequestOptions = Omit<
  PublicKeyCredentialRequestOptions,
  'challenge' | 'allowCredentials' | 'extensions'
> & { challenge: string; allowCredentials?: Descriptor[] };
type CreationOptions = Omit<
  PublicKeyCredentialCreationOptions,
  'challenge' | 'user' | 'excludeCredentials' | 'extensions'
> & {
  challenge: string;
  user: { id: string; name: string; displayName: string };
  excludeCredentials?: Descriptor[];
};

/**
 * Posts JSON and returns the fields of the answer, which has `error` unless it worked. Only the
 * request for options takes a signal: once the answer is on its way the server may act on it, and
 * a join that was committed must still hand over its recovery code.
 */
async function post(
  address: string,
  fields: object,
  signal: AbortSignal | null = null,
): Promise<Record<string, unknown>> {
  const response = await fetch(address, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(fields),
    signal,
  });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.ok && body?.['status'] === 'ok') return body;
  return { error: typeof body?.['error'] === 'string' ? body['error'] : 'refused' };
}

/** What an authenticator's answer has beyond its fields, for either ceremony. */
const encodeCredential = (credential: PublicKeyCredential, response: object) => ({
  id: credential.id,
  rawId: toText(credential.rawId),
  type: credential.type,
  authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
  clientExtensionResults: {},
  response: { clientDataJSON: toText(credential.response.clientDataJSON), ...response },
});

/** Whether an error means that nobody finished the prompt. */
const isCancelled = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === 'NotAllowedError' || error.name === 'AbortError');

/**
 * Runs one attempt. A browser shows one passkey prompt at a time, so a new attempt ends the one
 * before, such as the autofill that waits while the person presses the button.
 */
async function attempt<Done extends object>(
  signal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<PasskeyResult<Done>>,
): Promise<PasskeyResult<Done>> {
  current?.abort();
  const own = new AbortController();
  current = own;
  const ending = signal ? AbortSignal.any([own.signal, signal]) : own.signal;
  try {
    return await run(ending);
  } catch (error) {
    // A caller may end its signal with a reason of its own, which is then what the browser throws.
    if (isCancelled(error) || (ending.aborted && error === ending.reason))
      return { status: 'cancelled' };
    throw error;
  } finally {
    if (current === own) current = undefined;
  }
}

/** Makes a passkey for the options at one address and sends it to the other. */
function register<Done extends object>(
  { optionsAction, verifyAction, signal }: PasskeyActions,
  fields: object,
): Promise<PasskeyResult<Done>> {
  return attempt<Done>(signal, async (ending) => {
    const answer = await post(optionsAction, fields, ending);
    if ('error' in answer) return answer as { error: string };
    const options = answer['options'] as CreationOptions;
    let credential: PublicKeyCredential;
    try {
      credential = (await navigator.credentials.create({
        publicKey: {
          ...options,
          extensions: {},
          challenge: toBytes(options.challenge),
          user: { ...options.user, id: toBytes(options.user.id) },
          excludeCredentials: descriptors(options.excludeCredentials),
        },
        signal: ending,
      })) as PublicKeyCredential;
    } catch (error) {
      // This device already holds a passkey of the person's.
      if (error instanceof DOMException && error.name === 'InvalidStateError')
        return { error: 'passkey-failed' };
      throw error;
    }
    const response = credential.response as AuthenticatorAttestationResponse;
    return (await post(verifyAction, {
      ...fields,
      credential: encodeCredential(credential, {
        attestationObject: toText(response.attestationObject),
        transports: response.getTransports?.() ?? [],
      }),
    })) as PasskeyResult<Done>;
  });
}

/** Options of {@link signInWithPasskey}. */
export type SignInWithPasskeyOptions = PasskeyActions & {
  /** `confirm` proves the present session again. Defaults to `sign-in`. */
  purpose?: 'sign-in' | 'confirm';
  /**
   * Offers passkeys in the autofill of an `<input autocomplete="username webauthn">` and waits for
   * the person to choose one, without a prompt. Answers `cancelled` at once when the browser has no
   * such autofill.
   */
  autofill?: boolean;
};

/** Signs a person in, or confirms who they are, with a passkey. */
export async function signInWithPasskey({
  optionsAction,
  verifyAction,
  purpose = 'sign-in',
  autofill = false,
  signal,
}: SignInWithPasskeyOptions): Promise<PasskeyResult> {
  return attempt(signal, async (ending) => {
    if (autofill && !(await globalThis.PublicKeyCredential?.isConditionalMediationAvailable?.()))
      return { status: 'cancelled' };
    for (;;) {
      const answer = await post(optionsAction, { purpose }, ending);
      if ('error' in answer) return answer as { error: string };
      const options = answer['options'] as RequestOptions;
      // Only the wait for autofill starts over. A cancelled prompt never comes back by itself.
      const stale = autofill ? AbortSignal.timeout(autofillRefresh) : undefined;
      let credential: PublicKeyCredential;
      try {
        credential = (await navigator.credentials.get({
          publicKey: {
            ...options,
            challenge: toBytes(options.challenge),
            allowCredentials: descriptors(options.allowCredentials),
          },
          signal: stale ? AbortSignal.any([ending, stale]) : ending,
          ...(autofill ? { mediation: 'conditional' } : {}),
        })) as PublicKeyCredential;
      } catch (error) {
        if (stale?.aborted && !ending.aborted) continue;
        throw error;
      }
      const response = credential.response as AuthenticatorAssertionResponse;
      return (await post(verifyAction, {
        purpose,
        credential: encodeCredential(credential, {
          authenticatorData: toText(response.authenticatorData),
          signature: toText(response.signature),
          userHandle: response.userHandle ? toText(response.userHandle) : undefined,
        }),
      })) as PasskeyResult;
    }
  });
}

/**
 * Makes a passkey for a new person with an invite code. Show `recoveryCode` until the person has
 * kept it: nothing returns it again. With `signedIn: false` they joined but have no session.
 */
export const joinWithPasskey = ({
  inviteCode,
  ...actions
}: PasskeyActions & {
  /** The invite code as the person typed it. */
  inviteCode: string;
}): Promise<PasskeyResult<{ recoveryCode: string; signedIn?: false }>> =>
  register(actions, { inviteCode });

/** Makes another passkey for the person who is signed in. */
export const addPasskey = (actions: PasskeyActions): Promise<PasskeyResult> =>
  register(actions, {});

/**
 * Tells the browser that a passkey was removed, so that it stops offering it. `id` is the
 * `PasskeySummary` id. It never throws: the passkey is removed whether or not the browser listens.
 */
export async function passkeyRemoved({
  relyingPartyId,
  id,
}: {
  /** The `id` of the service's relying party. */
  relyingPartyId: string;
  /** The id of the removed passkey. */
  id: string;
}): Promise<void> {
  const credentials = globalThis.PublicKeyCredential as unknown as
    { signalUnknownCredential?: (options: object) => Promise<void> } | undefined;
  try {
    await credentials?.signalUnknownCredential?.({ rpId: relyingPartyId, credentialId: id });
  } catch {
    // The browser goes on offering the passkey, and signing in with it is refused.
  }
}
