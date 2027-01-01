# Velveteen

Velveteen is a Bun-native Svelte compiler and application framework. Install `@lostgradient/velveteen` from npm (Corvidae workspaces depend on it with `workspace:*`) and import `@lostgradient/velveteen/compiler` to use its Bun build plugin. The package ships its TypeScript source: the build bundles the framework's own client sources by path, and a consumer's type check needs `allowImportingTsExtensions`.

From this directory, run `bun run test` for the tests that start no process and no browser, `bun run test:slow` for the `*.integration.test.ts` and `*.slow.test.ts` files (it prepares the pinned SvelteKit reference first), and `bun run test:package-consumer` to verify the packed compiler and TypeScript starter in independent applications. Run `bun run prepare:reference` before `bun run typecheck:reference` or `bun run test:batch-ef`, which includes the pinned SvelteKit comparisons.

Production builds write `velveteen-manifest.js` and `velveteen-registry.js` alongside `manifest.json`. A host can import both modules and pass their `manifest` and `registry` values to `createApplication`, avoiding a runtime filesystem import of the generation. Supply an `assets` source when the host owns static assets. `fetchAssetSource(env.ASSETS)` adapts a Fetch binding such as a Cloudflare Workers `ASSETS` binding and delegates asset responses without Velveteen compression.

A production build can run on Node through any Fetch host, including `@lostgradient/node-host`. The build, compiler, and development server remain Bun tools.

## Public origin

An application answers at one address, and `createApplication` requires it: `publicOrigin` is exactly an HTTPS origin, such as `https://example.com`, or an HTTP loopback origin, such as `http://localhost:8787`. Anything else throws. An application reached at two addresses is two applications. `prerender` renders at its `origin` option, which follows the same rule and defaults to `https://velveteen.invalid`.

```ts
const application = await createApplication({
  generation,
  publicOrigin: "https://example.com",
});
Bun.serve({ fetch: (request) => application.fetch(request) });
```

The host of a request comes from its URL and the scheme from `publicOrigin`; no forwarded header is read, so a proxy that ends HTTPS needs no configuration. A page requested at another host is redirected to the public origin with a 307, and every other request for another host, or with no host at all, is answered 421. A proxy that rewrites `Host` to its upstream's name therefore loops: have it forward the `Host` the browser sent.

The generated starter reads `PUBLIC_ORIGIN` from the environment and otherwise uses its own loopback address. Set it wherever the starter is deployed: without it, a request for another host is answered 500, naming the variable.

### Writes

Every request whose method is not GET, HEAD or OPTIONS, and every WebSocket upgrade, is checked before a hook, route, remote function or mount sees it:

- With a `Sec-Fetch-Site` header, only `same-origin` passes.
- Without one but with an `Origin` header, it must equal the public origin.
- With neither, the request passes only when it carries no `Cookie` header.

