import type { CodeBlockInfo } from '@lostgradient/markdown';

import type { ComponentDocumentationPayload } from './component-documentation-types.ts';
import {
  documentationJsonLd,
  documentationMetadataTags,
  type DocumentationPageMetadata,
} from './render-shell.ts';

export function documentHead(metadata: DocumentationPageMetadata, origin: string) {
  return {
    title: metadata.title,
    tags: documentationMetadataTags(metadata, origin) + documentationJsonLd(metadata, origin),
  };
}

/** One group of the sidebar: a category's label and the components in it. */
export type ComponentCategory = { label: string; components: string[] };

/** One cell of the landing page's brand row: a look and the custom properties that give it. */
export type LandingLook = { id: string; name: string; style: string };

/** What the sidebar shows, on every documentation page. */
type SidebarData = {
  components: string[];
  categories: ComponentCategory[];
};

export type LandingDocumentData = SidebarData & {
  looks: LandingLook[];
  head: ReturnType<typeof documentHead>;
  liveReload: boolean;
};

/** A page written in Markdown: its hero's title and lede, and its rendered prose. */
export type ProseContent = {
  /** The page's address, which marks its own link in the navigation as current. */
  path: string;
  title: string;
  lede: string;
  html: string;
  /** Every fence's source, in the order its `<pre>` appears in `html`, for the copy buttons. */
  codeBlocks: CodeBlockInfo[];
};

export type ProseDocumentData = SidebarData & {
  prose: ProseContent;
  head: ReturnType<typeof documentHead>;
  liveReload: boolean;
};

export type ComponentDocumentData = {
  componentName: string;
  documentation: ComponentDocumentationPayload | null;
  examples: { scenario: string; title: string; description?: string; featured?: boolean }[];
  exampleVersions?: Readonly<Record<string, string>>;
  /**
   * Set on a snapshot of a compound part that has no example of its own: the root whose examples
   * `examples` lists, so the page shows the part in use.
   */
  exampleOwner?: string | undefined;
  sidebarComponents: string[];
  sidebarCategories: ComponentCategory[];
  stylesheets: string[];
  head: ReturnType<typeof documentHead>;
  liveReload: boolean;
  liveRevision?: number;
  snapshot: boolean;
  preview: boolean;
};

type Endpoint<A extends unknown[] = []> = (...args: A) => Response | Promise<Response>;

type PlaygroundEndpoints = {
  manifests: Endpoint<[URL]>;
  manifest: Endpoint<[string]>;
  documentation: Endpoint<[string]>;
  redirectComponent: Endpoint<[URL, string]>;
  exampleSource: Endpoint<[string, string]>;
  media: Endpoint<[string]>;
  socialImage: Endpoint;
  brandFont: Endpoint;
  ready: Endpoint;
  events: Endpoint<[URL]>;
  stylesEntry: Endpoint;
  styles: Endpoint<[string]>;
  playgroundStyles: Endpoint<[string]>;
  componentStyles: Endpoint<[string]>;
  packageStyles: Endpoint<[string, string]>;
  fixtureBundle: Endpoint<[string]>;
  themeWorker: Endpoint<[string]>;
};

export type DocumentServices = {
  liveReload: () => boolean;
  liveRevision: () => number;
  exampleVersions: () => Record<string, string>;
  endpoints: PlaygroundEndpoints;
  renderFixture: (url: URL, componentName: string) => Promise<Response>;
  loadComponent: (url: URL, name: string) => Promise<ComponentDocumentData | null>;
  loadLanding: (url: URL) => Promise<LandingDocumentData>;
  loadGuide: (url: URL) => Promise<ProseDocumentData>;
  loadMcpServer: (url: URL) => Promise<ProseDocumentData>;
};
