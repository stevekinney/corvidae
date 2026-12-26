// `testing/workerd/scripts/test-billing-consumer.ts` copies this into the installed copy of
// `testing/workerd/billing-consumer/` and runs it there, after the application's own build. It drives the built Worker in workerd the way a browser
// and Stripe would: the pages' own forms, and signed thin events. Stripe is billing's stand-in,
// which answers the Worker's requests from outside it.
import { createStripeStandIn, type StripeStandIn } from '@lostgradient/billing/testing';
import { withWorker } from '@lostgradient/workerd-testing';
import { deepStrictEqual, doesNotMatch, match, ok, rejects, strictEqual } from 'node:assert';
import { join } from 'node:path';
import { Stripe } from 'stripe';

const project = import.meta.dir;
// Miniflare resolves the Worker entry against the working directory.
process.chdir(project);

// What the application deploys with, read from its own file so that the test runs that.
const deployed = Bun.JSONC.parse(await Bun.file(join(project, 'wrangler.jsonc')).text()) as {
  main: string;
  compatibility_date: string;
  compatibility_flags: string[];
  assets: { directory: string; binding: string };
  d1_databases: { binding: string }[];
  triggers: { crons: string[] };
  vars: { PUBLIC_ORIGIN: string };
};
// `workerd-testing` gives a Worker's files this one name, whatever the file asks for.
strictEqual(deployed.assets.binding, 'ASSETS', 'the test can only bind assets as ASSETS');
// One schedule, once a day.
strictEqual(deployed.triggers.crons.length, 1);
match(deployed.triggers.crons[0] ?? '', /^\d+ \d+ \* \* \*$/);

const origin = deployed.vars.PUBLIC_ORIGIN;
const secretKey = 'sk_test_billing_consumer';
const webhookSecret = 'whsec_billing_consumer_fixture';
const policy = [
  "form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
  "frame-ancestors 'none'",
].join('; ');

// `push` is a command, not an export, so it is loaded by its file.
const command: {
  runBillingCommand(
    parameters: string[],
    host: {
      environment: Record<string, string | undefined>;
      isTerminal: boolean;
      confirm: () => Promise<boolean>;
      write: (line: string) => void;
      writeError: (line: string) => void;
      fetch: StripeStandIn['fetch'];
    },
  ): Promise<number>;
} = await import(join(project, 'node_modules/@lostgradient/billing/dist/command.js'));

interface Form {
  action: string;
  method: string;
  fields: Record<string, string>;
  /** The values of its named buttons, one of which a press adds. */
  choices: string[];
}

/** The forms of a page, with their hidden fields. */
async function formsIn(html: string): Promise<Form[]> {
  const forms: Form[] = [];
  const rewriter = new HTMLRewriter()
    .on('form', {
      element: (element) => {
        const action = element.getAttribute('action') ?? '';
        const method = (element.getAttribute('method') ?? 'get').toUpperCase();
        forms.push({ action, method, fields: {}, choices: [] });
      },
    })
    .on('form input[type="hidden"]', {
      element: (element) => {
        const form = forms.at(-1);
        const name = element.getAttribute('name');
        if (form && name) form.fields[name] = element.getAttribute('value') ?? '';
      },
    })
    .on('form button[name]', {
      element: (element) => {
        forms.at(-1)?.choices.push(element.getAttribute('value') ?? '');
      },
    });
  await rewriter.transform(new Response(html)).text();
  return forms;
}