A header that is present counts, whatever it holds. A refused request is answered 403. An API client with a bearer token and no cookie passes; a client that keeps cookies must send `Origin`. A page on another site cannot write, even with a bearer token, so a mounted service's `cors` or `allowedOrigins` setting does not permit cross-site writes through this application. The application's own `event.fetch` calls are not checked again, except a request to which a [redirect over a foreign address](#cookies) leads.

The rule runs in `application.fetch`. A Worker or server that upgrades a WebSocket before calling it is not checked, and must compare `Origin` with its public origin itself.

### Cookies

`event.cookies` reads the request's `Cookie` header. Only a space or a tab around a cookie, its name or its value is ignored; every other character belongs to the cookie, so `get` answers only for the exact name. A value is percent-decoded, or read as it was sent when it isn't valid percent-encoding. `get` answers with the first cookie of a name, and `getAll` lists every one in the order of the header.

`event.fetch` carries the same cookies to the application's own addresses, each exactly as the request holds it and in the same order. What `cookies.set`, `cookies.delete` or an earlier nested response changed takes the place of every cookie the request holds under that name. It comes first, only where its path, domain and `secure` allow it: a value from `cookies.set` is percent-encoded as in `Set-Cookie`, and one from a nested response is as that response sent it. A call that sends its own `Cookie` header, or `credentials: "omit"`, carries none of these.

Velveteen decides this when a request is sent, after `handleFetch`, by the address it is sent to then. The `fetch` that `handleFetch` receives adds the person's `Cookie` and `Authorization` headers to a request for one of the application's own addresses, and to no other, however the hook built that request. Another port, a subdomain or another scheme is not the application's own address.

A redirect from an own address to an own address carries both headers too, but once a redirect goes over a foreign address, each own address it leads to is asked as if from another site: the request carries neither header, [a write](#writes) is refused, and a `Set-Cookie` in the answer is dropped.

Code that expects such a redirect calls `fetch` with `redirect: "manual"` and compares the origin and the path in `Location` with the own route it expects. Only when both match does it send a new request to that route, with a method and a body it chooses itself. A new request carries the person's headers again.

An own route that answers with a `Location` it got from elsewhere counts as a redirect from own to own, which carries the person's headers, so it compares that address in the same way before it hands it on.

The `request` that `handleFetch` receives holds neither header unless the `event.fetch` call set it. A hook that needs the person's cookies reads `event.cookies`, or `event.request.headers` for either header as the browser sent it. A `Cookie` or `Authorization` header that the call or the hook sets is sent as it is, to any address, until a redirect leads to another origin. `credentials: "omit"` on the call holds for everything its hook sends. It counts only in the options, as in `event.fetch(url, { credentials: "omit" })`: neither Bun nor workerd shows it on a `Request` object.

> [!WARNING] Build from `request`, not from `event.request`
>
> `event.request` holds the person's headers, so `new Request(url, event.request)` copies both to any address. A hook that builds from it decides itself what that address receives, and deletes what it must not.

The global `fetch` adds nothing, for any address, the application's own included. A hook that forwards with it sets the headers it needs itself. This hook sends a session to another origin:

```ts
handleFetch({ event, request, fetch }) {
  const { origin, pathname, search } = new URL(request.url);
  if (origin !== event.url.origin || !pathname.startsWith("/api/"))
    return fetch(request);
  // Another origin gets the person's session only because this hook sends it.
  const upstream = new Request(
    `https://api.example.com${pathname}${search}`,
    request,
  );
  const session = event.cookies.get("session");
  if (session) upstream.headers.set("authorization", `Bearer ${session}`);
  return fetch(upstream);
},
```

A `Set-Cookie` header of a nested response from one of the application's own addresses reaches the browser with the value and the attributes that response sent: no default is added for `SameSite`, `Secure` or `HttpOnly`, unlike with `cookies.set`. Only one without a `Path` gains an attribute, the folder of the nested address, up to a semicolon.

Every such header is sent on, in order, also when several name the same cookie. `event.cookies` and later nested requests use the last one: `event.cookies.get` returns its value percent-decoded, or `undefined` when it deletes the cookie. `cookies.set` replaces only what `cookies.set` gave before. A `Max-Age` that isn't a whole number counts as absent, so `Expires` decides. When the application returns the nested response itself, or a copy of it, each of its cookies still reaches the browser once.

A header without a cookie name, one whose `Domain` doesn't cover the application, one from a foreign address or after a redirect over one, and one that answers a call with `credentials: "omit"` are dropped. The exception is a response that the application returns itself: it carries them as the application returned it.

Name `SameSite` on every cookie. One without it reaches the browser without it, and some browsers then send the cookie with a form post from another site, for a short time or for as long as it lasts.

### Mounts

A mount's `start`, or the function form of a mount, receives the public origin and the path the mount answers under, including the base path:

```ts
const application = await createApplication({
  generation,
  publicOrigin: "https://example.com",
  mounts: {
    "/api": ({ publicOrigin, mountPath }) =>
      createApi(publicOrigin + mountPath),
  },
});
```

A group that authorizes every request itself, such as an OAuth issuer or an API that checks bearer tokens, declares `checksOwnCallers: true` so that [`protect`](#private-routes) lets its mount and root paths through. A function mount cannot declare it; write it as a group with `rootPaths: () => []`.

```ts
mounts: {
  "/api": {
    checksOwnCallers: true,
    rootPaths: () => [],
    start: ({ publicOrigin, mountPath }) => createApi(publicOrigin + mountPath),
  },
},
```

### Background work

`event.waitUntil(promise)`, and the `waitUntil` a mount is given, keep work running after the response is sent. `retire` waits for it, and a rejection reaches `handleError`. Pass the host's own `waitUntil` as the second argument of `fetch`, as a Worker's `ctx` does, so the host keeps the request alive too.

## Upgrading

An application now answers at one public origin, checks every write, renders unmatched addresses inside the root layout and runs `handle` for addresses it cannot route. Coming from an earlier release:

- **Unmatched addresses**: [the root layout and its loads](#unmatched-addresses) now render and run for an address no route matches. A root load that reads `route.id` or a route parameter must allow for none, and one that redirects or calls `error()` applies there too.
- **The `handle` hook**: [it now runs](#the-handle-hook) for an address that cannot be routed. A hook that decodes `event.url.pathname` must catch broken percent-encoding, or that 400 becomes a 500.
- **Public origin**: `createApplication` requires `publicOrigin`, exactly an HTTPS origin or an HTTP loopback origin. Use one application for each address.
- **Other hosts**: a request for another host, or with no `Host`, is redirected (a page `GET`) or answered 421. A proxy must forward the `Host` the browser sent, and health checks must use the public host name.
- **Writes**: [the write rule](#writes) replaces the form and remote function rules and covers WebSocket upgrades. Two requests are newly refused: one from a client that sends a cookie but no `Origin`, such as a command-line client that keeps cookies, and one with `Sec-Fetch-Site: none`, which a browser sends for a request no page made, such as some from extensions. Send a matching `Origin` from the first; drop the cookie or make the request from a page for the second. Writes from another site are refused even with a bearer token.
- **Redirects over a foreign address**: an `event.fetch` call that [such a redirect](#cookies) leads back to the application carries neither `Cookie` nor `Authorization`, its writes are refused, and its `Set-Cookie` is dropped. Code that expects such a redirect calls `fetch` with `redirect: "manual"` and compares the origin and the path in `Location` with the own route it expects. Only when both match does it send a new request to that route, with a method and a body it chooses itself. A new request carries the person's headers again.
- **A shared cache's own header**: [an answer `protect` keeps private](#private-routes) carries none, such as `Netlify-CDN-Cache-Control` or `X-Accel-Expires`, except `X-Accel-Expires: 0`, which stays. Public answers keep theirs.
- **`platform`**: `event.platform` is the global `VelveteenPlatform`, which was `unknown`. Declare the members you read, as [the private routes example](#private-routes) does.
- **`machineFormPaths`**: removed from `FetchServiceGroup`. Delete it; a client with no cookie and no `Origin` passes.
- **Mounts**: a group's `start` and a function mount receive `{ publicOrigin, mountPath }` instead of the base path string. `mountPath` is the mount's full path.
- **`waitUntil`**: `RequestEvent` and `FetchArrival` require it. Code that builds either by hand adds one.
- **Prerendering**: `prerender`'s `origin` must be HTTPS or loopback, and defaults to `https://velveteen.invalid`.
- **Navigating while a Back or Forward is loading**: a new entry follows the one the browser reached, and `goto` with `replace: true` still replaces the one it reached. With `shallow: true` as well, `goto` now adds an entry after the one reached, unless the address is the same. The entries ahead are then gone, as after any new entry. Before, it overwrote the entry reached and kept those ahead.
- **Focus after a Back or Forward**: what a person moved the focus to while the page loaded now keeps it. Otherwise the focus is still reset.
- **Back from a shallow entry after a reload**: the page stays and loads nothing, as it already did without a reload.
- **`velveteen dev`**: visited at `http://localhost:<port>`, and replaces `PUBLIC_ORIGIN` from `vars` and `.dev.vars`.

