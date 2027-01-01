/**
 * Which headers arrive at two local servers, the application's own address and a foreign one, when
 * `handleFetch` rewrites a nested request and a redirect follows. Every hop is a real connection.
 */
import { expect, test } from "bun:test";
import { createEvent } from "../../src/server/request.ts";
import type { ApplicationOptions } from "../../src/server/types.ts";

type Arrival = {
  at: "own" | "foreign";
  path: string;
  cookie: string | null;
  authorization: string | null;
};

const arrivals: Arrival[] = [];
let addresses: Record<Arrival["at"], string>;

/** `/away` redirects to the other server, and every other path answers. */
const serve = (at: Arrival["at"]) =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      arrivals.push({
        at,
        path,
        cookie: request.headers.get("cookie"),
        authorization: request.headers.get("authorization"),
      });
      const other = addresses[at === "own" ? "foreign" : "own"];
      return path === "/away"
        ? Response.redirect(`${other}/arrived`, 302)
        : new Response(at);
    },
  });

const person = {
  cookie: "a=1; theme=a%3B%20b",
  authorization: "Bearer person",
};
const none = { cookie: null, authorization: null };

test("the person's headers arrive at the own server and never at the foreign one", async () => {
  await using own = serve("own");
  await using foreign = serve("foreign");
  addresses = { own: own.url.origin, foreign: foreign.url.origin };

  /** What arrives when `handleFetch` rewrites a nested request to this address. */
  const rewrittenTo = async (address: string) => {
    arrivals.length = 0;
    const request = new Request(`${addresses.own}/page`, { headers: person });
    const options: ApplicationOptions = {
      publicOrigin: addresses.own,
      generation: {
        directory: "/tmp/velveteen-nested-requests-network",
        manifest: {
          version: 1,
          basePath: "",
          routing: { version: 1, nodes: [], routes: [] },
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
      hooks: {
        handleFetch: ({ request: nested, fetch: send }) =>
          send(new Request(address, nested)),
      },
    };
    const { event } = createEvent(
      request,
      new URL(request.url),
      new AbortController().signal,
      // The own address is a server here too, so its requests also cross a connection.
      (input, init) => fetch(input, { ...init, redirect: "manual" }),
      options,
      { original: request, waitUntil() {} },
    );
    const response = await event.fetch("/nested");
    return { answer: await response.text(), arrivals: [...arrivals] };
  };

  expect(await rewrittenTo(`${addresses.own}/away`)).toEqual({
    answer: "foreign",
    arrivals: [
      { at: "own", path: "/away", ...person },
      { at: "foreign", path: "/arrived", ...none },
    ],
  });
  expect(await rewrittenTo(`${addresses.foreign}/away`)).toEqual({
    answer: "own",
    arrivals: [
      { at: "foreign", path: "/away", ...none },
      { at: "own", path: "/arrived", ...person },
    ],
  });
});
