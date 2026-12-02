import {
  createOperationHandler,
  createOperationRegistry,
  type AuthenticatedPrincipal,
  type OperationHandlerMountOperation,
  type OperationHandlerOptions,
} from '@lostgradient/backchannel';
import { createProtectedHttpHandler, type VerifiedGrant } from '@lostgradient/mcp/http';
import type { hostedOAuth } from '@lostgradient/mcp/oauth';
import {
  createOperationMcpMount,
  isMcpTool,
  operationServerFactory,
  type OperationMcpMountOptions,
} from './operation-tools.ts';

/** The device authorization functions of `@lostgradient/mcp`'s hosted issuer. */
type DeviceCodeFunctions = Pick<
  ReturnType<ReturnType<typeof hostedOAuth>['configure']>,
  'lookupDeviceCode' | 'approveDeviceCode' | 'denyDeviceCode'
>;

/** The MCP Apps options `mountCatalog` forwards to the MCP mount. */
type AppOptions = Pick<OperationMcpMountOptions, 'resources' | 'toolMeta' | 'defaultToolMeta'>;

/** The verified connector grant and the application's current authority for it. */
export type CatalogAuthority = Partial<DeviceCodeFunctions> & {
  /** Claim the issuer's device authorization endpoint. Needs `handle`. */
  deviceAuthorization?: boolean;
  /** The authorization server advertised to MCP clients. */
  issuer: string;
  /** Verify a bearer credential and return its resource-bound grant. */
  verifyAccessToken(token: string): Promise<VerifiedGrant | null>;
  /** Resolve the subject's current principal and delegable permissions. */
  resolvePrincipal(grant: VerifiedGrant): Promise<{
    principal: AuthenticatedPrincipal;
    delegableScopes: readonly string[];
  } | null>;
  /** Serve issuer routes when the application hosts its own authorization server. */
  handle?(request: Request): Promise<Response>;
  /** Subscribe to a grant's revocation while a response remains open. */
  subscribeGrantRevocation?(grantId: string, listener: () => void): () => void;
};

/**
 * What a started mount returns. Named so the emitted declarations refer to the device functions
 * instead of spelling out their types, which name packages this one does not depend on.
 */
type CatalogService = Partial<DeviceCodeFunctions> & {
  fetch: (request: Request, arrival?: { root: boolean }) => Promise<Response>;
  close: () => void;
  verifyAccessToken: CatalogAuthority['verifyAccessToken'];
};

type CatalogOptions<Host> = Pick<OperationHandlerOptions<Host>, 'operations' | 'host'> & {
  basePath: string;
  publicOrigin: string;
  authenticateApi: NonNullable<OperationHandlerOptions<Host>['authenticate']>;
  mcp: AppOptions & {
    serverInfo: OperationMcpMountOptions['serverInfo'];
    authorization:
      | CatalogAuthority
      | {
          /** Claim the issuer's device authorization endpoint, which `hostedOAuth` flags. */
          deviceAuthorization?: boolean;
          configure(options: {
            origin: string;
            resourcePath: string;
            scopes: string[];
            additionalScopes?: Record<string, string>;
          }): CatalogAuthority;
        };
    /**
     * Scopes the application enforces on its own routes, as a name-to-description map. They join
     * the issuer's scopes and the protected-resource metadata after the catalog's scopes, and a
     * client holds one only when the principal's `delegableScopes` lists it. Only a hosted profile
     * (`configure`) accepts them.
     */
    additionalScopes?: Record<string, string>;
    requiredScopes?: readonly string[];
    /**
     * The full public path of the MCP resource, such as `/mcp`. It is used verbatim and is not
     * prefixed with the application's base path. When set, MCP is served only at this path, the
     * protected-resource metadata and token audience follow it, and the default
     * `<base><basePath>/mcp` form answers 404. When absent, the resource stays at
     * `<base><basePath>/mcp`.
     */
    path?: string;
  };
};

function alternatives(
  access: OperationHandlerMountOperation['access'],
): readonly (readonly string[])[] {
  const requirements =
    access.kind === 'scoped'
      ? [access.scopes]
      : access.kind === 'scopedAlternatives'
        ? access.alternatives
        : access.kind === 'optionalAuth'
          ? [access.authenticatedScopes]
          : [];
  return requirements.flatMap((requirement) =>
    requirement.kind === 'allOf'
      ? [[...requirement.scopes]]
      : requirement.scopes.map((scope) => [scope]),
  );
}

