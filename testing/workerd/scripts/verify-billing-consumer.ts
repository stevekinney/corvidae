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

const origin = 'https://consumer.test';
const secretKey = 'sk_test_billing_consumer';
const webhookSecret = 'whsec_billing_consumer_fixture';
const policy = "form-action 'self' https://checkout.stripe.com https://billing.stripe.com";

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
  fields: Record<string, string>;
}

/** The posted forms of a page, with their hidden fields. */
async function formsIn(html: string): Promise<Form[]> {
  const forms: Form[] = [];
  const rewriter = new HTMLRewriter()
    .on('form', {
      element: (element) => {
        forms.push({ action: element.getAttribute('action') ?? '', fields: {} });
      },
    })
    .on('form input[type="hidden"]', {
      element: (element) => {
        const form = forms.at(-1);
        const name = element.getAttribute('name');
        if (form && name) form.fields[name] = element.getAttribute('value') ?? '';
      },
    });
  await rewriter.transform(new Response(html)).text();
  return forms;
}

// Under Bun, `dispatchFetch` hands the Worker workerd's own loopback address instead of the one it
// was asked for, and Velveteen answers 421 to any address but its public one. This entry puts the
// public address back, and is otherwise the application's Worker.
const entry = join(project, 'at-public-origin.js');
await Bun.write(
  entry,
  `import worker from './artifact/worker/worker.js';
export default {
  fetch(request, environment, context) {
    const { pathname, search } = new URL(request.url);
    const asked = new Request(environment.PUBLIC_ORIGIN + pathname + search, request);
    return worker.fetch(asked, environment, context);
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
      assets: join(project, 'artifact/public'),
      d1Databases: ['DB'],
      compatibilityFlags: ['nodejs_compat'],
      bindings: {
        PUBLIC_ORIGIN: origin,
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
  const cookie = (account: string) => ({ cookie: `account=${account}` });

  async function page(account: string, path: string): Promise<string> {
    const response = await dispatchFetch(`${origin}${path}`, { headers: cookie(account) });
    strictEqual(response.status, 200, `${path} answered ${response.status}`);
    strictEqual(response.headers.get('content-security-policy'), policy, `${path} policy`);
    return response.text();
  }

  /** Posts a form the way a browser does, and returns where it is sent. */
  async function submit(account: string, form: Form): Promise<string> {
    const response = await dispatchFetch(`${origin}${form.action}`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        ...cookie(account),
        origin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form.fields).toString(),
    });
    strictEqual(response.status, 303, `${form.action} answered ${response.status}`);
    return response.headers.get('location') ?? '';
  }

  async function formOn(account: string, path: string, action: string, price?: string) {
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

  return { standIn, page, submit, formOn, pay, deliver, isOpen };
}

const ada = 'account-1';
const grace = 'account-2';

await fromEmpty(
  'the monthly plan',
  async ({ standIn, page, submit, formOn, pay, deliver, isOpen }) => {
    strictEqual(await isOpen(ada), false);
    match(await page(ada, '/plan'), /No plan/);

    // The locked page's own form.
    const paid = await pay(ada, await formOn(ada, '/export', '/billing/checkout', 'pro.monthly'));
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
  },
);

await fromEmpty(
  'the one-time purchase',
  async ({ standIn, page, formOn, pay, deliver, isOpen }) => {
    strictEqual(await isOpen(ada), false);

    const paid = await pay(
      ada,
      await formOn(ada, '/', '/billing/checkout', 'export-pack.lifetime'),
    );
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
