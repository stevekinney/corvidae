// `test-billing-consumer.ts` copies this into the installed copy of `billing-consumer/` and runs it
// there, after the application's own build. It drives the built Worker in workerd the way a browser
// and Stripe would: the pages' own forms, and signed thin events. Stripe is billing's stand-in,
// which answers the Worker's requests from outside it.
import { createStripeStandIn, type StripeStandIn } from '@lostgradient/billing/testing';
import { withWorker } from '@lostgradient/workerd-testing';
import { deepStrictEqual, match, ok, strictEqual } from 'node:assert';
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
    const env = request.headers.has('x-no-database')
      ? Object.create(environment, { DB: { value: undefined } })
      : environment;
    const asked = new Request(environment.PUBLIC_ORIGIN + pathname + search, request);
    return worker.fetch(asked, env, context);
  },
};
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
        await run(await open(standIn, (input, init) => worker.dispatchFetch(input, init)));
      } catch (error) {
        console.error(worker.logs());
        throw error;
      }
    },
  );
  console.log(`billing consumer: ${name} passed`);
}

type Dispatch = Parameters<Parameters<typeof withWorker>[1]>[0]['dispatchFetch'];

async function open(standIn: StripeStandIn, dispatchFetch: Dispatch) {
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
  async function pay(account: string, checkout: Form) {
    const location = await submit(account, checkout);
    match(location, /^https:\/\/checkout\.stripe\.test\//);
    const { data: customers } = await stripe.customers.list({ limit: 100 });
    const listed = await Promise.all(
      customers.map(({ id }) => stripe.checkout.sessions.list({ customer: id, limit: 100 })),
    );
    const session = listed.flatMap(({ data }) => data).find((one) => one.url === location);
    ok(session, `no Checkout Session at ${location}`);
    return { session: session.id, ...standIn.completeSession(session.id) };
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

  return { standIn, page, send, submit, formOn, pay, deliver, isOpen, runSchedule, status };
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
      ok(!html.includes('aria-pressed="true"'), `${path} marks an account`);
      ok(!html.includes('Signed in as'), `${path} says someone is signed in`);
      strictEqual(html.includes('Pick an account'), path !== '/', `${path} asks for an account`);
    }
  }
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

  // The locked page's own form.
  const paid = await pay(ada, await formOn(ada, '/export', '/billing/checkout', 'pro.monthly'));
  // Paid, but neither the return address nor an event has arrived: loading a page unlocks nothing.
  strictEqual(await isOpen(ada), false);
  ok(!(await page(ada, '/export?billing=paid')).includes('Exporting is open.'));
  await deliver('v1.checkout.session.completed', paid.session);
  strictEqual(await isOpen(ada), true);
  match(await page(ada, '/plan'), /Renews on/);

  strictEqual(await isOpen(grace), false);
  match(await page(grace, '/plan'), /No plan/);

  const portal = await submit(ada, await formOn(ada, '/plan', '/billing/portal'));
  match(portal, /^https:\/\/billing\.stripe\.test\//);

  ok(paid.subscription, 'paying for the plan made no subscription');
  standIn.endSubscription(paid.subscription);
  await deliver('v1.customer.subscription.deleted', paid.subscription);
  strictEqual(await isOpen(ada), false);

  // A cancellation whose event never arrives shows after the scheduled run.
  const theirs = await pay(grace, await formOn(grace, '/', '/billing/checkout', 'pro.monthly'));
  await deliver('v1.checkout.session.completed', theirs.session);
  ok(theirs.subscription, 'paying for the plan made no subscription');
  standIn.endSubscription(theirs.subscription);
  strictEqual(await isOpen(grace), true);
  await application.runSchedule();
  strictEqual(await isOpen(grace), false);
});

await fromEmpty(
  'the one-time purchase',
  async ({ standIn, page, formOn, pay, deliver, isOpen }) => {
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
    match(owned, /Yours/);

    strictEqual(await isOpen(grace), false);
    const others = await page(grace, '/plan');
    deepStrictEqual(
      ['Export pack', 'Yours'].filter((word) => others.includes(word)),
      [],
    );

    ok(paid.charge, 'paying for the pack made no charge');
    standIn.refund(paid.charge);
    await deliver('v1.charge.refunded', paid.charge);
    strictEqual(await isOpen(ada), false);
    match(await page(ada, '/plan'), /Refunded/);
  },
);
