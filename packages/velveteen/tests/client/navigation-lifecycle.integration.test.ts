import { afterEach, describe, expect, test } from "bun:test";
import { chromium, type Browser, type Page } from "playwright";
import { startNavigationLifecycleRuntime } from "./navigation-lifecycle-fixture.ts";
import {
  createPageIdentity,
  sameRenderedBranch,
} from "../../src/client/navigation-retention.ts";
import type { PagePayload, RenderNode } from "../../src/data/contract.ts";

declare global {
  var lifecycle: {
    goto(
      url: string,
      options?: {
        replace?: boolean;
        keepView?: boolean;
        shallow?: boolean;
        onlyIfIdle?: boolean;
      },
    ): Promise<void>;
    invalidateAll(): Promise<void>;
    dispose(): Promise<void>;
  };
  /** Stands in for the client's `fetch` option. */
  var lifecycleFetch: typeof fetch | undefined;
  /** Runs inside the universal load of a chat page. */
  var lifecycleLoad: ((id: string) => Promise<void>) | undefined;
  var lifecycleBlock: boolean;
  var lifecycleBeforeUnload: boolean;
  var lifecycleBeforeAttempts: number;
  var heldNavigation: Promise<void>;
  var lifecyclePopCount: number;
  var lifecycleEvents: Array<{
    stage: string;
    routeId: string | null;
    params: Record<string, unknown> | null;
    to: string;
  }>;
}

const diagnostics: string[] = [];
async function createPage(browser: Browser) {
  const page = await browser.newPage();
  page.on("pageerror", (error) =>
    diagnostics.push(`pageerror: ${error.message}`),
  );
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type()))
      diagnostics.push(`${message.type()}: ${message.text()}`);
  });
  return page;
}
let browser: Browser | undefined;
let page: Page | undefined;
let runtime:
  Awaited<ReturnType<typeof startNavigationLifecycleRuntime>> | undefined;

afterEach(async () => {
  await page?.close();
  await browser?.close();
  await runtime?.stop();
  page = undefined;
  browser = undefined;
  runtime = undefined;
  expect(diagnostics.splice(0)).toEqual([]);
});

test("retention rejects a changed parent even when the leaf constructor is shared", () => {
  const layout = () => undefined;
  const changedLayout = () => undefined;
  const leaf = () => undefined;
  const branch = (parent: () => undefined) =>
    [
      { node: 0, role: "layout" as const, data: {}, component: parent },
      { node: 1, role: "page" as const, data: {}, component: leaf },
    ] as unknown as RenderNode[];
  expect(sameRenderedBranch(branch(layout), branch(layout))).toBe(true);
  expect(sameRenderedBranch(branch(layout), branch(changedLayout))).toBe(false);
});

test("page identity preserves repeated replacements and ends retention without key collisions", () => {
  // These are identity-unit inputs only; browser tests below always use emitted
  // routes and real application data responses.
  const payload = (id: string): PagePayload => ({
    version: 1,
    url: `http://identity.test/${encodeURIComponent(id)}`,
    basePath: "",
    stylesheets: [],
    routeId: "/[id]",
    params: { id },
    status: 200,
    error: null,
    options: { ssr: false, csr: true },
    nodes: [],
    branch: [],
    fetched: [],
  });
  const identity = createPageIdentity(
    (page) => String(page.params.id),
    payload("new"),
  );
  const original = identity.current();
  expect(identity.commit(payload("saved"), { keepView: true })).toBe(original);
  expect(identity.commit(payload("saved-again"), { keepView: true })).toBe(
    original,
  );
  const fresh = identity.commit(payload("new"));
  expect(fresh).not.toBe(original);
  expect(identity.commit(payload("new"))).toBe(fresh);
  expect(identity.commit(payload("saved"), { keepView: true })).toBe(fresh);
  const saved = identity.commit(payload("saved"));
  expect(saved).not.toBe(fresh);
  expect(identity.commit(payload("saved"))).toBe(saved);
  expect(identity.commit(payload(saved!))).not.toBe(saved);
  const defaultIdentity = createPageIdentity(undefined, payload("new"));
  expect(() =>
    defaultIdentity.commit(payload("saved"), { keepView: true }),
  ).toThrow("requires pageKey");
  expect(defaultIdentity.current()).toBeUndefined();
});

