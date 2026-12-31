/**
 * An authenticator in software: it makes passkeys and signs with them, right or wrong in one named
 * way. It uses only Web Crypto, so the same cases run in workerd and under Bun.
 */
const encoder = new TextEncoder();

/** The authenticator's kind, as `authenticatorId` shows it. */
export const AUTHENTICATOR_ID = '01020304-0506-0708-090a-0b0c0d0e0f10';

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const fromBase64Url = (text: string) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (character) =>
    character.charCodeAt(0),
  );
const sha256 = async (bytes: Uint8Array<ArrayBuffer>) =>
  new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));

function concatenate(...parts: (Uint8Array | number[])[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(parts.flatMap((part) => [...part]));
}

/** One CBOR value: the integers, bytes, text and maps an attestation holds. */
function cbor(value: number | string | Uint8Array | Map<number | string, unknown>): Uint8Array {
  const head = (major: number, size: number) => {
    if (size < 24) return [(major << 5) | size];
    if (size < 256) return [(major << 5) | 24, size];
    return [(major << 5) | 25, size >> 8, size & 255];
  };
  if (typeof value === 'number')
    return concatenate(value < 0 ? head(1, -1 - value) : head(0, value));
  if (typeof value === 'string')
    return concatenate(head(3, encoder.encode(value).length), encoder.encode(value));
  if (value instanceof Uint8Array) return concatenate(head(2, value.length), value);
  return concatenate(
    head(5, value.size),
    ...[...value].flatMap(([key, item]) => [cbor(key), cbor(item as Parameters<typeof cbor>[0])]),
  );
}

/** An ECDSA signature as authenticators send it: DER, not the two joined numbers of Web Crypto. */
function derSignature(raw: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
    const trimmed = bytes.slice(start);
    const positive = trimmed[0]! > 127 ? concatenate([0], trimmed) : trimmed;
    return concatenate([2, positive.length], positive);
  };
  const body = concatenate(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concatenate([48, body.length], body);
}

const algorithms = {
  ES256: {
    generate: { name: 'ECDSA', namedCurve: 'P-256' },
    sign: { name: 'ECDSA', hash: 'SHA-256' },
  },
  RS256: {
    generate: {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    sign: { name: 'RSASSA-PKCS1-v1_5' },
  },
} as const;

/** The key as WebAuthn carries it. */
async function coseKey(algorithm: keyof typeof algorithms, key: CryptoKey): Promise<Uint8Array> {
  const { x, y, n, e } = await crypto.subtle.exportKey('jwk', key);
  return cbor(
    new Map<number, unknown>(
      algorithm === 'ES256'
        ? [
            [1, 2],
            [3, -7],
            [-1, 1],
            [-2, fromBase64Url(x!)],
            [-3, fromBase64Url(y!)],
          ]
        : [
            [1, 3],
            [3, -257],
            [-1, fromBase64Url(n!)],
            [-2, fromBase64Url(e!)],
          ],
    ),
  );
}

/** What one response says, and what it can get wrong. */
export type Ceremony = {
  challenge: string;
  origin: string;
  relyingPartyId: string;
  /** `false` leaves out the user verification flag. */
  verified?: boolean;
  /** The sign count to send. Defaults to 0, which a synced passkey always sends. */
  signCount?: number;
  /** `true` signs something else. For a registration it needs `selfAttested`. */
  wrongSignature?: boolean;
  /** `true` signs the registration with the new key, the only kind that carries a signature. */
  selfAttested?: boolean;
};

/** A passkey the authenticator holds. */
export type SoftwarePasskey = Awaited<ReturnType<typeof createSoftwarePasskey>>;

/** Makes a passkey. It answers a registration with `register` and a sign-in with `sign`. */
export async function createSoftwarePasskey(
  algorithm: keyof typeof algorithms = 'ES256',
  { synced = true, idBytes = 32 }: { synced?: boolean; idBytes?: number } = {},
) {
  const keys = await crypto.subtle.generateKey(algorithms[algorithm].generate, true, [
    'sign',
    'verify',
  ]);
  const credentialId = crypto.getRandomValues(new Uint8Array(idBytes));
  const id = base64Url(credentialId);
  let userHandle = '';

  const clientData = (type: string, { challenge, origin }: Ceremony) =>
    encoder.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const authenticatorData = async (ceremony: Ceremony, attested?: Uint8Array) => {
    const { relyingPartyId, verified = true, signCount = 0 } = ceremony;
    const flags = 1 | (verified ? 4 : 0) | (synced ? 8 | 16 : 0) | (attested ? 64 : 0);
    const count = new Uint8Array(4);
    new DataView(count.buffer).setUint32(0, signCount);
    return concatenate(
      await sha256(encoder.encode(relyingPartyId)),
      [flags],
      count,
      attested ?? [],
    );
  };
  const signature = async (data: Uint8Array, clientDataJson: Uint8Array<ArrayBuffer>) => {
    const signed = concatenate(data, await sha256(clientDataJson));
    const raw = new Uint8Array(
      await crypto.subtle.sign(algorithms[algorithm].sign, keys.privateKey, signed),
    );
    return algorithm === 'ES256' ? derSignature(raw) : raw;
  };
  const credential = <Response>(response: Response) => ({
    id,
    rawId: id,
    type: 'public-key' as const,
    clientExtensionResults: {},
    response,
  });

  return {
    id,
    /** Answers registration options. The authenticator keeps the user handle, as a real one does. */
    async register(ceremony: Ceremony, handle: string) {
      userHandle = handle;
      const clientDataJson = clientData('webauthn.create', ceremony);
      const data = await authenticatorData(
        ceremony,
        concatenate(
          fromBase64Url('AQIDBAUGBwgJCgsMDQ4PEA'),
          [credentialId.length >> 8, credentialId.length & 255],
          credentialId,
          await coseKey(algorithm, keys.publicKey),
        ),
      );
      const { selfAttested = false, wrongSignature = false } = ceremony;
      const statement = selfAttested
        ? new Map<string, unknown>([
            ['alg', algorithm === 'ES256' ? -7 : -257],
            [
              'sig',
              await signature(data, wrongSignature ? encoder.encode('else') : clientDataJson),
            ],
          ])
        : new Map<string, unknown>();
      return credential({
        clientDataJSON: base64Url(clientDataJson),
        attestationObject: base64Url(
          cbor(
            new Map<string, unknown>([
              ['fmt', selfAttested ? 'packed' : 'none'],
              ['attStmt', statement],
              ['authData', data],
            ]),
          ),
        ),
        transports: ['internal', 'hybrid'],
      });
    },
    /** Answers sign-in options. */
    async sign(ceremony: Ceremony) {
      const clientDataJson = clientData('webauthn.get', ceremony);
      const data = await authenticatorData(ceremony);
      return credential({
        clientDataJSON: base64Url(clientDataJson),
        authenticatorData: base64Url(data),
        signature: base64Url(
          await signature(
            data,
            ceremony.wrongSignature ? encoder.encode('something else') : clientDataJson,
          ),
        ),
        userHandle,
      });
    },
  };
}
