import { waitUntil } from "@lostgradient/testing/wait-until";
import { expect, test } from "bun:test";
import { watch } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { makeTemporaryDirectory } from "../temporary-directory.ts";

type RouteHandler = () => Response | Promise<Response>;
const evidencePath = join(
  import.meta.dir,
  "../../.velveteen/evidence/p09-entry-discovery.json",
);

test("P09: filesystem entry add, rename, and delete publish on one listener", async () => {
  const parent = join(import.meta.dir, "../../.velveteen/lifecycle");
  const directory = await makeTemporaryDirectory(join(parent, "entries-"));
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const slowHandler: RouteHandler = async () => {
    entered.resolve();
    await release.promise;
    return new Response("slow-A");
  };
  const readEntries = async () => {
    const glob = new Bun.Glob("*.ts");
    const paths = (
      await Array.fromAsync(glob.scan({ cwd: directory, absolute: true }))
    ).sort();
    return Promise.all(
      paths.map(
        async (path) =>
          [
            basename(path, extname(path)),
            await readFile(path, "utf8"),
          ] as const,
      ),
    );
  };
  const routesFor = (entries: Awaited<ReturnType<typeof readEntries>>) => {
    const routes: Record<string, RouteHandler> = { "/slow": slowHandler };
    for (const [name, body] of entries)
      routes[`/${name}`] = () =>
        new Response(body, { headers: { "content-type": "text/plain" } });
    return routes;
  };
  let published = "[]";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: routesFor([]),
    fetch: () => new Response("not found", { status: 404 }),
  });
  const address = server.url.href;
  const processId = process.pid;
  let pending = Promise.resolve();
  const failures: unknown[] = [];
  const publishChanges = async () => {
    const entries = await readEntries();
    const next = JSON.stringify(entries);
    if (next === published) return;
    server.reload({
      routes: routesFor(entries),
      fetch: () => new Response("not found", { status: 404 }),
    });
    published = next;
  };
  const rescan = () => {
    pending = pending.then(publishChanges).catch((error: unknown) => {
      failures.push(error);
    });
    return pending;
  };
  // `fs.watch` only prompts a rescan: it can miss a change (Bun on Linux drops an event that
  // repeats the one before it, such as a delete right after the rename that made the file), so,
  // like the development server, a wait also rescans the directory itself.
  const watcher = watch(directory, () => void rescan());
  const waitForPublication = (entries: ReadonlyArray<[string, string]>) =>
    waitUntil(
      async () => {
        await rescan();
        return failures.length > 0 || published === JSON.stringify(entries);
      },
      { message: `publication of ${JSON.stringify(entries)}` },
    );
  try {
    expect((await fetch(new URL("/alpha", address))).status).toBe(404);
    const held = fetch(new URL("/slow", address));
    await entered.promise;
    const alphaPath = join(directory, "alpha.ts");
    await writeFile(alphaPath, "alpha");
    await waitForPublication([["alpha", "alpha"]]);
    expect(failures).toEqual([]);
    expect(await (await fetch(new URL("/alpha", address))).text()).toBe(
      "alpha",
    );
    expect(server.url.href).toBe(address);
    expect(process.pid).toBe(processId);
    release.resolve();
    expect(await (await held).text()).toBe("slow-A");
    const betaPath = join(directory, "beta.ts");
    await rename(alphaPath, betaPath);
    await waitForPublication([["beta", "alpha"]]);
    expect(failures).toEqual([]);
    expect((await fetch(new URL("/alpha", address))).status).toBe(404);
    expect(await (await fetch(new URL("/beta", address))).text()).toBe("alpha");
    await rm(betaPath);
    await waitForPublication([]);
    expect(failures).toEqual([]);
    expect((await fetch(new URL("/beta", address))).status).toBe(404);
    expect(server.url.href).toBe(address);
    await Bun.write(
      evidencePath,
      JSON.stringify(
        {
          probe: "P09-entry-discovery",
          listener: address,
          pid: processId,
          baseline: "/alpha=404",
          add: "/alpha=200",
          rename: "/alpha=404,/beta=200",
          delete: "/beta=404",
          heldRequest: "slow-A",
          publication: "full-filesystem-rescan-before-server.reload",
        },
        null,
        2,
      ) + "\n",
    );
  } finally {
    release.resolve();
    watcher.close();
    await pending;
    await server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
  expect(failures).toEqual([]);
});
