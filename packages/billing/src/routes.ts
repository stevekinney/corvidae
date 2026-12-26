/**
 * The addresses billing serves: the checkout, the portal and the way back from a checkout. It is a
 * plain `fetch`, which Velveteen mounts and any other server can call.
 */

import type { BillingContext } from './billing.ts';
import { bytesOf } from './body.ts';
import { catalogPrice, createCheckout } from './checkout.ts';
import { BillingError } from './errors.ts';
import type { Reading } from './facts.ts';
import { assertAccountId, type AccountRecord } from './records.ts';
import { createWebhook } from './webhook.ts';

/** Who is signed in, as billing needs to know it. */
export interface BillingAccount {
  /** The application's id for the account. */
  id: string;
  /** Given to Stripe when the account first becomes its customer. */
  email?: string;
  /** Whether this person may start a checkout or open the portal for the account. */
  canManage: boolean;
}

/** What makes `mounts: { '/billing': billing }` work, and a plain `fetch` for any other server. */
export interface BillingService {
  /** Serves a request with the base path removed or still in place. */
  fetch: (this: void, request: Request) => Promise<Response>;
  /** Billing has no addresses outside its mount. */
  rootPaths: (this: void, basePath: string) => readonly string[];
  /**
   * Called by Velveteen as it mounts the service.
   *
   * @throws BillingError when `publicOrigin` or `mountPath` differs from `origin` or `basePath`.
   */
  start: (
    this: void,
    mount: { publicOrigin: string; mountPath: string },
  ) => { fetch: (this: void, request: Request) => Promise<Response> };
}

/** The settings of the routes, checked and copied from the options. */
export interface Site {
  origin: string;
  basePath: string;
  account: (request: Request) => BillingAccount | null | Promise<BillingAccount | null>;
  signInPage: string | undefined;
  promotionCodes: boolean;
}

const invalid = (message: string) => new BillingError('invalid-input', message);

const isLoopback = (hostname: string) =>
  hostname === 'localhost' ||
  hostname.endsWith('.localhost') ||
  hostname === '[::1]' ||
  /^127\.\d+\.\d+\.\d+$/.test(hostname);

/** Exactly an HTTPS origin or an HTTP loopback origin, as `new URL(value).origin` writes it. */
function isOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const { origin, protocol, hostname } = new URL(value);
  return (
    origin === value && (protocol === 'https:' || (protocol === 'http:' && isLoopback(hostname)))
  );
}

