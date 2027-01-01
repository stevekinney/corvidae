/**
 * What each request of a redirect carries, and how the write rule reads it, for own and foreign
 * addresses in every order. Written once and run in Bun and in workerd. Own requests are answered
 * by a whole application, and foreign ones by a stand-in for the network.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { createApplication } from "../../src/server/index.ts";
import type {
  ApplicationOptions,
  RequestEvent,
  ServerHooks,
} from "../../src/server/types.ts";

type HandleFetch = NonNullable<ServerHooks["handleFetch"]>;
type Arrival = {
  url: string;
  method: string;
  body: string;
  cookie: string | null;
  authorization: string | null;
};

const origin = "https://app.test";
const routing = { version: 1 as const, nodes: [], routes: [] };
const options: ApplicationOptions = {
  publicOrigin: origin,
  generation: {
    directory: "/tmp/velveteen-nested-redirects",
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
  registry: {
    manifest: routing,
    nodes: [],
    Root: {} as never,
    render: () => ({ body: "", head: "" }),
  },
};

const person = { cookie: "session=1", authorization: "Bearer person" };
const service = { cookie: "service=1", authorization: "Bearer service" };
const none = { cookie: null, authorization: null };

const own = [`${origin}/first`, `${origin}/second`] as const;
const foreign = ["https://other.test/first", "https://third.test/"] as const;
const isOwn = (url: string) => new URL(url).origin === origin;

/**
 * Runs one page request whose `handle` calls `ask`, and collects the nested requests that are
 * answered, in order. `respond` answers own and foreign addresses alike.
 */
async function visit(
  ask: (event: RequestEvent) => Promise<Response>,
  respond: (request: Request) => Response,
  handleFetch?: HandleFetch,
) {
  const arrivals: (Arrival & { headers: Headers })[] = [];
  const arrive = async (request: Request) => {
    arrivals.push({
      url: request.url,
      method: request.method,
      body: await request.clone().text(),
      cookie: request.headers.get("cookie"),
      authorization: request.headers.get("authorization"),
      headers: request.headers,
    });
    return respond(request);
  };
  const application = await createApplication({
    ...options,
    hooks: {
      ...(handleFetch ? { handleFetch } : {}),
      handle: ({ event, resolve }) => {
        if (event.url.pathname === "/page") return ask(event);
        return event.url.pathname.startsWith("/mounted")
          ? resolve(event)
          : arrive(event.request);
      },
    },
    mounts: {
      // A mount receives its own path, so the address that was asked is put together again.
      "/mounted": () => (request: Request) =>
        arrive(
          new Request(
            `${origin}/mounted${new URL(request.url).pathname}`,
            request,
          ),
        ),
    },
  });
  const network = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init);
    // A proxy in front of the application passes on what it receives over http too.
    return request.url.startsWith("http://app.test/")
      ? application.fetch(
          new Request(request.url.replace("http:", "https:"), request),
        )
      : arrive(request);
  }) as typeof fetch);
  try {
    const page = await application.fetch(
      new Request(`${origin}/page`, { headers: person }),
    );
    // Read here, because disposing the application ends the bodies it still sends.
    const response = new Response(await page.text(), page);
    return { response, arrivals };
  } finally {
    network.mockRestore();
    await application.dispose();
  }
}

/** Sends a request along these addresses, each of which redirects to the next. */
const along =
  (addresses: readonly string[], status: number) => (request: Request) => {
    const location = addresses[addresses.indexOf(request.url) + 1];
    return location
      ? new Response(null, { status, headers: { location } })
      : new Response("arrived");
  };

const withoutHeaders = ({
  headers: _,
  ...arrival
}: Arrival & { headers: Headers }): Arrival => arrival;

const routes: [name: string, addresses: readonly string[]][] = [
  ["own to own", own],
  ["own to foreign", [own[0], foreign[0]]],
  ["foreign to own", [foreign[0], own[0]]],
  ["own to foreign to own", [own[0], foreign[0], own[1]]],
  ["two foreign hops to own", [...foreign, own[0]]],
  ["foreign to own to own", [foreign[0], ...own]],
  [
    "foreign to own to foreign to own",
    [foreign[0], own[0], foreign[1], own[1]],
  ],
];

