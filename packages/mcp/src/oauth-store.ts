import {
  sha256Base64UrlSync,
  sha256HexSync,
  timingSafeEqualText,
} from '@lostgradient/cryptography';
import {
  storageConditionalBatch,
  type BatchOperation,
  type ConditionalBatchCondition,
  type Storage,
} from '@lostgradient/storage';
import {
  purgeExpiredOAuthRecords,
  type OAuthCleanupOptions,
  type OAuthCleanupResult,
} from './oauth-cleanup.ts';

type Consent = {
  issuer: string;
  client: string;
  redirect: string;
  csrf: string;
  binding: string;
  subject: string;
  challenge: string;
  expiresAt: number;
  tenant: string;
  resource: string;
  scopes: string[];
  state: string;
};
type ConsentBinding = Pick<Consent, 'issuer' | 'client' | 'csrf' | 'binding' | 'subject'>;
type Approval = {
  grantId: string;
  code: string;
  tenant: string;
  subject: string;
  resource: string;
  scopes: string[];
};
export type OAuthGrant = Omit<Approval, 'code'> & {
  issuer: string;
  client: string;
  active: boolean;
  approvedAt: number | null;
  /**
   * Epoch milliseconds of the last accepted access token, or null when never used. Stored under a
   * separate key so recording a use never changes the grant record's bytes.
   */
  lastUsedAt: number | null;
};
type Grant = OAuthGrant;
type StoredGrant = Omit<OAuthGrant, 'lastUsedAt'>;
type Code = {
  grantId: string;
  client: string;
  redirect: string;
  challenge: string;
  expiresAt: number;
};
type Exchange = {
  issuer: string;
  code: string;
  client: string;
  redirect: string;
  resource: string;
  verifier: string;
  access: string;
  refresh: string | null;
  accessExpiresAt: number;
  refreshExpiresAt: number;
};
type Credential = {
  grantId: string;
  expiresAt: number;
  scopes: string[];
  spent: boolean;
  accessKey: string;
};
type Rotation = {
  issuer: string;
  refresh: string;
  client: string;
  resource: string;
  access: string;
  nextRefresh: string;
  accessExpiresAt: number;
  refreshExpiresAt: number;
  scopes: string[];
};
export type OAuthClient = {
  issuer: string;
  clientId: string;
  name: string;
  redirectUris: string[];
  grantTypes: string[];
  authentication: 'none' | 'client_secret_post';
  secretHash: string | null;
  secretExpiresAt: number | null;
};
/** What a device authorization request asked for (RFC 8628). */
type DeviceCodeRequest = {
  issuer: string;
  client: string;
  resource: string;
  scopes: string[];
  /** The request named no scope, so approval narrows these to what the member delegates. */
  defaulted: boolean;
  harness: string | null;
  host: string | null;
  expiresAt: number;
  /** Seconds a client waits between polls; each early poll adds five. */
  interval: number;
};
type DeviceCode = DeviceCodeRequest & {
  status: 'pending' | 'approved' | 'denied';
  grantId: string | null;
  polledAt: number | null;
  /** Storage key of the user-code record pointing here, so an exchange deletes both. */
  userCodeKey: string;
};
type DeviceCodeServer = Pick<DeviceCodeRequest, 'issuer' | 'resource'>;
type DeviceApproval = DeviceCodeServer & {
  grantId: string;
  subject: string;
  tenant: string;
  scopes: string[];
};
type DeviceExchange = DeviceCodeServer &
  Pick<Exchange, 'client' | 'access' | 'refresh' | 'accessExpiresAt' | 'refreshExpiresAt'> & {
    deviceCode: string;
  };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const encode = (value: unknown) => encoder.encode(JSON.stringify(value));
const key = (kind: string, value: string) => `oauth:${kind}:${sha256HexSync(value)}`;
const equal = (left: string, right: string) => timingSafeEqualText(left, right);
/**
 * A typed user code without its spaces and hyphens, upper-cased, or null when it holds anything
 * else. ASCII only, so upper-casing never folds another letter into the code.
 */
