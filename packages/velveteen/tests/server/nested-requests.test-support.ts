/**
 * Which nested requests carry the person's `cookie` and `authorization` headers once `handleFetch`
 * has run, and what a nested response's `Set-Cookie` holds on its way to the browser. Written once
 * and run in Bun and in workerd.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { createApplication } from "../../src/server/index.ts";
import { createEvent } from "../../src/server/request.ts";
import type {
  ApplicationOptions,
  RequestEvent,
  ServerHooks,
} from "../../src/server/types.ts";

type HandleFetch = NonNullable<ServerHooks["handleFetch"]>;
type Sent = {
  url: string;
  cookie: string | null;
  authorization: string | null;
};

const routing = { version: 1 as const, nodes: [], routes: [] };
const options: ApplicationOptions = {
  publicOrigin: "https://app.test",
  generation: {
    directory: "/tmp/velveteen-nested-requests",
    manifest: {
      version: 1,
      basePath: "",
      routing,
      client: {
        file: "client.js",
        url: "/client.js",
        stylesheets: [],
        nodes: {},
      },
      server: { file: "server.js", nodes: {} },
      routes: {},
      assets: [],
      outputs: [],
    },
  },
};

const person = {
  cookie: "a=1; theme=a%3B%20b; a=2",
  authorization: "Bearer person",
};
const none = { cookie: null, authorization: null };
const own = "https://app.test/rewritten";
const foreign = [
  ["another host", "https://other.test/rewritten"],
  ["another port", "https://app.test:8443/rewritten"],
  ["a subdomain", "https://api.app.test/rewritten"],
  ["another scheme", "http://app.test/rewritten"],
] as const;

const requestFrom = () =>
  new Request("https://app.test/start", { headers: person });

/** Collects what is sent, inside the application and to the network, in order. */
async function withSent(
  respond: (request: Request) => Response,
  run: (dispatch: typeof fetch) => Promise<unknown>,
) {
  const sent: Sent[] = [];
  const answer = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    sent.push({
      url: request.url,
      cookie: request.headers.get("cookie"),
      authorization: request.headers.get("authorization"),
    });
    return respond(request);
  }) as typeof fetch;
  const network = spyOn(globalThis, "fetch").mockImplementation(answer);
  try {
    await run(answer);
  } finally {
    network.mockRestore();
  }
  return sent;
}

/** What one `event.fetch` call sends when this hook handles it. */
const sentBy = (
  handleFetch: HandleFetch | undefined,
  init?: RequestInit,
  respond: (request: Request) => Response = () => new Response("ok"),
  address = "/nested",
) =>
  withSent(respond, async (dispatch) => {
    const request = requestFrom();
    const { event } = createEvent(
      request,
      new URL(request.url),
      new AbortController().signal,
      dispatch,
      handleFetch ? { ...options, hooks: { handleFetch } } : options,
      { original: request, waitUntil() {} },
    );
    await event.fetch(address, init);
  });

const withChangedHeaders = (url: string, request: Request) => {
  const headers = new Headers(request.headers);
  headers.set("x-changed", "yes");
  return new Request(url, { method: request.method, headers });
};

const rewrites: [name: string, rewrite: (url: string) => HandleFetch][] = [
  [
    "new Request(url, request)",
    (url) =>
      ({ request, fetch }) =>
        fetch(new Request(url, request)),
  ],
  [
    "fetch(url, request)",
    (url) =>
      ({ request, fetch }) =>
        fetch(url, request),
  ],
  [
    "a clone with changed headers",
    (url) =>
      ({ request, fetch }) =>
        fetch(withChangedHeaders(url, request.clone())),
  ],
];

const globalRewrites: typeof rewrites = [
  [
    "the global fetch(new Request(url, request))",
    (url) =>
      ({ request }) =>
        fetch(new Request(url, request)),
  ],
  [
    "the global fetch(url, request)",
    (url) =>
      ({ request }) =>
        fetch(url, request),
  ],
  [
    "the global fetch of a clone with changed headers",
    (url) =>
      ({ request }) =>
        fetch(withChangedHeaders(url, request.clone())),
  ],
];

const redirectTo = (location: string) => (request: Request) =>
  request.url === location
    ? new Response("ok")
    : new Response(null, { status: 302, headers: { location } });

const calls: [name: string, init: RequestInit | undefined][] = [
  ["a plain call", undefined],
  ['credentials: "include"', { credentials: "include" }],
];

