import type { Principal, VerifiedGrant } from '../http.ts';
export { OAuthStore, type OAuthGrant } from '../oauth-store.ts';
export {
  createDnsOverHttpsLookup,
  type DnsOverHttpsLookupOptions,
} from './dns-over-https-lookup.ts';
export { hostedOAuth } from './issuer.ts';
export type { DnsLookupAllFunction } from './safe-public-https-fetch.ts';

/** Configure a resource to advertise and verify an external authorization server. */
export function externalOAuth<T extends Principal>(authority: {
  issuer: string;
  verifyAccessToken(token: string): Promise<VerifiedGrant | null>;
  resolvePrincipal(grant: VerifiedGrant): Promise<T | null>;
  subscribeGrantRevocation?(grantId: string, listener: () => void): () => void;
}): typeof authority {
  return authority;
}

export {
  createOAuthAdmission,
  type OAuthAdmission,
  type OAuthAdmissionCategory,
  type OAuthAdmissionOptions,
} from './admission.ts';

export type { OAuthCleanupOptions, OAuthCleanupResult } from '../oauth-cleanup.ts';