function userCodeKey(userCode: string): string | null {
  const compact = userCode.replaceAll(/[ -]/g, '');
  return /^[A-Za-z0-9]+$/.test(compact) ? key('user-code', compact.toUpperCase()) : null;
}
/** The access token record and, when there is one, the refresh token record. */
function credentialWrites(
  grant: { grantId: string; scopes: string[] },
  input: Pick<Exchange, 'access' | 'refresh' | 'accessExpiresAt' | 'refreshExpiresAt'>,
) {
  const accessKey = key('access', input.access);
  const refreshKey = input.refresh === null ? null : key('refresh', input.refresh);
  const credential: Credential = {
    grantId: grant.grantId,
    expiresAt: input.accessExpiresAt,
    scopes: grant.scopes,
    spent: false,
    accessKey,
  };
  const entries = [
    { key: accessKey, value: encode(credential) },
    ...(refreshKey
      ? [{ key: refreshKey, value: encode({ ...credential, expiresAt: input.refreshExpiresAt }) }]
      : []),
  ];
  return {
    conditions: entries.map((entry) => ({ key: entry.key, expectedValue: null })),
    operations: entries.map((entry) => ({ type: 'put' as const, ...entry })),
  };
}
/** Deletes the inactive grant of an approval this record names but never finished. */
const abandonedGrant = (record: DeviceCode): BatchOperation[] =>
  record.grantId ? [{ type: 'delete', key: key('grant', record.grantId) }] : [];
function hasLiveLifetimes(
  input: Pick<Exchange, 'refresh' | 'accessExpiresAt' | 'refreshExpiresAt'>,
): boolean {
  const live = (expiresAt: number) => Number.isFinite(expiresAt) && expiresAt > Date.now();
  return live(input.accessExpiresAt) && (input.refresh === null || live(input.refreshExpiresAt));
}

export class OAuthStore {
  constructor(private readonly storage: Storage) {
    const capabilities = storage.capabilities();
    if (
      capabilities.readAfterWrite !== 'linearizable' ||
      !capabilities.conditionalBatch ||
      typeof storage.conditionalBatch !== 'function'
    ) {
      throw new Error('OAuth storage requires linearizable reads and conditional batches');
    }
  }

  /** Delete one bounded page of expired transient records; active refresh-family replay evidence is retained. */
  async purgeExpired(options: OAuthCleanupOptions): Promise<OAuthCleanupResult> {
    return purgeExpiredOAuthRecords(this.storage, options);
  }

  usesStorage(storage: Storage): boolean {
    return this.storage === storage;
  }

  async registerClient(client: OAuthClient): Promise<boolean> {
    const clientKey = key('client', client.clientId);
    return storageConditionalBatch(
      this.storage,
      [{ key: clientKey, expectedValue: null }],
      [{ type: 'put', key: clientKey, value: encode(client) }],
    );
  }

  async getClient(id: string): Promise<OAuthClient | null> {
    const value = await this.storage.get(key('client', id));
    return value ? (JSON.parse(decoder.decode(value)) as OAuthClient) : null;
  }

  async createConsent(id: string, consent: Consent): Promise<boolean> {
    const consentKey = key('consent', id);
    return storageConditionalBatch(
      this.storage,
      [{ key: consentKey, expectedValue: null }],
      [
        {
          type: 'put',
          key: consentKey,
          value: encode({
            ...consent,
            csrf: key('csrf', consent.csrf),
            binding: key('binding', consent.binding),
          }),
        },
      ],
    );
  }

  async getConsent(id: string, binding: ConsentBinding): Promise<Consent | null> {
    const value = await this.storage.get(key('consent', id));
    if (!value) return null;
    const consent = JSON.parse(decoder.decode(value)) as Consent;
    return this.matchesConsent(consent, binding) ? consent : null;
  }

