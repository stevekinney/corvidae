import { documentationMetadataTags, type DocumentationPageMetadata } from './render-shell.ts';

export const THEME_BUILDER_PATH = '/theme-builder';
export const THEME_PREVIEW_PATH = '/theme-builder/preview';

const THEME_BUILDER_METADATA: DocumentationPageMetadata = {
  canonicalPath: THEME_BUILDER_PATH,
  title: 'Theme builder — Cinder',
  description:
    'Build a Cinder theme: browse every design token, edit it, and preview the result across light, dark, and reduced-motion contexts.',
};

export function themeBuilderMetadata(baseUrl: string) {
  return {
    title: THEME_BUILDER_METADATA.title,
    tags: documentationMetadataTags(THEME_BUILDER_METADATA, baseUrl),
  };
}
