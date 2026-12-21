import {
  observeAdmissionStore,
  type AdmissionFailureObserver,
  type AdmissionStore,
} from './admission-store.ts';
import type { VerifiedGrant } from './http.ts';

/** Shared admission policy for one protected resource. */
export type RequestAdmissionOptions = {
  /** Atomic shared state; use Redis across application instances. */
  store: AdmissionStore;
  /** Report every failed store operation; receives no secrets or raw error. */
  onStoreFailure: AdmissionFailureObserver;
  /** Non-secret namespace, distinct for each resource and policy. */
  namespace: string;
  /** All attempts per trusted client, before credential verification. */
  network: { maximumRequests: number; windowMilliseconds: number };
  /** Authenticated principal budget. */
  request: { maximumRequests: number; windowMilliseconds: number };
  /** Rejected authentication attempts per trusted client. */
  failedAuthentication: { maximumRequests: number; windowMilliseconds: number };
  /** Maximum simultaneous requests and streams per principal. */
  maximumConcurrent: number;
  /** Live requests renew their slots every third of this duration. */
  leaseMilliseconds: number;
  /** Resolve the trusted client address. Never use an unchecked forwarded header or bearer token. */
  clientKey(request: Request): string;
};

/** Lifecycle boundary used by the protected HTTP handler. */
export type RequestAdmission = {
  /** Run one request with a callback that admits its verified principal. */
  run(
    request: Request,
    dispatch: (
      request: Request,
      admit: (grant: VerifiedGrant) => Promise<Response | null>,
    ) => Promise<Response>,
  ): Promise<Response>;
};

const throttled = (milliseconds: number) =>
  new Response(null, {
    status: 429,
    headers: { 'retry-after': String(Math.max(1, Math.ceil(milliseconds / 1000))) },
  });
const unavailable = () => new Response(null, { status: 503 });

/**
 * Apply failed-authentication and authenticated sliding windows plus renewable concurrency leases.
 * Stores fail closed. Each response holds its lease through consumption, cancellation, or abort.
 */
export function createRequestAdmission(configuration: RequestAdmissionOptions): RequestAdmission {
  const options = {
    ...configuration,
    network: { ...configuration.network },
    request: { ...configuration.request },
    failedAuthentication: { ...configuration.failedAuthentication },
  };
  for (const value of [
    options.maximumConcurrent,
    options.leaseMilliseconds,
    options.network.maximumRequests,
    options.network.windowMilliseconds,
    options.request.maximumRequests,
    options.request.windowMilliseconds,
    options.failedAuthentication.maximumRequests,
    options.failedAuthentication.windowMilliseconds,
  ]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError('Invalid admission limit');
  }
  if (
    typeof options.namespace !== 'string' ||
    !options.namespace ||
    typeof options.clientKey !== 'function' ||
    typeof options.onStoreFailure !== 'function' ||
    options.leaseMilliseconds < 3
  )
    throw new TypeError('Invalid admission configuration');
  const store = observeAdmissionStore(options.store, options.onStoreFailure);
  const key = (kind: string, identity: string[]) =>
    JSON.stringify([options.namespace, kind, ...identity]);
  return {
    async run(original, dispatch) {
      const controller = new AbortController();
      let release: (() => Promise<void>) | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      let stopped = false;
      let renewalPending = false;
      let leaseDeadline = 0;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let output: ReadableStreamDefaultController<Uint8Array> | undefined;
      let streamClosed = false;
      const settle = async () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        original.signal.removeEventListener('abort', abort);
        if (release) await release();
      };
      const closeStream = () => {
        if (streamClosed) return;
        streamClosed = true;
        output?.close();
      };
      const abort = () => {
        controller.abort();
        closeStream();
        void reader?.cancel().catch(() => {});
        void settle().catch(() => {});
      };
      original.signal.addEventListener('abort', abort, { once: true });
      if (original.signal.aborted) abort();
      try {
        if (stopped) return new Response(null, { status: 499 });
        const client = options.clientKey(original);
        const networkRetry = await store.consume(
          key('network', [client]),
          options.network.maximumRequests,
          options.network.windowMilliseconds,
        );
        if (networkRetry) {
          await settle();
          return throttled(networkRetry);
        }
        const failureKey = key('authentication', [client]);
        if (
          (await store.count(failureKey, options.failedAuthentication.windowMilliseconds)) >=
          options.failedAuthentication.maximumRequests
        ) {
          await settle();
          return throttled(options.failedAuthentication.windowMilliseconds);
        }
        // An implicit body copy can tee the stream in Bun. Keep one reader so
        // cancelling the admitted request also cancels the original upload.
        const init = { signal: controller.signal, body: original.body, duplex: 'half' as const };
        const request = new Request(original, init);
        let admitted = false;
        const response = await dispatch(request, async (grant) => {
          if (admitted) throw new Error('Request was already admitted');
          admitted = true;
          const identity = [grant.issuer, grant.tenant ?? '', grant.subject];
          const retry = await store.consume(
            key('requests', identity),
            options.request.maximumRequests,
            options.request.windowMilliseconds,
          );
          if (retry) return throttled(retry);
          if (stopped) return new Response(null, { status: 499 });
          const slotKey = key('concurrency', identity);
          const acquisitionStarted = performance.now();
          const identifier = await store.acquire(
            slotKey,
            options.maximumConcurrent,
            options.leaseMilliseconds,
          );
          if (!identifier) return throttled(options.leaseMilliseconds);
          release = () => store.release(slotKey, identifier);
          if (stopped) {
            await release();
            return new Response(null, { status: 499 });
          }
          leaseDeadline = acquisitionStarted + options.leaseMilliseconds;
          if (performance.now() >= leaseDeadline) {
            await settle();
            return unavailable();
          }
          timer = setInterval(
            () => {
              if (performance.now() >= leaseDeadline) {
                abort();
                return;
              }
              if (renewalPending || stopped) return;
              renewalPending = true;
              const renewalStarted = performance.now();
              void store
                .renew(slotKey, identifier, options.leaseMilliseconds)
                .then((renewed) => {
                  if (!renewed || performance.now() >= leaseDeadline) abort();
                  else if (!stopped) leaseDeadline = renewalStarted + options.leaseMilliseconds;
                  return undefined;
                })
                .catch(abort)
                .finally(() => {
                  renewalPending = false;
                });
            },
            Math.floor(options.leaseMilliseconds / 3),
          );
          timer.unref?.();
          return null;
        });
        if (response.status === 401)
          await store.consume(
            failureKey,
            options.failedAuthentication.maximumRequests,
            options.failedAuthentication.windowMilliseconds,
          );
        if (controller.signal.aborted) {
          await response.body?.cancel();
          await settle();
          return unavailable();
        }
        if (!response.body || !release) {
          await settle();
          return response;
        }
        reader = response.body.getReader();
        const body = new ReadableStream<Uint8Array>({
          start(value) {
            output = value;
          },
          async pull(destination) {
            try {
              const value = await reader!.read();
              if (streamClosed) return;
              if (value.done) {
                await settle();
                closeStream();
              } else destination.enqueue(value.value);
            } catch {
              await settle().catch(() => {});
              if (!streamClosed) {
                streamClosed = true;
                destination.error(new Error('Protected response unavailable'));
              }
            }
          },
          async cancel(reason) {
            streamClosed = true;
            controller.abort();
            try {
              await reader!.cancel(reason);
            } finally {
              await settle();
            }
          },
        });
        return new Response(body, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      } catch {
        controller.abort();
        await reader?.cancel().catch(() => {});
        await settle().catch(() => {});
        return unavailable();
      }
    },
  };
}
