import { expect, test } from "bun:test";
import { join } from "node:path";
import { matchRoute } from "./index.ts";
import { parseRoute } from "./grammar.ts";

// Compares with the pinned Kit that `prepare:reference` installs, so it runs in the isolated lane.
test("M01: pinned Kit agrees on chained captures, suffixes, and omitted values", async () => {
  const upstream = join(
    import.meta.dir,
    "../../tests/reference/node_modules/@sveltejs/kit/src",
  );
  const { find_route, parse_route_id } = await import(
    join(upstream, "utils/routing.js")
  );
  const { defineParams } = await import(
    join(upstream, "exports/params/index.js")
  );
  const matchers = {
    reject: () => undefined,
    digits: (value: string) =>
      /^\d+$/.test(value) ? Number(value) : undefined,
    path: (value: string) => value,
    empty: (value: string) => (value === "" ? false : undefined),
    nonEmpty: (value: string) => value || undefined,
  };
  const cases = [
    [
      "/[[a=reject]]/[[b=digits]]/[[c=reject]]/[...tail=path].json",
      "/42/bar/baz.json",
      { b: 42, tail: "bar/baz" },
    ],
    ["/trailing/[[item=empty]]", "/trailing/", {}],
    [
      "/(manual)/docs/[[section=digits]]/[...tail=path]",
      "/docs/guide/install",
      { tail: "guide/install" },
    ],
    ["/docs/[[section=digits]]/[...tail=path]", "/docs/%252F", { tail: "%2F" }],
    ["/files/[...tail=empty]/edit", "/files/edit", { tail: false }],
    ["/files/[...tail=nonEmpty]/edit", "/files/edit", undefined],
  ] as const;
  for (const [id, pathname, expected] of cases) {
    const reference = find_route(
      pathname,
      [{ id, ...parse_route_id(id) }],
      defineParams(matchers),
    );
    const candidate = matchRoute(
      { routes: [{ id, ...parseRoute(id) }] },
      pathname,
      matchers,
    );
    expect(reference?.params).toEqual(expected);
    expect(candidate?.params).toEqual(expected);
  }
});