for (const mode of ["development", "production"] as const)
  describe(`navigation lifecycle (${mode})`, () => {
    if (mode === "development")
      test("ordinary hooks expose route metadata after a server reroute", async () => {
        runtime = await startNavigationLifecycleRuntime(mode);
        browser = await chromium.launch({ headless: true });
        page = await createPage(browser);
        await page.goto(
          new URL(`${runtime.basePath}/chat/new`, runtime.server.url).href,
        );
        await page.waitForFunction(() => Boolean(globalThis.lifecycle));
        const reroutedUrl = new URL(
          `${runtime.basePath}/rerouted`,
          runtime.server.url,
        ).href;
        await page.evaluate(() =>
          globalThis.lifecycle.goto("/lifecycle-fixture/rerouted"),
        );
        await page.waitForURL("**/rerouted");
        expect(await page.locator("[data-other]").textContent()).toBe("target");
        expect(await page.evaluate(() => globalThis.lifecycleEvents)).toEqual([
          {
            stage: "before",
            routeId: "/rerouted",
            params: {},
            to: reroutedUrl,
          },
          {
            stage: "after",
            routeId: "/other/[id]",
            params: { id: "target" },
            to: reroutedUrl,
          },
        ]);
      });

    test("a view-only address update cannot interrupt a pending document navigation", async () => {
      runtime = await startNavigationLifecycleRuntime(mode);
      browser = await chromium.launch({ headless: true });
      page = await createPage(browser);
      await page.goto(
        new URL(`${runtime.basePath}/chat/new`, runtime.server.url).href,
      );
      await page.waitForFunction(() => Boolean(globalThis.lifecycle));

      const requested = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      await page.route("**/other/target", async (route) => {
        requested.resolve();
        await release.promise;
        await route.fallback();
      });
      const navigation = page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/other/target"),
      );
      try {
        await requested.promise;
        await page.evaluate(() =>
          globalThis.lifecycle.goto(
            "/lifecycle-fixture/chat/new?selected=late",
            {
              replace: true,
              shallow: true,
              onlyIfIdle: true,
            },
          ),
        );
        expect(new URL(page.url()).search).toBe("");
      } finally {
        release.resolve();
        await navigation;
      }
      await page.waitForURL("**/other/target");
      await page.evaluate(() =>
        globalThis.lifecycle.goto(
          "/lifecycle-fixture/other/target?selected=ready",
          {
            replace: true,
            shallow: true,
            onlyIfIdle: true,
          },
        ),
      );
      expect(new URL(page.url()).search).toBe("?selected=ready");
    });

    test("remounts by page identity, retains keepView, and ends retention on ordinary navigation", async () => {
      runtime = await startNavigationLifecycleRuntime(mode);
      browser = await chromium.launch({ headless: true });
      page = await createPage(browser);
      await page.goto(
        new URL(`${runtime.basePath}/chat/new`, runtime.server.url).href,
      );
      await page.locator("[data-dirty]").fill("draft");
      const mounts = await page.evaluate(() =>
        Number(sessionStorage.getItem("lifecycle-mounts")),
      );
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/new?view=compact", {
          replace: true,
        }),
      );
      await page.waitForURL("**/chat/new?view=compact");
      expect(await page.locator("[data-dirty]").inputValue()).toBe("draft");
      expect(
        await page.evaluate(() =>
          Number(sessionStorage.getItem("lifecycle-mounts")),
        ),
      ).toBe(mounts);
      await page.waitForFunction(
        () => Number(document.querySelector("[data-ticks]")?.textContent) > 1,
      );
      const ticks = Number(await page.locator("[data-ticks]").textContent());
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/saved", {
          replace: true,
          keepView: true,
        }),
      );
      await page.waitForURL("**/chat/saved");
      expect(await page.locator("[data-dirty]").inputValue()).toBe("draft");
      expect(
        await page.evaluate(() =>
          Number(sessionStorage.getItem("lifecycle-mounts")),
        ),
      ).toBe(mounts);
      await page.waitForFunction(
        (previous) =>
          Number(document.querySelector("[data-ticks]")?.textContent) >
          previous,
        ticks,
      );
      await page.evaluate(() => globalThis.lifecycle.invalidateAll());
      expect(await page.locator("[data-dirty]").inputValue()).toBe("draft");
      expect(
        await page.evaluate(() =>
          Number(sessionStorage.getItem("lifecycle-mounts")),
        ),
      ).toBe(mounts);
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/new"),
      );
      await page.waitForURL("**/chat/new");
      expect(await page.locator("[data-dirty]").inputValue()).toBe("");
      expect(
        await page.evaluate(() =>
          Number(sessionStorage.getItem("lifecycle-mounts")),
        ),
      ).toBeGreaterThan(mounts);
      const freshMounts = await page.evaluate(() =>
        Number(sessionStorage.getItem("lifecycle-mounts")),
      );
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/new?view=wide", {
          replace: true,
        }),
      );
      await page.waitForURL("**/chat/new?view=wide");
      expect(await page.locator("[data-dirty]").inputValue()).toBe("");
      expect(
        await page.evaluate(() =>
          Number(sessionStorage.getItem("lifecycle-mounts")),
        ),
      ).toBe(freshMounts);
    });

    test("cancels links, goto, and back without changing the settled page, then disarms", async () => {
      runtime = await startNavigationLifecycleRuntime(mode);
      browser = await chromium.launch({ headless: true });
      page = await createPage(browser);
      await page.goto(
        new URL(`${runtime.basePath}/chat/new`, runtime.server.url).href,
      );
      await page.waitForFunction(() => Boolean(globalThis.lifecycle));
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/saved"),
      );
      await page.waitForURL("**/chat/saved");
      await page.evaluate(() => {
        globalThis.lifecycleBlock = true;
      });
      await page.locator("#lifecycle-link").click();
      await page.waitForFunction(
        () => globalThis.lifecycleBeforeAttempts === 2,
      );
      expect(new URL(page.url()).pathname).toBe(
        `${runtime.basePath}/chat/saved`,
      );
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/blocked"),
      );
      await page.waitForFunction(
        () => globalThis.lifecycleBeforeAttempts === 3,
      );
      expect(new URL(page.url()).pathname).toBe(
        `${runtime.basePath}/chat/saved`,
      );
      await page.evaluate(() => {
        globalThis.lifecyclePopCount = 0;
        addEventListener("popstate", () => globalThis.lifecyclePopCount++);
        history.back();
      });
      await page.waitForFunction(
        () =>
          globalThis.lifecycleBeforeAttempts === 4 &&
          globalThis.lifecyclePopCount === 2 &&
          location.pathname.endsWith("/chat/saved"),
      );
      expect(new URL(page.url()).pathname).toBe(
        `${runtime.basePath}/chat/saved`,
      );
      await page.evaluate(() => {
        globalThis.lifecycleBlock = false;
      });
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/continued"),
      );
      await page.waitForURL("**/chat/continued");
      await page.evaluate(() => {
        globalThis.lifecycleBeforeUnload = false;
        globalThis.lifecycleBlock = true;
        const event = new Event("beforeunload", { cancelable: true });
        dispatchEvent(event);
        if (!event.defaultPrevented)
          throw new Error("Before-unload guard did not cancel");
      });
      expect(await page.evaluate(() => globalThis.lifecycleBeforeUnload)).toBe(
        true,
      );
      await page.evaluate(() => globalThis.lifecycle.dispose());
      await page.evaluate(() => {
        globalThis.lifecycleBeforeUnload = false;
        dispatchEvent(new Event("beforeunload"));
      });
      expect(await page.evaluate(() => globalThis.lifecycleBeforeUnload)).toBe(
        false,
      );
      const attempts = await page.evaluate(
        () => globalThis.lifecycleBeforeAttempts,
      );
      expect(await page.locator("[data-page]").count()).toBe(0);
      const previousPopCount = await page.evaluate(
        () => globalThis.lifecyclePopCount,
      );
      await page.evaluate(() => history.back());
      await page.waitForFunction(
        (previous) =>
          globalThis.lifecyclePopCount === previous + 1 &&
          location.pathname.endsWith("/chat/saved"),
        previousPopCount,
      );
      expect(
        await page.evaluate(() => globalThis.lifecycleBeforeAttempts),
      ).toBe(attempts);
      expect(await page.locator("[data-page]").count()).toBe(0);
    });

    test("repeated retained replacements end on history traversal or ordinary same-address navigation", async () => {
      runtime = await startNavigationLifecycleRuntime(mode);
      browser = await chromium.launch({ headless: true });
      page = await createPage(browser);
      await page.goto(
        new URL(`${runtime.basePath}/chat/previous`, runtime.server.url).href,
      );
      await page.waitForFunction(() => Boolean(globalThis.lifecycle));
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/new"),
      );
      await page.locator("[data-dirty]").fill("draft");
      const mounts = await page.evaluate(() =>
        sessionStorage.getItem("lifecycle-mounts"),
      );
      await page.evaluate(async () => {
        await globalThis.lifecycle.goto("/lifecycle-fixture/chat/saved", {
          replace: true,
          keepView: true,
        });
        await globalThis.lifecycle.goto("/lifecycle-fixture/chat/saved-again", {
          replace: true,
          keepView: true,
        });
      });
      expect(await page.locator("[data-dirty]").inputValue()).toBe("draft");
      expect(
        await page.evaluate(() => sessionStorage.getItem("lifecycle-mounts")),
      ).toBe(mounts);
      await page.evaluate(() => history.back());
      await page.waitForFunction(
        () => document.querySelector("[data-page]")?.textContent === "previous",
      );
      expect(new URL(page.url()).pathname).toBe(
        "/lifecycle-fixture/chat/previous",
      );
      expect(await page.locator("[data-dirty]").inputValue()).toBe("");
      await page.evaluate(() => history.forward());
      await page.waitForFunction(
        () =>
          document.querySelector("[data-page]")?.textContent === "saved-again",
      );
      expect(new URL(page.url()).pathname).toBe(
        "/lifecycle-fixture/chat/saved-again",
      );
      expect(await page.locator("[data-dirty]").inputValue()).toBe("");
      await page.locator("[data-dirty]").fill("another draft");
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/final", {
          replace: true,
          keepView: true,
        }),
      );
      expect(await page.locator("[data-dirty]").inputValue()).toBe(
        "another draft",
      );
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/final"),
      );
      expect(await page.locator("[data-dirty]").inputValue()).toBe("");
    });

    test("does not let a held stale load overwrite a newer navigation", async () => {
      runtime = await startNavigationLifecycleRuntime(mode);
      browser = await chromium.launch({ headless: true });
      page = await createPage(browser);
      await page.goto(
        new URL(`${runtime.basePath}/chat/new`, runtime.server.url).href,
      );
      await page.waitForFunction(() => Boolean(globalThis.lifecycle));
      await page.evaluate(() => {
        globalThis.heldNavigation = globalThis.lifecycle.goto(
          "/lifecycle-fixture/chat/held?hold=1",
        );
      });
      await page.waitForFunction(
        async () =>
          (
            await fetch("/lifecycle-fixture/__fixture_state").then((response) =>
              response.json(),
            )
          ).entered === true,
      );
      expect(await page.locator("#lifecycle-pending").isVisible()).toBe(true);
      await page.evaluate(
        () => void globalThis.lifecycle.goto("/lifecycle-fixture/chat/fast"),
      );
      await page.waitForURL("**/chat/fast");
      expect(await page.locator("[data-page]").textContent()).toBe("fast");
      const release = await page.evaluate(() =>
        fetch("/lifecycle-fixture/__fixture_release", { method: "POST" }).then(
          (response) => response.json(),
        ),
      );
      const repeatedRelease = await page.evaluate(() =>
        fetch("/lifecycle-fixture/__fixture_release", { method: "POST" }).then(
          (response) => response.json(),
        ),
      );
      expect(release.released).toBe(true);
      expect(repeatedRelease.released).toBe(false);
      await page.evaluate(() => globalThis.heldNavigation);
      await page.waitForFunction(() =>
        document.querySelector("#lifecycle-pending")?.hasAttribute("hidden"),
      );
      expect(await page.locator("[data-page]").textContent()).toBe("fast");
    });

    test("after a reload, Back from a shallow entry stays on the page without loading it", async () => {
      runtime = await startNavigationLifecycleRuntime(mode);
      browser = await chromium.launch({ headless: true });
      page = await createPage(browser);
      const address = `${runtime.basePath}/chat/new`;
      await page.goto(new URL(address, runtime.server.url).href);
      await page.waitForFunction(() => Boolean(globalThis.lifecycle));
      await page.reload();
      await page.waitForFunction(() => Boolean(globalThis.lifecycle));
      await page.evaluate(() =>
        globalThis.lifecycle.goto("/lifecycle-fixture/chat/new?selected=one", {
          shallow: true,
        }),
      );
      const asked: string[] = [];
      page.on("request", (request) => asked.push(request.url()));
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            addEventListener("popstate", resolve, { once: true });
            history.back();
          }),
      );
      expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
        address,
      );
      expect(asked).toEqual([]);
    });

    describe("while a Back or Forward is still loading", () => {
      /** The address of a chat page, or of the page a path such as `form/a` names. */
      const chat = (id: string) =>
        `/lifecycle-fixture/${id.includes("/") ? id : `chat/${id}`}`;

      /** A page whose entries are `ids`, at the last of them. */
      async function visit(ids: string[]) {
        page = await createPage(browser!);
        await page.goto(new URL(chat(ids[0]!), runtime!.server.url).href);
        await page.waitForFunction(() => Boolean(globalThis.lifecycle));
        for (const id of ids.slice(1))
          await page.evaluate(
            (url) => globalThis.lifecycle.goto(url),
            chat(id),
          );
        return page;
      }
      /** Goes back or forward to `id`, and answers once its data is asked for. */
      async function hold(target: Page, step: -1 | 1, id: string) {
        const asked = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        await target.route(`**${chat(id)}`, async (route) => {
          asked.resolve();
          await release.promise;
          await route.fallback();
        });
        await target.evaluate((by) => history.go(by), step);
        await asked.promise;
        return async () => {
          release.resolve();
          await target.unroute(`**${chat(id)}`);
        };
      }
      /** The address, the page shown and the position in the history. */
      const standing = (target: Page) =>
        target.evaluate(() => ({
          address: location.pathname + location.search,
          shown: document.querySelector("[data-page]")?.textContent,
          index: history.state.__velveteen.index,
        }));
      async function step(target: Page, by: -1 | 1, shown: string) {
        await target.evaluate((distance) => history.go(distance), by);
        await target.waitForFunction(
          (id) => document.querySelector("[data-page]")?.textContent === id,
          shown,
        );
      }
      /** Does `act`, and answers once one more navigation has finished. */
      async function finish(target: Page, act: () => Promise<unknown>) {
        const count = () =>
          (globalThis.lifecycleEvents ?? []).filter(
            ({ stage }) => stage === "after",
          ).length;
        const before = await target.evaluate(count);
        await act();
        await target.waitForFunction(
          (previous) =>
            globalThis.lifecycleEvents.filter(({ stage }) => stage === "after")
              .length > previous,
          before,
        );
      }

      test("the next navigation wins, and only a full replacement takes the entry that was reached", async () => {
        runtime = await startNavigationLifecycleRuntime(mode);
        browser = await chromium.launch({ headless: true });
        const next = [
          { options: { shallow: true }, address: chat("next") },
          { options: { shallow: true, replace: true }, address: chat("next") },
          { options: {}, address: chat("next") },
          { options: { replace: true }, address: chat("next"), replaces: true },
          { options: "link", address: chat("link") },
        ] as const;
        for (const direction of ["back", "forward"] as const)
          for (const { options, address, ...rest } of next) {
            const replaces = "replaces" in rest;
            const target = await visit(["first", "second", "third"]);
            const back = direction === "back";
            if (!back) await step(target, -1, "second");
            const left = back ? "third" : "second";
            const reached = back ? "second" : "third";
            const letGo = await hold(target, back ? -1 : 1, reached);
            if (options === "link") {
              await target.locator("#lifecycle-link").click();
              await target.waitForFunction(
                () =>
                  document.querySelector("[data-page]")?.textContent === "link",
              );
            } else
              await target.evaluate(
                ([url, settings]) => globalThis.lifecycle.goto(url, settings),
                [address, options] as const,
              );
            await letGo();
            const shallow = options !== "link" && "shallow" in options;
            const name = `${direction}, then ${JSON.stringify(options)}`;
            expect({ name, ...(await standing(target)) }).toEqual({
              name,
              address,
              shown: shallow ? left : address.split("/").at(-1)!,
              index: (back ? 1 : 2) + (replaces ? 0 : 1),
            });
            const before = replaces ? (back ? "first" : "second") : reached;
            await step(target, -1, before);
            expect({ name, ...(await standing(target)) }).toEqual({
              name,
              address: chat(before),
              shown: before,
              index: (back ? 1 : 2) - (replaces ? 1 : 0),
            });
            await target.close();
          }
      });

      for (const from of ["the client's fetch", "a universal load"] as const)
        test(`a sign-in redirect from ${from} leaves Back a way to the first page`, async () => {
          runtime = await startNavigationLifecycleRuntime(mode);
          browser = await chromium.launch({ headless: true });
          const target = await visit(["start", "a", "b", "public"]);
          await target.evaluate(
            ([inFetch, signIn]) => {
              const redirect = () =>
                globalThis.lifecycle.goto(signIn, { replace: true });
              if (inFetch)
                globalThis.lifecycleFetch = (async (
                  input: URL,
                  init?: RequestInit,
                ) => {
                  if (!/\/chat\/[ab]$/.test(input.pathname))
                    return fetch(input, init);
                  void redirect();
                  return new Response(null, { status: 401 });
                }) as typeof fetch;
              else
                globalThis.lifecycleLoad = async (id) => {
                  if (["a", "b"].includes(id)) await redirect();
                };
            },
            [from === "the client's fetch", chat("sign-in")] as const,
          );
          const presses = [];
          for (let press = 0; press < 3; press++) {
            await finish(target, () => target.evaluate(() => history.back()));
            presses.push(await standing(target));
          }
          const signIn = { address: chat("sign-in"), shown: "sign-in" };
          expect(presses).toEqual([
            { ...signIn, index: 2 },
            { ...signIn, index: 1 },
            { address: chat("start"), shown: "start", index: 0 },
          ]);
        });

      test("a full replacement keeps the entries ahead, and a shallow one starts from the entry reached", async () => {
        runtime = await startNavigationLifecycleRuntime(mode);
        browser = await chromium.launch({ headless: true });
        for (const shallow of [false, true]) {
          const target = await visit(["one", "two", "three", "four", "five"]);
          await step(target, -1, "four");
          await step(target, -1, "three");
          const entries = await target.evaluate(() => history.length);
          const letGo = await hold(target, -1, "two");
          await target.evaluate(
            ([url, settings]) => globalThis.lifecycle.goto(url, settings),
            [chat("next"), { replace: true, shallow }] as const,
          );
          await letGo();
          expect({
            shallow,
            ...(await standing(target)),
            entries: await target.evaluate(() => history.length),
          }).toEqual({
            shallow,
            address: chat("next"),
            shown: shallow ? "three" : "next",
            index: shallow ? 2 : 1,
            entries: shallow ? entries - 2 : entries,
          });
          if (!shallow)
            for (const [ahead, id] of ["three", "four", "five"].entries()) {
              await step(target, 1, id);
              expect(await standing(target)).toEqual({
                address: chat(id),
                shown: id,
                index: ahead + 2,
              });
            }
          await target.close();
        }
      });

      test("a form submitted to the path that was reached adds no entry", async () => {
        runtime = await startNavigationLifecycleRuntime(mode);
        browser = await chromium.launch({ headless: true });
        const target = await visit(["z", "form/a", "form/a?view=wide"]);
        const letGo = await hold(target, -1, "form/a");
        await finish(target, () =>
          target.getByRole("button", { name: "Save" }).click(),
        );
        await letGo();
        expect(await standing(target)).toEqual({
          address: chat("form/a"),
          shown: "a",
          index: 1,
        });
        await step(target, -1, "z");
        expect((await standing(target)).index).toBe(0);
      });

      test("a replacement at the address that was reached adds no entry", async () => {
        runtime = await startNavigationLifecycleRuntime(mode);
        browser = await chromium.launch({ headless: true });
        const target = await visit(["first", "second", "third"]);
        const letGo = await hold(target, -1, "second");
        await target.evaluate(
          (url) =>
            globalThis.lifecycle.goto(url, { shallow: true, replace: true }),
          chat("second"),
        );
        await letGo();
        expect(await standing(target)).toEqual({
          address: chat("second"),
          shown: "third",
          index: 1,
        });
        await step(target, -1, "first");
      });

      test("another Back wins, and one that is canceled returns to where the browser was", async () => {
        runtime = await startNavigationLifecycleRuntime(mode);
        browser = await chromium.launch({ headless: true });
        const again = await visit(["first", "second", "third"]);
        let letGo = await hold(again, -1, "second");
        await step(again, -1, "first");
        await letGo();
        expect(await standing(again)).toEqual({
          address: chat("first"),
          shown: "first",
          index: 0,
        });
        await again.close();

        const target = await visit(["first", "second", "third"]);
        const canceledBack = async () => {
          await target.evaluate(() => {
            globalThis.lifecycleBlock = true;
            globalThis.lifecyclePopCount = 0;
            addEventListener("popstate", () => globalThis.lifecyclePopCount++);
            history.back();
          });
          await target.waitForFunction(() => globalThis.lifecyclePopCount >= 2);
          await target.evaluate(() => (globalThis.lifecycleBlock = false));
        };
        // Canceled while the first Back is loading, which goes on to finish.
        letGo = await hold(target, -1, "second");
        await canceledBack();
        await letGo();
        await target.waitForFunction(
          () => document.querySelector("[data-page]")?.textContent === "second",
        );
        expect(await standing(target)).toEqual({
          address: chat("second"),
          shown: "second",
          index: 1,
        });

        // Canceled after a shallow navigation took the place of a loading Back.
        letGo = await hold(target, -1, "first");
        await target.evaluate(
          (url) => globalThis.lifecycle.goto(url, { shallow: true }),
          chat("next"),
        );
        await letGo();
        expect((await standing(target)).index).toBe(1);
        await canceledBack();
        expect(await standing(target)).toEqual({
          address: chat("next"),
          shown: "second",
          index: 1,
        });
      });

      test("the focus stays where a person moved it, and is reset otherwise", async () => {
        runtime = await startNavigationLifecycleRuntime(mode);
        browser = await chromium.launch({ headless: true });
        const target = await visit(["same", "same?view=wide"]);
        const field = target.locator("[data-dirty]");
        const settled = () =>
          target.waitForFunction(() =>
            document
              .querySelector("#lifecycle-pending")
              ?.hasAttribute("hidden"),
          );
        let letGo = await hold(target, -1, "same");
        await field.focus();
        await letGo();
        await settled();
        await target.keyboard.type("typed");
        expect(await field.inputValue()).toBe("typed");

        await target.evaluate(
          (url) => globalThis.lifecycle.goto(url),
          chat("same?view=wide"),
        );
        await field.focus();
        letGo = await hold(target, -1, "same");
        await letGo();
        await settled();
        expect(
          await target.evaluate(() => document.activeElement === document.body),
        ).toBe(true);
      });
    });

    test("rejects keepView without replace before committing", async () => {
      runtime = await startNavigationLifecycleRuntime(mode);
      browser = await chromium.launch({ headless: true });
      page = await createPage(browser);
      await page.goto(
        new URL(`${runtime.basePath}/chat/new`, runtime.server.url).href,
      );
      await page.waitForFunction(() => Boolean(globalThis.lifecycle));
      const historyLength = await page.evaluate(() => history.length);
      const dirtyInput = await page.locator("[data-dirty]").elementHandle();
      await page.locator("[data-dirty]").fill("retain after rejection");
      const result = await page.evaluate(async () => {
        try {
          await globalThis.lifecycle.goto("/lifecycle-fixture/chat/saved", {
            keepView: true,
          });
          return "accepted";
        } catch (error) {
          return String(error);
        }
      });
      expect(result).toContain("replace: true");
      expect(new URL(page.url()).pathname).toBe(`${runtime.basePath}/chat/new`);
      const branchResult = await page.evaluate(async () => {
        try {
          await globalThis.lifecycle.goto("/lifecycle-fixture/parent/view", {
            replace: true,
            keepView: true,
          });
          return "accepted";
        } catch (error) {
          return String(error);
        }
      });
      expect(branchResult).toContain("same resolved component branch");
      expect(await page.evaluate(() => history.length)).toBe(historyLength);
      expect(
        await dirtyInput!.evaluate(
          (element) => element === document.querySelector("[data-dirty]"),
        ),
      ).toBe(true);
      expect(await page.locator("[data-dirty]").inputValue()).toBe(
        "retain after rejection",
      );
      expect(new URL(page.url()).pathname).toBe(`${runtime.basePath}/chat/new`);
    });
  });
