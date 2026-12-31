import { spawnWithHangGuard } from '@lostgradient/testing/hang-guard';
import type { BrowserContext } from '@playwright/test';
import { join } from 'node:path';
import { classifyRequest, isReadOperation } from '~/src/lib/write-guard.ts';

/**
 * Names the document that sent a request. The browser mints one for each document it loads, so two
 * documents at one address never share it, and a change of address inside one document keeps it.
 */
const DOCUMENT_HEADER = 'x-refund-fixture-document';
const DOCUMENT_PROPERTY = 'refundFixtureDocument';

type DecisionCall = {
  readonly host: number;
  readonly name: string;
  readonly input: Record<string, unknown>;
  readonly started: number;
  response?: unknown;
  status?: number;
  finished?: number;
};

/** A single HTTPS origin forwarding each browser context to its own actual host. */
export async function startRefundProxy(directory: string) {
  const key = join(directory, 'proxy-key.pem');
  const certificate = join(directory, 'proxy-certificate.pem');
  const openssl = spawnWithHangGuard(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      certificate,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
    ],
    { stdout: 'ignore', stderr: 'pipe' },
  );
  const [stderr, exit] = await Promise.all([new Response(openssl.stderr).text(), openssl.exited]);
  if (exit !== 0) throw new Error(`Fixture certificate generation failed: ${stderr}`);
  const calls: DecisionCall[] = [];
  const reads: DecisionCall[] = [];
  const failures: unknown[] = [];
  const cancellations: Error[] = [];
  const departed: Error[] = [];
  const contexts: BrowserContext[] = [];
  let phase = 'setup';
  let oldIdentity: string | undefined;
  let sequence = 0;
  const active = new Set<Promise<unknown>>();
  const ingressAbort = Promise.withResolvers<void>();
  let targets: readonly string[] = [];
  let hostScript = '';
  // The browser answers for its documents: one that was left or closed can no longer name itself.
  async function isStillLoaded(token: string) {
    const frames = contexts.flatMap((context) => context.pages()).flatMap((page) => page.frames());
    const tokens = await Promise.all(
      frames.map((frame) =>
        frame
          .evaluate((property) => Reflect.get(window, property) as unknown, DOCUMENT_PROPERTY)
          .catch(() => undefined),
      ),
    );
    return tokens.includes(token);
  }
  const proxy = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // Bun closes an idle request after ten seconds, which would raise an ingress abort the client
    // never made; only the client or the hang guard may end a request here.
    idleTimeout: 0,
    tls: { key: await Bun.file(key).text(), cert: await Bun.file(certificate).text() },
    // The failure is retained for drain(); the client also receives a non-success response.
    error() {
      return new Response('Fixture proxy request failed', { status: 502 });
    },
    fetch(request) {
      const path = new URL(request.url).pathname;
      const host = request.headers.get('x-refund-fixture-host');
      const ingressPhase = phase;
      const sender = request.headers.get(DOCUMENT_HEADER);
      let senderLoaded: Promise<boolean> | undefined;
      // Asked as soon as the drop is seen, so a document that cancels its own read and then leaves
      // is still asked while it is there.
      const dropped = () => {
        if (sender !== null) senderLoaded = isStillLoaded(sender);
        ingressAbort.resolve();
      };
      if (request.signal.aborted) dropped();
      else request.signal.addEventListener('abort', dropped, { once: true });
      const requestIdentity = request.headers.get('x-interborough-expected-identity');
      let procedure: string | undefined;
      let started: number | undefined;
      let reading = false;
      const work = (async () => {
        const selection = request.headers.get('x-refund-fixture-host');
        if (selection !== '0' && selection !== '1')
          return new Response('Unknown fixture host', { status: 400 });
        const index = Number(selection);
        if (!targets[index]) return new Response('Unknown fixture host', { status: 400 });
        const url = new URL(request.url);
        if (url.pathname === '/__refund-fixture/panel')
          return new Response(
            `<!doctype html><title>Reference host</title><div id="host-outlet"></div><script type="module">${hostScript}</script>`,
            { headers: { 'content-type': 'text/html' } },
          );
        const body =
          request.method === 'GET' || request.method === 'HEAD'
            ? undefined
            : await request.arrayBuffer();
        const text = body && new TextDecoder().decode(body);
        reading = classifyRequest(request.url, request.method, text) === 'read';
        let call: DecisionCall | undefined;
        if (body && (url.pathname.endsWith('/jsonrpc') || url.pathname.endsWith('/tool-calls'))) {
          const payload = JSON.parse(text!) as {
            method?: string;
            name?: string;
            params?: Record<string, unknown>;
            arguments?: Record<string, unknown>;
          };
          const name = payload.method ?? payload.name;
          procedure = name;
          // A panel's tool call names its operation outside the JSON-RPC shape.
          if (name !== undefined) reading = isReadOperation(name);
          if (
            name === 'bureau.reviews.resolve' ||
            name === 'bureau.reviews.get' ||
            name === 'bureau.reviews.list'
          ) {
            call = {
              host: index,
              name,
              input: payload.params ?? payload.arguments ?? {},
              started: ++sequence,
            };
            started = call.started;
            (name === 'bureau.reviews.resolve' ? calls : reads).push(call);
          }
        }
        const headers = new Headers(request.headers);
        headers.delete('x-refund-fixture-host');
        headers.delete(DOCUMENT_HEADER);
        headers.set('host', url.host);
        const target = new URL(url.pathname + url.search, targets[index]);
        const response = await fetch(target, {
          method: request.method,
          headers,
          ...(body === undefined ? {} : { body }),
          redirect: 'manual',
          signal: request.signal,
        });
        if (response.status >= 500) {
          await response.body?.cancel();
          throw new Error(`Fixture upstream returned ${String(response.status)}`);
        }
        if (call) {
          call.status = response.status;
          call.response =
            response.status >= 400 &&
            response.status < 500 &&
            !response.headers.get('content-type')?.includes('application/json')
              ? await response.clone().text()
              : await response.clone().json();
          call.finished = ++sequence;
        }
        return response;
      })();
      const settled = work.then(
        () => undefined,
        async (error: unknown) => {
          const diagnostic = new Error(
            JSON.stringify({
              host,
              method: request.method,
              path,
              procedure,
              phase,
              ingressPhase,
              started,
              ingressAborted: request.signal.aborted,
              oldIdentity: oldIdentity !== undefined && requestIdentity === oldIdentity,
              error: String(error),
            }),
            { cause: error },
          );
          const aborted =
            request.signal.aborted && error instanceof Error && error.name === 'AbortError';
          const oldContextRead =
            oldIdentity !== undefined &&
            requestIdentity === oldIdentity &&
            procedure === 'bureau.contexts.get' &&
            ingressPhase === 'setup' &&
            phase === 'identity-change';
          if (
            host === '0' &&
            request.method === 'POST' &&
            path === '/jsonrpc' &&
            aborted &&
            (oldContextRead ||
              (procedure === 'bureau.reviews.list' &&
                (phase === 'waiting-for-claims' || phase === 'warning-decision')))
          )
            cancellations.push(diagnostic);
          else if (aborted && reading && senderLoaded && !(await senderLoaded)) {
            departed.push(diagnostic);
            // Printed so a run shows which reads its left and closed pages dropped.
            console.log(`Refund proxy forgave a read with its document: ${diagnostic.message}`);
          } else failures.push(diagnostic);
        },
      );
      active.add(settled);
      void settled.finally(() => active.delete(settled));
      return work;
    },
  });
  return {
    origin: `https://localhost:${proxy.port}`,
    calls,
    reads,
    cancellations,
    /** Reads dropped because their document was left or their page was closed. */
    departed,
    /** Has every document of the context name itself on its own `fetch` calls to this origin. */
    async watch(context: BrowserContext) {
      contexts.push(context);
      await context.addInitScript(
        ({ origin, header, property }) => {
          const token = crypto.randomUUID();
          const send = window.fetch;
          Reflect.set(window, property, token);
          Reflect.set(window, 'fetch', (input: RequestInfo | URL, init?: RequestInit) => {
            const request = new Request(input, init);
            if (new URL(request.url).origin === origin) request.headers.set(header, token);
            return send.call(window, request);
          });
        },
        {
          origin: `https://localhost:${proxy.port}`,
          header: DOCUMENT_HEADER,
          property: DOCUMENT_PROPERTY,
        },
      );
    },
    /** Settles once the proxy has observed a client abort on an ingress request. */
    ingressAborted: ingressAbort.promise,
    allowOldIdentityContextCancellation(identity: string) {
      if (!identity) throw new Error('Missing old identity');
      oldIdentity = identity;
    },
    setPhase(value: string) {
      phase = value;
    },
    setTargets(value: readonly string[]) {
      targets = value;
    },
    setHostScript(value: string) {
      hostScript = value;
    },
    async drain() {
      await Promise.allSettled(active);
      if (failures.length) throw new AggregateError(failures, 'Fixture proxy requests failed');
    },
    async close() {
      await proxy.stop(true);
    },
  };
}