// Under Bun, `dispatchFetch` hands the Worker workerd's own loopback address instead of the one it
// was asked for, and Velveteen answers 421 to any address but its public one. This entry puts the
// public address back, and is otherwise the application's Worker with two things a test needs:
// `workerd-testing` can't fire a schedule, so an address runs the `scheduled` handler, and a header
// takes the database away, as if the first migration had failed.
const entry = join(project, 'at-public-origin.js');
await Bun.write(
  entry,
  `import worker from './${deployed.main}';
export default {
  async fetch(request, environment, context) {
    const { pathname, search } = new URL(request.url);
    if (pathname === '/__scheduled') {
      await worker.scheduled({}, environment, context);
      return new Response(null);
    }
    let env = environment;
    if (request.headers.has('x-no-database')) {
      env = Object.create(environment, { DB: { value: undefined } });
    } else if (request.headers.has('x-slow-database')) {
      env = Object.create(environment, { DB: { value: slow(environment.DB) } });
    }
    const asked = new Request(environment.PUBLIC_ORIGIN + pathname + search, request);
    return worker.fetch(asked, env, context);
  },
};

// A database whose first statement waits until the test lets it go.
function slow(database) {
  let waited = false;
  return {
    async exec(sql) {
      if (!waited) {
        waited = true;
        await fetch('https://slow.test/');
      }
      return database.exec(sql);
    },
    prepare: (sql) => database.prepare(sql),
    batch: (statements) => database.batch(statements),
  };
}
`,
);

/** One case, from an empty D1 store and an empty Stripe account. */
async function fromEmpty(
  name: string,
  run: (application: Awaited<ReturnType<typeof open>>) => Promise<void>,
): Promise<void> {
  const standIn = createStripeStandIn({ secretKey });
  const written: string[] = [];
  const exit = await command.runBillingCommand(
    ['push', '--catalog', join(project, 'catalog.ts'), '--yes'],
    {
      environment: { STRIPE_SECRET_KEY: secretKey },
      isTerminal: false,
      confirm: async () => false,
      write: (line) => written.push(line),
      writeError: (line) => written.push(line),
      fetch: standIn.fetch,
    },
  );
  strictEqual(exit, 0, written.join('\n'));

  // Holds a slow start: `reached` once the Worker is in it, and `release` to let it finish.
  const gate = { reached: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };

  await withWorker(
    {
      entry,
      assets: join(project, deployed.assets.directory),
      d1Databases: deployed.d1_databases.map(({ binding }) => binding),
      compatibilityDate: deployed.compatibility_date,
      compatibilityFlags: deployed.compatibility_flags,
      exactCompatibilityFlags: true,
      bindings: {
        ...deployed.vars,
        STRIPE_SECRET_KEY: secretKey,
        STRIPE_WEBHOOK_SECRET: webhookSecret,
      },
      outboundService: async (request) => {
        const url = new URL(request.url);
        if (url.host === 'slow.test') {
          gate.reached.resolve();
          await gate.release.promise;
          return new Response(null);
        }
        if (url.host !== 'api.stripe.com') return new Response('Not Stripe', { status: 502 });
        const answer = await standIn.fetch(url, {
          method: request.method,
          headers: [...request.headers],
          ...(request.method === 'GET' ? {} : { body: await request.text() }),
        });
        return new Response(await answer.text(), {
          status: answer.status,
          headers: [...answer.headers],
        });
      },
    },
    async (worker) => {
      try {
        await run(await open(standIn, gate, (input, init) => worker.dispatchFetch(input, init)));
      } catch (error) {
        console.error(worker.logs());
        throw error;
      }
    },
  );
  console.log(`billing consumer: ${name} passed`);
}

type Dispatch = Parameters<Parameters<typeof withWorker>[1]>[0]['dispatchFetch'];

type Gate = Record<'reached' | 'release', PromiseWithResolvers<void>>;

