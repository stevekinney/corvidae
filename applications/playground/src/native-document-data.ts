import type { CodeBlockInfo } from '@lostgradient/markdown';

import type { ComponentDocumentationPayload } from './component-documentation-types.ts';

/** One cell of the landing page's brand row: a look and the custom properties that give it. */
export type LandingLook = { id: string; name: string; style: string };

/** What the sidebar shows, on every documentation page. */
type SidebarData = {
  components: string[];
};

export type LandingDocumentData = SidebarData & {
  looks: LandingLook[];
  liveReload: boolean;
};

/** A page with static content and the shared catalog sidebar. */
export type SidebarDocumentData = SidebarData & { liveReload: boolean };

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
  stylesheets: string[];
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
  loadLanding: () => Promise<LandingDocumentData>;
  loadCatalog: () => Promise<SidebarDocumentData>;
  loadGuide: () => Promise<ProseDocumentData>;
  loadMcpServer: () => Promise<ProseDocumentData>;
  loadTypography: () => Promise<SidebarDocumentData>;
  /** Every component with a page, for the sitemap. */
  documentedComponents: () => Promise<string[]>;
};
