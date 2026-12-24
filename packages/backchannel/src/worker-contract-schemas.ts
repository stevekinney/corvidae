import { z } from 'zod';

/**
 * The version 1 Worker contract shapes. Every shape is closed: unknown keys are rejected, every
 * string and array has an explicit bound, and no position holds arbitrary JSON. This file imports
 * nothing but `zod`.
 *
 * @module worker-contract-schemas
 */

/** The only contract version this module parses. A different version is rejected, never guessed at. */
export const WORKER_CONTRACT_VERSION = 1;

const MAXIMUM_EPOCH_MILLISECONDS = 4_102_444_800_000;
const MAXIMUM_GENERATION = 2_147_483_647;
const MAXIMUM_CONCURRENCY = 1000;
const MAXIMUM_ACTIVITIES = 256;
const MAXIMUM_CONNECTIONS = 32;

/** Closed set of optional capabilities a Worker may declare and a control plane may grant. */
export const WORKER_CAPABILITIES = [
  'cancellation',
  'graceful-drain',
  'model-access',
  'harness-access',
] as const;

/** One optional capability from the closed version 1 vocabulary. */
export type WorkerCapability = (typeof WORKER_CAPABILITIES)[number];

const SECRET_PREFIX =
  /^(?:(?:sk|pk|rk)[-_]|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|xox[abprs]-|glpat-|AKIA|ASIA|eyJ)/;
const SECRET_SCHEME = /^(?:bearer|basic|token)\s/i;
const SECRET_JWT = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;
const SECRET_RUN = /[A-Za-z0-9+/_=-]{40,}/;

/**
 * A `Bearer`, `Basic` or `Token` scheme after other text. The lookahead leaves what follows
 * unconsumed, so a scheme word there is still read.
 */
const EMBEDDED_SCHEME = /(?<![A-Za-z0-9])(bearer|basic|token)\s+(?=([A-Za-z0-9._~+/=-]+))/gi;
/**
 * Six or more unbroken letters and digits holding both. `Basic` and `token` are ordinary words, so
 * a version or a model name after one (`17.8.0`, `gpt-4o-mini`) is not a credential.
 */
