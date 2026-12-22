import type { ComponentDocumentationPayload } from './component-documentation-types.ts';
import {
  documentationJsonLd,
  documentationMetadataTags,
  documentationPageMetadata,
} from './render-shell.ts';

export function documentHead(componentName: string | null, origin: string) {
  const metadata = documentationPageMetadata(componentName);
  return {
    title: metadata.title,
    tags: documentationMetadataTags(metadata, origin) + documentationJsonLd(metadata, origin),
  };
}

export type LandingDocumentData = {
  components: string[];
  readmeHtml: string;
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
};
