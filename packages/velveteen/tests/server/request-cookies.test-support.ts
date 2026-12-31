/**
 * What `event.cookies` reads and what `event.fetch` carries, written once and run in Bun and in
 * workerd. A header value holds one character for each byte, so a raw non-ASCII character is
 * written as its UTF-8 bytes.
 */
import { describe, expect, test } from "bun:test";
import { createEvent } from "../../src/server/request.ts";
import type { ApplicationOptions } from "../../src/server/types.ts";

const options: ApplicationOptions = {
  publicOrigin: "https://app.test",
  generation: {
    directory: "/tmp/velveteen-request-cookies",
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
};

const requestWith = (cookie: string) =>
  new Request("https://app.test/start", { headers: { cookie } });

/** An event for a request with this `Cookie` header, and the requests it makes. */
function eventWith(
  cookie: string,
  respond: () => Response = () => new Response("ok"),
) {
  const request = requestWith(cookie);
  const nested: Request[] = [];
  const context = createEvent(
    request,
    new URL(request.url),
    new AbortController().signal,
    async (input, init) => {
      nested.push(new Request(input, init));
      return respond();
    },
    options,
    { original: request, waitUntil() {} },
  );
  return {
    request,
    cookies: context.event.cookies,
    async fetch(path = "/nested") {
      await context.event.fetch(path);
      return nested.at(-1)!;
    },
  };
}

const bytes = (text: string) =>
  String.fromCharCode(...new TextEncoder().encode(text));

/** workerd decodes a header as UTF-8, so its header values hold characters that Bun's refuse. */
const holds = (text: string) => {
  try {
    return requestWith(`x=${text}y`).headers.get("cookie") === `x=${text}y`;
  } catch {
    return false;
  }
};
const decoded: [name: string, character: string][] = [
  ["a decoded byte order mark", "\ufeff"],
  ["a decoded ideographic space", "\u3000"],
  ["a decoded line separator", "\u2028"],
];

const edges: [name: string, character: string][] = [
  ...decoded.filter(([, character]) => holds(character)),
  ["a no-break space", "\u00a0"],
  ["a next-line control", "\u0085"],
  ["a vertical tab", "\v"],
  ["a form feed", "\f"],
  ["a letter whose last byte is 0xA0", bytes("à")],
  ["a byte order mark", bytes("\ufeff")],
  ["an ideographic space", bytes("\u3000")],
  ["a line separator", bytes("\u2028")],
];

const values: [name: string, value: string, read: string][] = [
  ["an encoded ;", "a%3B%20app=other", "a; app=other"],
  ["an encoded ,", "a%2Cb", "a,b"],
  ["a raw ,", "a,b", "a,b"],
  ["an encoded =", "a%3Db", "a=b"],
  ["a raw =", "a=b==", "a=b=="],
  ["an encoded %", "a%253B", "a%3B"],
  ["a raw %", "100%", "100%"],
  ["an incomplete escape", "%E0%A4%A", "%E0%A4%A"],
  ["an escape that is not UTF-8", "%FF%3B", "%FF%3B"],
  ["an encoded quote", "%22a%22", '"a"'],
  ["a raw quote", '"a b"', '"a b"'],
  ["an encoded space", "a%20b%20", "a b "],
  ["a raw space", "a b", "a b"],
  ["an encoded line break", "a%0D%0Ab", "a\r\nb"],
  ["an encoded null", "a%00b", "a\0b"],
  ["an encoded non-ASCII character", "%E6%97%A5", "日"],
  ["a raw non-ASCII character", bytes("é"), bytes("é")],
  ["a raw value that ends with byte 0xA0", bytes("à"), bytes("à")],
  ["an empty value", "", ""],
];

test("workerd header values hold decoded characters, and Bun's do not", () => {
  const isWorkerd = navigator.userAgent === "Cloudflare-Workers";
  for (const [, character] of decoded) expect(holds(character)).toBe(isWorkerd);
});

describe("event.cookies", () => {
  for (const [edge, character] of edges)
    for (const [side, name] of [
      ["before", `${character}app`],
      ["after", `app${character}`],
    ] as const)
      test(`reads a name with ${edge} ${side} it only under that exact name`, () => {
        // As the runtime gives it back, which is how the application sees every name.
        const exact = requestWith(`x=1; ${name}=other; y=1`)
          .headers.get("cookie")!
          .slice("x=1; ".length)
          .split("=")[0]!;
        for (const [header, app] of [
          [`x=1; ${name}=other; app=own`, "own"],
          [`app=own; ${name}=other; x=1`, "own"],
          [`x=1; ${name}=other; y=1`, undefined],
        ] as const) {
          const { cookies } = eventWith(header);
          expect(cookies.get("app")).toBe(app);
          expect(cookies.get(exact)).toBe("other");
          expect(cookies.getAll()).toHaveLength(3);
        }
      });

  test("ignores the spaces and tabs around a cookie, its name and its value", () => {
    const { cookies } = eventWith("a=1;b=2; \t c \t=\t 3 \t;  d=4");
    expect(cookies.getAll()).toEqual([
      { name: "a", value: "1" },
      { name: "b", value: "2" },
      { name: "c", value: "3" },
      { name: "d", value: "4" },
    ]);
  });

  for (const [name, value, read] of values)
    test(`reads ${name} in a value`, () => {
      const { request, cookies } = eventWith(`x=1; theme=${value}; app=own`);
      // workerd and Bun may show the same bytes as different text; percent-encoding is ASCII.
      const shown = value.includes("%")
        ? read
        : request.headers.get("cookie")!.split("; ")[1]!.slice("theme=".length);
      expect(cookies.get("theme")).toBe(shown);
      expect(cookies.get("app")).toBe("own");
    });
});

describe("event.fetch", () => {
  /** The nested request holds the same header, and its own event reads the same cookies. */
  const expectSame = async (header: string) => {
    const { request, cookies, fetch } = eventWith(header);
    const carried = (await fetch()).headers.get("cookie")!;
    expect(carried).toBe(request.headers.get("cookie")!);
    expect(eventWith(carried).cookies.getAll()).toEqual(cookies.getAll());
  };

  for (const [edge, character] of edges)
    test(`carries names with ${edge} around them`, async () => {
      await expectSame(`x=1; ${character}app=other; app=own`);
      await expectSame(`x=1; app${character}=other; y=1`);
    });

  for (const [name, value] of values)
    test(`carries ${name} in a value`, async () => {
      await expectSame(`x=1; theme=${value}; app=own`);
      await expectSame(`x=1; theme=${value}; y=1`);
    });

  test("carries cookies of one name in their order, and cookies without a name", async () => {
    await expectSame("app=private; x=1; app=root; =bare; bare; app=last");
  });

  test("a header cannot hold a raw line break", () => {
    expect(() => requestWith("theme=a\r\nb")).toThrow(TypeError);
  });

  test("carries what cookies.set and cookies.delete changed, and the rest as it is", async () => {
    const other = "\u00a0app=other";
    const { request, cookies, fetch } = eventWith(
      `theme=a%3B%20b; ${other}; app=private; app=root; old=1; last=100%`,
    );
    const kept = request.headers.get("cookie")!.split("; ")[1]!;
    cookies.set("app", "next", { path: "/" });
    cookies.delete("old", { path: "/" });
    expect((await fetch()).headers.get("cookie")).toBe(
      `app=next; theme=a%3B%20b; ${kept}; last=100%`,
    );
  });

  for (const value of [
    "a; app=other",
    "a b",
    " a ",
    "a\r\nb",
    "日",
    "à",
    "100%",
    "a%3Bb",
    'a,b="c"',
  ])
    test(`carries ${JSON.stringify(value)} from cookies.set as one cookie`, async () => {
      const { cookies, fetch } = eventWith("x=1");
      cookies.set("theme", value, { path: "/" });
      expect(cookies.get("theme")).toBe(value);
      const carried = (await fetch()).headers.get("cookie")!;
      expect(carried).toBe(`theme=${encodeURIComponent(value)}; x=1`);
      expect(eventWith(carried).cookies.getAll()).toEqual([
        { name: "theme", value },
        { name: "x", value: "1" },
      ]);
    });

  test("carries the cookies of an earlier nested response as that response sent them", async () => {
    const { cookies, fetch } = eventWith("x=1; app=own", () => {
      const headers = new Headers();
      headers.append("set-cookie", "theme=a%3B%20b/c=; Path=/");
      headers.append("set-cookie", " \u00a0app \t=\t other ; Path=/");
      return new Response("ok", { headers });
    });
    await fetch();
    expect(cookies.get("app")).toBe("own");
    const carried = (await fetch()).headers.get("cookie")!;
    expect(carried.startsWith("theme=a%3B%20b/c=; ")).toBe(true);
    expect(carried.endsWith("app=other; x=1; app=own")).toBe(true);
    expect(eventWith(carried).cookies.get("app")).toBe("own");
  });
});
