import type { RouteParameterValue } from "../routing/manifest-types.ts";
import type {
  Data,
  LoadNode,
  PagePayload,
  RuntimeRegistry,
} from "./contract.ts";
import { LoadFailure } from "./errors.ts";

export type MetadataImage = {
  /** A path on the site, or an absolute URL. */
  src: string;
  alt: string;
  width?: number;
  height?: number;
};
type StructuredData = Record<string, unknown> | Record<string, unknown>[];
/** The page's resolved values, so structured data repeats none of them by hand. */
export type StructuredDataContext = {
  origin: string;
  canonical: string;
  siteName: string | undefined;
  /** The page's own title, without what the layout's `title` function adds. */
  title: string | undefined;
  description: string | undefined;
  /** The absolute URL of the share image. */
  image: string | undefined;
};
/** What one page tells search engines and link previews. */
type PageMetadataFields = {
  /** Passed through the nearest layout's `title` function; `absolute` skips it. */
  title?: string | { absolute: string };
  description?: string;
  image?: MetadataImage;
  /** Another page's path or absolute URL, when this page duplicates it. */
  canonical?: string;
  /** Keep the page out of search results and the sitemap. */
  noindex?: boolean;
  /** The Open Graph type; `website` unless declared. */
  type?: string;
  /** schema.org objects; `@context` is added. */
  structuredData?:
    StructuredData | ((context: StructuredDataContext) => StructuredData);
};
/** Defaults every page below the layout inherits, field by field. */
type LayoutMetadataFields = Omit<PageMetadataFields, "title"> & {
  /** The site's public address, such as `https://example.com`. */
  origin?: string;
  siteName?: string;
  /** An Open Graph locale, such as `en_US`. */
  locale?: string;
  /** Turn a page's title into the document's. */
  title?: (page: string) => string;
};
type RouteParameters = Record<string, RouteParameterValue>;
type MetadataEvent<LoadedData, Params> = { data: LoadedData; params: Params };
export type PageMetadata<PageData = Data, Params = RouteParameters> =
  | PageMetadataFields
  | ((event: MetadataEvent<PageData, Params>) => PageMetadataFields);
export type LayoutMetadata<LayoutData = Data, Params = RouteParameters> =
  | LayoutMetadataFields
  | ((event: MetadataEvent<LayoutData, Params>) => LayoutMetadataFields);

type Fields = Omit<LayoutMetadataFields, "title"> & {
  title?: PageMetadataFields["title"] | LayoutMetadataFields["title"];
};
type TitleFunction = NonNullable<LayoutMetadataFields["title"]>;
type Tag = { name?: string; property?: string; content: string };
/** The one set of head tags a page renders. */
export type ResolvedMetadata = {
  title?: string;
  tags: Tag[];
  canonical?: string;
  /** A complete, escaped JSON-LD script element. */
  structuredData?: string;
};

/** Accept a bare HTTP(S) origin; a path would silently vanish from every resolved URL. */
export function metadataOrigin(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.href !== `${url.origin}/`
  )
    throw new TypeError(
      `The metadata origin must be an HTTP(S) origin such as https://example.com, not ${value}`,
    );
  return url.origin;
}