## Private routes

`protect` is a `handle` hook that makes an application private except for what it lists. It decides who may reach something, not who is signed in: `allow` is yours.

> [!WARNING] Files are served without `protect`
>
> Public assets (`static/` and `/_assets/`) and prerendered pages and their data are served as files, so no hook sees the request. Put nothing private in them. A route that is prerendered must be listed, or the prerender fails.

This Worker lets anyone read the home page and the blog, and asks for a session for everything else:

```ts
// app.d.ts
declare global {
  interface VelveteenPlatform {
    ASSETS: Fetcher;
    PUBLIC_ORIGIN: string;
    SESSIONS: KVNamespace;
  }
}
export {};
```

```ts
// worker.ts
import {
  createApplication,
  fetchAssetSource,
  protect,
} from "@lostgradient/velveteen/server";
import { manifest } from "./velveteen-manifest.js";
import { registry } from "./velveteen-registry.js";

const handle = protect({
  public: ["/", "/blog/[slug]", "listPosts"],
  signIn: "/sign-in",
  async allow({ cookies, platform }) {
    const session = cookies.get("session");
    return (
      session !== undefined && (await platform.SESSIONS.get(session)) !== null
    );
  },
});

let application: ReturnType<typeof createApplication> | undefined;

export default {
  async fetch(
    request: Request,
    env: VelveteenPlatform,
    context: ExecutionContext,
  ): Promise<Response> {
    application ??= createApplication({
      publicOrigin: env.PUBLIC_ORIGIN,
      generation: { directory: "", manifest },
      registry,
      assets: fetchAssetSource(env.ASSETS),
      platform: env,
      hooks: { handle },
    });
    return (await application).fetch(request, context);
  },
};
```