  async denyConsent(id: string, binding: ConsentBinding): Promise<boolean> {
    binding = { ...binding };
    const consentKey = key('consent', id);
    const value = await this.storage.get(consentKey);
    if (!value || !this.matchesConsent(JSON.parse(decoder.decode(value)) as Consent, binding))
      return false;
    return storageConditionalBatch(
      this.storage,
      [{ key: consentKey, expectedValue: value }],
      [{ type: 'delete', key: consentKey }],
    );
  }

  private matchesConsent(consent: Consent, binding: ConsentBinding): boolean {
    return (
      consent.expiresAt > Date.now() &&
      consent.issuer === binding.issuer &&
      consent.client === binding.client &&
      consent.subject === binding.subject &&
      equal(consent.binding, key('binding', binding.binding)) &&
      equal(consent.csrf, key('csrf', binding.csrf))
    );
  }

  /**
   * Consumes a consent and writes its code and an inactive grant. Nothing can be redeemed until
   * {@link OAuthStore.activateGrant}, which the caller runs after looking the session up again.
   */
  async approveConsent(id: string, binding: ConsentBinding, approval: Approval): Promise<boolean> {
    binding = { ...binding };
    approval = { ...approval, scopes: [...approval.scopes] };
    const consentKey = key('consent', id);
    const value = await this.storage.get(consentKey);
    if (!value) return false;
    const consent = JSON.parse(decoder.decode(value)) as Consent;
    if (
      !this.matchesConsent(consent, binding) ||
      approval.subject !== consent.subject ||
      approval.tenant !== consent.tenant ||
      approval.resource !== consent.resource ||
      approval.scopes.length !== consent.scopes.length ||
      approval.scopes.some((scope, index) => scope !== consent.scopes[index])
    )
      return false;
    const grantKey = key('grant', approval.grantId);
    const codeKey = key('code', approval.code);
    const { code: _code, ...authority } = approval;
    const grant: StoredGrant = {
      ...authority,
      issuer: consent.issuer,
      client: binding.client,
      active: false,
      approvedAt: Date.now(),
    };
    const code: Code = {
      grantId: approval.grantId,
      client: binding.client,
      redirect: consent.redirect,
      challenge: consent.challenge,
      expiresAt: consent.expiresAt,
    };
    return storageConditionalBatch(
      this.storage,
      [
        { key: consentKey, expectedValue: value },
        { key: grantKey, expectedValue: null },
        { key: codeKey, expectedValue: null },
      ],
      [
        { type: 'delete', key: consentKey },
        { type: 'put', key: grantKey, value: encode(grant) },
        { type: 'put', key: codeKey, value: encode(code) },
      ],
    );
  }

  /** Makes an approved consent's grant active. `false` when the grant is gone. */
  async activateGrant(grantId: string): Promise<boolean> {
    const grantKey = key('grant', grantId);
    for (;;) {
      const value = await this.storage.get(grantKey);
      if (!value) return false;
      const grant = JSON.parse(decoder.decode(value)) as StoredGrant;
      if (grant.active) return true;
      try {
        if (
          await storageConditionalBatch(
            this.storage,
            [{ key: grantKey, expectedValue: value }],
            [{ type: 'put', key: grantKey, value: encode({ ...grant, active: true }) }],
          )
        )
          return true;
      } catch (error) {
        // The write may have landed, so ask what is there.
        const current = await this.getGrant(grantId);
        if (current?.active) return true;
        throw error;
      }
    }
  }

  /** Removes what an abandoned consent approval wrote. */
  async discardConsentApproval(grantId: string, code: string): Promise<void> {
    await this.storage.batch([
      { type: 'delete', key: key('grant', grantId) },
      { type: 'delete', key: key('code', code) },
    ]);
  }

  async getGrant(id: string): Promise<Grant | null> {
    const value = await this.storage.get(key('grant', id));
    if (!value) return null;
    const grant = JSON.parse(decoder.decode(value)) as StoredGrant;
    return {
      ...grant,
      approvedAt: grant.approvedAt ?? null,
      lastUsedAt: await this.readLastUsed(id),
    };
  }