const MIXED_RUN = /(?<![A-Za-z0-9])(?=[A-Za-z0-9]{6})(?:[A-Za-z]+\d|\d+[A-Za-z])/;
/** The runs a token can sit in. Each is maximal, so reading them all stays linear. */
const TOKEN_RUN = /[A-Za-z0-9_-]+/g;
/** A path after other text, at the start of a word or after punctuation that opens a value. */
const EMBEDDED_PATH =
  /(?<=[\s=:,;|([{<"'`])(?:~(?:[A-Za-z_][\w.-]*)?\/|\.{1,2}\/|[A-Za-z]:\/)|(?<=[\s=,;|([{<>"'`])\/(?=[^\s/])/;
/**
 * A home directory after any separator, or after a flag (`-C/Users/alice`, `--cwd/Users/alice`). A
 * name before the `/` is a longer path or a Task Queue name (`team/home/alerts`). The bound on a
 * long flag's name keeps a long run of hyphens linear.
 */
const EMBEDDED_HOME =
  /(?:^|[^A-Za-z0-9._-]|(?<![A-Za-z0-9])(?:-[A-Za-z]|--[A-Za-z][A-Za-z-]{0,31}))\/(?:Users|home)\/(?=[^\s/])/;
/** What follows `sk`, `pk` or `rk` in a key its vendor marked. */
const VENDOR_MARKER = /ant-|proj-|svcacct-|admin-|or-v1-|live_|test_/y;

/** One `-` or `_` separated part of a run, with what surrounds it. */
type TokenSegment = Readonly<{
  text: string;
  previous: string;
  next: string;
  /** The length of everything after the part, without the separator that follows it. */
  restLength: number;
  restHasDigit: boolean;
  /** Whether a later part is 16 or more long. */
  restHasKeyLengthSegment: boolean;
  vendorMarkerFollows: boolean;
}>;

/**
 * The credential shapes read inside other text. A prefix alone is ordinary there (`keys/pk-import`,
 * `eu-rk-1`, `orders-sk-3f4e5d6c7b8a`), so what follows it must look like a key.
 */
const EMBEDDED_TOKEN_SHAPES: ReadonlyArray<(segment: TokenSegment) => boolean> = [
  ({ text }) => /^A[KS]IA[A-Z0-9]{16}/.test(text),
  ({ text }) => text.startsWith('eyJ') && text.length >= 16,
  (s) =>
    /^(?:sk|pk|rk)$/.test(s.text) &&
    (s.next.length >= 20 || (s.vendorMarkerFollows && s.restHasKeyLengthSegment)),
  ({ text, next }) => /^gh[pousr]$/.test(text) && next.length >= 16,
  ({ text, previous, next }) => text === 'pat' && previous === 'github' && next.length >= 16,
  (s) => /^xox[abprs]$/.test(s.text) && s.restHasDigit && s.restLength >= 10,
  ({ text, restLength }) => text === 'glpat' && restLength >= 16,
];

/**
 * Looks for a credential prefix after a `-` or `_` or at the start of a run. The run is read from
 * its end, so what follows each part is gathered in one pass.
 */
function runHoldsToken(run: string): boolean {
  const parts = run.split(/[-_]/);
  let restLength = 0;
  let restHasDigit = false;
  let restHasKeyLengthSegment = false;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const text = parts[index] ?? '';
    // Where the text after this part's separator starts.
    VENDOR_MARKER.lastIndex = run.length - restLength + 1;
    const segment: TokenSegment = {
      text,
      previous: parts[index - 1] ?? '',
      next: parts[index + 1] ?? '',
      restLength: Math.max(restLength - 1, 0),
      restHasDigit,
      restHasKeyLengthSegment,
      vendorMarkerFollows: VENDOR_MARKER.test(run),
    };
    if (EMBEDDED_TOKEN_SHAPES.some((matches) => matches(segment))) return true;
    restLength += text.length + 1;
    restHasDigit ||= /\d/.test(text);
    restHasKeyLengthSegment ||= text.length >= 16;
  }
  return false;
}

/** Reports whether a credential sits inside other text, where it starts at a boundary. */
function holdsEmbeddedSecret(value: string): boolean {
  for (const [, scheme = '', credential = ''] of value.matchAll(EMBEDDED_SCHEME)) {
    // `Bearer` is hardly ever ordinary text, so anything long enough after it counts.
    const isBearer = scheme.toLowerCase() === 'bearer';
    if (isBearer ? credential.length >= 6 : MIXED_RUN.test(credential)) return true;
  }
  for (const [run] of value.matchAll(TOKEN_RUN)) if (runHoldsToken(run)) return true;
  return false;
}

/** Reports whether a string has the shape of a credential, whatever field it sits in. */
function looksSecretShaped(value: string): boolean {
  return (
    SECRET_PREFIX.test(value) ||
    SECRET_SCHEME.test(value) ||
    SECRET_JWT.test(value) ||
    SECRET_RUN.test(value) ||
    value.includes('://') ||
    holdsEmbeddedSecret(value)
  );
}

function looksLikeLocalPath(value: string): boolean {
  return (
    value.startsWith('/') ||
    value.startsWith('~') ||
    value.startsWith('.') ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    value.includes('\\') ||
    value.includes('/..') ||
    EMBEDDED_PATH.test(value) ||
    EMBEDDED_HOME.test(value)
  );
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Refinement message the parser maps to `secret_shaped`; it is never emitted. */
export const SECRET = 'secret_shaped';
/** Refinement message the parser maps to `duplicate`; it is never emitted. */
export const DUPLICATE = 'duplicate';
/** Refinement message the parser maps to `local_path`; it is never emitted. */
export const LOCAL_PATH = 'local_path';

const identifierSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
  .refine((value) => !looksSecretShaped(value), { message: SECRET });

/**
 * Free text with explicit bounds. With `allowDigest`, a value that is exactly a `sha256:` digest
 * (the form `artifactDigest` accepts, checked by the same validator) skips the credential check,
 * because Weft assigns the artifact digest to the build identifier. Any other text keeps it.
 */
function textSchema(maximum: number, minimum = 1, allowDigest = false) {
  return z
    .string()
    .min(minimum)
    .max(maximum)
    .refine((value) => !hasControlCharacter(value), { message: 'invalid_value' })
    .refine(
      (value) =>
        (allowDigest && digestSchema.safeParse(value).success) || !looksSecretShaped(value),
      { message: SECRET },
    )
    .refine((value) => !looksLikeLocalPath(value), { message: LOCAL_PATH });
}

const activityNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*(?:[.:/][A-Za-z0-9_-]+)*$/)
  .refine((value) => !looksSecretShaped(value), { message: SECRET });

const digestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const timestampSchema = z.int().min(0).max(MAXIMUM_EPOCH_MILLISECONDS);
const generationSchema = z.int().min(1).max(MAXIMUM_GENERATION);
const concurrencySchema = z.int().min(1).max(MAXIMUM_CONCURRENCY);
const versionSchema = z.literal(WORKER_CONTRACT_VERSION);
const capabilitySchema = z.enum(WORKER_CAPABILITIES);

function unique<Item>(items: readonly Item[], key: (item: Item) => string): boolean {
  return new Set(items.map(key)).size === items.length;
}

function uniqueArray<Schema extends z.ZodType>(
  schema: Schema,
  maximum: number,
  key: (item: z.output<Schema>) => string,
  minimum = 0,
) {
  return z
    .array(schema)
    .min(minimum)
    .max(maximum)
    .refine((items) => unique(items, key), { message: DUPLICATE });
}

const engineSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('weft'),
    protocolVersion: z.int().min(1).max(1000),
    manifestDigest: digestSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('temporal'),
    namespace: textSchema(255),
    taskQueue: textSchema(255),
  }),
]);

