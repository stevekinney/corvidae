import { expect, test } from "bun:test";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildProduction } from "../../src/build/index.ts";
import { readProductionGeneration } from "../../src/build/publication.ts";
import { createApplication } from "../../src/server/index.ts";
import { buildRouteManifest } from "../../src/routing/index.ts";
import { buildProductionGraph } from "../../src/build/graph.ts";
import {
  writeProductionFixture,
  writeLazyStylesFixture,
} from "./production-fixture.ts";

test("external production output renders a context-using route", async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  await mkdir(parent, { recursive: true });
  const project = await mkdtemp(join(parent, "context-project-"));
  const outside = await mkdtemp(join(tmpdir(), "velveteen-context-"));
  try {
    const fixture = await writeProductionFixture(project);
    await Bun.write(
      join(fixture.routesDirectory, "+page.svelte"),
      `<script>import { setContext, getContext } from 'svelte'; setContext('message', 'context rendered'); const message = getContext('message');</script><h1>{message}</h1>`,
    );
    const outputDirectory = join(outside, "output");
    for (let directory = outside; ; directory = dirname(directory)) {
      expect(
        await access(join(directory, "node_modules")).then(
          () => true,
          () => false,
        ),
      ).toBe(false);
      if (dirname(directory) === directory) break;
    }
    await Promise.all(
      [outputDirectory, join(outside, "other")].map((destination) =>
        buildProduction({
          projectDirectory: project,
          routesDirectory: fixture.routesDirectory,
          outputDirectory: destination,
        }),
      ),
    );
    const generation = await readProductionGeneration(outputDirectory);
    const application = await createApplication({
      publicOrigin: "https://example.test",
      generation,
    });
    try {
      const response = await application.fetch(
        new Request("https://example.test/"),
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("context rendered");
    } finally {
      await application.dispose();
    }
    expect(
      (await readdir(project)).filter((name) =>
        name.startsWith(".velveteen-graph-"),
      ),
    ).toEqual([]);
    await expect(
      buildProduction({
        projectDirectory: project,
        routesDirectory: fixture.routesDirectory,
        outputDirectory,
        browserPlugins: [
          {
            name: "broken-browser-plugin",
            setup() {
              throw new Error("Caller browser plugin failed");
            },
          },
        ],
      }),
    ).rejects.toThrow("Caller browser plugin failed");
    expect((await readProductionGeneration(outputDirectory)).directory).toBe(
      generation.directory,
    );
    expect(
      (await readdir(outputDirectory)).some((name) =>
        name.startsWith(".stage-"),
      ),
    ).toBe(false);
    await Bun.write(
      join(fixture.routesDirectory, "+page.svelte"),
      "<script>const broken = ;</script>",
    );
    await expect(
      buildProduction({
        projectDirectory: project,
        routesDirectory: fixture.routesDirectory,
        outputDirectory,
      }),
    ).rejects.toThrow();
    expect(
      (await readdir(project)).filter((name) =>
        name.startsWith(".velveteen-graph-"),
      ),
    ).toEqual([]);
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("the server graph resolves a package's Workers build only for the Workers runtime", async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  await mkdir(parent, { recursive: true });
  const project = await mkdtemp(join(parent, "runtime-project-"));
  try {
    const fixture = await writeProductionFixture(project);
    // Listed `bun` first, so a Bun-targeted build picks it whatever else it names.
    const probe = join(project, "node_modules/runtime-probe");
    await Bun.write(
      join(probe, "package.json"),
      JSON.stringify({
        name: "runtime-probe",
        type: "module",
        exports: {
          ".": {
            bun: "./bun.js",
            workerd: "./workerd.js",
            default: "./default.js",
          },
        },
      }),
    );
    for (const file of ["bun", "workerd", "default"])
      await Bun.write(
        join(probe, `${file}.js`),
        `export const runtime = "${file} build";\n`,
      );
    await Bun.write(
      join(fixture.routesDirectory, "+page.server.ts"),
      `import { runtime } from "runtime-probe"; export const load = () => ({ runtime });`,
    );
    await Bun.write(
      join(fixture.routesDirectory, "+page.svelte"),
      `<script>let { data } = $props();</script><p>{data.runtime}</p>`,
    );
    const render = async (runtime: "bun" | "workers" | undefined) => {
      const generation = await buildProduction({
        projectDirectory: project,
        routesDirectory: fixture.routesDirectory,
        outputDirectory: join(project, `output-${runtime ?? "default"}`),
        ...(runtime ? { runtime } : {}),
      });
      const application = await createApplication({
        publicOrigin: "https://example.test",
        generation,
      });
      try {
        return await (
          await application.fetch(new Request("https://example.test/"))
        ).text();
      } finally {
        await application.dispose();
      }
    };
    expect(await render("workers")).toContain("workerd build");
    expect(await render(undefined)).toContain("bun build");
    expect(await render("bun")).toContain("bun build");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("D02/D04: emitted role graphs preserve route CSS, lazy modules and the browser boundary", async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "graph-test-"));
  try {
    const fixture = await writeProductionFixture(root);
    await Bun.write(
      join(fixture.routesDirectory, "+layout.ts"),
      "export const load = () => ({ layout: true });",
    );
    await Bun.write(
      join(fixture.routesDirectory, "+layout.server.ts"),
      "export const load = () => ({ server: true });",
    );
    await Bun.write(
      join(fixture.routesDirectory, "+error.svelte"),
      "<h1>Error boundary</h1>",
    );
    await Bun.write(
      join(fixture.routesDirectory, "second/+page.ts"),
      "export const load = () => ({ page: true });",
    );
    const routing = await buildRouteManifest(fixture.routesDirectory);
    const stagingDirectory = join(root, "stage");
    const { manifest, metadata } = await buildProductionGraph({
      projectDirectory: root,
      manifest: routing,
      stagingDirectory,
      staticDirectory: fixture.staticDirectory,
      basePath: "/app/",
    });
    expect(manifest.basePath).toBe("/app");
    expect(manifest.routing.nodes).toHaveLength(routing.nodes.length);
    expect(JSON.stringify(manifest.routing)).not.toContain(root);
    expect(JSON.stringify(manifest.client)).not.toContain("pageServer");
    expect(JSON.stringify(manifest.client)).not.toContain("layoutServer");
    expect(JSON.stringify(manifest.client)).not.toContain("endpoint");
    expect(
      manifest.assets.some((asset) => asset.url === "/app/hello%20world.txt"),
    ).toBe(true);
    expect(manifest.assets.every((asset) => asset.target !== "server")).toBe(
      true,
    );
    expect(
      manifest.outputs.every((output) => !output.file.endsWith(".map")),
    ).toBe(true);
    for (const target of ["browser", "server"] as const) {
      const inputs = Object.keys(metadata[target].inputs);
      expect(
        inputs.some((input) =>
          input.includes(
            `svelte/src/index-${target === "browser" ? "client" : "server"}.js`,
          ),
        ),
      ).toBe(true);
      const outputs = manifest.outputs.filter(
        (output) => output.target === target,
      );
      expect(outputs.some((output) => output.file.includes("/chunks/"))).toBe(
        true,
      );
      const emitted = new Set(
        outputs.map((output) => output.file.slice(target.length + 1)),
      );
      for (const path of Object.keys(metadata[target].outputs))
        expect(emitted.has(path.replace(/^\.\//, ""))).toBe(true);
      for (const output of outputs) {
        const bytes = await readFile(join(stagingDirectory, output.file));
        expect(bytes.length).toBe(output.bytes);
        expect(new Bun.CryptoHasher("sha256").update(bytes).digest("hex")).toBe(
          output.sha256,
        );
        if (target === "browser") {
          expect(bytes.toString()).not.toContain("PRODUCTION_PRIVATE_SENTINEL");
          expect(bytes.toString()).not.toContain("PRODUCTION_DEV_SENTINEL");
          expect(bytes.toString()).not.toContain("sourceMappingURL");
          expect(bytes.toString()).not.toContain(root);
        }
      }
    }
    const rootRoute = routing.routes.find((route) => route.id === "/")!;
    const second = routing.routes.find((route) => route.id === "/second")!;
    const rootNode = manifest.client.nodes[String(rootRoute.leaf)];
    const secondNode = manifest.client.nodes[String(second.leaf)];
    const expectedSecondCss = new Set([
      ...rootNode.layout!.stylesheets,
      ...secondNode.page!.stylesheets,
    ]);
    expect(new Set(manifest.routes["/second"].stylesheets)).toEqual(
      expectedSecondCss,
    );
    expect(manifest.routes["/second"].stylesheets).not.toContain(
      rootNode.page!.stylesheets[0],
    );
    const secondCss = (
      await Promise.all(
        manifest.routes["/second"].stylesheets.map((url) => {
          const asset = manifest.assets.find((asset) => asset.url === url)!;
          return Bun.file(join(stagingDirectory, asset.file)).text();
        }),
      )
    ).join("\n");
    expect(secondCss).toContain("border-top");
    expect(secondCss).not.toContain("background-image");
    const server = await import(
      pathToFileURL(join(stagingDirectory, manifest.server.file)).href
    );
    expect(await server.nodes[rootRoute.node].pageServer()).toHaveProperty(
      "privateToken",
      "PRODUCTION_PRIVATE_SENTINEL",
    );
    expect(
      (await server.nodes[rootRoute.node].layoutUniversal()).load(),
    ).toEqual({ layout: true });
    expect((await server.nodes[rootRoute.node].layoutServer()).load()).toEqual({
      server: true,
    });
    expect((await server.nodes[second.node].pageUniversal()).load()).toEqual({
      page: true,
    });
    expect(
      (await server.nodes[rootRoute.node].endpoint()).GET(),
    ).toBeInstanceOf(Response);
    expect(await server.nodes[rootRoute.node].error()).toHaveProperty(
      "default",
    );
    expect(
      await Bun.file(join(stagingDirectory, "manifest.json")).json(),
    ).toEqual(manifest);
    expect(
      await Bun.file(join(stagingDirectory, "build-metadata.json")).json(),
    ).toEqual(metadata);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("declared global styles load once before local styles only on consuming routes", async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  await mkdir(parent, { recursive: true });
  const project = await mkdtemp(join(parent, "shared-styles-"));
  try {
    const { routesDirectory } = await writeProductionFixture(project);
    await Bun.write(
      join(routesDirectory, "+layout.svelte"),
      "<script>let { children } = $props();</script>{@render children()}<style>:global(body) { margin: 0 }</style>",
    );
    await Bun.write(
      join(routesDirectory, "theme.css"),
      '.theme { background: url("../assets/background.svg") }',
    );
    await Bun.write(
      join(routesDirectory, "control.css"),
      ".control { color: red }",
    );
    await Bun.write(
      join(routesDirectory, "second/+layout.svelte"),
      '<script>import "../control.css"; let { children } = $props();</script>{@render children()}<style>:global(.local-layout) { display: block }</style>',
    );
    await Bun.write(
      join(routesDirectory, "second/+page.svelte"),
      '<script>import "../theme.css"; import "../control.css";</script><p class="control">Ready</p><style>p { color: green }</style>',
    );
    await Bun.write(
      join(routesDirectory, "other/+page.svelte"),
      '<script>import "../control.css";</script><p>Other</p>',
    );
    await Bun.write(
      join(routesDirectory, "second/nested/+page.svelte"),
      "<p>Layout only</p>",
    );
    const generation = await buildProduction({
      projectDirectory: project,
      routesDirectory,
      outputDirectory: join(project, "output"),
      basePath: "/app",
      sharedStylesheets: ["./routes/theme.css", "./routes/control.css"],
    });
    const { manifest, directory } = generation;
    const read = async (url: string) => {
      const asset = manifest.assets.find((entry) => entry.url === url)!;
      expect(asset.immutable).toBe(true);
      const bytes = await readFile(join(directory, asset.file));
      expect(bytes.length).toBe(asset.bytes);
      return bytes.toString();
    };
    const second = manifest.routes["/second"].stylesheets;
    const shared = second[0];
    expect(shared).toStartWith("/app/_assets/entries/");
    expect(manifest.routes["/other"].stylesheets[0]).toBe(shared);
    expect(manifest.routes["/second/nested"].stylesheets[0]).toBe(shared);
    expect(manifest.routes["/"].stylesheets).not.toContain(shared);
    expect(second.filter((url) => url === shared)).toHaveLength(1);
    const [global, ...local] = await Promise.all(second.map(read));
    expect(global).toMatch(/\.theme\{[^}]+\}\.control\{/);
    const background = await readFile(join(project, "assets/background.svg"));
    expect(global).toContain(
      `data:image/svg+xml;base64,${background.toString("base64")}`,
    );
    expect(local.join("")).not.toContain(".control{");
    expect(local.join("")).not.toContain(".theme{");
    expect(local.join("")).toMatch(/body\{.*\.local-layout\{.*color:green/s);
    expect(manifest.routes["/other"].stylesheets).toHaveLength(2);
    const application = await createApplication({
      publicOrigin: "https://example.test",
      generation,
    });
    try {
      const html = await (
        await application.fetch(new Request("https://example.test/app/second"))
      ).text();
      expect(html.split(`href="${shared}"`)).toHaveLength(2);
    } finally {
      await application.dispose();
    }
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("deferred CSS follows the dynamic module and leaves common styles eager", async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  await mkdir(parent, { recursive: true });
  const project = await mkdtemp(join(parent, "lazy-styles-"));
  try {
    const routesDirectory = await writeLazyStylesFixture(project);
    const { manifest, directory } = await buildProduction({
      projectDirectory: project,
      routesDirectory,
      outputDirectory: join(project, "output"),
      basePath: "/app",
      deferStylesheets: true,
      sharedStylesheets: ["./routes/declared.css"],
    });
    const read = (url: string) =>
      readFile(
        join(directory, manifest.assets.find((a) => a.url === url)!.file),
        "utf8",
      );
    const initial = (
      await Promise.all(manifest.routes["/"].stylesheets.map(read))
    ).join("");
    expect(initial).toContain(".declared");
    expect(initial).toContain(".always-visible");
    expect(initial).toContain(".module-dependency");
    expect(initial).not.toContain(".lazy-panel");
    const deferred = manifest.assets.filter((a) =>
      a.url.startsWith("/app/_assets/deferred/"),
    );
    expect(deferred).toHaveLength(2);
    const scripts = await Promise.all(
      manifest.assets
        .filter((a) => a.url.endsWith(".js"))
        .map((a) => read(a.url)),
    );
    for (const sheet of deferred)
      expect(scripts.some((script) => script.includes(sheet.url))).toBe(true);
    const css = (
      await Promise.all(deferred.map((sheet) => read(sheet.url)))
    ).join("");
    expect(css).toContain(".lazy-picker");
    expect(initial).not.toContain(".lazy-picker");
    expect(css).toContain("23px");
    expect(css).toContain("data:image/svg+xml");
    expect(css).not.toContain(".always-visible");
    expect(css).not.toContain(".module-dependency");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("shared lazy styles keep their order around a feature-specific rule", async () => {
  const parent = join(process.cwd(), ".velveteen/build");
  await mkdir(parent, { recursive: true });
  const project = await mkdtemp(join(parent, "ordered-styles-"));
  try {
    const { routesDirectory } = await writeProductionFixture(project);
    const write = (file: string, content: string) =>
      Bun.write(join(routesDirectory, file), content);
    await write(
      "+page.svelte",
      '<button onclick={() => import("./a.js")}>A</button><button onclick={() => import("./b.js")}>B</button>',
    );
    await write(
      "a.js",
      'import "./reset.css"; import "./widget.css"; import "./theme.css";',
    );
    await write("b.js", 'import "./reset.css"; import "./theme.css";');
    for (const name of ["reset", "widget", "theme"])
      await write(name + ".css", `.control { color: var(--${name}) }`);
    const { manifest, directory } = await buildProduction({
      projectDirectory: project,
      routesDirectory,
      outputDirectory: join(project, "output"),
      deferStylesheets: true,
    });
    const sheets = manifest.assets.filter((asset) =>
      asset.url.startsWith("/_assets/deferred/"),
    );
    const css = await Promise.all(
      sheets.map((sheet) => readFile(join(directory, sheet.file), "utf8")),
    );
    expect(css).toHaveLength(3);
    for (const name of ["reset", "widget", "theme"])
      expect(css.filter((sheet) => sheet.includes("--" + name))).toHaveLength(
        1,
      );
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});
