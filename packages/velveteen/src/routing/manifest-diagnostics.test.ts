import { expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { RouteDiagnostic } from "./grammar.ts";
import { buildRouteManifest } from "./index.ts";
import { makeTemporaryDirectory } from "../../tests/temporary-directory.ts";

test("a matcher parameter on a directory with no route files raises a diagnostic naming that directory", async () => {
  const parent = join(import.meta.dir, "../../.velveteen/routing");
  const directory = await makeTemporaryDirectory(join(parent, "diagnostics-"));
  try {
    const routesDirectory = join(directory, "routes");
    await mkdir(join(routesDirectory, "[id=int]", "detail"), {
      recursive: true,
    });
    await Bun.write(
      join(routesDirectory, "[id=int]", "detail", "+page.svelte"),
      "<h1>Detail</h1>",
    );
    const failure = await buildRouteManifest(routesDirectory).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(RouteDiagnostic);
    const diagnostic = failure as RouteDiagnostic;
    expect(diagnostic.sourcePath).toBe(join(routesDirectory, "[id=int]"));
    expect(diagnostic.routeId).toBe("/[id=int]");
    expect(diagnostic.message).toContain(
      "Matcher module must be an absolute path",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