A string in `public` that starts with `/` is a route id, such as `/blog/[slug]`, or a path, such as `/blog/hello`, both without the base path. Any other string is the name of a remote query, command or form, and opens all of them that share it: listing `subscribe` for a form also opens a query and a command called `subscribe`. A path names the address a request is served from after [`reroute`](#the-handle-hook), so a public address rerouted to a private route stays private. Listing a page or an endpoint also opens its actions and its writing methods, such as `POST` and `DELETE`. The `signIn` page is always public.

Everything else calls `allow`, which passes a caller only by answering `true`; any other answer, or a throw, refuses. A refused `GET` or `HEAD` for a page or its data is redirected to `signIn` with `returnTo`. Anything else, such as an action, an endpoint, a mount or a remote function, is answered 401. No load, action or handler runs first. An address no route matches is answered the same way as a private page, so the answer does not say which exists. An endpoint or a mount is answered 401 even to a browser asking for HTML, which an unknown address redirects, so a caller can tell that one exists there.

- An address no route matches is private, and so is one that cannot be routed.
- A remote request passes only when every function it names is listed. A batch with one private query is refused whole. The body is read first to learn those names, so the host's own body limit is what bounds the body a signed-out caller can send.
- A remote form runs on its page's address, so both the form and the page must pass.
- A public command's `refresh` skips a private query for a caller `allow` refuses.
- A mount is private, whatever `public` lists, unless it declares [`checksOwnCallers`](#mounts). That includes a `signIn` page that a mount serves.
- A refusal is `private, no-store`, and so is a private response that does not already say `private` or `no-store`, so a shared cache never keeps one. Neither carries a header that one cache reads over `Cache-Control`: any whose name ends in `-Cache-Control`, such as `Netlify-CDN-Cache-Control`, and `Surrogate-Control`, `Edge-Control` and `X-Accel-Expires`. The exception is `X-Accel-Expires: 0`, which stays, since it tells nginx to store nothing. A public answer keeps them all.
- A listed page or endpoint that reads a private route with `event.fetch` is answered `private, no-store` too, whatever it declared. A read that starts after a response declaring a shared-cacheable `cache-control`, or a CDN's own cache header, has gone out, as a streamed load or background work can, is refused.

A refusal does not say which private pages exist, but two public files name them, so keep anything secret out of a route's path. The browser script under `/_assets/` lists the path of every route, with no server code or data. [`sitemap()`](#sitemap-and-robotstxt) lists every page whose route takes no parameters, private or not. Set `noindex` in a private page's metadata object, or name the page in `exclude`, to leave it out.

`event.platform` is the `platform` option as it was given. Without one it is `undefined`, although its type is `VelveteenPlatform`, so give it wherever you declare members.

Compose it with `sequence` after the hook that fills `event.locals`, when `allow` reads them: `sequence(identify, protect(options))`.

`returnTo` is the path and query that were asked for, and is left out when the path could name another site. Anyone can write the sign-in page's address by hand, so check it again before following it. Compare the scheme as well as the origin, since a `blob:` address reports the origin of the site that made it, and send an address that cannot be read to the home page. Redirect to the resolved address, not to its `pathname`, which can begin with `//`:

```ts
// routes/sign-in/+page.server.ts
import { redirect } from "@lostgradient/velveteen/server";
import type { RequestEvent } from "@lostgradient/velveteen/server";

export const actions = {
  default: async ({ url }: RequestEvent) => {
    // Check the credentials and set the session cookie, then:
    const target = URL.parse(url.searchParams.get("returnTo") ?? "/", url);
    const onThisSite =
      target?.protocol === url.protocol && target.origin === url.origin;
    redirect(303, onThisSite ? target.href : "/");
  },
};
```

## Sharing global stylesheets

A layout and its pages can import the same component styles through different modules. Pass `sharedStylesheets` to `buildProduction` to serve those global files once. For example, `sharedStylesheets: ["./src/theme.css", "./src/controls.css"]` bundles both files in that order. A route that uses either file links the whole group before its layout and page CSS. Other routes skip the group. The browser can reuse its hashed URL on navigation.

Choose only unconditional global files that can safely load together before all local styles. Use project-relative paths or package exports that resolve directly to plain CSS. Keep scoped styles, CSS Modules, plugin transforms and imports qualified by media, supports or layer local. Only the listed files move. If a dependency is also imported independently, list it explicitly to share it. Development and hot updates keep the original imports.

## Styles for lazy features

Set `deferStylesheets: true` on `buildProduction` to group plain and Svelte-scoped styles used only by dynamic imports. The browser waits for each group before the import resolves. Handle a failed import in the feature’s loading state. A stylesheet used by a static entry stays in the route cascade. CSS Modules, development builds and hot updates keep their existing behavior.

The option adds a browser graph analysis pass. Use it for features rendered on demand in the browser. Keep styles for server-rendered content in static imports. Static exporters must copy the manifest’s `_assets/deferred/` assets alongside the JavaScript chunks, without linking or preloading them in the document.

## Document template

`createApplication` and prerendering accept a `template` string for the HTML document. The first `%sveltekit.head%` in it becomes the rendered head and stylesheet links, and the first `%sveltekit.body%` becomes the application element and its scripts. Keep both. Without a `template`, the document sets `lang="en"`, a UTF-8 `charset` and a `width=device-width, initial-scale=1` viewport, so supply your own for another language.

## Self-contained pages

`buildInlinePage` from `@lostgradient/velveteen/build/inline-page` bundles a browser entry into one HTML document with its script and styles inline, such as the page of an MCP App, which a host shows under a policy that lets it load nothing.

```ts
import { buildInlinePage } from "@lostgradient/velveteen/build/inline-page";
import { createSveltePlugin } from "@lostgradient/velveteen/compiler";

const { html, contentDigest, inputs } = await buildInlinePage({
  entry: new URL("./round-card.ts", import.meta.url).pathname,
  title: "Round",
  styles: "body { margin: 0; }",
  plugins: [createSveltePlugin({ css: "external", hmr: false })],
});
```

The entry mounts itself into `#root`. `contentDigest` is `sha256:` and the digest of `html`, and `inputs` lists every file the build read. The build fails when it makes more than one script or any other file, such as an imported image, and when the page would load something from outside itself, such as a remote font. A `data:` URL is fine. The module imports no Svelte compiler, so pass one as a plugin when the entry imports a component.

## Page metadata

Export `metadata` from `+layout.ts` and `+page.ts`, and Velveteen renders one title, description, canonical link, set of Open Graph tags and JSON-LD script for the page. It does the same after a client navigation. The root layout holds what every page shares:

```ts
// routes/+layout.ts
import type { LayoutMetadata } from "@lostgradient/velveteen/universal";

export const metadata = {
  origin: "https://example.com",
  siteName: "Example",
  title: (page) => `${page} | Example`,
  image: {
    src: "/share.png",
    alt: "The Example logo",
    width: 1200,
    height: 630,
  },
} satisfies LayoutMetadata;
```

A page adds its own. Use a function when the values come from its loaded data or parameters:

```ts
// routes/articles/[slug]/+page.ts
import type { PageMetadata } from "@lostgradient/velveteen/universal";

export const metadata = (({ data }) => ({
  title: data.title,
  description: data.summary,
  type: "article",
  structuredData: ({ canonical, image }) => ({
    "@type": "Article",
    headline: data.title,
    url: canonical,
    image,
  }),
})) satisfies PageMetadata<{ title: string; summary: string }>;
```

Each field comes from the closest route that declares it, and replaces an inherited one whole: a page's `image` keeps nothing of the layout's.

- `title` passes through the nearest layout's `title` function. `title: { absolute: "Example" }` skips it. `og:title` is the title without what that function adds.
- `canonical` is the origin and path unless the page names another page's. The query is never part of it.
- `noindex: true` asks search engines to skip the page, and leaves out its canonical link and structured data. When the root layout exports `metadata`, every error page gets `noindex` and nothing else. For a mostly private site, set `noindex: true` in the root layout and `noindex: false` on each public page.
- `structuredData` takes one schema.org object, a list of them, or a function that receives the page's resolved values. Velveteen adds `@context` and escapes the script.
- `origin`, `siteName` and `locale` belong to layouts. Pass `origin` to `createApplication` to override the declared one, for a staging host for example.

Metadata must be available without waiting, so load data in `load` and read it from `data`. The browser cannot read a server module, so exporting `metadata` from a `.server.ts` file is an error. Don't also write a `<title>` or one of these tags in a component's `<svelte:head>`: Svelte keeps both copies of a `<meta>`. A page with `ssr = false` gets its tags only once the browser renders it, so crawlers that run no JavaScript miss them. An application that exports no `metadata` gets none of these tags.

### Sitemap and robots.txt

`sitemap` and `robots` make request handlers:

```ts
// routes/sitemap.xml/+server.ts
import { sitemap } from "@lostgradient/velveteen/server";
import { articleSlugs } from "../../articles.ts";

export const GET = sitemap({
  entries: async () =>
    (await articleSlugs()).map((slug) => `/articles/${slug}`),
});
```

When you know when a page's content last changed, give its entry as an object with a `Date`, and the sitemap writes it as `<lastmod>`:

```ts
// routes/sitemap.xml/+server.ts
import { sitemap } from "@lostgradient/velveteen/server";
import { articles } from "../../articles.ts";

export const GET = sitemap({
  entries: async () =>
    (await articles()).map(({ slug, updatedAt }) => ({
      path: `/articles/${slug}`,
      lastModified: updatedAt,
    })),
});
```

An entry can also date a page the sitemap lists by itself, such as `{ path: "/", lastModified }`. Each address appears once: when several entries name it, the last date given is used. An invalid date is an error.

```ts
// routes/robots.txt/+server.ts
import { robots } from "@lostgradient/velveteen/server";

export const GET = robots({ disallow: ["/account"] });
```

The sitemap lists every page route without parameters, plus `entries`. It leaves out a page whose metadata object sets `noindex` or names another page as `canonical`. A metadata function needs a request to answer, so the sitemap goes by what the layouts declare. When a function turns `noindex` on, list the page under `exclude`. When it turns off a layout's `noindex`, name the page in `entries`, even if its route takes no parameters:

```ts
// routes/+layout.ts sets noindex: true, and routes/+page.ts exports
// ({ data }) => ({ title: data.title, noindex: false })
export const GET = sitemap({ entries: () => ["/"] });
```

Naming a page doesn't override `noindex: true` in its own metadata object, or a layout's when the page has no metadata function. Paths in `entries` and `exclude` are full paths on the site, including any base path, and either spelling of a trailing slash finds the page. `robots` names the sitemap when the application has a `/sitemap.xml` route. Both need the origin as part of a metadata object, not a function, or from `createApplication`.

## Links that stay in place

A client navigation scrolls to the top and moves focus to the page body, as a new document would. For links that choose what the same page shows, such as a strip of cards that sets `?artifact=home`, set these on the link or on any element around it:

```svelte
<div data-velveteen-noscroll data-velveteen-keepfocus>
  <a href="?artifact=home">Home</a>
  <a href="?artifact=settings">Settings</a>
</div>
```

`data-velveteen-noscroll` leaves the scroll position alone, and `data-velveteen-keepfocus` leaves focus on the link. The nearest element that has the attribute decides, and the value `off` restores the default for the links inside it. `goto` takes the same two choices as `noScroll` and `keepFocus`.

## Prerendered navigation on static hosts

Use `createApplication({ generation, publicOrigin, prerendering: true, staticData: true })` when the host serves files without negotiating on the Accept header. Export each HTML route's data response with Accept set to the exported `dataMediaType`, then write it to the path returned by `staticPageDataPath(pathname)`. Serve those files with the same media type. The generated browser entry uses the sidecars for client navigation. `documentFallback: true` lets a failed client navigation continue as a regular browser document load.

## Actions and enhanced forms

A universal load (`+page.ts` or `+layout.ts`) also runs in the browser, so it imports `redirect` and `error` from `@lostgradient/velveteen/universal`, a browser-safe entry that carries no server code. Server files import them from `@lostgradient/velveteen/server`. Both entries throw the same control, so a document load answers the redirect status and `Location` or renders the nearest error boundary, and a client-side navigation follows the redirect without a document load.

`fail`, with the `ActionData` and `ActionFailure` types, comes from `@lostgradient/velveteen/server` beside `error` and `redirect`. Return `fail(status, data)` from an action to answer with a 400 to 599 status and the data the page needs to explain it:

```ts
// routes/+page.server.ts
import { fail } from "@lostgradient/velveteen/server";
import type { RequestEvent } from "@lostgradient/velveteen/server";

export const actions = {
  default: async ({ request }: RequestEvent) => {
    const text = String((await request.formData()).get("text") ?? "");
    if (!text) return fail(422, { message: "Write something first" });
    return { saved: text };
  },
};
```

`enhance(form, options)`, from `getNavigation()` in `@lostgradient/velveteen/navigation`, submits a POST form without a document load and resets its fields after a success. It works as a Svelte action, `use:enhance={options}`, and reads the options once:

- `reset: false` keeps the field values.
- `onResult(result)` receives each result the page committed, as `{ type, status, data }`, after any reset. It runs even when committing the result removed the form.
- `onError(error)` receives a submission that failed without a result, such as a lost connection. The client's own error reporting still runs.

A redirect, a newer submission of the same form, or another navigation ends a submission without calling either callback. The native `submit` event marks the start of one.

## Service worker

A `src/service-worker.ts` is built as one script, with what it imports, and served at `/service-worker.js` under the base path, by `velveteen dev` and by the production build. It is a plain module: Velveteen injects no lifecycle hooks or file lists, so register it and handle `install`, `activate` and `fetch` yourself.

```ts
await navigator.serviceWorker.register("/service-worker.js");
```

Deleting `src/service-worker.ts` does not remove a worker that browsers have already installed: it keeps running. To retire one, ship a last version that calls `registration.unregister()` and keep it deployed until your visitors have loaded it.

The build also writes a `_headers` rule at the root of the public files so that Cloudflare static assets answer it with `Cache-Control: no-cache`, and the browser checks for a new build each time. Your own `static/_headers` is kept, and may not have a rule for the same address. A Bun host using `createProductionAssetRoutes` sends the same header. A Worker that runs before its assets adds headers itself.

## Server errors

An unexpected server failure answers 500 with a message that carries no detail. Pass `handleError` in `hooks` to record it and choose the public error. Without that hook, Velveteen writes the failure to `console.error`. Errors raised with `error()` and `redirect()` are deliberate and are not logged.

A document that renders `+error.svelte` links that component's stylesheets and those of the layouts around it, not the failed page's. An address no route matches links the root layout's and root error component's. Client navigation does the same, whether the load or the render failed on the server or in the browser. Hot updates keep owning their styles.

## The `handle` hook

`hooks.handle` also runs for an address that cannot be routed: broken percent-encoding, a `reroute` or parameter matcher that throws, or a `reroute` to another origin.

- `event.route.id` is `null`, `params` is empty, and `url` is as received. `decodeURI(event.url.pathname)` throws on broken percent-encoding, so don't assume it decodes.
- `resolve()` answers with that failure: 400 `Malformed URL` for broken percent-encoding, the redirect or `error()` that `reroute` threw, or otherwise a 500 with what `handleError` chooses (a redirect or `error()` thrown by a parameter matcher is one of those failures). A document gets the bare error page. No load or mount runs, also when the hook passes `resolve` a copy of the event. An event given another `url` is routed afresh.
- That response stays `private, no-store`: a `cache-control` the hook passes to `event.setHeaders` is ignored.
- A response the hook returns without calling `resolve`, and an error it throws, are handled as for any other request. `handleError` still receives an unexpected `reroute` or matcher failure.

Some requests are answered before any hook runs: one for another host (307 or 421), a refused write (403, see [Writes](#writes)), a built asset, and any request after `dispose` or `retire` (503).

## Unmatched addresses

An address no route matches is answered 404 with the root `+error.svelte` inside the root `+layout.svelte`, or the default `404: Not Found` text inside it when there is no root error component. Only the routes directory's own layout applies, not one in a `(group)` or any deeper directory. Its `+layout.server.ts` and `+layout.ts` loads run first, as they do for a page, and its `ssr` and `csr` options apply.

- In those loads `event.route.id` is `null` and `params` is empty, although the generated `$types` declare a route id. Don't assume a route matched.
- When a load throws, or the layout or error component fails to render, the response is the bare fallback with that failure's status. A `redirect()` redirects.
- The response stays `private, no-store`: a `cache-control` those loads set is ignored. Their other headers and cookies are sent.
- The loads run for a GET or HEAD that asks for a page, and for client navigation. A request whose `Accept` covers `text/html` with none of its types (`text/html`, `text/*` or `*/*`) is answered 406, as it is on a page. A request under `_assets/`, one for a subresource such as a script, one that ranks another type above HTML, and any other method get the bare error page, and no load runs.

## Cloudflare Workers

Build the application with `runtime: "workers"` before bundling a Worker, then make the Worker entry import the build-output modules. That runtime resolves packages to their Workers builds (the `workerd` and `worker` export conditions); the default, `"bun"`, suits Bun or Node through a Fetch host. The entry constructs `createApplication` with the generated `manifest` and `registry`, and passes `fetchAssetSource(env.ASSETS)` for the Worker static-assets binding. It can also pass `env` as `platform`, which loads, actions, endpoints and hooks read as `event.platform`, typed by the global [`VelveteenPlatform`](#private-routes) interface you declare, mount Fetch services, and export Durable Object classes normally:

```ts
import {
  createApplication,
  fetchAssetSource,
} from "@lostgradient/velveteen/server";
import { manifest } from "./velveteen-manifest.js";
import { registry } from "./velveteen-registry.js";

let application;

export default {
  async fetch(request, env, context) {
    application ??= createApplication({
      publicOrigin: env.PUBLIC_ORIGIN,
      generation: { directory: "", manifest },
      registry,
      assets: fetchAssetSource(env.ASSETS),
      platform: env,
    });
    return (await application).fetch(request, context);
  },
};
```

Set `PUBLIC_ORIGIN` in the Worker's `vars` to the address it is deployed at.

The Worker needs Cloudflare's `nodejs_compat` compatibility flag because request context uses `AsyncLocalStorage`. Route compilation and the production build remain build-time work; the Worker only imports their generated modules and serves requests. Wrangler bundles that entry and generated output, while its assets binding owns response cache headers.

### Develop with Workers bindings

`velveteen dev` serves an application with its Cloudflare Workers bindings and updates it while you edit. It needs Bun, Node (Wrangler runs on it) and Wrangler as a development dependency of the application:

```sh
bun add --dev wrangler
bunx velveteen dev
```

Server code always runs in Wrangler's workerd, so the command builds it with `runtime: "workers"`: a package resolves to its Workers build. The Worker is the one your Wrangler configuration names. `main` points at your own entry, written as in [Package a Worker for Wrangler](#package-a-worker-for-wrangler): it imports `./velveteen-manifest.js` and `./velveteen-registry.js`, which the command supplies, and exports any Durable Object classes. Bindings, `vars`, `.dev.vars` and migrations are Wrangler's, and its state stays in `.wrangler/state`, so Durable Objects keep their data across rebuilds and restarts. The configuration needs an assets binding, with no directory:

```jsonc
// wrangler.jsonc
{
  "name": "velveteen-application",
  "main": "worker.ts",
  "compatibility_date": "2026-01-01",
  "compatibility_flags": ["nodejs_compat"],
  "assets": { "binding": "ASSETS" },
  "durable_objects": {
    "bindings": [{ "name": "COUNTER", "class_name": "Counter" }],
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Counter"] }],
}
```

Open the address the command prints (`http://localhost:8787/` unless `--port` says otherwise). What an edit does:

- **Styles** change in place. The component keeps its state and the Worker is not rebuilt.
- **A component's script or markup** is replaced in place. The edited component and the components inside it start over; those around it keep their state.
- **Server code**, such as `+page.server.ts` or the Worker entry, rebuilds the Worker, which Wrangler picks up without restarting. The open page then reruns its loads and keeps its state. A request made while a rebuild is pending waits for it.
- **A module a component imports** replaces the components that import it, which start over.
- **`+page.ts` and `+layout.ts`**, and **new or removed routes**, load a new document.
- **A page with `csr = false`** has no client code to change anything in place, so it reloads after every edit.
- **A build that fails** is reported in the terminal and the browser console. Documents answer 500 with the failure until it builds again.

Bun's development server bundles the browser code and the production build's server half renders it, so the application is close to what you deploy but is not that artifact. Build and check that before deploying. Differences to expect:

- Files your own packaging step adds are not produced.
- An asset a component imports has one address in the server's markup and another in the browser bundle. The server's address keeps working, but Svelte logs a `hydration_attribute_changed` warning in the browser console for it. A production build does not. Files in `static/` have one address and no warning.
- Global stylesheets of every route are loaded on every page.
- A WebSocket upgrade reaches the Worker with the browser's `Host`, `Origin`, cookies and subprotocols. One the Worker passes to the application is checked by the [write rule](#writes); a Worker that upgrades before that checks `Origin` against `env.PUBLIC_ORIGIN` itself. A refusal reaches the browser as a failed connection, answered 502.
- Compiler warnings fail the Worker build, as in production, and are not reported again by the browser bundle.
- Installing a package while the command runs may need a restart.

The session is visited at `http://localhost:<port>`, and the Worker gets that address as its `PUBLIC_ORIGIN` variable, in place of a value in `vars` or `.dev.vars`. A configured route does not change the host the Worker sees. Because the application answers only at its public origin, a phone on your network or a tunnel with another host name is redirected to `localhost`.

```
velveteen dev [--port 8787] [--ip 127.0.0.1] [--config wrangler.jsonc]
  [--routes src/routes] [--static static] [--base-path /path]
  [--define NAME=value] [--plugin ./plugin.ts] [--loader .sql=text]
  [-- wrangler dev arguments]
```

`--define` replaces an expression in browser and Worker code, so quote strings: `--define 'BUILD="local"'`. `--plugin` names a module whose default export is a Bun plugin for browser code. Use `developApplication` from `@lostgradient/velveteen/development` to set the same options, and the export conditions, from a script:

```ts
// develop.ts
import { developApplication } from "@lostgradient/velveteen/development";

const server = await developApplication({
  define: { BUILD: '"local"' },
  loader: { ".sql": "text" },
});
console.log(server.url);
process.exitCode = await server.closed;
```

### Package a Worker for Wrangler

This recipe turns an installed `@lostgradient/velveteen` application into one relocatable directory: the bundled Worker, the public files, and a Wrangler configuration with relative paths. It needs no workspace link and no Cloudflare account. It was run from a fresh install of `@lostgradient/velveteen` 0.2.1 with Wrangler 4.170.0 and Bun 1.4.4.

```sh
bun add @lostgradient/velveteen svelte
bun add --dev wrangler
```

Put the routes in `routes/` and public files in `static/`. This page counts its visits in a Durable Object:

```svelte
<!-- routes/+page.svelte -->
<script lang="ts">
  let { data }: { data: { durableCount: string } } = $props();
</script>

<h1>Velveteen on Workers</h1>
<p>durable count: {data.durableCount}</p>

<style>
  h1 {
    color: rebeccapurple;
  }
</style>
```

```ts
// routes/+page.server.ts
export const load = async ({ platform }) => {
  const counter = platform.COUNTER.get(platform.COUNTER.idFromName("visits"));
  const response = await counter.fetch(new Request("https://counter.invalid/"));
  return { durableCount: await response.text() };
};
```

The Worker entry exports the application's own SQLite-backed Durable Object class. Wrangler finds the class by this export name, so keep the export in the bundled entry. Save it as `worker.ts` at the project root:

```ts
// worker.ts
import {
  createApplication,
  fetchAssetSource,
} from "@lostgradient/velveteen/server";
import { manifest } from "./velveteen-manifest.js";
import { registry } from "./velveteen-registry.js";

export class Counter {
  constructor(private readonly state: DurableObjectState) {
    state.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY CHECK (id = 1), count INTEGER NOT NULL)",
    );
  }

  async fetch(): Promise<Response> {
    const row = this.state.storage.sql
      .exec<{ count: number }>(
        "INSERT INTO visits (id, count) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET count = count + 1 RETURNING count",
      )
      .one();
    return new Response(String(row.count));
  }
}

let application: ReturnType<typeof createApplication> | undefined;

export default {
  async fetch(
    request: Request,
    env: Record<string, any>,
    context: ExecutionContext,
  ): Promise<Response> {
    application ??= createApplication({
      publicOrigin: env.PUBLIC_ORIGIN,
      generation: { directory: "", manifest },
      registry,
      assets: fetchAssetSource(env.ASSETS),
      platform: env,
    });
    return (await application).fetch(request, context);
  },
};
```

`package.ts` builds, bundles the Worker from inside the generation (the generated registry imports server files by relative path), stages only the manifest-listed public files at the paths the manifest serves them from, and writes the configuration. Run it with `bun package.ts`:

```ts
// package.ts
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildProduction } from "@lostgradient/velveteen/build";

const project = import.meta.dir;
const artifact = join(project, "artifact");

const generation = await buildProduction({
  projectDirectory: project,
  routesDirectory: join(project, "routes"),
  staticDirectory: join(project, "static"),
  outputDirectory: join(project, "output"),
  runtime: "workers",
});

const entry = join(generation.directory, "worker.ts");
await cp(join(project, "worker.ts"), entry);
await rm(artifact, { recursive: true, force: true });
const bundle = await Bun.build({
  entrypoints: [entry],
  outdir: join(artifact, "worker"),
  target: "node",
  format: "esm",
  conditions: ["workerd", "worker"],
  external: ["node:*", "cloudflare:*"],
});
if (!bundle.success) throw new Error(bundle.logs.join("\n"));

const { assets } = JSON.parse(
  await readFile(join(generation.directory, "manifest.json"), "utf8"),
) as { assets: { file: string; url: string }[] };
for (const asset of assets) {
  const destination = join(artifact, "public", asset.url);
  await mkdir(dirname(destination), { recursive: true });
  await cp(join(generation.directory, asset.file), destination);
}

await writeFile(
  join(artifact, "wrangler.json"),
  JSON.stringify(
    {
      name: "velveteen-application",
      main: "worker/worker.js",
      compatibility_date: "2026-01-01",
      compatibility_flags: ["nodejs_compat"],
      // The address this launch answers at; a deployment names its own.
      vars: { PUBLIC_ORIGIN: "http://127.0.0.1:8787" },
      assets: { directory: "public", binding: "ASSETS" },
      durable_objects: {
        bindings: [{ name: "COUNTER", class_name: "Counter" }],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["Counter"] }],
    },
    null,
    2,
  ),
);
```

`artifact/` is self-contained: copy it anywhere, with the project source removed. Keep the Worker bundle and `public/` as siblings, because `--no-bundle` makes Wrangler attach every module-like file beside the Worker entry. Browser files are served from `/_assets/...` and static files from their own paths; the manifest lists every public URL, so nothing else is staged. Launch it from the copy with an explicit state directory:

```sh
STATE_DIRECTORY="$HOME/.velveteen-state"
cd artifact
CLOUDFLARE_CF_FETCH_ENABLED=false wrangler dev --local --no-bundle --config ./wrangler.json --ip 127.0.0.1 --port 8787 --persist-to "$STATE_DIRECTORY"
```

`CLOUDFLARE_CF_FETCH_ENABLED=false` keeps Wrangler from fetching Cloudflare request metadata, so the launch needs neither credentials nor outbound network access. The page and each `/_assets/` file match the manifest's `bytes` and `sha256`. Stop Wrangler and start it again with the same `--persist-to` directory: the Durable Object count continues from where it stopped, because the SQLite record lives in that directory. A different or omitted `--persist-to` starts with an empty record. Do not put the log or state directory inside `artifact/`: Wrangler reloads when files beside the Worker change.

The original prototype plan and evidence summaries are in [FEASIBILITY.md](./FEASIBILITY.md) and [EXECUTION.md](./EXECUTION.md).
