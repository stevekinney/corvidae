import {
  observeAdmissionStore,
  type AdmissionFailureObserver,
  type AdmissionStore,
} from '../admission-store.ts';

/** OAuth request categories, kept distinct even when their budgets match. */
export type OAuthAdmissionCategory =
  'authorize' | 'register' | 'tokenNetwork' | 'tokenClient' | 'revoke';

/** Shared state and explicit budgets for hosted OAuth endpoints. */
export type OAuthAdmissionOptions = {
  /** Atomic state shared with protected-resource admission. */
  store: AdmissionStore;
  /** Report failed state operations without raw errors or credentials. */
  onStoreFailure: AdmissionFailureObserver;
  /** Distinct policy namespace shared across hosts. */
  namespace: string;
  /** Resolve a trusted network identity; never use unchecked forwarding headers. */
  clientKey(request: Request): string;
  /** Independent sliding windows; tokenClient is applied inside the token parser. */
  categories: Record<
    OAuthAdmissionCategory,
    { maximumRequests: number; windowMilliseconds: number }
  >;
};

/** Hosted issuer admission seam. */
export interface OAuthAdmission {
  /** Consume a network or client budget, returning a refusal or null. */
  check(
    category: OAuthAdmissionCategory,
    request: Request,
    clientId?: string,
  ): Promise<Response | null>;
}

/** Build atomic OAuth endpoint budgets without moving form parsing into the host. */
export function createOAuthAdmission(configuration: OAuthAdmissionOptions): OAuthAdmission {
  const categories = Object.fromEntries(
    Object.entries(configuration.categories).map(([category, limits]) => [category, { ...limits }]),
  ) as OAuthAdmissionOptions['categories'];
  const namespace = configuration.namespace;
  const clientKey = configuration.clientKey.bind(configuration);
  const store = observeAdmissionStore(configuration.store, configuration.onStoreFailure);
  if (
    typeof namespace !== 'string' ||
    !namespace ||
    typeof configuration.clientKey !== 'function' ||
    typeof configuration.onStoreFailure !== 'function'
  )
    throw new TypeError('Invalid admission namespace');
  for (const category of [
    'authorize',
    'register',
    'tokenNetwork',
    'tokenClient',
    'revoke',
  ] as const) {
    const limits = categories[category];
    if (
      !limits ||
      !Number.isSafeInteger(limits.maximumRequests) ||
      limits.maximumRequests <= 0 ||
      !Number.isSafeInteger(limits.windowMilliseconds) ||
      limits.windowMilliseconds <= 0
    )
      throw new TypeError('Invalid OAuth admission limits');
  }
  return {
    async check(category, request, clientId) {
      const limits = categories[category];
      const identity = category === 'tokenClient' ? clientId : clientKey(request);
      if (!identity) return new Response(null, { status: 400 });
      const retry = await store.consume(
        JSON.stringify([namespace, 'oauth', category, identity]),
        limits.maximumRequests,
        limits.windowMilliseconds,
      );
      return retry === 0
        ? null
        : new Response(null, {
            status: 429,
            headers: { 'retry-after': String(Math.max(1, Math.ceil(retry / 1000))) },
          });
    },
  };
}
