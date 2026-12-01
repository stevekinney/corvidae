/**
 * Replace remote Markdown images with their plain-text alt text.
 *
 * COR-2971: lets a preview render without requesting remote images.
 *
 * @module
 */

import type { Definition, Image, ImageReference, Nodes, Parents, Root, Text } from 'mdast';
import { visit } from 'unist-util-visit';

/** A host no real URL resolves to, used to detect a reference that leaves the page's origin. */
const SENTINEL_HOST = 'suppress-remote-images.invalid';
const SENTINEL_BASE = `https://${SENTINEL_HOST}/`;

/**
 * Normalize a destination the way a browser reads it: drop C0 controls, DEL and
 * zero-width characters, then trim surrounding whitespace.
 */
function normalizeDestination(url: string): string {
  return Array.from(url)
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code > 0x1f && code !== 0x7f;
    })
    .join('')
    .replace(/[​-‍﻿­]/g, '')
    .trim();
}

/**
 * Whether an image destination makes the browser request another host: an HTTP or
 * HTTPS URL, or a protocol-relative one (`//host`, including the `/\host` and `\\host`
 * spellings browsers read the same way).
 */
export function isRemoteImageUrl(url: string): boolean {
  const normalized = normalizeDestination(url);
  if (normalized === '') return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(normalized)?.[1]?.toLowerCase();
  if (scheme !== undefined) return scheme === 'http' || scheme === 'https';
  try {
    return new URL(normalized, SENTINEL_BASE).host !== SENTINEL_HOST;
  } catch {
    return false;
  }
}

function altText(value: string | null | undefined): Text {
  return { type: 'text', value: value ?? '' };
}

/**
 * Replace every inline and reference-style image whose destination is remote with a
 * text node holding its alt text. Definitions stay in place, since links may share them;
 * a reference with no definition is left for the renderer, which prints it literally.
 */
export function suppressRemoteImages(root: Root): void {
  // CommonMark: the first definition of an identifier wins, as in mdast-util-to-hast.
  const definitions = new Map<string, Definition>();
  visit(root, 'definition', (node: Definition) => {
    if (!definitions.has(node.identifier)) definitions.set(node.identifier, node);
  });

  visit(root, (node: Nodes, index, parent: Parents | undefined) => {
    if (parent === undefined || index === undefined) return undefined;
    let replacement: Text | null = null;
    if (node.type === 'image') {
      const image: Image = node;
      if (isRemoteImageUrl(image.url)) replacement = altText(image.alt);
    } else if (node.type === 'imageReference') {
      const reference: ImageReference = node;
      const definition = definitions.get(reference.identifier);
      if (definition !== undefined && isRemoteImageUrl(definition.url)) {
        replacement = altText(reference.alt);
      }
    }
    if (replacement === null) return undefined;
    (parent.children as Nodes[]).splice(index, 1, replacement);
    return index + 1;
  });
}