  async listGrants(identity: {
    issuer: string;
    tenant: string;
    subject: string;
  }): Promise<OAuthGrant[]> {
    identity = { ...identity };
    const grants: OAuthGrant[] = [];
    for await (const [, value] of this.storage.scan('oauth:grant:')) {
      const grant = JSON.parse(decoder.decode(value)) as StoredGrant;
      if (
        grant.active &&
        grant.issuer === identity.issuer &&
        grant.tenant === identity.tenant &&
        grant.subject === identity.subject
      )
        grants.push({
          ...grant,
          approvedAt: grant.approvedAt ?? null,
          lastUsedAt: await this.readLastUsed(grant.grantId),
        });
    }
    return grants;
  }

  private async readLastUsed(grantId: string): Promise<number | null> {
    // Last use is telemetry: an unreadable or malformed record reads as never used and must not
    // fail token verification, rotation or the inventory.
    try {
      const bytes = await this.storage.get(key('grant-use', grantId));
      if (!bytes) return null;
      const lastUsedAt = (JSON.parse(decoder.decode(bytes)) as { lastUsedAt?: unknown }).lastUsedAt;
      return Number.isFinite(lastUsedAt) ? (lastUsedAt as number) : null;
    } catch {
      return null;
    }
  }

  /**
   * Records that a grant's access token was accepted at `now`, under its own key so the grant
   * record never changes. Writes at most once per `windowMs` per grant, skips an inactive grant,
   * and returns whether it wrote. The write is conditioned on the grant record too, so a
   * revocation that lands between the read and the write leaves no record behind it.
   */
  async recordGrantUse(id: string, now: number, windowMs: number): Promise<boolean> {
    const grantKey = key('grant', id);
    const useKey = key('grant-use', id);
    for (;;) {
      const grantBytes = await this.storage.get(grantKey);
      if (!grantBytes || !(JSON.parse(decoder.decode(grantBytes)) as StoredGrant).active)
        return false;
      const value = await this.storage.get(useKey);
      const previous = value
        ? (JSON.parse(decoder.decode(value)) as { lastUsedAt?: unknown }).lastUsedAt
        : null;
      if (Number.isFinite(previous) && now - (previous as number) < windowMs) return false;
      if (
        await storageConditionalBatch(
          this.storage,
          [
            { key: grantKey, expectedValue: grantBytes },
            { key: useKey, expectedValue: value },
          ],
          [{ type: 'put', key: useKey, value: encode({ lastUsedAt: now }) }],
        )
      )
        return true;
    }
  }

  async revokeOwnedGrant(
    id: string,
    identity: { issuer: string; tenant: string; subject: string },
  ): Promise<boolean> {
    identity = { ...identity };
    const grantKey = key('grant', id);
    for (;;) {
      const value = await this.storage.get(grantKey);
      if (!value) return false;
      const grant = JSON.parse(decoder.decode(value)) as OAuthGrant;
      if (
        grant.issuer !== identity.issuer ||
        grant.tenant !== identity.tenant ||
        grant.subject !== identity.subject
      )
        return false;
      if (!grant.active) return true;
      if (
        await storageConditionalBatch(
          this.storage,
          [{ key: grantKey, expectedValue: value }],
          [
            { type: 'put', key: grantKey, value: encode({ ...grant, active: false }) },
            { type: 'delete', key: key('grant-use', id) },
          ],
        )
      )
        return true;
    }
  }

  async getCode(id: string): Promise<Code | null> {
    const value = await this.storage.get(key('code', id));
    return value ? (JSON.parse(decoder.decode(value)) as Code) : null;
  }