async function open(standIn: StripeStandIn, gate: Gate, dispatchFetch: Dispatch) {
  const stripe = new Stripe(secretKey, {
    httpClient: Stripe.createFetchHttpClient(standIn.fetch as typeof fetch),
  });
  const cookie = (account: string | null) =>
    account === null ? {} : { cookie: `account=${account}` };

  async function page(account: string | null, path: string): Promise<string> {
    const response = await dispatchFetch(`${origin}${path}`, { headers: cookie(account) });
    strictEqual(response.status, 200, `${path} answered ${response.status}`);
    strictEqual(response.headers.get('content-security-policy'), policy, `${path} policy`);
    return response.text();
  }

  /** Submits a form the way a browser does, with the button pressed if it has a name. */
  async function send(account: string | null, form: Form, pressed?: string) {
    const fields = new URLSearchParams(form.fields);
    // The only named buttons are the account's.
    if (pressed !== undefined) fields.set('account', pressed);
    const posts = form.method === 'POST';
    return dispatchFetch(`${origin}${form.action}${posts ? '' : `?${fields}`}`, {
      method: form.method,
      redirect: 'manual',
      headers: {
        ...cookie(account),
        origin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      ...(posts ? { body: fields.toString() } : {}),
    });
  }

  /** Submits a form, and returns where it is sent. */
  async function submit(account: string | null, form: Form): Promise<string> {
    const response = await send(account, form);
    strictEqual(response.status, 303, `${form.action} answered ${response.status}`);
    return response.headers.get('location') ?? '';
  }

  async function formOn(account: string | null, path: string, action: string, price?: string) {
    const forms = await formsIn(await page(account, path));
    const found = forms.find(
      (one) => one.action === action && (price === undefined || one.fields['price'] === price),
    );
    ok(found, `${path} has no form for ${price ?? action}`);
    return found;
  }

  /** Follows a checkout form to Stripe, pays, and returns the session and what paying made. */
  async function pay(
    account: string,
    checkout: Form,
    options: { payment?: 'processing'; promotionCode?: string } = {},
  ) {
    const location = await submit(account, checkout);
    match(location, /^https:\/\/checkout\.stripe\.test\//);
    const { data: customers } = await stripe.customers.list({ limit: 100 });
    const listed = await Promise.all(
      customers.map(({ id }) => stripe.checkout.sessions.list({ customer: id, limit: 100 })),
    );
    const session = listed.flatMap(({ data }) => data).find((one) => one.url === location);
    ok(session, `no Checkout Session at ${location}`);
    return { session: session.id, ...standIn.completeSession(session.id, options) };
  }

  /** A code for part of the price, every month, as a seller makes one in Stripe. */
  async function discountCode(percent: number): Promise<string> {
    const coupon = await stripe.coupons.create({ percent_off: percent, duration: 'forever' });
    const promotion = { type: 'coupon' as const, coupon: coupon.id };
    const made = await stripe.promotionCodes.create({ promotion });
    return made.code;
  }

  /** Asks for the drawing the way the page's link does. */
  async function drawing(account: string | null) {
    const response = await dispatchFetch(`${origin}/export/drawing`, { headers: cookie(account) });
    const disposition = response.headers.get('content-disposition');
    const attached = disposition?.startsWith('attachment') ?? false;
    return { status: response.status, attached, body: await response.text() };
  }

  /** Sends what Stripe would: a signed thin event that only says which object changed. */
  async function deliver(type: string, id: string): Promise<void> {
    const payload = JSON.stringify({
      object: 'v2.core.event',
      type,
      related_object: { id },
    });
    const signature = await stripe.webhooks.generateTestHeaderStringAsync({
      payload,
      secret: webhookSecret,
    });
    const response = await dispatchFetch(`${origin}/billing/webhook`, {
      method: 'POST',
      headers: { 'stripe-signature': signature },
      body: payload,
    });
    strictEqual(response.status, 200, `${type} answered ${response.status}`);
  }

  async function isOpen(account: string): Promise<boolean> {
    const html = await page(account, '/export');
    return html.includes('Exporting is open.');
  }

  /** What the cron trigger does. */
  async function runSchedule(): Promise<void> {
    const response = await dispatchFetch(`${origin}/__scheduled`);
    strictEqual(response.status, 200, `the schedule answered ${response.status}`);
  }

  async function status(headers: Record<string, string>): Promise<number> {
    const response = await dispatchFetch(`${origin}/`, { headers });
    return response.status;
  }

  /** A visitor who asks for a page and leaves while the application is still starting. */
  async function leaveDuringStart(): Promise<void> {
    const leaving = new AbortController();
    const left = dispatchFetch(`${origin}/`, {
      headers: { 'x-slow-database': 'yes' },
      signal: leaving.signal,
    });
    await gate.reached.promise;
    leaving.abort();
    await rejects(left);
    gate.release.resolve();
  }

  /** Whether the pricing page offers to sell a price. */
  async function offers(account: string | null, price: string): Promise<boolean> {
    const forms = await formsIn(await page(account, '/'));
    return forms.some((one) => one.action === '/billing/checkout' && one.fields['price'] === price);
  }

  async function postAccount(type: string, body: string): Promise<number> {
    const response = await dispatchFetch(`${origin}/account`, {
      method: 'POST',
      redirect: 'manual',
      headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': type },
      body,
    });
    return response.status;
  }

  return {
    standIn,
    page,
    send,
    submit,
    formOn,
    pay,
    deliver,
    isOpen,
    runSchedule,
    status,
    leaveDuringStart,
    offers,
    postAccount,
    discountCode,
    drawing,
  };
}

const ada = 'account-1';
const grace = 'account-2';

await fromEmpty('the monthly plan', async (application) => {
  const { standIn, page, send, submit, formOn, pay, deliver, isOpen } = application;

  // A start that fails is not kept: the next request tries again.
  strictEqual(await application.status({ 'x-no-database': 'yes' }), 500);
  strictEqual(await application.status({}), 200);

  // Signed out, and with a cookie that names no account, nobody is picked.
  for (const visitor of [null, '', 'account-9']) {
    for (const path of ['/', '/plan', '/export']) {
      const html = await page(visitor, path);
      // Two plain buttons: nothing is pressed, and they are not joined into one control.
      ok(!html.includes('aria-pressed'), `${path} marks an account`);
      ok(!html.includes('cinder-button-group'), `${path} joins the accounts`);
      ok(!html.includes('Signed in as'), `${path} says someone is signed in`);
    }
    match(await page(visitor, '/plan'), /Pick an account/);
    match(await page(visitor, '/export'), /Sign in to export your drawings/);
  }
  match(await page(ada, '/'), /cinder-button-group/);

  // The notice follows the title, so that the title is at the same height with or without it.
  for (const [outcome, variant] of [
    ['paid', 'success'],
    ['failed', 'danger'],
    ['disputed', 'warning'],
    ['cancelled', 'neutral'],
  ]) {
    for (const path of ['/', '/plan', '/export']) {
      const html = await page(ada, `${path}?billing=${outcome}`);
      const notice = new RegExp(`<div[^>]*role="alert"[^>]*>`).exec(html);
      ok(notice, `${path} has no notice for ${outcome}`);
      match(notice[0], new RegExp(`data-cinder-variant="${variant}"`), `${path} ${outcome}`);
      ok(html.indexOf('<h1') >= 0 && html.indexOf('<h1') < notice.index, `${path} title order`);
      if (outcome === 'failed')
        match(html, /Billing could not finish that, and nothing was charged/);
    }
  }

  // A body that is not a form names no account.
  const notAForm = await application.postAccount('text/plain', 'account-1');
  strictEqual(notAForm, 400);
  const asked = await submit(null, await formOn(null, '/', '/billing/checkout', 'pro.monthly'));
  strictEqual(asked, `${origin}/plan?returnTo=%2Fplan`);
  match(await page(null, asked.slice(origin.length)), /Pick an account/);

  // Picking an account, and signing out.
  const signIn = await formOn(null, '/plan', '/account');
  deepStrictEqual(signIn.choices, [ada, grace]);
  const picked = await send(null, signIn, grace);
  strictEqual(picked.status, 303);
  match(picked.headers.get('set-cookie') ?? '', /^account=account-2;/);
  const unknown = await send(null, signIn, 'account-9');
  strictEqual(unknown.status, 400);
  strictEqual(unknown.headers.get('set-cookie'), null);
  const signedOut = await send(ada, await formOn(ada, '/plan', '/sign-out'));
  strictEqual(signedOut.status, 303);
  match(signedOut.headers.get('set-cookie') ?? '', /^account=;.*(Max-Age=0|1970)/i);

  strictEqual(await isOpen(ada), false);
  match(await page(ada, '/plan'), /No plan/);
  // The drawing is kept by its own address, not by the page leaving out the link.
  for (const visitor of [null, ada]) {
    const refused = await application.drawing(visitor);
    strictEqual(refused.status, 403);
    ok(!refused.body.includes('<svg'), 'a refusal carries the drawing');
  }

  // The locked page's own form.
  const paid = await pay(ada, await formOn(ada, '/export', '/billing/checkout', 'pro.monthly'));
  // Paid, but neither the return address nor an event has arrived: loading a page unlocks nothing.
  strictEqual(await isOpen(ada), false);
  doesNotMatch(await page(ada, '/export?billing=paid'), /Exporting is open\./);
  await deliver('v1.checkout.session.completed', paid.session);
  strictEqual(await isOpen(ada), true);
  match(await page(ada, '/plan'), /Renews on/);
  doesNotMatch(await page(ada, '/plan'), /discount/, 'a full price is called a discount');
  match(await page(ada, '/export'), /href="\/export\/drawing"/);
  const given = await application.drawing(ada);
  deepStrictEqual([given.status, given.attached], [200, true]);
  match(given.body, /^<svg/);
  match(await page(ada, '/'), /Keeps exporting if your plan ends\./);
  // The card for the plan leads to it rather than selling it again.
  strictEqual(await application.offers(ada, 'pro.monthly'), false);
  match(await page(ada, '/'), /See your plan/);
  strictEqual(await application.offers(ada, 'export-pack.lifetime'), true);

  strictEqual(await isOpen(grace), false);
  match(await page(grace, '/plan'), /No plan/);

  const portal = await submit(ada, await formOn(ada, '/plan', '/billing/portal'));
  match(portal, /^https:\/\/billing\.stripe\.test\//);

  ok(paid.subscription, 'paying for the plan made no subscription');
  standIn.endSubscription(paid.subscription, { atPeriodEnd: true });
  await deliver('v1.customer.subscription.updated', paid.subscription);
  strictEqual(await application.offers(ada, 'pro.monthly'), false);
  match(await page(ada, '/'), /Your plan ends on/);

  standIn.setSubscriptionStatus(paid.subscription, 'past_due');
  await deliver('v1.customer.subscription.updated', paid.subscription);
  strictEqual(await application.offers(ada, 'pro.monthly'), false);
  match(await page(ada, '/'), /Payment problem/);
  match(await page(ada, '/'), /Your last payment did not go through\./);
  match(await page(ada, '/plan'), /Update payment method/);
  // Stripe is still trying, so what the plan gives is listed and open.
  match(await page(ada, '/plan'), /Export your drawings/);
  strictEqual(await isOpen(ada), true);

  // Once Stripe gives up, nothing is listed, and the locked page sends its visitor to the plan.
  standIn.setSubscriptionStatus(paid.subscription, 'unpaid');
  await deliver('v1.customer.subscription.updated', paid.subscription);
  doesNotMatch(await page(ada, '/plan'), /Export your drawings/, 'unpaid gives nothing');
  strictEqual(await isOpen(ada), false);
  const kept = await application.drawing(ada);
  strictEqual(kept.status, 403);
  doesNotMatch(await page(ada, '/'), /Keeps exporting/, 'nothing is open to keep');
  const locked = await page(ada, '/export');
  match(locked, /Your last payment for Pro did not go through, so exporting is off\./);
  match(locked, /See your plan/);
  match(locked, /buy the export pack/);
  ok(!locked.includes('Get Pro'), 'a plan that stands is not sold again');

  standIn.endSubscription(paid.subscription);
  await deliver('v1.customer.subscription.deleted', paid.subscription);
  strictEqual(await isOpen(ada), false);
  strictEqual(await application.offers(ada, 'pro.monthly'), true);
  match(await page(ada, '/'), /Your plan ended on/);

  // A cancellation whose event never arrives shows after the scheduled run.
  const promotionCode = await application.discountCode(25);
  const theirs = await pay(grace, await formOn(grace, '/', '/billing/checkout', 'pro.monthly'), {
    promotionCode,
  });
  await deliver('v1.checkout.session.completed', theirs.session);
  ok(theirs.subscription, 'paying for the plan made no subscription');
  match(await page(grace, '/plan'), /Your discount makes the next bill \$9\.00 before tax, on /);
  standIn.endSubscription(theirs.subscription);
  strictEqual(await isOpen(grace), true);
  await application.runSchedule();
  strictEqual(await isOpen(grace), false);

  // A slow payment that has not finished.
  const slow = await pay(grace, await formOn(grace, '/', '/billing/checkout', 'pro.monthly'), {
    payment: 'processing',
  });
  await deliver('v1.checkout.session.completed', slow.session);
  match(
    await page(grace, '/export'),
    /Your payment for Pro is still processing, so exporting is off/,
  );
});

await fromEmpty(
  'the one-time purchase',
  async ({ standIn, page, formOn, pay, deliver, isOpen, offers, leaveDuringStart, status }) => {
    // Its first request is left while the start is under way, and the next one still answers.
    await leaveDuringStart();
    strictEqual(await status({}), 200);

    strictEqual(await isOpen(ada), false);

    const paid = await pay(
      ada,
      await formOn(ada, '/', '/billing/checkout', 'export-pack.lifetime'),
    );
    strictEqual(await isOpen(ada), false);
    await deliver('v1.checkout.session.completed', paid.session);
    strictEqual(await isOpen(ada), true);
    const owned = await page(ada, '/plan');
    match(owned, /Export pack/);
    match(owned, /Export your drawings\. (<!--[^>]*-->)*Bought/);
    match(await page(ada, '/'), /Your export pack already includes this\./);
    // What was bought comes first, then that there is no plan, and neither calls it "Yours".
    ok(owned.indexOf('Export pack') < owned.indexOf('No monthly plan'), 'the purchase comes first');
    ok(!owned.includes('Yours'), 'an owned purchase needs no word');
    strictEqual(await offers(ada, 'export-pack.lifetime'), false);
    match(await page(ada, '/'), /See your purchase/);
    strictEqual(await offers(ada, 'pro.monthly'), true);

    strictEqual(await isOpen(grace), false);
    const others = await page(grace, '/plan');
    match(others, /No plan/);
    ok(!others.includes('Export pack'), 'another account sees the purchase');

    ok(paid.charge, 'paying for the pack made no charge');
    const dispute = standIn.openDispute(paid.charge);
    await deliver('v1.charge.dispute.created', dispute);
    match(await page(ada, '/plan'), /Disputed/);
    match(await page(ada, '/'), /Disputed/);
    strictEqual(await offers(ada, 'export-pack.lifetime'), false);
    match(await page(ada, '/'), /This payment is disputed\./);
    doesNotMatch(await page(ada, '/'), /already includes/, 'a disputed pack opens nothing');
    const disputed = await page(ada, '/export');
    match(disputed, /Your export pack payment is disputed, so exporting is off\./);
    match(disputed, /See your purchase/);
    match(disputed, /get Pro/);
    ok(!disputed.includes('buy the export pack'), 'a disputed pack is not sold again');
    standIn.settleDispute(dispute, 'won');
    await deliver('v1.charge.dispute.closed', dispute);

    standIn.refund(paid.charge);
    await deliver('v1.charge.refunded', paid.charge);
    strictEqual(await isOpen(ada), false);
    match(await page(ada, '/plan'), /Refunded or reversed/);
    strictEqual(await offers(ada, 'export-pack.lifetime'), true);
    match(await page(ada, '/'), /Your earlier purchase was refunded or reversed/);

    const again = await pay(
      ada,
      await formOn(ada, '/', '/billing/checkout', 'export-pack.lifetime'),
      { payment: 'processing' },
    );
    await deliver('v1.checkout.session.completed', again.session);
    match(await page(ada, '/export'), /Your export pack payment is still processing, so exporting/);
  },
);
