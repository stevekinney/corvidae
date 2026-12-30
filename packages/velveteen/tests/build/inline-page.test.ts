import { afterEach, expect, test } from "bun:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildInlinePage } from "@lostgradient/velveteen/build/inline-page";
import { createSveltePlugin } from "@lostgradient/velveteen/compiler";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture(files: Record<string, string>): Promise<string> {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "velveteen-inline-page-")),
  );
  directories.push(directory);
  for (const [name, text] of Object.entries(files))
    await Bun.write(join(directory, name), text);
  return directory;
}

test("inlines the script and every stylesheet, names the bytes and lists what it read", async () => {
  const directory = await fixture({
    "page.ts": `import "./page.css";\nimport { label } from "./label.ts";\ndocument.body.textContent = label;\n`,
    "page.css": ".imported { color: rebeccapurple; }\n",
    "label.ts": `export const label = "inline label";\n`,
  });
  const page = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "Fixture",
    styles: ".own { color: red; }",
  });
  expect(page.html).toContain("inline label");
  expect(page.html).not.toMatch(/<link\b|<script[^>]*\ssrc=/);
  const imported = page.html.indexOf(".imported");
  expect(imported).toBeGreaterThan(-1);
  expect(page.html.indexOf(".own")).toBeGreaterThan(imported);
  expect(page.contentDigest).toBe(
    `sha256:${new Bun.CryptoHasher("sha256").update(page.html).digest("hex")}`,
  );
  expect(page.inputs.toSorted()).toEqual(
    ["label.ts", "page.css", "page.ts"].map((name) => join(directory, name)),
  );
});

test("a title, a script string and styles cannot close the element that holds them", async () => {
  const directory = await fixture({
    "page.ts": `document.body.dataset.close = "</script><b>"; document.body.dataset.upper = "</SCRIPT><i>"; document.body.dataset.comment = "<!--";\n`,
  });
  const { html } = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "</title><script>alert(1)</script> & more",
    styles:
      "a::after { content: '</style><u>'; } b::after { content: '</STYLE>'; }",
  });
  expect(html.match(/<\/script/gi)).toHaveLength(1);
  expect(html.match(/<\/style/gi)).toHaveLength(1);
  expect(html.match(/<\/title/gi)).toHaveLength(1);
  expect(html).not.toContain("<!--");
  expect(html).toContain(
    "&lt;/title>&lt;script>alert(1)&lt;/script> &amp; more",
  );
});

test("refuses a build with a file the document would have to load", async () => {
  const directory = await fixture({
    "page.ts": `import url from "./logo.png";\ndocument.body.textContent = url;\n`,
    "logo.png": "not really a picture",
  });
  await expect(
    buildInlinePage({ entry: join(directory, "page.ts"), title: "Fixture" }),
  ).rejects.toThrow(/Fixture page did not build into one script/);
});

for (const [name, files, styles, reference] of [
  [
    "a script imports a remote module",
    {
      "page.ts": `import x from "https://example.test/x.js";\nconsole.log(x);\n`,
    },
    "",
    "https://example.test/x.js",
  ],
  [
    "a script loads a remote module later",
    {
      "page.ts": `document.body.onclick = () => import("https://example.test/y.js");\n`,
    },
    "",
    "https://example.test/y.js",
  ],
  [
    "a stylesheet imports a remote one",
    {
      "page.ts": `import "./page.css";\n`,
      "page.css": `@import url("https://example.test/font.css");\n`,
    },
    "",
    "https://example.test/font.css",
  ],
  [
    "a stylesheet names a remote image",
    {
      "page.ts": `import "./page.css";\n`,
      "page.css": `a { background: url(https://example.test/a.png); }\n`,
    },
    "",
    "https://example.test/a.png",
  ],
  [
    "the given styles name a remote image",
    { "page.ts": "" },
    `a { background: url("https://example.test/b.png"); }`,
    "https://example.test/b.png",
  ],
  [
    "the given styles name a remote image in an image set",
    { "page.ts": "" },
    `a { background-image: image-set("https://example.test/d.png" 1x); }`,
    "https://example.test/d.png",
  ],
  [
    "a stylesheet names a remote image in an image set",
    {
      "page.ts": `import "./page.css";\n`,
      "page.css": `a { background-image: image-set(linear-gradient(red, rgb(0 0 0)) 1x, "https://example.test/e.png" 2x); }\n`,
    },
    "",
    "https://example.test/e.png",
  ],
  [
    "the given styles import a stylesheet",
    { "page.ts": "" },
    `@import "https://example.test/c.css";`,
    "https://example.test/c.css",
  ],
] as const) {
  test(`refuses a page when ${name}`, async () => {
    const directory = await fixture(files);
    await expect(
      buildInlinePage({
        entry: join(directory, "page.ts"),
        title: "Fixture",
        styles,
      }),
    ).rejects.toThrow(reference);
  });
}