  async exchange(input: Exchange): Promise<boolean> {
    input = { ...input };
    const codeKey = key('code', input.code);
    const codeBytes = await this.storage.get(codeKey);
    if (!codeBytes) return false;
    const code = JSON.parse(decoder.decode(codeBytes)) as Code;
    if (
      code.client !== input.client ||
      code.redirect !== input.redirect ||
      code.expiresAt <= Date.now() ||
      !hasLiveLifetimes(input) ||
      !/^[A-Za-z0-9._~-]{43,128}$/.test(input.verifier) ||
      !equal(sha256Base64UrlSync(input.verifier), code.challenge)
    )
      return false;
    const grantKey = key('grant', code.grantId);
    const grantBytes = await this.storage.get(grantKey);
    if (!grantBytes) return false;
    const grant = JSON.parse(decoder.decode(grantBytes)) as Grant;
    if (!grant.active || grant.issuer !== input.issuer || grant.resource !== input.resource)
      return false;
    const credentials = credentialWrites({ grantId: code.grantId, scopes: grant.scopes }, input);
    return storageConditionalBatch(
      this.storage,
      [
        { key: codeKey, expectedValue: codeBytes },
        { key: grantKey, expectedValue: grantBytes },
        ...credentials.conditions,
      ],
      [{ type: 'delete', key: codeKey }, ...credentials.operations],
    );
  }

  async createDeviceCode(
    deviceCode: string,
    userCode: string,
    request: DeviceCodeRequest,
  ): Promise<boolean> {
    const deviceKey = key('device', deviceCode);
    const pointerKey = userCodeKey(userCode);
    if (!pointerKey) return false;
    const record: DeviceCode = {
      ...request,
      status: 'pending',
      grantId: null,
      polledAt: null,
      userCodeKey: pointerKey,
    };
    return storageConditionalBatch(
      this.storage,
      [
        { key: deviceKey, expectedValue: null },
        { key: pointerKey, expectedValue: null },
      ],
      [
        { type: 'put', key: deviceKey, value: encode(record) },
        { type: 'put', key: pointerKey, value: encode({ deviceKey }) },
      ],
    );
  }

  async getDeviceCode(deviceCode: string): Promise<DeviceCode | null> {
    const found = await this.readDeviceCode(key('device', deviceCode));
    return found?.record ?? null;
  }

  async getDeviceCodeByUserCode(userCode: string): Promise<DeviceCode | null> {
    const deviceKey = await this.deviceKeyFor(userCode);
    const found = deviceKey ? await this.readDeviceCode(deviceKey) : null;
    return found?.record ?? null;
  }

  private async deviceKeyFor(userCode: string): Promise<string | null> {
    const pointerKey = userCodeKey(userCode);
    const bytes = pointerKey ? await this.storage.get(pointerKey) : null;
    return bytes ? (JSON.parse(decoder.decode(bytes)) as { deviceKey: string }).deviceKey : null;
  }

  private async readDeviceCode(deviceKey: string) {
    const bytes = await this.storage.get(deviceKey);
    return bytes ? { bytes, record: JSON.parse(decoder.decode(bytes)) as DeviceCode } : null;
  }

  /**
   * Records a poll of a pending code at `now`. A poll before the code's interval has passed since
   * the last one answers `slow_down` and adds five seconds to the interval. Answers `changed`,
   * writing nothing, when the code is gone, decided or expired.
   */
  async recordDevicePoll(
    deviceCode: string,
    now: number,
  ): Promise<'pending' | 'slow_down' | 'changed'> {
    const deviceKey = key('device', deviceCode);
    for (;;) {
      const found = await this.readDeviceCode(deviceKey);
      if (!found || found.record.status !== 'pending' || found.record.expiresAt <= now)
        return 'changed';
      const { bytes, record } = found;
      const early = record.polledAt !== null && now - record.polledAt < record.interval * 1000;
      const next = { ...record, polledAt: now, interval: record.interval + (early ? 5 : 0) };
      if (
        await storageConditionalBatch(
          this.storage,
          [{ key: deviceKey, expectedValue: bytes }],
          [{ type: 'put', key: deviceKey, value: encode(next) }],
        )
      )
        return early ? 'slow_down' : 'pending';
    }
  }