/** The device functions an authority provides, bound to it; the ones it lacks are omitted. */
function deviceFunctions(authority: Partial<DeviceCodeFunctions>): Partial<DeviceCodeFunctions> {
  return {
    ...(authority.lookupDeviceCode === undefined
      ? {}
      : { lookupDeviceCode: authority.lookupDeviceCode.bind(authority) }),
    ...(authority.approveDeviceCode === undefined
      ? {}
      : { approveDeviceCode: authority.approveDeviceCode.bind(authority) }),
    ...(authority.denyDeviceCode === undefined
      ? {}
      : { denyDeviceCode: authority.denyDeviceCode.bind(authority) }),
  };
}

/** A copy of metadata as the wire will carry it: what JSON serialization of the original gives. */
function wireCopy<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value)) as Value;
}

/**
 * The caller's MCP Apps options as they are now, because each request reads them later. Absent
 * keys stay absent. Each resource is read member by member, so a class instance keeps the members
 * its prototype provides, and its functions stay bound to the caller's entry.
 */
function appOptionsSnapshot({ resources, toolMeta, defaultToolMeta }: AppOptions): AppOptions {
  return {
    ...(resources === undefined
      ? {}
      : {
          resources: resources.map((resource) => {
            const { uri, name, title, description, mimeType, text, _meta, authorize } = resource;
            return {
              uri,
              name,
              mimeType,
              text: typeof text === 'string' ? text : text.bind(resource),
              ...(title === undefined ? {} : { title }),
              ...(description === undefined ? {} : { description }),
              ...(authorize === undefined ? {} : { authorize: authorize.bind(resource) }),
              ...(_meta === undefined ? {} : { _meta: wireCopy(_meta) }),
            };
          }),
        }),
    ...(toolMeta === undefined ? {} : { toolMeta: wireCopy(toolMeta) }),
    ...(defaultToolMeta === undefined ? {} : { defaultToolMeta: wireCopy(defaultToolMeta) }),
  };
}

