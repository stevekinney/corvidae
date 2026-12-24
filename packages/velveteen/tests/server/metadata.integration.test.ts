import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createApplication, dataMediaType } from "../../src/server/index.ts";
import { staticFixture } from "../prerender/fixture.ts";

const files = {
  "routes/+layout.ts": `export const metadata = {
    origin: "https://site.test",
    siteName: "Site",
    title: (page) => page + " | Site",
    image: { src: "/share.png", alt: "Tom & Jerry" },
  };`,
  "routes/+page.ts":
    'export const metadata = { title: { absolute: "Site" }, description: "Home." };',
  "routes/items/[id]/+page.server.ts":
    "export const load = ({ params }) => ({ name: 'Item ' + params.id });",
  "routes/items/[id]/+page.ts":
    'export const metadata = ({ data }) => ({ title: data.name, structuredData: { "@type": "Thing", name: data.name } });',
  "routes/items/[id]/+page.svelte":
    "<script>let { data } = $props();</script><h1>{data.name}</h1>",
  "routes/draft/+page.ts":
    'export const metadata = { title: "Draft", noindex: true };',
  "routes/draft/+page.svelte": "<h1>Draft</h1>",
  "routes/drafts/[id]/+page.ts": "export const metadata = { noindex: true };",
  "routes/drafts/[id]/+page.svelte": "<h1>Draft</h1>",
  "routes/copies/[id]/+page.ts":
    'export const metadata = { canonical: "/about/" };',
  "routes/copies/[id]/+page.svelte": "<h1>Copy</h1>",
  "routes/copy/+page.ts":
    'export const metadata = { title: "Copy", canonical: "/about/" };',
  "routes/copy/+page.svelte": "<h1>Copy</h1>",
  "routes/about/+page.ts": 'export const trailingSlash = "always";',
  "routes/about/+page.svelte": "<h1>About</h1>",
  "routes/(group)/hidden/+page.svelte": "<h1>Hidden</h1>",
  "routes/sitemap.xml/+server.ts": `import { sitemap } from "@lostgradient/velveteen/server";
    export const GET = sitemap({
      entries: () => ["/about", "/items/one", "/items/a&b", "/items/one/", "/drafts/one", "/copies/one", "/manual.pdf"],
      exclude: ["/hidden"],
    });`,
  "routes/dated.xml/+server.ts": `import { sitemap } from "@lostgradient/velveteen/server";
    const day = (date) => new Date("2026-12-" + date + "T06:00:00Z");
    export const GET = sitemap({
      entries: () => [
        { path: "/about", lastModified: day("01") },
        { path: "/items/one", lastModified: day("02") },
        "/items/one",
        { path: "/items/two", lastModified: day("03") },
        { path: "/items/two/", lastModified: day("04") },
        { path: "/items/three" },
        { path: "/manual.pdf", lastModified: day("05") },
        { path: "/drafts/one", lastModified: day("06") },
        { path: "/copies/one", lastModified: day("06") },
        { path: "/hidden", lastModified: day("06") },
        { path: "/items/gone/", lastModified: day("06") },
      ],
      exclude: ["/hidden/", "/items/gone/"],
    });`,
  "routes/invalid.xml/+server.ts": `import { sitemap } from "@lostgradient/velveteen/server";
    export const GET = sitemap({
      entries: () => [{ path: "/items/one", lastModified: new Date("never") }],
    });`,
  "routes/robots.txt/+server.ts": `import { robots } from "@lostgradient/velveteen/server";
    export const GET = robots({ disallow: ["/"] });`,
};