  /**
   * Names a new inactive grant on a pending code, replacing the grant of an earlier approval that
   * never finished. The code stays pending, so a device asking now is told to keep waiting, until
   * {@link OAuthStore.activateDeviceApproval}.
   */
  async approveDeviceCode(
    userCode: string,
    approval: DeviceApproval,
    now: number,
  ): Promise<boolean> {
    approval = { ...approval, scopes: [...approval.scopes] };
    const grantKey = key('grant', approval.grantId);
    return this.decideDeviceCode(userCode, approval, now, (record) => {
      const asRequested = record.defaulted || approval.scopes.length === record.scopes.length;
      if (
        !asRequested ||
        !approval.scopes.length ||
        approval.scopes.some((scope) => !record.scopes.includes(scope))
      )
        return null;
      const grant: StoredGrant = {
        grantId: approval.grantId,
        subject: approval.subject,
        tenant: approval.tenant,
        resource: record.resource,
        scopes: approval.scopes,
        issuer: record.issuer,
        client: record.client,
        active: false,
        approvedAt: now,
      };
      return {
        record: { ...record, grantId: approval.grantId },
        conditions: [{ key: grantKey, expectedValue: null }],
        operations: [
          ...abandonedGrant(record),
          { type: 'put', key: grantKey, value: encode(grant) },
        ],
      };
    });
  }

  /**
   * Makes the approval `grantId` names redeemable: the code becomes approved and its grant active
   * in one batch. `false` unless the code is still pending, unexpired and naming that grant, so a
   * denial or a later approval in between wins.
   */
  async activateDeviceApproval(
    userCode: string,
    grantId: string,
    server: DeviceCodeServer,
    now: number,
  ): Promise<boolean> {
    server = { issuer: server.issuer, resource: server.resource };
    const grantKey = key('grant', grantId);
    const grantBytes = await this.storage.get(grantKey);
    if (!grantBytes) return false;
    const grant = JSON.parse(decoder.decode(grantBytes)) as StoredGrant;
    try {
      return await this.decideDeviceCode(userCode, server, now, (record) =>
        record.grantId === grantId
          ? {
              record: { ...record, status: 'approved' },
              conditions: [{ key: grantKey, expectedValue: grantBytes }],
              operations: [
                { type: 'put', key: grantKey, value: encode({ ...grant, active: true }) },
              ],
            }
          : null,
      );
    } catch (error) {
      // The write may have landed. An exchange may already have deleted the code, not the grant.
      const current = await this.getGrant(grantId);
      if (current?.active) return true;
      throw error;
    }
  }

  /** Removes what an abandoned device approval wrote, leaving its code pending. */
  async discardDeviceApproval(userCode: string, grantId: string): Promise<void> {
    const grantKey = key('grant', grantId);
    const deviceKey = await this.deviceKeyFor(userCode);
    for (;;) {
      const found = deviceKey ? await this.readDeviceCode(deviceKey) : null;
      if (!found || found.record.status !== 'pending' || found.record.grantId !== grantId) {
        await this.storage.delete(grantKey);
        return;
      }
      if (
        await storageConditionalBatch(
          this.storage,
          [{ key: deviceKey!, expectedValue: found.bytes }],
          [
            { type: 'put', key: deviceKey!, value: encode({ ...found.record, grantId: null }) },
            { type: 'delete', key: grantKey },
          ],
        )
      )
        return;
    }
  }

  async denyDeviceCode(userCode: string, server: DeviceCodeServer, now: number): Promise<boolean> {
    return this.decideDeviceCode(userCode, server, now, (record) => ({
      record: { ...record, status: 'denied', grantId: null },
      conditions: [],
      operations: abandonedGrant(record),
    }));
  }