describe("the person's cookie and authorization headers", () => {
  for (const [call, init] of calls) {
    for (const [name, rewrite] of [...rewrites, ...globalRewrites])
      for (const [address, url] of foreign)
        test(`${name} to ${address} carries neither, for ${call}`, async () => {
          expect(await sentBy(rewrite(url), init)).toEqual([{ url, ...none }]);
        });

    for (const [address, url] of foreign)
      test(`event.fetch to ${address} carries neither, for ${call}`, async () => {
        expect(await sentBy(undefined, init, undefined, url)).toEqual([
          { url, ...none },
        ]);
      });

    for (const [name, rewrite] of rewrites) {
      test(`${name} to an own address carries both, for ${call}`, async () => {
        expect(await sentBy(rewrite(own), init)).toEqual([
          { url: own, ...person },
        ]);
      });

      test(`${name} from a foreign to an own address carries both, for ${call}`, async () => {
        expect(
          await sentBy(rewrite(own), init, undefined, "https://other.test/"),
        ).toEqual([{ url: own, ...person }]);
      });

      test(`${name} and a redirect from own to foreign carries both, then neither, for ${call}`, async () => {
        const [, url] = foreign[0];
        expect(await sentBy(rewrite(own), init, redirectTo(url))).toEqual([
          { url: own, ...person },
          { url, ...none },
        ]);
      });

      test(`${name} and a redirect from foreign to own carries neither, for ${call}`, async () => {
        const [, url] = foreign[0];
        expect(await sentBy(rewrite(url), init, redirectTo(own))).toEqual([
          { url, ...none },
          { url: own, ...none },
        ]);
      });
    }

    test(`a request passed on with another header changed carries both, for ${call}`, async () => {
      const passOn: HandleFetch = ({ request, fetch }) => {
        request.headers.set("x-changed", "yes");
        return fetch(request);
      };
      expect(await sentBy(passOn, init)).toEqual([
        { url: "https://app.test/nested", ...person },
      ]);
    });
  }

  for (const [name, rewrite] of rewrites)
    for (const url of [own, foreign[0][1]])
      test(`${name} to ${url} carries neither, for credentials: "omit"`, async () => {
        expect(await sentBy(rewrite(url), { credentials: "omit" })).toEqual([
          { url, ...none },
        ]);
      });

  test('credentials: "omit" counts in the options of the call or of the hook\'s fetch', async () => {
    const init = { credentials: "omit" } as const;
    const nested = "https://app.test/nested";
    expect(await sentBy(undefined, init)).toEqual([{ url: nested, ...none }]);
    expect(await sentBy(({ request, fetch }) => fetch(request, init))).toEqual([
      { url: nested, ...none },
    ]);
    // The README names only the options, because no runtime here shows the field on a Request.
    expect(new Request(nested, init).credentials).not.toBe("omit");
  });

  for (const [name, rewrite] of rewrites.slice(0, 2))
    test(`${name} keeps the method, the body and the other headers`, async () => {
      let received: unknown;
      await sentBy(
        async (input) => {
          const response = await rewrite(own)(input);
          received = await response.json();
          return response;
        },
        { method: "PUT", body: "bytes", headers: { "x-test": "yes" } },
        (request) =>
          new Response(
            new ReadableStream({
              async start(controller) {
                const text = JSON.stringify({
                  method: request.method,
                  body: await request.text(),
                  header: request.headers.get("x-test"),
                });
                controller.enqueue(new TextEncoder().encode(text));
                controller.close();
              },
            }),
          ),
      );
      expect(received).toEqual({ method: "PUT", body: "bytes", header: "yes" });
    });

  test("handleFetch finds them on the event, not on the request it is given", async () => {
    let read: unknown;
    await sentBy(({ event, request, fetch }) => {
      read = {
        cookie: request.headers.get("cookie"),
        authorization: request.headers.get("authorization"),
        theme: event.cookies.get("theme"),
        original: event.request.headers.get("authorization"),
      };
      return fetch(request);
    });
    expect(read).toEqual({
      ...none,
      theme: "a; b",
      original: person.authorization,
    });
  });

  test("a request answered inside the application carries both", async () => {
    const seen: Omit<Sent, "url">[] = [];
    const application = await createApplication({
      ...options,
      registry: {
        manifest: routing,
        nodes: [],
        Root: {} as never,
        render: () => ({ body: "", head: "" }),
      },
      hooks: {
        handleFetch: ({ request, fetch }) =>
          fetch(new Request("https://app.test/inside", request)),
        async handle({ event }) {
          if (event.url.pathname !== "/inside") return event.fetch("/nested");
          const { headers } = event.request;
          seen.push({
            cookie: headers.get("cookie"),
            authorization: headers.get("authorization"),
          });
          return new Response("inside");
        },
      },
    });
    try {
      const network = await withSent(
        () => new Response("network"),
        async () => {
          const response = await application.fetch(requestFrom());
          expect(await response.text()).toBe("inside");
        },
      );
      expect(network).toEqual([]);
      expect(seen).toEqual([person]);
    } finally {
      await application.dispose();
    }
  });
});