/** A path as a URL writes it, with no query and no trailing slash. */
const isBasePath = (value: unknown): value is string =>
  typeof value === 'string' &&
  (value === '/' ||
    (/^(?:\/[^/?#\\]+)+$/.test(value) && new URL(value, 'https://x.test').pathname === value));

/**
 * Whether a value is a path on the same origin, with any query. Its path is checked as written and
 * decoded once, so an encoded `//`, backslash or control character is refused too.
 */
function isLocalPath(value: unknown): value is string {
  if (typeof value !== 'string' || !value.startsWith('/')) return false;
  const path = value.split(/[?#]/, 1)[0]!;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return false;
  }
  const forms = [path, decoded];
  if (!forms.every((form) => !form.startsWith('//') && !/[\\\p{Cc}]/u.test(form))) return false;
  // The URL parser resolves `..`, which can leave two slashes at the front.
  return forms.every((form) => !new URL(`https://x.test${form}`).pathname.startsWith('//'));
}

/** The longest `returnTo` a checkout saves. */
const RETURN_LIMIT = 2048;
/** The longest body of a checkout or portal form. */
const FORM_LIMIT = 16 * 1024;

export function checkSite(options: {
  origin: string;
  basePath?: string;
  account: Site['account'];
  signInPage?: string;
  promotionCodes?: boolean;
}): Site {
  const { origin, basePath = '/billing', account, signInPage, promotionCodes = true } = options;
  if (!isOrigin(origin)) {
    throw invalid('origin is exactly an HTTPS origin or an HTTP loopback origin.');
  }
  if (!isBasePath(basePath)) throw invalid('basePath is a path, such as /billing.');
  if (typeof account !== 'function') throw invalid('account is a function of the request.');
  if (signInPage !== undefined && !isLocalPath(signInPage)) {
    throw invalid('signInPage is a path on the same origin.');
  }
  return { origin, basePath, account, signInPage, promotionCodes };
}

const answer = (status: number, headers: Record<string, string> = {}): Response =>
  new Response(null, { status, headers: { 'cache-control': 'no-store', ...headers } });

const redirect = (location: string): Response => answer(303, { location });

export function createRoutes(
  context: BillingContext,
  refresh: (accountId: string, onSaved?: (reading: Reading) => void) => Promise<unknown>,
): BillingService {
  const { report, site, store } = context;
  const { origin, basePath, signInPage } = site;
  const { press, portal, sessionOf } = createCheckout(context, refresh);
  const receive = createWebhook(context, refresh);

  /** The address of a way back, with its query kept and `billing` set to the outcome. */
  function wayBack(returnTo: string, outcome?: string): string {
    const url = new URL(origin + returnTo);
    if (outcome !== undefined) {
      const kept = url.search
        .slice(1)
        .split('&')
        .filter((pair) => pair !== '' && !new URLSearchParams(pair).has('billing'));
      url.search = [...kept, `billing=${outcome}`].join('&');
    }
    return url.href;
  }

  /** A browser says where a form came from, which no other site can fake. */
  function isFromHere(request: Request): boolean {
    const from = request.headers.get('sec-fetch-site');
    if (from !== null) return from === 'same-origin';
    return request.headers.get('origin') === origin;
  }

  async function signedIn(request: Request): Promise<BillingAccount | null> {
    const found = await site.account(request);
    if (found === null || found === undefined) return null;
    const { id, email, canManage } = found;
    assertAccountId(id);
    return {
      id,
      // An account written in JavaScript can give anything, and only `true` may manage.
      canManage: Object.is(canManage, true),
      ...(typeof email === 'string' ? { email } : {}),
    };
  }

  function toSignIn(returnTo: string): Response {
    if (signInPage === undefined) return answer(401);
    const url = new URL(origin + signInPage);
    url.searchParams.set('returnTo', returnTo);
    return redirect(url.href);
  }

  /** A route a person posts a form to, which changes something at Stripe. */
  function button(
    code: 'checkout-failed' | 'portal-failed',
    run: (account: BillingAccount, form: FormData, returnTo: string) => Promise<Response>,
  ) {
    return async (request: Request): Promise<Response> => {
      if (!isFromHere(request)) return answer(403);
      let form: FormData;
      try {
        // Read within limits, and not copied: `account` finds the body already read.
        const bytes = await bytesOf(request, FORM_LIMIT);
        if (typeof bytes === 'number') return answer(bytes);
        const type = request.headers.get('content-type') ?? '';
        form = await new Response(bytes, { headers: { 'content-type': type } }).formData();
      } catch {
        return answer(400);
      }
      const returnTo = form.get('returnTo') ?? '/';
      if (!isLocalPath(returnTo) || returnTo.length > RETURN_LIMIT) return answer(400);
      let accountId: string | undefined;
      try {
        const account = await signedIn(request);
        if (account === null) return toSignIn(returnTo);
        accountId = account.id;
        if (!account.canManage) return answer(403);
        return await run(account, form, returnTo);
      } catch (error) {
        // A catalog that was not pushed has been reported as that, and an account closed while
        // this ran is no failure.
        const known = ['catalog-not-pushed', 'account-closed'];
        if (!(error instanceof BillingError && known.includes(error.code))) {
          report(code, 'Stripe or the store failed, so nothing was opened.', accountId);
        }
        return redirect(wayBack(returnTo, 'failed'));
      }
    };
  }

  const checkout = button('checkout-failed', async (account, form, returnTo) => {
    const name = form.get('price');
    const found = typeof name === 'string' ? catalogPrice(context, name) : undefined;
    if (found === undefined || found.product.retired) return answer(400);
    const pressed = await press(account, name as string, returnTo);
    if ('url' in pressed) return redirect(pressed.url);
    if ('back' in pressed) return redirect(wayBack(returnTo, pressed.back));
    return redirect(await portal(pressed.portal, wayBack(returnTo)));
  });

  const openPortal = button('portal-failed', async (account, _form, returnTo) => {
    let foreign = false;
    await refresh(account.id, (reading) => {
      foreign = reading.foreign.length > 0;
    });
    // The portal shows a customer's invoices and cards, and this one may be someone else's now.
    if (foreign) return redirect(wayBack(returnTo, 'failed'));
    const { record } = await store.load(account.id);
    const customer = record.customers.find(({ deleted }) => !deleted)?.id;
    if (customer === undefined) return redirect(wayBack(returnTo));
    return redirect(await portal(customer, wayBack(returnTo)));
  });

  /** How the checkout of a session ended, from what was read, or `undefined` if not theirs. */
  async function outcomeOf(accountId: string, id: string): Promise<string | undefined> {
    const session = await sessionOf(accountId, id);
    if (session === undefined) return undefined;
    await refresh(accountId);
    const { record } = await store.load(accountId);
    return paymentOf(record, id) ?? (session.status === 'complete' ? 'processing' : 'failed');
  }

  async function wayFromCheckout(request: Request): Promise<Response> {
    const { searchParams, search } = new URL(request.url);
    const session = searchParams.get('session');
    const cancelled = searchParams.get('cancelled') === '1';
    if (session === null && !cancelled) return answer(404);
    let account: BillingAccount | null;
    try {
      account = await signedIn(request);
    } catch {
      report('checkout-failed', 'The way back from a checkout could not tell who was asking.');
      return answer(500);
    }
    const here = `${basePath === '/' ? '' : basePath}/return${search}`;
    if (account === null) return toSignIn(here);
    let returnTo = '/';
    try {
      const { record } = await store.load(account.id);
      const saved = record.checkout?.returnTo;
      if (isLocalPath(saved)) returnTo = saved;
      if (cancelled) return redirect(wayBack(returnTo, 'cancelled'));
      const outcome = await outcomeOf(account.id, session!);
      return outcome === undefined ? answer(404) : redirect(wayBack(returnTo, outcome));
    } catch {
      report(
        'checkout-failed',
        'The way back from a checkout could not tell how it ended.',
        account.id,
      );
      // The person may have paid.
      return redirect(wayBack(returnTo, cancelled ? 'cancelled' : 'processing'));
    }
  }

  const routes = new Map([
    ['/checkout', { method: 'POST', serve: checkout }],
    ['/portal', { method: 'POST', serve: openPortal }],
    ['/return', { method: 'GET', serve: wayFromCheckout }],
    ['/webhook', { method: 'POST', serve: async (request) => answer(await receive(request)) }],
  ]);

  async function serve(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const mounted = basePath !== '/' && pathname.startsWith(`${basePath}/`);
    const route = routes.get(mounted ? pathname.slice(basePath.length) : pathname);
    if (route === undefined) return answer(404);
    if (request.method !== route.method) return answer(405, { allow: route.method });
    return route.serve(request);
  }

  return {
    fetch: serve,
    rootPaths: () => [],
    start({ publicOrigin, mountPath }) {
      if (publicOrigin !== origin) {
        throw invalid('The application answers at another origin than billing was given.');
      }
      if (mountPath !== basePath) {
        throw invalid('Billing is mounted at another path than its basePath.');
      }
      return { fetch: serve };
    },
  };
}

/** How the payment of a completed session stands, or `undefined` if no read saw it complete. */
function paymentOf(record: AccountRecord, id: string): string | undefined {
  const fact = record.facts?.sessions.find((session) => session.id === id);
  if (fact === undefined) return undefined;
  if (fact.subscription === null) {
    if (fact.charge === null) return fact.total === 0 ? 'paid' : 'processing';
    if (fact.charge.status === 'succeeded') return 'paid';
    return fact.charge.status === 'failed' ? 'failed' : 'processing';
  }
  if (fact.firstInvoice?.paid) return 'paid';
  // A slow payment that failed leaves its subscription owing.
  const owing = record.facts!.subscriptions.find((found) => found.id === fact.subscription);
  const status = owing?.status;
  const failed = ['past_due', 'unpaid', 'canceled', 'incomplete_expired'];
  return status !== undefined && failed.includes(status) ? 'failed' : 'processing';
}