  /**
   * Writes one decision on a pending, unexpired code, conditioned on the record it read. A poll
   * that rewrites the record in between is read again rather than overwritten or reported as
   * unavailable; any other refused condition answers false.
   */
  private async decideDeviceCode(
    userCode: string,
    server: DeviceCodeServer,
    now: number,
    decide: (record: DeviceCode) => {
      record: DeviceCode;
      conditions: ConditionalBatchCondition[];
      operations: BatchOperation[];
    } | null,
  ): Promise<boolean> {
    const { issuer, resource } = server;
    const deviceKey = await this.deviceKeyFor(userCode);
    if (!deviceKey) return false;
    let found = await this.readDeviceCode(deviceKey);
    for (;;) {
      if (
        !found ||
        found.record.issuer !== issuer ||
        found.record.resource !== resource ||
        found.record.status !== 'pending' ||
        found.record.expiresAt <= now
      )
        return false;
      const decision = decide(found.record);
      if (!decision) return false;
      if (
        await storageConditionalBatch(
          this.storage,
          [{ key: deviceKey, expectedValue: found.bytes }, ...decision.conditions],
          [{ type: 'put', key: deviceKey, value: encode(decision.record) }, ...decision.operations],
        )
      )
        return true;
      const current = await this.readDeviceCode(deviceKey);
      if (current && decoder.decode(current.bytes) === decoder.decode(found.bytes)) return false;
      found = current;
    }
  }

  /**
   * Exchanges an approved, unexpired code for tokens in one batch that deletes both code records.
   * `now` judges the code; token lifetimes are judged by the real clock.
   */
  async exchangeDeviceCode(input: DeviceExchange, now: number): Promise<boolean> {
    input = { ...input };
    const deviceKey = key('device', input.deviceCode);
    const found = await this.readDeviceCode(deviceKey);
    if (
      !found ||
      found.record.status !== 'approved' ||
      !found.record.grantId ||
      found.record.issuer !== input.issuer ||
      found.record.resource !== input.resource ||
      found.record.client !== input.client ||
      found.record.expiresAt <= now ||
      !hasLiveLifetimes(input)
    )
      return false;
    const { grantId, userCodeKey: pointerKey } = found.record;
    const grantKey = key('grant', grantId);
    const grantBytes = await this.storage.get(grantKey);
    if (!grantBytes) return false;
    const grant = JSON.parse(decoder.decode(grantBytes)) as StoredGrant;
    if (!grant.active) return false;
    const credentials = credentialWrites({ grantId, scopes: grant.scopes }, input);
    return storageConditionalBatch(
      this.storage,
      [
        { key: deviceKey, expectedValue: found.bytes },
        { key: grantKey, expectedValue: grantBytes },
        ...credentials.conditions,
      ],
      [
        { type: 'delete', key: deviceKey },
        { type: 'delete', key: pointerKey },
        ...credentials.operations,
      ],
    );
  }

  async getAccess(token: string): Promise<(Grant & { expiresAt: number }) | null> {
    const bytes = await this.storage.get(key('access', token));
    if (!bytes) return null;
    const credential = JSON.parse(decoder.decode(bytes)) as Credential;
    const grant = await this.getGrant(credential.grantId);
    if (!grant?.active || credential.expiresAt <= Date.now()) return null;
    return { ...grant, scopes: credential.scopes, expiresAt: credential.expiresAt };
  }

  async getRefreshGrant(token: string): Promise<Grant | null> {
    const bytes = await this.storage.get(key('refresh', token));
    if (!bytes) return null;
    const credential = JSON.parse(decoder.decode(bytes)) as Credential;
    const grant = await this.getGrant(credential.grantId);
    return grant ? { ...grant, scopes: credential.scopes } : null;
  }

  async revokeToken(token: string, issuer: string, client: string): Promise<string | null> {
    for (const kind of ['access', 'refresh']) {
      const bytes = await this.storage.get(key(kind, token));
      if (!bytes) continue;
      const credential = JSON.parse(decoder.decode(bytes)) as Credential;
      const grant = await this.getGrant(credential.grantId);
      if (grant?.issuer === issuer && grant.client === client) {
        await this.revokeGrant(credential.grantId);
        return credential.grantId;
      }
      return null;
    }
    return null;
  }

