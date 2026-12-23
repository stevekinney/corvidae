import { describe, expect, test } from "bun:test";
import { rejectionOf } from "@lostgradient/testing/promise-outcome";
import type { LoadNode, PagePayload, RuntimeRegistry } from "./contract.ts";
import { LoadFailure } from "./errors.ts";
import { runUniversalLoads } from "./loads.ts";
import type {
  LayoutMetadata,
  PageMetadata,
  ResolvedMetadata,
} from "./metadata.ts";
import { emptyUses } from "./tracking.ts";

type RouteModule = { metadata?: LayoutMetadata | PageMetadata };

const site = {
  origin: "https://site.test",
  siteName: "Site",
  title: (page: string) => `${page} | Site`,
  image: { src: "/share.png", alt: "A card", width: 1200, height: 630 },
} satisfies LayoutMetadata;

/** One layout and one page at `/items/[id]`, resolved the way a request or navigation does. */
async function resolve(
  layout: RouteModule,
  page: RouteModule,
  changes: Partial<PagePayload> = {},
  data: Record<string, unknown> = {},
): Promise<ResolvedMetadata | undefined> {
  const registry: RuntimeRegistry = {
    nodes: [
      { layoutUniversal: async () => layout },
      { pageUniversal: async () => page },
    ],
    manifest: {
      version: 1,
      nodes: [
        { id: "/", directory: "", parentId: null, params: [] },
        {
          id: "/items/[id]",
          directory: "items/[id]",
          parentId: "/",
          params: [],
        },
      ],
      routes: [
        {
          id: "/items/[id]",
          pattern: "",
          params: [],
          node: 1,
          leaf: 1,
          ancestors: [0, 1],
          layouts: [0, null],
          errors: [null, null],
        },
      ],
    },
  };
  const node = (index: number, role: LoadNode["role"]): LoadNode => ({
    key: `${index}:${role}`,
    node: index,
    role,
    data: role === "page" ? data : {},
    uses: emptyUses(),
  });
  const resolved = await runUniversalLoads(
    registry,
    {
      version: 1,
      url: "https://preview.test/items/one?utm=1",
      basePath: "",
      stylesheets: [],
      routeId: "/items/[id]",
      params: { id: "one" },
      status: 200,
      error: null,
      options: { ssr: true, csr: true },
      nodes: [node(0, "layout"), node(1, "page")],
      branch: [],
      fetched: [],
      ...changes,
    },
    { fetch: globalThis.fetch, signal: new AbortController().signal },
  );
  return resolved.metadata;
}
const content = (metadata: ResolvedMetadata | undefined, key: string) =>
  metadata?.tags.find((tag) => (tag.property ?? tag.name) === key)?.content;