describe("a cookie or authorization header the application sets", () => {
  const set = { cookie: "service=1", authorization: "Bearer service" };

  for (const url of [own, foreign[0][1]]) {
    test(`is sent to ${url} as handleFetch sets it`, async () => {
      for (const headers of [set, person])
        expect(
          await sentBy(({ request, fetch }) => {
            const rewritten = new Request(url, request);
            for (const [name, value] of Object.entries(headers))
              rewritten.headers.set(name, value);
            return fetch(rewritten);
          }),
        ).toEqual([{ url, ...headers }]);
    });

    test(`is sent to ${url} as handleFetch appends it`, async () => {
      expect(
        await sentBy(({ request, fetch }) => {
          const rewritten = new Request(url, request);
          rewritten.headers.append("cookie", set.cookie);
          rewritten.headers.append("authorization", set.authorization);
          return fetch(rewritten);
        }),
      ).toEqual([{ url, ...set }]);
    });

    for (const [name, rewrite] of rewrites)
      test(`is sent by ${name} to ${url} as event.fetch was given it`, async () => {
        expect(await sentBy(rewrite(url), { headers: set })).toEqual([
          { url, ...set },
        ]);
      });
  }

  test("stays on its own request when handleFetch sends another beside it", async () => {
    const target = "https://app.test/target";
    const sent = await sentBy(
      async ({ request, fetch }) => {
        const [response] = await Promise.all([
          fetch(new Request(own, { headers: set })),
          fetch(request),
        ]);
        return response!;
      },
      undefined,
      redirectTo(target),
    );
    expect(sent.filter(({ url }) => url === target)).toEqual(
      expect.arrayContaining([
        { url: target, ...set },
        { url: target, ...person },
      ]),
    );
  });
});