  async revokeGrant(id: string): Promise<boolean> {
    const grantKey = key('grant', id);
    for (;;) {
      const value = await this.storage.get(grantKey);
      if (!value) return false;
      const grant = JSON.parse(decoder.decode(value)) as Grant;
      if (!grant.active) return false;
      if (
        await storageConditionalBatch(
          this.storage,
          [{ key: grantKey, expectedValue: value }],
          [
            { type: 'put', key: grantKey, value: encode({ ...grant, active: false }) },
            { type: 'delete', key: key('grant-use', id) },
          ],
        )
      )
        return true;
    }
  }

  /**
   * Spends a refresh token and writes its replacements. A spent token revokes the grant instead.
   * `onReplayRevoked` is called, and must not throw, when this call revoked the grant, or when its
   * revoking write failed and reading the grant back failed too. A grant already inactive is
   * `invalid` and calls nothing.
   */
  async rotate(
    input: Rotation,
    onReplayRevoked?: (grantId: string) => void,
  ): Promise<'rotated' | 'invalid' | 'replay_revoked' | 'scope_rejected'> {
    input = { ...input, scopes: [...input.scopes] };
    const refreshKey = key('refresh', input.refresh);
    for (;;) {
      const refreshBytes = await this.storage.get(refreshKey);
      if (!refreshBytes) return 'invalid';
      const prior = JSON.parse(decoder.decode(refreshBytes)) as Credential;
      const grantKey = key('grant', prior.grantId);
      const grantBytes = await this.storage.get(grantKey);
      if (!grantBytes) return 'invalid';
      const grant = JSON.parse(decoder.decode(grantBytes)) as Grant;
      if (
        !grant.active ||
        grant.issuer !== input.issuer ||
        grant.client !== input.client ||
        grant.resource !== input.resource
      )
        return 'invalid';
      if (prior.spent) {
        try {
          const revoked = await storageConditionalBatch(
            this.storage,
            [
              { key: refreshKey, expectedValue: refreshBytes },
              { key: grantKey, expectedValue: grantBytes },
            ],
            [
              { type: 'put', key: grantKey, value: encode({ ...grant, active: false }) },
              { type: 'delete', key: key('grant-use', prior.grantId) },
            ],
          );
          if (!revoked) continue;
        } catch (error) {
          // The write may have landed, and a later replay of an inactive grant says nothing.
          let current: Grant | null;
          try {
            current = await this.getGrant(prior.grantId);
          } catch {
            onReplayRevoked?.(prior.grantId);
            throw error;
          }
          if (current?.active) throw error;
        }
        onReplayRevoked?.(prior.grantId);
        return 'replay_revoked';
      }
      if (
        prior.expiresAt <= Date.now() ||
        !Number.isFinite(input.accessExpiresAt) ||
        input.accessExpiresAt <= Date.now() ||
        !Number.isFinite(input.refreshExpiresAt) ||
        input.refreshExpiresAt <= Date.now()
      )
        return 'invalid';
      if (
        input.scopes.some((scope) => !prior.scopes.includes(scope) || !grant.scopes.includes(scope))
      )
        return 'scope_rejected';
      const accessKey = key('access', input.access);
      const nextRefreshKey = key('refresh', input.nextRefresh);
      const next: Credential = {
        grantId: prior.grantId,
        expiresAt: input.accessExpiresAt,
        scopes: [...input.scopes],
        spent: false,
        accessKey,
      };
      if (
        await storageConditionalBatch(
          this.storage,
          [
            { key: refreshKey, expectedValue: refreshBytes },
            { key: grantKey, expectedValue: grantBytes },
            { key: accessKey, expectedValue: null },
            { key: nextRefreshKey, expectedValue: null },
          ],
          [
            { type: 'put', key: refreshKey, value: encode({ ...prior, spent: true }) },
            { type: 'delete', key: prior.accessKey },
            { type: 'put', key: accessKey, value: encode(next) },
            {
              type: 'put',
              key: nextRefreshKey,
              value: encode({ ...next, expiresAt: input.refreshExpiresAt }),
            },
          ],
        )
      )
        return 'rotated';
      const current = await this.storage.get(refreshKey);
      if (current && decoder.decode(current) === decoder.decode(refreshBytes)) return 'invalid';
    }
  }
}