const requests: [name: string, init: RequestInit][] = [
  ["a GET", {}],
  [
    "a form POST",
    {
      method: "POST",
      body: "a=1",
      headers: { "content-type": "application/x-www-form-urlencoded" },
    },
  ],
  [
    "a JSON PUT",
    {
      method: "PUT",
      body: '{"a":1}',
      headers: { "content-type": "application/json" },
    },
  ],
];

/** The method after one redirect, as fetch changes it. */
const redirected = (method: string, status: number) =>
  method !== "GET" && (status === 303 || (method === "POST" && status <= 302))
    ? "GET"
    : method;

describe("a nested request that is redirected", () => {
  for (const [route, addresses] of routes)
    for (const [request, init] of requests)
      for (const setBy of ["nobody", "the call", "the hook"] as const)
        test(`${route}, as ${request}, with headers set by ${setBy}`, async () => {
          for (const status of [301, 302, 303, 307, 308]) {
            const headers = {
              ...(init.headers as Record<string, string>),
              ...(setBy === "the call" ? service : {}),
            };
            let answered: { status: number; text: string } | undefined;
            const { arrivals } = await visit(
              async (event) => {
                const response = await event.fetch(addresses[0]!, {
                  ...init,
                  headers,
                });
                answered = {
                  status: response.status,
                  text: await response.text(),
                };
                return new Response("page");
              },
              along(addresses, status),
              setBy === "the hook"
                ? ({ request: nested, fetch }) => {
                    for (const [name, value] of Object.entries(service))
                      nested.headers.set(name, value);
                    return fetch(nested);
                  }
                : undefined,
            );

            const expected: Arrival[] = [];
            let method = init.method ?? "GET";
            let refused = false;
            for (const [index, url] of addresses.entries()) {
              const before = addresses.slice(0, index);
              if (index > 0) method = redirected(method, status);
              const fromForeign = before.some((address) => !isOwn(address));
              // A set header stays until the redirects leave the origin they began at.
              const keepsSet =
                setBy !== "nobody" &&
                before.every(
                  (address) => new URL(address).origin === new URL(url).origin,
                );
              refused = isOwn(url) && fromForeign && method !== "GET";
              if (refused) break;
              expected.push({
                url,
                method,
                body: method === "GET" ? "" : (init.body as string),
                ...(keepsSet
                  ? service
                  : isOwn(url) && !fromForeign
                    ? person
                    : none),
              });
            }
            expect(arrivals.map(withoutHeaders)).toEqual(expected);
            expect(answered?.status).toBe(refused ? 403 : 200);
            if (!refused) expect(answered?.text).toBe("arrived");
          }
        });

  const answer = async (
    init: RequestInit | undefined,
    respond: (request: Request) => Response,
    handleFetch?: HandleFetch,
    address: string = foreign[0],
  ) => {
    let status = 0;
    const { arrivals, response } = await visit(
      async (event) => {
        status = (await event.fetch(address, init)).status;
        return Response.json(event.cookies.getAll());
      },
      respond,
      handleFetch,
    );
    return { arrivals, response, status };
  };

  test("over a foreign address says that it comes from another site", async () => {
    const { arrivals } = await answer(
      { headers: { origin, "sec-fetch-site": "same-origin" } },
      along([foreign[0], ...own], 302),
    );
    expect(
      arrivals
        .slice(1)
        .map(({ headers }) => [
          headers.get("origin"),
          headers.get("sec-fetch-site"),
        ]),
    ).toEqual([
      ["null", "cross-site"],
      ["null", "cross-site"],
    ]);
  });

  test("over a foreign address is refused as a write, whatever headers the call sets", async () => {
    for (const headers of [
      { origin },
      { "sec-fetch-site": "same-origin" },
      { origin, "sec-fetch-site": "same-origin", "x-api-key": "1" },
    ] as Record<string, string>[]) {
      const { arrivals, status } = await answer(
        { method: "POST", body: "a", headers },
        along([foreign[0], own[0]], 307),
      );
      expect(status).toBe(403);
      expect(arrivals.map(({ url }) => url)).toEqual([foreign[0]]);
    }
  });

  test("over a foreign address is refused as a WebSocket upgrade", async () => {
    const { arrivals, status } = await answer(
      { headers: { upgrade: "websocket" } },
      along([foreign[0], own[0]], 302),
    );
    expect(status).toBe(403);
    expect(arrivals.map(({ url }) => url)).toEqual([foreign[0]]);
  });

  test("over a foreign address is refused at a remote function too", async () => {
    const remote = `${origin}/_remote/save`;
    const { status } = await answer(
      { method: "POST", body: "{}" },
      along([foreign[0], remote], 308),
    );
    expect(status).toBe(403);
  });

  test("over a foreign address is answered as signed out where a session is needed", async () => {
    const needsSession = (request: Request) =>
      isOwn(request.url)
        ? new Response(null, {
            status: request.headers.has("cookie") ? 200 : 401,
          })
        : along([foreign[0], own[0]], 302)(request);
    expect((await answer(undefined, needsSession)).status).toBe(401);
    expect(
      (await answer(undefined, needsSession, undefined, own[0])).status,
    ).toBe(200);
  });

  test("over a foreign address is refused as a write to a mount, and reads it without headers", async () => {
    const mounted = `${origin}/mounted/save`;
    const write = { method: "POST", body: "a" };
    const refused = await answer(write, along([foreign[0], mounted], 307));
    expect(refused.status).toBe(403);
    expect(refused.arrivals.map(({ url }) => url)).toEqual([foreign[0]]);

    const read = await answer(undefined, along([foreign[0], mounted], 302));
    expect(read.status).toBe(200);
    expect(read.arrivals.map(withoutHeaders).at(-1)).toEqual({
      url: mounted,
      method: "GET",
      body: "",
      ...none,
    });

    const direct = await answer(
      write,
      along([own[0], mounted], 307),
      undefined,
      own[0],
    );
    expect(direct.status).toBe(200);
    expect(direct.arrivals.at(-1)?.cookie).toBe(person.cookie);
  });

  test("over a foreign address keeps the cookies of an answer that the application returns itself", async () => {
    const sent = ["session=; Max-Age=0", "theme=dark; Path=/"];
    const { response } = await visit(
      (event) => event.fetch(foreign[0]),
      (request) => {
        const answered = along([foreign[0], own[0]], 302)(request);
        if (isOwn(request.url))
          for (const header of sent)
            answered.headers.append("set-cookie", header);
        return answered;
      },
    );
    expect(response.headers.getSetCookie()).toEqual(sent);
  });

  test("over a foreign address leaves the person's cookies as they are", async () => {
    const withCookie = (request: Request) => {
      const response = along([foreign[0], own[0]], 302)(request);
      if (isOwn(request.url))
        response.headers.append("set-cookie", "session=; Path=/; Max-Age=0");
      return response;
    };
    const { response } = await answer(undefined, withCookie);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(await response.json()).toEqual([{ name: "session", value: "1" }]);

    const direct = await answer(undefined, withCookie, undefined, own[0]);
    expect(direct.response.headers.getSetCookie()).toEqual([
      "session=; Path=/; Max-Age=0",
    ]);
    expect(await direct.response.json()).toEqual([]);
  });

  /** Sends a request of its own to the first own address, when that is where a redirect leads. */
  const compares: HandleFetch = async ({ request, fetch }) => {
    const expected = new URL(own[0]);
    const first = await fetch(request, { redirect: "manual" });
    const location = new URL(first.headers.get("location")!, request.url);
    return location.origin === expected.origin &&
      location.pathname === expected.pathname
      ? fetch(expected, { method: "POST", body: "chosen" })
      : new Response(null, { status: 502 });
  };

  test("carries both when the hook finds the address it expects and sends a new request", async () => {
    const { arrivals, status } = await answer(
      { method: "PUT", body: "a" },
      along([foreign[0], own[0]], 307),
      compares,
    );
    expect(status).toBe(200);
    expect(arrivals.map(withoutHeaders)).toEqual([
      { url: foreign[0], method: "PUT", body: "a", ...none },
      { url: own[0], method: "POST", body: "chosen", ...person },
    ]);
  });

  for (const address of [own[1], `${foreign[1]}first`])
    test(`sends nothing more when the hook expects another address than ${address}`, async () => {
      const { arrivals, status } = await answer(
        { method: "PUT", body: "a" },
        along([foreign[0], address], 307),
        compares,
      );
      expect(status).toBe(502);
      expect(arrivals.map(({ url }) => url)).toEqual([foreign[0]]);
    });

  for (const [name, addresses] of [
    ["a foreign host to itself", [foreign[0], "https://other.test/second"]],
    ["a foreign host to another", foreign],
  ] as const)
    test(`from ${name} carries only the origin that the call set`, async () => {
      for (const set of [
        {},
        { origin: "https://service.test" },
        { origin: "https://service.test", "sec-fetch-site": "same-site" },
      ] as Record<string, string>[])
        for (const status of [302, 308]) {
          const { arrivals, status: answered } = await answer(
            { method: "POST", body: "a", headers: set },
            along(addresses, status),
          );
          expect(answered).toBe(200);
          expect(
            arrivals.map(({ url, headers }) => [
              url,
              headers.get("origin"),
              headers.get("sec-fetch-site"),
            ]),
          ).toEqual(
            addresses.map((url) => [
              url,
              set["origin"] ?? null,
              set["sec-fetch-site"] ?? null,
            ]),
          );
        }
    });

  test("over a foreign address is refused as a write to the own host over http", async () => {
    // `visit` answers this address as a proxy in front of the application does.
    const insecure = "http://app.test/first";
    for (const addresses of [
      [own[1], foreign[0], insecure],
      [foreign[0], insecure],
    ]) {
      const { arrivals, status } = await answer(
        { method: "POST", body: "a", headers: { origin } },
        along(addresses, 307),
        undefined,
        addresses[0],
      );
      expect(status).toBe(403);
      expect(arrivals.map(({ url }) => url)).toEqual(addresses.slice(0, -1));
    }
  });

  test("keeps the cookies of a returned response that another one sent alike", async () => {
    const header = "session=; Max-Age=0";
    const stored = `${header}; Path=/account`;
    const signOut = (request: Request) => {
      const response = new Response("out");
      if (request.url.endsWith("/logout"))
        response.headers.append("set-cookie", header);
      return response;
    };
    const copy = (response: Response) => new Response(response.body, response);
    for (const [second, init] of [
      ["/logout", { credentials: "omit" }],
      ["/account/logout", { credentials: "omit" }],
      ["https://other.test/logout", {}],
    ] as [string, RequestInit][])
      for (const [pass, expected] of [
        // The dropped one is returned: its own cookie goes beside the stored one.
        [(_: Response, other: Response) => other, [header, stored]],
        [(_: Response, other: Response) => copy(other), [header, stored]],
        // The stored one is returned: once, unless a copy leaves open which of the two it is.
        [(kept: Response) => kept, [stored]],
        [(kept: Response) => copy(kept), [header, stored]],
      ] as [(kept: Response, other: Response) => Response, string[]][])
        for (const storedFirst of [true, false]) {
          const { response } = await visit(async (event) => {
            const send = [
              () => event.fetch("/account/logout"),
              () => event.fetch(second, init),
            ];
            if (!storedFirst) send.reverse();
            const answers = [await send[0]!(), await send[1]!()];
            if (!storedFirst) answers.reverse();
            return pass(answers[0]!, answers[1]!);
          }, signOut);
          expect(response.headers.getSetCookie()).toEqual(expected);
        }
  });

  test("over a foreign address changes nothing for a request beside it or after it", async () => {
    const { arrivals } = await visit(
      async (event) => {
        await Promise.all([event.fetch(foreign[0]), event.fetch("/beside")]);
        await event.fetch("/after", { method: "POST", body: "a" });
        return new Response("page");
      },
      along([foreign[0], own[0]], 302),
    );
    const carried = Object.fromEntries(
      arrivals.map(({ url, cookie }) => [url, cookie]),
    );
    expect(carried).toEqual({
      [foreign[0]]: null,
      [own[0]]: null,
      [`${origin}/beside`]: person.cookie,
      [`${origin}/after`]: person.cookie,
    });
  });
});