/** Reject what cannot be merged; an async function's promise is the likely mistake. */
export function metadataFields(value: unknown): Fields {
  if (
    !value ||
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new TypeError(
      "metadata must be a plain object or a synchronous function that returns one",
    );
  return value;
}

/** Read what a route's universal module declares, without calling a metadata function. */
export async function declaredMetadata(
  registry: RuntimeRegistry,
  node: Pick<LoadNode, "node" | "role">,
): Promise<unknown> {
  const load =
    registry.nodes[node.node]?.[
      node.role === "layout" ? "layoutUniversal" : "pageUniversal"
    ];
  const module = await load?.();
  return module?.metadata;
}

const imageTypes = new Map([
  ["avif", "image/avif"],
  ["gif", "image/gif"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

function structuredDataScript(value: StructuredData): string {
  const document = Array.isArray(value)
    ? { "@context": "https://schema.org", "@graph": value }
    : { "@context": "https://schema.org", ...value };
  // Escaped as JSON, so the data can neither end the script nor become markup.
  const json = JSON.stringify(document).replace(
    /[<>&\u2028\u2029]/g,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `<script type="application/ld+json">${json}</script>`;
}

function render(
  fields: Fields,
  documentTitle: TitleFunction,
  payload: PagePayload,
): ResolvedMetadata {
  const declaredOrigin = payload.origin ?? fields.origin;
  const origin =
    declaredOrigin === undefined ? undefined : metadataOrigin(declaredOrigin);
  const absolute = (value: string, field: string) => {
    if (URL.canParse(value)) return new URL(value).href;
    if (origin === undefined)
      throw new TypeError(
        `metadata.${field} needs an absolute address: declare metadata.origin in the root +layout.ts`,
      );
    return new URL(value, origin).href;
  };
  if (typeof fields.title === "function")
    throw new TypeError("Only a layout's metadata.title may be a function");
  const title =
    typeof fields.title === "object" ? fields.title.absolute : fields.title;
  const { image, structuredData } = fields;
  const imageUrl = image && absolute(image.src, "image");
  const canonical =
    fields.noindex || (origin === undefined && fields.canonical === undefined)
      ? undefined
      : absolute(
          fields.canonical ?? new URL(payload.url).pathname,
          "canonical",
        );

  const tags: Tag[] = [];
  const named = (name: string, content: string | undefined) => {
    if (content !== undefined) tags.push({ name, content });
  };
  const property = (key: string, content: string | number | undefined) => {
    if (content !== undefined)
      tags.push({ property: key, content: String(content) });
  };
  named("description", fields.description);
  if (fields.noindex) named("robots", "noindex");
  property("og:type", fields.type ?? "website");
  property("og:site_name", fields.siteName);
  property("og:locale", fields.locale);
  property("og:title", title);
  property("og:description", fields.description);
  property("og:url", canonical);
  if (image && imageUrl) {
    const extension = /\.(\w+)$/.exec(new URL(imageUrl).pathname)?.[1];
    property("og:image", imageUrl);
    property("og:image:type", imageTypes.get(extension?.toLowerCase() ?? ""));
    property("og:image:width", image.width);
    property("og:image:height", image.height);
    property("og:image:alt", image.alt);
  }
  // X falls back to the Open Graph title, description and image, but documents no fallback for these.
  named("twitter:card", imageUrl ? "summary_large_image" : "summary");
  named("twitter:image:alt", image?.alt);

  const metadata: ResolvedMetadata = { tags };
  if (title !== undefined)
    metadata.title =
      typeof fields.title === "string" ? documentTitle(title) : title;
  if (canonical !== undefined) metadata.canonical = canonical;
  if (structuredData && !fields.noindex) {
    metadata.structuredData = structuredDataScript(
      typeof structuredData === "function"
        ? structuredData({
            origin: new URL(absolute("/", "structuredData")).origin,
            canonical: canonical ?? absolute("/", "structuredData"),
            siteName: fields.siteName,
            title,
            description: fields.description,
            image: imageUrl,
          })
        : structuredData,
    );
  }
  return metadata;
}

/** Merge the metadata each layout and the page declare, nearest last, into one set of tags. */
export async function resolveMetadata(
  registry: RuntimeRegistry,
  payload: PagePayload,
  dataOf: (key: string) => Data,
): Promise<ResolvedMetadata | undefined> {
  if (payload.error) {
    // An error has no address of its own. No route may have matched, so the root layout says
    // whether this site declares metadata. If its module is what failed, that is already reported.
    const root = registry.manifest.nodes.findIndex(
      (node) => node.parentId === null,
    );
    const declared = await declaredMetadata(registry, {
      node: root,
      role: "layout",
    }).catch(() => undefined);
    return declared === undefined
      ? undefined
      : { tags: [{ name: "robots", content: "noindex" }] };
  }
  const merged: Fields = {};
  let documentTitle: TitleFunction = (page) => page;
  let last: LoadNode | undefined;
  try {
    for (const node of payload.nodes) {
      const declared = await declaredMetadata(registry, node);
      if (declared === undefined) continue;
      last = node;
      const { title, ...fields } = metadataFields(
        typeof declared === "function"
          ? declared({ data: dataOf(node.key), params: payload.params })
          : declared,
      );
      if (node.role === "layout" && typeof title === "function")
        documentTitle = title;
      else if (title !== undefined) merged.title = title;
      for (const [key, value] of Object.entries(fields))
        if (value !== undefined) Object.assign(merged, { [key]: value });
    }
    return last && render(merged, documentTitle, payload);
  } catch (cause) {
    if (!last) throw cause;
    throw new LoadFailure(last.node, last.role, cause);
  }
}