const referenceSchema = z.strictObject({ scope: identifierSchema, id: identifierSchema });
const referenceKey = (reference: { scope: string; id: string }) =>
  JSON.stringify([reference.scope, reference.id]);

const connectionSchema = z.strictObject({
  kind: z.enum(['model', 'harness']),
  reference: referenceSchema,
  summary: z.strictObject({
    label: textSchema(128),
    availability: z.enum(['available', 'unavailable', 'unknown']),
  }),
});

const claimFields = {
  engine: engineSchema,
  runtime: z.strictObject({ name: textSchema(64), version: textSchema(64, 0) }),
  sdkVersion: textSchema(64),
  deployment: z.strictObject({
    name: textSchema(128),
    buildId: textSchema(128, 1, true),
    artifactDigest: digestSchema.optional(),
  }),
  activities: uniqueArray(activityNameSchema, MAXIMUM_ACTIVITIES, (name) => name, 1),
  concurrency: concurrencySchema,
  capabilities: uniqueArray(capabilitySchema, WORKER_CAPABILITIES.length, (name) => name),
  connections: uniqueArray(connectionSchema, MAXIMUM_CONNECTIONS, ({ kind, reference }) =>
    JSON.stringify([kind, reference.scope, reference.id]),
  ),
};

const grantSchema = z.strictObject({
  capability: capabilitySchema,
  decision: z.enum(['granted', 'denied']),
});
const grantsSchema = uniqueArray(
  grantSchema,
  WORKER_CAPABILITIES.length,
  ({ capability }) => capability,
);

const heartbeatPolicySchema = z.strictObject({
  intervalMilliseconds: z.int().min(1000).max(300_000),
  freshnessMilliseconds: z.int().min(1000).max(3_600_000),
});

/**
 * The Worker's registration request. Every field here is a claim by the Worker. The control plane
 * verifies or clamps each one and answers with the values it assigns.
 */
export const WorkerRegistrationRequestSchema = z.strictObject({
  version: versionSchema,
  kind: z.literal('worker-registration-request'),
  installationId: identifierSchema,
  bindingId: identifierSchema,
  workerId: identifierSchema,
  resumeGeneration: generationSchema.optional(),
  ...claimFields,
});

/** The control plane's answer. Scope, generation and heartbeat policy are server-assigned. */
export const WorkerRegistrationResponseSchema = z
  .discriminatedUnion('outcome', [
    z.strictObject({
      version: versionSchema,
      kind: z.literal('worker-registration-response'),
      outcome: z.literal('accepted'),
      registrationId: identifierSchema,
      scope: identifierSchema,
      generation: generationSchema,
      supersedesGeneration: generationSchema.optional(),
      acceptedActivities: uniqueArray(activityNameSchema, MAXIMUM_ACTIVITIES, (name) => name),
      concurrency: concurrencySchema,
      verifiedConnections: uniqueArray(referenceSchema, MAXIMUM_CONNECTIONS, referenceKey),
      capabilityGrants: grantsSchema,
      heartbeat: heartbeatPolicySchema,
      registeredAt: timestampSchema,
    }),
    z.strictObject({
      version: versionSchema,
      kind: z.literal('worker-registration-response'),
      outcome: z.literal('rejected'),
      code: z.enum([
        'unsupported_version',
        'invalid_registration',
        'binding_not_permitted',
        'generation_conflict',
      ]),
    }),
  ])
  .refine(
    (response) =>
      response.outcome === 'rejected' ||
      response.supersedesGeneration === undefined ||
      response.supersedesGeneration < response.generation,
    { message: 'invalid_value' },
  );

/**
 * A liveness report. It names a registration the server assigned and carries no scope, capability,
 * activity or concurrency field, so it cannot claim another scope or widen a grant.
 */