function canonicalPath(path: string): string {
  if (path !== '' && !/^\/(?:[^/?#\\]+)(?:\/[^/?#\\]+)*$/.test(path))
    throw new TypeError('Invalid catalog mount path');
  return path
    .split('/')
    .map((segment) => {
      if (!segment) return '';
      const decoded = decodeURIComponent(segment);
      if (!decoded || decoded === '.' || decoded === '..' || /[\\/]/.test(decoded))
        throw new TypeError('Invalid catalog mount path');
      return encodeURIComponent(decoded);
    })
    .join('/');
}

function canonicalResourcePath(path: string): string {
  try {
    if (!/^\/(?:[^/?#\\]+)(?:\/[^/?#\\]+)*$/.test(path)) throw new TypeError();
    return canonicalPath(path);
  } catch {
    throw new TypeError('Invalid MCP resource path');
  }
}

/** Register one catalog service and its protected discovery routes with Velveteen. */
export function mountCatalog<Host>(options: CatalogOptions<Host>) {
  const rootResourcePath =
    options.mcp.path === undefined ? undefined : canonicalResourcePath(options.mcp.path);
  const suppliedProfile = options.mcp.authorization;
  const deviceFlag =
    suppliedProfile.deviceAuthorization === undefined
      ? {}
      : { deviceAuthorization: suppliedProfile.deviceAuthorization };
  const capturedProfile =
    'configure' in suppliedProfile
      ? { ...deviceFlag, configure: suppliedProfile.configure.bind(suppliedProfile) }
      : {
          ...deviceFlag,
          ...deviceFunctions(suppliedProfile),
          issuer: suppliedProfile.issuer,
          verifyAccessToken: suppliedProfile.verifyAccessToken.bind(suppliedProfile),
          resolvePrincipal: suppliedProfile.resolvePrincipal.bind(suppliedProfile),
          ...(suppliedProfile.handle === undefined
            ? {}
            : { handle: suppliedProfile.handle.bind(suppliedProfile) }),
          ...(suppliedProfile.subscribeGrantRevocation === undefined
            ? {}
            : {
                subscribeGrantRevocation:
                  suppliedProfile.subscribeGrantRevocation.bind(suppliedProfile),
              }),
        };
  const appOptions = appOptionsSnapshot(options.mcp);
  // The core mount's own validation, run now: the mount itself is only built per request.
  operationServerFactory({ serverInfo: options.mcp.serverInfo, ...appOptions });
  options = {
    ...options,
    basePath: canonicalPath(options.basePath),
    operations: options.operations.map((operation) => ({
      ...operation,
      access: structuredClone(operation.access),
      transports: { ...operation.transports },
      unknownKeyPolicy: { ...operation.unknownKeyPolicy },
      ...(operation.behavior === undefined
        ? {}
        : { behavior: structuredClone(operation.behavior) }),
      ...(operation.parameterizedAccess === undefined
        ? {}
        : { parameterizedAccess: structuredClone(operation.parameterizedAccess) }),
      ...(operation.tags === undefined ? {} : { tags: [...operation.tags] }),
      ...(operation.conflictReasonTokens === undefined
        ? {}
        : { conflictReasonTokens: [...operation.conflictReasonTokens] }),
      ...(operation.mcpTool === undefined ? {} : { mcpTool: { ...operation.mcpTool } }),
      ...(operation.producibleFaults === undefined
        ? {}
        : { producibleFaults: [...operation.producibleFaults] }),
    })),
    mcp: {
      ...options.mcp,
      authorization: capturedProfile,
      ...(options.mcp.additionalScopes === undefined
        ? {}
        : { additionalScopes: { ...options.mcp.additionalScopes } }),
      serverInfo: { ...options.mcp.serverInfo },
      ...(options.mcp.requiredScopes === undefined
        ? {}
        : { requiredScopes: [...options.mcp.requiredScopes] }),
    },
  };
  const profile = options.mcp.authorization;
  const policyRegistry = createOperationRegistry(options.operations);
  const scopes = [
    ...new Set(
      options.operations.flatMap((operation) =>
        isMcpTool(operation) ? alternatives(operation.access).flat() : [],
      ),
    ),
  ];
  const additionalScopes = options.mcp.additionalScopes;
  if (additionalScopes !== undefined) {
    if (!('configure' in profile)) throw new TypeError('Invalid additional scopes');
    for (const [name, description] of Object.entries(additionalScopes))
      if (
        scopes.includes(name) ||
        !/^[\x21\x23-\x5B\x5D-\x7E]+$/.test(name) ||
        typeof description !== 'string' ||
        description.trim() === ''
      )
        throw new TypeError('Invalid additional scopes');
  }
  const advertisedScopes = [...scopes, ...Object.keys(additionalScopes ?? {})];
  const api = createOperationHandler({
    host: options.host,
    operations: options.operations,
    authenticate: options.authenticateApi,
  });
  const issuerPath = new URL(
    'configure' in profile ? options.publicOrigin : profile.issuer,
  ).pathname.replace(/\/$/, '');
  // Read from the profile, because the paths are computed before `configure` runs.
  const deviceEndpoint = profile.deviceAuthorization === true ? ['device_authorization'] : [];
  return {
    [options.basePath]: {
      machineFormPaths() {
        return 'configure' in profile || profile.handle
          ? ['token', 'revoke', ...deviceEndpoint].map((path) => `${issuerPath}/oauth/${path}`)
          : [];
      },
      rootPaths(base: string) {
        const resourcePath = rootResourcePath ?? `${canonicalPath(base)}${options.basePath}/mcp`;
        return [
          ...(rootResourcePath === undefined ? [] : [rootResourcePath]),
          `/.well-known/oauth-protected-resource${resourcePath}`,
          ...('configure' in profile || profile.handle
            ? [
                `/.well-known/oauth-authorization-server${issuerPath}`,
                ...['authorize', 'token', 'register', 'revoke', ...deviceEndpoint].map(
                  (path) => `${issuerPath}/oauth/${path}`,
                ),
              ]
            : []),
        ];
      },
      start(base: string): CatalogService {
        const resourcePath = rootResourcePath ?? `${canonicalPath(base)}${options.basePath}/mcp`;
        const authorization =
          'configure' in profile
            ? profile.configure({
                origin: options.publicOrigin,
                resourcePath,
                scopes,
                ...(additionalScopes === undefined ? {} : { additionalScopes }),
              })
            : profile;
        const metadataPath = `/.well-known/oauth-protected-resource${resourcePath}`;
        const protectedHttp = createProtectedHttpHandler({
          origin: options.publicOrigin,
          resourcePath,
          issuer: authorization.issuer,
          scopes: advertisedScopes,
          verifyAccessToken: (token) => authorization.verifyAccessToken(token),
          resolvePrincipal: (grant) => authorization.resolvePrincipal(grant),
          ...(authorization.subscribeGrantRevocation === undefined
            ? {}
            : {
                subscribeGrantRevocation: (grantId: string, listener: () => void) =>
                  authorization.subscribeGrantRevocation!(grantId, listener),
              }),
          async dispatch(request, context) {
            const admission = await context.requireScopes(options.mcp.requiredScopes ?? []);
            if (!admission.ok) return admission.response;
            const headers = new Headers(request.headers);
            headers.delete('authorization');
            const url = new URL(request.url);
            url.pathname = '/mcp';
            const principal = admission.principal.principal;
            const effectiveScopes = new Set(
              context.grant.scopes.filter(
                (scope) =>
                  admission.principal.delegableScopes.includes(scope) &&
                  principal.scopes.has(scope),
              ),
            );
            const effectivePrincipal = {
              ...principal,
              scopes: effectiveScopes,
              hasScope: (scope: string) => effectiveScopes.has(scope),
            };
            const handler = createOperationHandler({
              host: options.host,
              operations: options.operations,
              authenticate: async () => ({
                method: effectivePrincipal.method === 'jwt' ? 'jwt' : 'api-key',
                principal: effectivePrincipal,
              }),
              mounts: [
                createOperationMcpMount({
                  oauth: true,
                  serverInfo: options.mcp.serverInfo,
                  ...appOptions,
                  async scopeChallenge(operation, _context, input, signal) {
                    const latest = await context.requireScopes([]);
                    if (!latest.ok) return {};
                    const currentPrincipal = latest.principal.principal;
                    const candidates = alternatives(operation.access);
                    const grantable = candidates.filter((candidate) =>
                      candidate.every(
                        (scope) =>
                          latest.principal.delegableScopes.includes(scope) &&
                          currentPrincipal.scopes.has(scope),
                      ),
                    );
                    const choice =
                      grantable.find((candidate) =>
                        candidate.every((scope) => context.grant.scopes.includes(scope)),
                      ) ?? grantable[0];
                    if (choice && choice.some((scope) => !context.grant.scopes.includes(scope))) {
                      const policy = options.operations.find(
                        (candidate) => candidate.name === operation.name,
                      );
                      if (!policy?.checkPolicy)
                        return {
                          fault: {
                            code: 'Forbidden',
                            message: 'Permission denied',
                            data: { reason: 'Policy cannot be checked' },
                          },
                        };
                      const decision = await policy.checkPolicy(input, {
                        principal: currentPrincipal,
                        host: options.host,
                        transport: 'mcp',
                        registry: policyRegistry,
                        signal,
                      });
                      if (!decision.ok) return { fault: decision.fault };
                    }
                    const result = await context.requireScopes(choice ?? []);
                    if (result.ok) {
                      const fresh = result.principal.principal;
                      const effective = new Set(
                        context.grant.scopes.filter(
                          (scope) =>
                            result.principal.delegableScopes.includes(scope) &&
                            fresh.scopes.has(scope),
                        ),
                      );
                      Object.assign(effectivePrincipal, fresh, {
                        scopes: effective,
                        hasScope: (scope: string) => effective.has(scope),
                      });
                      if (fresh.workspace === undefined) delete effectivePrincipal.workspace;
                      return undefined;
                    }
                    const challenge = result.response.headers.get('www-authenticate');
                    return challenge
                      ? {
                          challenge: `${challenge}, error_description="Additional permission is required"`,
                        }
                      : {};
                  },
                }),
              ],
            });
            return handler(
              new Request(url, {
                method: request.method,
                headers,
                body: request.body,
                signal: request.signal,
                duplex: 'half',
              } as RequestInit),
            );
          },
        });
        let closed = false;
        const fetch = async (request: Request, arrival?: { root: boolean }) => {
          if (closed) return new Response('Catalog disposed', { status: 503 });
          const url = new URL(request.url);
          if (url.pathname === metadataPath) return protectedHttp(request);
          if (rootResourcePath !== undefined) {
            if (url.pathname === rootResourcePath && arrival?.root === true)
              return protectedHttp(request);
            // Under the mount only the retired `<base><basePath>/mcp` is refused; any other path,
            // including one that equals `rootResourcePath`, is a catalog route and falls through.
            if (url.pathname === '/mcp' && arrival?.root !== true)
              return new Response('Not found', { status: 404 });
          } else if (url.pathname === '/mcp') {
            url.pathname = resourcePath;
            return protectedHttp(new Request(url, request));
          }
          if (
            authorization.handle &&
            (url.pathname.startsWith('/.well-known/') ||
              url.pathname.startsWith(`${issuerPath}/oauth/`))
          )
            return authorization.handle(request);
          return api(request);
        };
        return {
          fetch,
          close: () => {
            closed = true;
          },
          verifyAccessToken: (token: string) => authorization.verifyAccessToken(token),
          ...deviceFunctions(authorization),
        };
      },
    },
  };
}
