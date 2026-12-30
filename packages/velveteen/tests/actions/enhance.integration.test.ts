import { expect, test } from "bun:test";
import { chromium, expect as browserExpect } from "@playwright/test";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { makeTemporaryDirectory } from "../temporary-directory.ts";
type Control = {
  calls: { url: string; method: string; body: string; signal: AbortSignal }[];
  settle: (index: number, success: boolean) => void;
  dispose: () => void;
  errors: string[];
  results: unknown[];
  failures: string[];
  reject: boolean;
};
test("G03: enhanced forms respect submitters and clobbered DOM names; stale/disposed completions cannot reset fields", async () => {
  const parent = resolve(".velveteen/actions");
  const root = await makeTemporaryDirectory(join(parent, "enhance-"));
  const browser = await chromium.launch();
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    const entry = join(root, "browser.ts");
    await Bun.write(
      entry,
      `import {enhance} from ${JSON.stringify(resolve("src/actions/enhance.ts"))};const calls=[],resolvers=[],errors=[],results=[],failures=[];const asked=location.search?{reset:false,onResult:result=>results.push(result),onError:error=>failures.push(String(error))}:{};const control={calls,errors,results,failures,reject:false,settle:(index,success)=>resolvers[index]({type:success?'success':'failure',status:success?200:422,data:{}})};control.dispose=enhance(document.querySelector('form'),{...asked,submit:(url,init)=>{calls.push({url:url.href,method:init.method,body:String(init.body),signal:init.signal});if(control.reject)return Promise.reject(new Error('offline'));return new Promise(resolve=>resolvers.push(resolve));},report:error=>errors.push(String(error))});window.control=control;`,
    );
    const built = await Bun.build({ entrypoints: [entry], target: "browser" });
    if (!built.success || built.logs.length)
      throw new AggregateError(built.logs);
    const code = await built.outputs[0].text();
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new URL(request.url).pathname === "/browser.js"
          ? new Response(code, {
              headers: { "content-type": "text/javascript" },
            })
          : new Response(
              '<form method="POST" action="/default"><input name="name" aria-label="Name" value="default"><input name="action"><input name="method"><input name="reset"><button name="operation" value="override" formaction="/target" formenctype="application/x-www-form-urlencoded">Send</button></form><script type="module" src="/browser.js"></script>',
              { headers: { "content-type": "text/html" } },
            ),
    });
    const page = await browser.newPage();
    await page.goto(server.url.href);
    await page.waitForFunction(() => !!Reflect.get(window, "control"));
    await page.getByLabel("Name").fill("first");
    await page.getByRole("button").click();
    await page.getByLabel("Name").fill("second");
    await page.getByRole("button").click();
    const observed = await page.evaluate(() => {
      const control = Reflect.get(window, "control") as Control;
      control.settle(0, true);
      return control.calls.map((call) => ({
        url: new URL(call.url).pathname,
        method: call.method,
        body: call.body,
        aborted: call.signal.aborted,
      }));
    });
    expect(observed).toEqual([
      {
        url: "/target",
        method: "POST",
        body: "name=first&action=&method=&reset=&operation=override",
        aborted: true,
      },
      {
        url: "/target",
        method: "POST",
        body: "name=second&action=&method=&reset=&operation=override",
        aborted: false,
      },
    ]);
    await browserExpect(page.getByLabel("Name")).toHaveValue("second");
    await page.evaluate(() =>
      (Reflect.get(window, "control") as Control).settle(1, false),
    );
    await browserExpect(page.getByLabel("Name")).toHaveValue("second");
    await page.getByRole("button").click();
    await page.evaluate(() =>
      (Reflect.get(window, "control") as Control).settle(2, true),
    );
    await browserExpect(page.getByLabel("Name")).toHaveValue("default");
    await page.getByLabel("Name").fill("retained");
    await page.getByRole("button").click();
    await page.evaluate(() => {
      const control = Reflect.get(window, "control") as Control;
      control.dispose();
      control.settle(3, true);
    });
    await browserExpect(page.getByLabel("Name")).toHaveValue("retained");
    expect(
      await page.evaluate(
        () => (Reflect.get(window, "control") as Control).errors,
      ),
    ).toEqual([]);

    await page.goto(server.url.href + "?keep");
    await page.waitForFunction(() => !!Reflect.get(window, "control"));
    await page.getByLabel("Name").fill("kept");
    await page.getByRole("button").click();
    expect(
      await page.evaluate(async () => {
        const control = Reflect.get(window, "control") as Control;
        control.settle(0, true);
        await new Promise<void>((done) => queueMicrotask(done));
        control.reject = true;
        document.querySelector("form")!.requestSubmit();
        await new Promise<void>((done) => queueMicrotask(done));
        return {
          results: control.results,
          failures: control.failures,
          reported: control.errors,
        };
      }),
    ).toEqual({
      results: [{ type: "success", status: 200, data: {} }],
      failures: ["Error: offline"],
      reported: [],
    });
    await browserExpect(page.getByLabel("Name")).toHaveValue("kept");
  } finally {
    await browser.close();
    await server?.stop(true);
    await rm(root, { recursive: true, force: true });
  }
});