describe("route metadata", () => {
  test("is absent when no route declares any", async () => {
    expect(await resolve({}, {})).toBeUndefined();
  });

  test("combines layout defaults with the page's own fields", async () => {
    const metadata = await resolve(
      { metadata: site },
      { metadata: { title: "One", description: "The first." } },
    );
    expect(metadata?.title).toBe("One | Site");
    expect(content(metadata, "og:title")).toBe("One");
    expect(content(metadata, "description")).toBe("The first.");
    expect(content(metadata, "og:site_name")).toBe("Site");
    expect(content(metadata, "og:image")).toBe("https://site.test/share.png");
    expect(content(metadata, "og:image:type")).toBe("image/png");
    expect(content(metadata, "og:image:width")).toBe("1200");
    expect(content(metadata, "twitter:card")).toBe("summary_large_image");
  });

  test("names the declared origin and drops the query, whichever host answered", async () => {
    const metadata = await resolve({ metadata: site }, {});
    expect(metadata?.canonical).toBe("https://site.test/items/one");
    expect(content(metadata, "og:url")).toBe("https://site.test/items/one");
  });

  test("lets the host override the declared origin", async () => {
    const metadata = await resolve(
      { metadata: site },
      {},
      { origin: "https://staging.test" },
    );
    expect(metadata?.canonical).toBe("https://staging.test/items/one");
    expect(content(metadata, "og:image")).toBe(
      "https://staging.test/share.png",
    );
  });

  test("absolute addresses need no origin", async () => {
    const metadata = await resolve(
      {},
      {
        metadata: {
          image: { src: "https://cdn.test/card.png", alt: "Card" },
          canonical: "https://site.test/original",
        },
      },
    );
    expect(content(metadata, "og:image")).toBe("https://cdn.test/card.png");
    expect(metadata?.canonical).toBe("https://site.test/original");
  });

  test("replaces a layout's image whole", async () => {
    const metadata = await resolve(
      { metadata: site },
      { metadata: { image: { src: "/own.webp", alt: "Own" } } },
    );
    expect(content(metadata, "og:image")).toBe("https://site.test/own.webp");
    expect(content(metadata, "og:image:alt")).toBe("Own");
    expect(content(metadata, "og:image:width")).toBeUndefined();
  });

  test("an absolute title skips the layout's title function", async () => {
    const metadata = await resolve(
      { metadata: site },
      { metadata: { title: { absolute: "Site" } } },
    );
    expect(metadata?.title).toBe("Site");
  });

  test("a metadata function reads the page's loaded data and parameters", async () => {
    const metadata = await resolve(
      { metadata: site },
      {
        metadata: ({ data, params }) => ({
          title: `${String(data["name"])} ${String(params["id"])}`,
        }),
      },
      {},
      { name: "Item" },
    );
    expect(metadata?.title).toBe("Item one | Site");
  });

  test("a noindex page has no canonical link, og:url or structured data", async () => {
    const metadata = await resolve(
      { metadata: { ...site, structuredData: { "@type": "WebSite" } } },
      { metadata: { title: "Draft", noindex: true } },
    );
    expect(content(metadata, "robots")).toBe("noindex");
    expect(metadata?.canonical).toBeUndefined();
    expect(content(metadata, "og:url")).toBeUndefined();
    expect(metadata?.structuredData).toBeUndefined();
  });

  test("an error page is only noindex, whether or not a route matched", async () => {
    const failed = { status: 404, error: { message: "Not Found" }, nodes: [] };
    const expected = { tags: [{ name: "robots", content: "noindex" }] };
    expect(await resolve({ metadata: site }, {}, failed)).toEqual(expected);
    expect(
      await resolve({ metadata: site }, {}, { ...failed, routeId: null }),
    ).toEqual(expected);
    expect(await resolve({}, {}, failed)).toBeUndefined();
  });

  test("a rejected form submission keeps the page's own metadata", async () => {
    const metadata = await resolve(
      { metadata: site },
      { metadata: { title: "Form" } },
      { status: 422 },
    );
    expect(metadata?.title).toBe("Form | Site");
    expect(content(metadata, "robots")).toBeUndefined();
  });

  test("structured data round-trips without ending its script", async () => {
    const name = `</script><img> & ${String.fromCodePoint(0x2028)}`;
    const metadata = await resolve(
      { metadata: site },
      {
        metadata: {
          title: "One",
          structuredData: ({ canonical, image, title }) => [
            { "@type": "WebPage", url: canonical, image, headline: title },
            { "@type": "Thing", name },
          ],
        },
      },
    );
    const script = metadata?.structuredData ?? "";
    expect(script).not.toContain("<img");
    const json = script
      .replace('<script type="application/ld+json">', "")
      .replace(/<\/script>$/, "");
    expect(JSON.parse(json)).toEqual({
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "WebPage",
          url: "https://site.test/items/one",
          image: "https://site.test/share.png",
          headline: "One",
        },
        { "@type": "Thing", name },
      ],
    });
  });

  test.each<[string, RouteModule, string]>([
    [
      "an image without an origin",
      { metadata: { image: { src: "/a.png", alt: "" } } },
      "origin",
    ],
    [
      "an origin with a path",
      { metadata: { origin: "https://site.test/app" } },
      "origin",
    ],
    [
      "a promise",
      { metadata: (async () => ({})) as unknown as LayoutMetadata },
      "plain object",
    ],
  ])(
    "reports %s against the module that declared it",
    async (_name, layout, message) => {
      const failure = await rejectionOf(resolve(layout, {}));
      expect(failure).toBeInstanceOf(LoadFailure);
      expect(String((failure as LoadFailure).cause)).toContain(message);
    },
  );
});