export const WorkerHeartbeatSchema = z.strictObject({
  version: versionSchema,
  kind: z.literal('worker-heartbeat'),
  registrationId: identifierSchema,
  generation: generationSchema,
  sequence: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  state: z.enum(['ready', 'busy', 'draining']),
  inFlight: z.int().min(0).max(MAXIMUM_CONCURRENCY),
});

const heartbeatRejectionSchema = z.enum([
  'wrong_registration',
  'stale_generation',
  'unknown_generation',
  'not_active',
  'stale_sequence',
]);

/** The control plane's answer to a heartbeat. `lastSeenAt` is the server's clock, not the Worker's. */
export const WorkerHeartbeatResponseSchema = z.discriminatedUnion('outcome', [
  z.strictObject({
    version: versionSchema,
    kind: z.literal('worker-heartbeat-response'),
    outcome: z.literal('accepted'),
    sequence: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
    lastSeenAt: timestampSchema,
  }),
  z.strictObject({
    version: versionSchema,
    kind: z.literal('worker-heartbeat-response'),
    outcome: z.literal('rejected'),
    code: heartbeatRejectionSchema,
  }),
]);

/**
 * The control plane's record of one registered Worker generation. Server-owned fields (`scope`,
 * `registeredAt`, `lastSeenAt`, `lastSequence`, `lifecycle`, `grants`, `accepted`) are separate
 * from the Worker's `claims`, which stay advisory. A scheduler reads `accepted`, never `claims`:
 * the accepted activities are a subset of the claimed ones, and the accepted concurrency never
 * exceeds the claim.
 */
export const WorkerSessionRecordSchema = z
  .strictObject({
    version: versionSchema,
    kind: z.literal('worker-session-record'),
    scope: identifierSchema,
    installationId: identifierSchema,
    bindingId: identifierSchema,
    registrationId: identifierSchema,
    workerId: identifierSchema,
    generation: generationSchema,
    lifecycle: z.enum(['active', 'draining', 'superseded', 'removed']),
    registeredAt: timestampSchema,
    lastSeenAt: timestampSchema,
    lastSequence: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    lastObserved: z
      .strictObject({
        state: z.enum(['ready', 'busy', 'draining']),
        inFlight: z.int().min(0).max(MAXIMUM_CONCURRENCY),
      })
      .optional(),
    heartbeat: heartbeatPolicySchema,
    grants: grantsSchema,
    accepted: z.strictObject({
      activities: uniqueArray(activityNameSchema, MAXIMUM_ACTIVITIES, (name) => name),
      concurrency: concurrencySchema,
      verifiedConnections: uniqueArray(referenceSchema, MAXIMUM_CONNECTIONS, referenceKey),
    }),
    claims: z.strictObject(claimFields),
  })
  .refine((record) => record.lastSeenAt >= record.registeredAt, { message: 'invalid_value' })
  .refine(
    ({ accepted, claims }) => {
      const claimed = new Set(claims.activities);
      return accepted.activities.every((name) => claimed.has(name));
    },
    { message: 'invalid_value', path: ['accepted', 'activities'] },
  )
  .refine(({ accepted, claims }) => accepted.concurrency <= claims.concurrency, {
    message: 'invalid_value',
    path: ['accepted', 'concurrency'],
  })
  .refine(
    ({ accepted, claims }) => {
      const claimed = new Set(claims.connections.map(({ reference }) => referenceKey(reference)));
      return accepted.verifiedConnections.every((reference) =>
        claimed.has(referenceKey(reference)),
      );
    },
    { message: 'invalid_value', path: ['accepted', 'verifiedConnections'] },
  );

/** One control-plane decision about one capability. Absence of a decision is not a grant. */
export type WorkerCapabilityGrant = z.infer<typeof grantSchema>;
/** A validated registration request. */
export type WorkerRegistrationRequest = z.infer<typeof WorkerRegistrationRequestSchema>;
/** A validated registration response, accepted or rejected. */
export type WorkerRegistrationResponse = z.infer<typeof WorkerRegistrationResponseSchema>;
/** A validated heartbeat. */
export type WorkerHeartbeat = z.infer<typeof WorkerHeartbeatSchema>;
/** A validated heartbeat response, accepted or rejected. */
export type WorkerHeartbeatResponse = z.infer<typeof WorkerHeartbeatResponseSchema>;
/** A validated control-plane record of one Worker generation. */
export type WorkerSessionRecord = z.infer<typeof WorkerSessionRecordSchema>;
/** Why a heartbeat was refused. */
export type WorkerHeartbeatRejection = z.infer<typeof heartbeatRejectionSchema>;
