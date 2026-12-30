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
    styles: "a::after { content: '</style><u>'; } b::after { content: '</STYLE>'; }",
  });
  expect(html.match(/<\/script/gi)).toHaveLength(1);
  expect(html.match(/<\/style/gi)).toHaveLength(1);
  expect(html.match(/<\/title/gi)).toHaveLength(1);
  expect(html).not.toContain("<!--");
  expect(html).toContain("&lt;/title>&lt;script>alert(1)&lt;/script> &amp; more");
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
  const { html } = await buildInlinePage({
    entry: join(directory, "page.ts"),
    title: "Fixture",
    plugins: [createSveltePlugin({ css: "external", hmr: false })],
  });
  expect(html).toContain("Round card");
  expect(html).toMatch(/<style>p\.[^<]*\{color:/);
  expect(html).not.toMatch(/<link\b/);
});