describe("metadata in a production build", () => {
  let fixture: Awaited<ReturnType<typeof staticFixture>>;
  let generation: Awaited<ReturnType<(typeof fixture)["build"]>>;
  let application: Awaited<ReturnType<typeof createApplication>>;
  const get = (path: string, accept = "text/html,*/*") =>
    application.fetch(
      new Request(`http://localhost${path}`, { headers: { accept } }),
    );
  const html = async (path: string) => (await get(path)).text();

  beforeAll(async () => {
    fixture = await staticFixture(files, "");
    generation = await fixture.build();
    // A hook that resolves with a copied event is the case a hidden registry lookup would break.
    application = await createApplication({
      publicOrigin: "http://localhost",
      generation,
      hooks: { handle: ({ event, resolve }) => resolve({ ...event }) },
    });
  });
  afterAll(async () => {
    await application?.dispose();
    await fixture?.dispose();
  });

  test("renders one escaped set of tags from the layout, the page and its data", async () => {
    const page = await html("/items/one?utm=1");
    expect(page.match(/<title>/g)).toHaveLength(1);
    expect(page).toContain("<title>Item one | Site</title>");
    expect(page).toContain(
      '<link rel="canonical" href="https://site.test/items/one"/>',
    );
    expect(page).toContain(
      '<meta property="og:image:alt" content="Tom &amp; Jerry"/>',
    );
    expect(page).toContain(
      '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Thing","name":"Item one"}</script>',
    );
  });

  test("answers an unknown address with noindex and no canonical link", async () => {
    const response = await get("/missing");
    const page = await response.text();
    expect(response.status).toBe(404);
    expect(page).toContain('<meta name="robots" content="noindex"/>');
    expect(page).not.toContain('rel="canonical"');
  });

  test("lists indexable pages and entries once in the sitemap", async () => {
    const response = await get("/sitemap.xml");
    expect(response.headers.get("content-type")).toContain("application/xml");
    const locations = [
      ...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g),
    ].map((match) => match[1]);
    expect(locations.toSorted()).toEqual([
      "https://site.test/",
      "https://site.test/about/",
      "https://site.test/items/a&amp;b",
      "https://site.test/items/one",
      "https://site.test/manual.pdf",
    ]);
  });

  test("writes each entry's last-modified date once, on the address the page answers at", async () => {
    const urls = [
      ...(await html("/dated.xml")).matchAll(/<url>(.*?)<\/url>/g),
    ].map((match) => match[1]);
    expect(urls.toSorted()).toEqual([
      "<loc>https://site.test/</loc>",
      "<loc>https://site.test/about/</loc><lastmod>2026-12-01T06:00:00.000Z</lastmod>",
      "<loc>https://site.test/items/one</loc><lastmod>2026-12-02T06:00:00.000Z</lastmod>",
      "<loc>https://site.test/items/three</loc>",
      "<loc>https://site.test/items/two</loc><lastmod>2026-12-04T06:00:00.000Z</lastmod>",
      "<loc>https://site.test/manual.pdf</loc><lastmod>2026-12-05T06:00:00.000Z</lastmod>",
    ]);
  });

  test("names the entry whose last-modified date is invalid", async () => {
    const errors: unknown[] = [];
    const reporting = await createApplication({
      publicOrigin: "http://localhost",
      generation,
      hooks: {
        handleError: ({ error }) => {
          errors.push(error);
        },
      },
    });
    try {
      const response = await reporting.fetch(
        new Request("http://localhost/invalid.xml"),
      );
      await response.text();
      expect(response.status).toBe(500);
      expect(String(errors[0])).toContain("/items/one");
    } finally {
      await reporting.dispose();
    }
  });

  test("names the sitemap in robots.txt", async () => {
    expect(await html("/robots.txt")).toBe(
      "User-agent: *\nDisallow: /\n\nSitemap: https://site.test/sitemap.xml\n",
    );
  });

  test("a host's origin reaches the document, the sitemap and navigation data", async () => {
    const staging = await createApplication({
      publicOrigin: "http://localhost",
      generation,
      origin: "https://staging.test",
    });
    const read = async (path: string, accept: string) =>
      (
        await staging.fetch(
          new Request(`http://localhost${path}`, { headers: { accept } }),
        )
      ).text();
    try {
      for (const [path, accept] of [
        ["/", "text/html"],
        ["/", dataMediaType],
        ["/sitemap.xml", "*/*"],
        ["/robots.txt", "*/*"],
      ] as const)
        expect(await read(path, accept)).toContain("https://staging.test");
    } finally {
      await staging.dispose();
    }
  });
});

test("a private site lists only the pages that opt in", async () => {
  const optIn =
    "export const metadata = ({ data }) => ({ title: data.name, noindex: false });";
  const load = 'export const load = () => ({ name: "From data" });';
  const page = "<h1>Page</h1>";
  const fixture = await staticFixture(
    {
      "routes/+layout.ts":
        'export const metadata = { origin: "https://site.test", noindex: true };',
      "routes/+page.server.ts": load,
      "routes/+page.ts": optIn,
      "routes/shared/[id]/+page.server.ts": load,
      "routes/shared/[id]/+page.ts": optIn,
      "routes/shared/[id]/+page.svelte": page,
      "routes/unnamed/+page.server.ts": load,
      "routes/unnamed/+page.ts": optIn,
      "routes/unnamed/+page.svelte": page,
      "routes/open/+page.ts": "export const metadata = { noindex: false };",
      "routes/open/+page.svelte": page,
      "routes/inherits/+page.svelte": page,
      "routes/section/+layout.ts":
        'export const metadata = () => ({ description: "Members." });',
      "routes/section/members/+page.svelte": page,
      "routes/private/+page.ts": "export const metadata = { noindex: true };",
      "routes/private/+page.svelte": page,
      "routes/sitemap.xml/+server.ts": `import { sitemap } from "@lostgradient/velveteen/server";
        export const GET = sitemap({
          entries: () => ["/", "/shared/one", "/shared/two", "/inherits", "/section/members", "/private"],
          exclude: ["/shared/two"],
        });`,
    },
    "",
  );
  const application = await createApplication({
    publicOrigin: "http://localhost",
    generation: await fixture.build(),
  });
  try {
    const read = async (path: string) =>
      (
        await application.fetch(
          new Request(`http://localhost${path}`, {
            headers: { accept: "text/html,*/*" },
          }),
        )
      ).text();
    const locations = [
      ...(await read("/sitemap.xml")).matchAll(/<loc>(.*?)<\/loc>/g),
    ].map((match) => match[1]);
    expect(locations.toSorted()).toEqual([
      "https://site.test/",
      "https://site.test/open",
      "https://site.test/shared/one",
    ]);
    const home = await read("/");
    expect(home).toContain("<title>From data</title>");
    expect(home).not.toContain("noindex");
  } finally {
    await application.dispose();
    await fixture.dispose();
  }
});

test("metadata in a server module fails the page instead of being ignored", async () => {
  const fixture = await staticFixture(
    {
      "routes/+page.server.ts": 'export const metadata = { title: "Wrong" };',
    },
    "",
  );
  const errors: unknown[] = [];
  const application = await createApplication({
    publicOrigin: "http://localhost",
    generation: await fixture.build(),
    hooks: {
      handleError: ({ error }) => {
        errors.push(error);
      },
    },
  });
  try {
    const response = await application.fetch(new Request("http://localhost/"));
    await response.text();
    expect(response.status).toBe(500);
    expect(String(errors[0])).toContain("export it from +page.ts");
  } finally {
    await application.dispose();
    await fixture.dispose();
  }
});