test("accepts references that stay inside the document", async () => {
  const inside = `/* url(https://example.test/a.png) */ a { mask: url(#mask); background: url( "data:image/png;base64,AA==" ); content: "url(https://example.test/b.png)"; } b { background: image-set("data:image/png;base64,AA==" type("image/png") 1x); }`;
  const directory = await fixture({
    "page.ts": `import "./page.css";\n`,
    "page.css": inside,
  });
  const { html } = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "Fixture",
    styles: inside,
  });
  expect(html).toContain("data:image/png");
});

test("an escaped comment opener keeps the script valid", async () => {
  const directory = await fixture({
    "page.ts": `globalThis.found = [/<!--/u.test("a <!-- b"), "<!--"];\n`,
  });
  const { html } = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "Fixture",
  });
  expect(html).not.toContain("<!--");
  const script = /<script type="module">([\s\S]*)<\/script>/.exec(html)![1]!;
  const scope: { found?: unknown } = {};
  new Function("globalThis", script)(scope);
  expect(scope.found).toEqual([true, "<!--"]);
});

test("accepts a re-export the bundler dropped, which the page never loads", async () => {
  const directory = await fixture({
    "page.ts": `import { used } from "kit";\ndocument.title = used;\n`,
    "node_modules/kit/package.json": JSON.stringify({
      name: "kit",
      type: "module",
      exports: "./index.ts",
      sideEffects: false,
    }),
    "node_modules/kit/index.ts": `export { used } from "./used.ts";\nexport { unused } from "./unused.ts";\n`,
    "node_modules/kit/used.ts": `export const used = "kept";\n`,
    "node_modules/kit/unused.ts": `export const unused = "dropped";\n`,
  });
  const { html } = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "Fixture",
  });
  expect(html).toContain("kept");
  expect(html).not.toContain("dropped");
});

test("lists a file that was removed while the build ran", async () => {
  const directory = await fixture({
    "page.ts": `import { label } from "./label.ts";\ndocument.title = label;\n`,
    "label.ts": `export const label = "gone";\n`,
  });
  const label = join(directory, "label.ts");
  const { html, inputs } = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "Fixture",
    plugins: [
      {
        name: "remove-after-reading",
        setup(build) {
          build.onLoad({ filter: /label\.ts$/ }, async ({ path }) => {
            const contents = await Bun.file(path).text();
            await rm(path);
            return { contents, loader: "ts" };
          });
        },
      },
    ],
  });
  expect(html).toContain("gone");
  expect(inputs).toContain(label);
});

test("reports a build that fails", async () => {
  const directory = await fixture({ "page.ts": `import "./missing.ts";\n` });
  await expect(
    buildInlinePage({ entry: join(directory, "page.ts"), title: "Fixture" }),
  ).rejects.toThrow();
});

test("builds a Svelte component with the compiler plugin", async () => {
  // Inside the package, so the entry resolves `svelte` as an application's does.
  const directory = await mkdtemp(
    join(import.meta.dir, ".inline-page-fixture-"),
  );
  directories.push(directory);
  await Bun.write(
    join(directory, "Panel.svelte"),
    `<p>Round card</p>\n<style>p { color: rebeccapurple; }</style>\n`,
  );
  await Bun.write(
    join(directory, "page.ts"),
    `import { mount } from "svelte";\nimport Panel from "./Panel.svelte";\nmount(Panel, { target: document.getElementById("root")! });\n`,
  );
  const { html, inputs } = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "Fixture",
    plugins: [createSveltePlugin({ css: "external", hmr: false })],
  });
  expect(inputs).toContain(join(directory, "Panel.svelte"));
  for (const path of inputs)
    expect(await Bun.file(path).exists(), path).toBe(true);
  expect(html).toContain("Round card");
  expect(html).toMatch(/<style>p\.[^<]*\{color:/);
  expect(html).not.toMatch(/<link\b/);
});