describe("Set-Cookie of a nested response", () => {
  /** What the browser, `event.cookies` and the next nested request get from these headers. */
  const receiveFrom = async (
    {
      address = "/account/nested",
      init,
      next = "/account/next",
      before,
    }: {
      address?: string;
      init?: RequestInit;
      next?: string;
      before?: (cookies: RequestEvent["cookies"]) => void;
    },
    ...setCookies: string[]
  ) => {
    const request = new Request("https://app.test/start", {
      headers: { cookie: "old=1" },
    });
    // As the runtime gives them back, which is how the nested response holds them.
    let held: string[] = [];
    const carried: (string | null)[] = [];
    const respond = (async (
      input: RequestInfo | URL,
      options?: RequestInit,
    ) => {
      carried.push(new Request(input, options).headers.get("cookie"));
      const headers = new Headers();
      if (carried.length === 1)
        for (const header of setCookies) headers.append("set-cookie", header);
      held = carried.length === 1 ? headers.getSetCookie() : held;
      return new Response("ok", { headers });
    }) as typeof fetch;
    const context = createEvent(
      request,
      new URL(request.url),
      new AbortController().signal,
      respond,
      options,
      { original: request, waitUntil() {} },
    );
    before?.(context.event.cookies);
    const network = spyOn(globalThis, "fetch").mockImplementation(respond);
    let response: Response;
    try {
      response = await context.event.fetch(address, init);
      await context.event.fetch(next);
    } finally {
      network.mockRestore();
    }
    return {
      context,
      response,
      held,
      browser: context.apply(new Response("ok")).headers.getSetCookie(),
      cookies: context.event.cookies,
      next: carried[1],
    };
  };
  const receive = (...setCookies: string[]) => receiveFrom({}, ...setCookies);

  const bytes = (text: string) =>
    String.fromCharCode(...new TextEncoder().encode(text));

  for (const [name, value, read] of [
    ["%20", "a%20b", "a b"],
    ["a raw +, / and =", "a/b+c==.d", "a/b+c==.d"],
    ["an encoded +, / and =", "a%2Fb%2Bc%3D%3D.d", "a/b+c==.d"],
    ["an encoded ;", "a%3Bb", "a;b"],
    ["an encoded %", "a%2520b", "a%20b"],
    ["a raw %", "100%", "100%"],
    ["quotes", '"a b"', '"a b"'],
    ["an encoded non-ASCII character", "%E6%97%A5", "日"],
    ["a raw non-ASCII character", bytes("é"), undefined],
    ["an empty value", "", ""],
  ] as const)
    test(`keeps ${name} in a value, which event.cookies decodes once`, async () => {
      const { held, browser, cookies, next } = await receive(
        `theme=${value}; Path=/`,
      );
      const sent = held[0]!.slice("theme=".length, -"; Path=/".length);
      expect(browser).toEqual(held);
      expect(cookies.get("theme")).toBe(read ?? sent);
      expect(next).toBe(`theme=${sent}; old=1`);
    });

  for (const header of [
    "theme=dark; Path=/",
    "theme=dark; path=/account; SECURE; httponly",
    "theme=dark; Domain=.app.test; Path=/; Expires=Wed, 02 Jan 2099 03:04:05 GMT; Max-Age=60; Secure; HttpOnly; Partitioned; SameSite=None",
    "theme=dark; SameSite=Strict; Max-Age=060; Priority=High; Path=/",
    "theme=dark;Path=/;Expires=Wed, 02-Jan-2099 03:04:05 GMT",
    "theme=dark; Path=/; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "theme=dark; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=60",
  ])
    test(`keeps every attribute of ${header}`, async () => {
      const { browser, cookies, next } = await receive(header);
      expect(browser).toEqual([header]);
      expect(cookies.get("theme")).toBe("dark");
      expect(next).toBe("theme=dark; old=1");
    });

  test("names the path that an absent Path means at the nested address", async () => {
    const { browser } = await receive("theme=a%20b; HttpOnly");
    expect(browser).toEqual(["theme=a%20b; HttpOnly; Path=/account"]);
  });

  for (const [address, folder] of [
    ["/account/nested;b", "/account"],
    ["/account/nested%3Bb", "/account"],
    ["/account/a;b/nested", "/account"],
    ["/account/a%3Bb/nested", "/account/a%3Bb"],
    ["/a;b=c;d/nested", "/"],
  ] as const) {
    test(`a cookie without a path gets the folder of its address, up to a semicolon: ${address}`, async () => {
      const header = "theme=dark; SameSite=Strict; Max-Age=60";
      const { browser, cookies, next } = await receiveFrom(
        { address, next: address },
        header,
      );
      expect(browser).toEqual([`${header}; Path=${folder}`]);
      expect(cookies.get("theme")).toBe("dark");
      expect(next).toBe("theme=dark; old=1");
    });

    test(`a cookie with a path keeps it, whatever its address: ${address}`, async () => {
      const header = "theme=dark; Path=/other; SameSite=Strict";
      const { browser } = await receiveFrom({ address }, header);
      expect(browser).toEqual([header]);
    });
  }

  for (const [name, headers, read, carried] of [
    [
      "a deletion followed by a value",
      ["old=; Path=/; Max-Age=0", "old=2; Path=/"],
      ["old", "2"],
      "old=2",
    ],
    [
      "a value followed by one that a browser refuses",
      ["__Host-id=1; Path=/; Secure", "__Host-id=2; Path=/"],
      ["__Host-id", "2"],
      "__Host-id=2; old=1",
    ],
    [
      "one name in two scopes, one of them twice",
      ["theme=a; Path=/", "theme=b; Path=/account", "theme=c; Path=/"],
      ["theme", "c"],
      "theme=b; theme=c; old=1",
    ],
  ] as const)
    test(`sends every one on in order, and uses the last state: ${name}`, async () => {
      const { browser, cookies, next } = await receive(...headers);
      expect(browser).toEqual([...headers]);
      expect(cookies.get(read[0])).toBe(read[1]);
      expect(next).toBe(carried);
    });

  test("cookies.set replaces only what cookies.set gave, and comes after a nested cookie it follows", async () => {
    const attributes = { path: "/" };
    const nested = ["theme=nested; Path=/", "other=1; Path=/"];
    const { context, cookies } = await receiveFrom(
      { before: (jar) => jar.set("theme", "first", attributes) },
      ...nested,
    );
    cookies.set("theme", "second", attributes);
    cookies.set("theme", "third", attributes);
    expect(context.apply(new Response("ok")).headers.getSetCookie()).toEqual([
      ...nested,
      "theme=third; Path=/; Secure; HttpOnly; SameSite=Lax",
    ]);
    expect(cookies.get("theme")).toBe("third");
  });

  /** What `event.cookies`, the browser and the next nested request get from one change. */
  const change = async (apply: (cookies: RequestEvent["cookies"]) => void) => {
    const { context, cookies, next } = await receiveFrom({ before: apply });
    return {
      read: cookies.get("old"),
      listed: cookies.getAll(),
      browser: context.apply(new Response("ok")).headers.getSetCookie(),
      next,
    };
  };

  test("cookies.set keeps an empty value readable, and sends it", async () => {
    expect(
      await change((cookies) => cookies.set("old", "", { path: "/" })),
    ).toEqual({
      read: "",
      listed: [{ name: "old", value: "" }],
      browser: ["old=; Path=/; Secure; HttpOnly; SameSite=Lax"],
      next: "old=",
    });
  });

  for (const [name, apply, header] of [
    [
      "cookies.delete",
      (cookies) => cookies.delete("old", { path: "/" }),
      "old=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
    ],
    [
      "cookies.set with maxAge: 0",
      (cookies) => cookies.set("old", "2", { path: "/", maxAge: 0 }),
      "old=2; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax",
    ],
    [
      "cookies.set with a past expires",
      (cookies) => cookies.set("old", "2", { path: "/", expires: new Date(0) }),
      "old=2; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure; HttpOnly; SameSite=Lax",
    ],
  ] as [string, (cookies: RequestEvent["cookies"]) => void, string][])
    test(`${name} leaves no cookie to read or to carry`, async () => {
      expect(await change(apply)).toEqual({
        read: undefined,
        listed: [],
        browser: [header],
        next: null,
      });
    });

  for (const [name, source, header] of [
    [
      "from a foreign address",
      { address: "https://other.test/account/nested" },
      "theme=dark; Path=/",
    ],
    [
      'for credentials: "omit"',
      { init: { credentials: "omit" } },
      "theme=dark; Path=/",
    ],
    [
      "for a domain that doesn't cover the application",
      {},
      "theme=dark; Domain=other.test; Path=/",
    ],
    [
      "for a subdomain of the application",
      {},
      "theme=dark; Domain=api.app.test; Path=/",
    ],
  ] as const)
    test(`drops a cookie ${name}`, async () => {
      const { held, browser, cookies, next } = await receiveFrom(
        source,
        header,
      );
      expect(held).toEqual([header]);
      expect(browser).toEqual([]);
      expect(cookies.get("theme")).toBeUndefined();
      expect(next).toBe("old=1");
    });

  test("keeps several cookies in one response", async () => {
    const headers = ["b=b%20b; Path=/", "c=c+c; Path=/account; Secure"];
    const { browser, cookies, next } = await receive(...headers);
    expect(browser).toEqual(headers);
    expect(cookies.get("b")).toBe("b b");
    expect(cookies.get("c")).toBe("c+c");
    expect(next).toBe("c=c+c; b=b%20b; old=1");
  });

  for (const header of [
    "old=; Path=/; Max-Age=0",
    "old=deleted; Path=/; Max-Age=0",
    "old=deleted; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "old=deleted; Path=/; Max-Age=0; Expires=Wed, 02 Jan 2099 03:04:05 GMT",
  ])
    test(`keeps the deletion ${header}`, async () => {
      const { browser, cookies, next } = await receive(header);
      expect(browser).toEqual([header]);
      expect(cookies.get("old")).toBeUndefined();
      expect(next).toBeNull();
    });

  const past = "Expires=Thu, 01 Jan 1970 00:00:00 GMT";
  for (const age of ["60x", "1.5", "", "+60", "0x10", '"60"', "-", "-1x"])
    test(`reads Max-Age=${age} as if there were none`, async () => {
      const deletion = `old=2; Path=/; Max-Age=${age}; ${past}`;
      const deleted = await receive(deletion);
      expect(deleted.browser).toEqual([deletion]);
      expect(deleted.cookies.get("old")).toBeUndefined();
      expect(deleted.next).toBeNull();

      const kept = await receive(`old=2; Path=/; Max-Age=${age}`);
      expect(kept.cookies.get("old")).toBe("2");
      expect(kept.next).toBe("old=2");
    });

  for (const [ages, read] of [
    ["Max-Age=60; Max-Age=x", undefined],
    ["Max-Age=x; Max-Age=60", "2"],
    ["Max-Age=-1; Max-Age=060", "2"],
    ["Max-Age=0; Max-Age= 60\t", "2"],
  ] as const)
    test(`reads the last Max-Age of ${ages}`, async () => {
      const { cookies, next } = await receive(
        `old=2; Path=/; ${ages}; ${past}`,
      );
      expect(cookies.get("old")).toBe(read);
      expect(next).toBe(read === undefined ? null : "old=2");
    });

  const returns: [name: string, pass: (response: Response) => Response][] = [
    ["itself", (response) => response],
    ["as a copy", (response) => new Response(response.body, response)],
    [
      "as a copy with another header changed",
      (response) => {
        const headers = new Headers(response.headers);
        headers.set("x-changed", "yes");
        return new Response(response.body, { status: 201, headers });
      },
    ],
  ];

  for (const [name, pass] of returns) {
    test(`reaches the browser once when the application returns that response ${name}`, async () => {
      const { context, response } = await receive(
        "theme=dark; HttpOnly",
        "old=; Path=/; Max-Age=0",
        "old=2; Path=/",
      );
      context.event.cookies.set("old", "3", { path: "/" });
      expect(context.apply(pass(response)).headers.getSetCookie()).toEqual([
        "theme=dark; HttpOnly; Path=/account",
        "old=; Path=/; Max-Age=0",
        "old=2; Path=/",
        "old=3; Path=/; Secure; HttpOnly; SameSite=Lax",
      ]);
    });

    for (const [source, from] of [
      [
        "from a foreign address",
        { address: "https://other.test/account/nested" },
      ],
      ['for credentials: "omit"', { init: { credentials: "omit" } }],
    ] as const)
      test(`stays as it is when the application returns a response ${source} ${name}`, async () => {
        const sent = ["theme=dark; HttpOnly", "theme=light; Path=/"];
        const { context, response } = await receiveFrom(from, ...sent);
        context.event.cookies.set("old", "3", { path: "/" });
        expect(context.apply(pass(response)).headers.getSetCookie()).toEqual([
          ...sent,
          "old=3; Path=/; Secure; HttpOnly; SameSite=Lax",
        ]);
      });
  }

  test("stays on a returned response when its domain doesn't cover the application", async () => {
    const other = "theme=dark; Domain=other.test; Path=/";
    const { context, response } = await receive(other, "old=2; Path=/");
    expect(context.apply(response).headers.getSetCookie()).toEqual([
      other,
      "old=2; Path=/",
    ]);
  });

  test("keeps its place around the cookies the application adds to a copy", async () => {
    const { context, response } = await receive("theme=dark", "old=2; Path=/");
    const [first, ...rest] = response.headers.getSetCookie();
    const headers = new Headers();
    for (const header of ["before=1", first!, ...rest, "old=4; Path=/"])
      headers.append("set-cookie", header);
    expect(
      context.apply(new Response("ok", { headers })).headers.getSetCookie(),
    ).toEqual([
      "before=1",
      "theme=dark; Path=/account",
      "old=2; Path=/",
      "old=4; Path=/",
    ]);
  });

  test("keeps the order of two nested responses when the application returns either", async () => {
    for (const returned of [0, 1]) {
      const request = new Request("https://app.test/start");
      const { event, apply } = createEvent(
        request,
        new URL(request.url),
        new AbortController().signal,
        async (input) =>
          new Response("ok", {
            headers: {
              "set-cookie": `theme=${new URL((input as Request).url).search.slice(1)}; Path=/`,
            },
          }),
        options,
        { original: request, waitUntil() {} },
      );
      const responses = [await event.fetch("/a?1"), await event.fetch("/a?2")];
      expect(apply(responses[returned]!).headers.getSetCookie()).toEqual([
        "theme=1; Path=/",
        "theme=2; Path=/",
      ]);
    }
  });
});
