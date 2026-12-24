import { ChatgptSignInError } from './errors.ts';
import type { CredentialRecord, HostRecord, RenewalClaim, StoredTokens } from './types.ts';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function malformed(): ChatgptSignInError {
  return new ChatgptSignInError('record_malformed', 'The stored credential record is malformed.');
}

function unsupported(): ChatgptSignInError {
  return new ChatgptSignInError(
    'record_version_unsupported',
    'The stored credential record has a version this package does not read.',
  );
}

function parseTokens(value: unknown): StoredTokens | null {
  if (value === null) return null;
  if (
    !isObject(value) ||
    !text(value['accessToken']) ||
    !text(value['refreshToken']) ||
    typeof value['expiresAt'] !== 'number' ||
    !Number.isFinite(value['expiresAt'])
  )
    throw malformed();
  return {
    accessToken: value['accessToken'],
    refreshToken: value['refreshToken'],
    expiresAt: value['expiresAt'],
  };
}

/** Validates a stored value as a version 1 credential record, or throws a typed error. */
export function parseCredentialRecord(value: unknown): CredentialRecord {
  if (!isObject(value)) throw malformed();
  if (value['version'] !== 1)
    throw typeof value['version'] === 'number' ? unsupported() : malformed();
  const scopes = value['scopes'];
  if (
    !text(value['clientId']) ||
    !text(value['hostId']) ||
    !text(value['issuer']) ||
    !text(value['subject']) ||
    !text(value['idToken']) ||
    !text(value['tokenType']) ||
    !Array.isArray(scopes) ||
    !scopes.every((scope) => typeof scope === 'string') ||
    typeof value['savedAt'] !== 'number' ||
    !('tokens' in value)
  )
    throw malformed();
  const email = value['email'];
  if (email !== undefined && typeof email !== 'string') throw malformed();
  const earliest = value['earliestRefreshAt'];
  if (earliest !== undefined && typeof earliest !== 'number') throw malformed();
  const record: CredentialRecord = {
    version: 1,
    clientId: value['clientId'],
    hostId: value['hostId'],
    issuer: value['issuer'],
    subject: value['subject'],
    idToken: value['idToken'],
    tokenType: value['tokenType'],
    scopes: scopes,
    tokens: parseTokens(value['tokens']),
    savedAt: value['savedAt'],
  };
  if (email !== undefined) record.email = email;
  if (earliest !== undefined) record.earliestRefreshAt = earliest;
  return record;
}

function isClaim(value: unknown): value is RenewalClaim {
  return (
    isObject(value) &&
    text(value['holder']) &&
    Array.isArray(value['tokens']) &&
    value['tokens'].every(text) &&
    typeof value['until'] === 'number' &&
    Number.isFinite(value['until']) &&
    (value['spent'] === undefined || typeof value['spent'] === 'boolean')
  );
}

/**
 * The claims that can be read. One that cannot is left out rather than refused: replacing the host
 * record over it would change the host identifier.
 */
function parseRenewals(value: unknown): Record<string, RenewalClaim> | undefined {
  if (!isObject(value)) return undefined;
  const claims = Object.entries(value).filter((entry): entry is [string, RenewalClaim] =>
    isClaim(entry[1]),
  );
  return claims.length === 0 ? undefined : Object.fromEntries(claims);
}

export function parseHostRecord(value: unknown): HostRecord {
  if (!isObject(value)) throw malformed();
  if (value['version'] !== 1)
    throw typeof value['version'] === 'number' ? unsupported() : malformed();
  const unclaimed = value['unclaimedClientId'];
  if (!text(value['hostId']) || (unclaimed !== undefined && !text(unclaimed))) throw malformed();
  const record: HostRecord = { version: 1, hostId: value['hostId'] };
  if (unclaimed !== undefined) record.unclaimedClientId = unclaimed;
  const renewals = parseRenewals(value['renewals']);
  if (renewals !== undefined) record.renewals = renewals;
  return record;
}
