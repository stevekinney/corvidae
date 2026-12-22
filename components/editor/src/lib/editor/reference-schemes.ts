/**
 * Reference chips: inline, atomic tokens for a named thing (a session, a tool, a workflow),
 * stored in Markdown as the link `[label](scheme:id)` with a scheme the host configures.
 *
 * This module holds what needs no Milkdown or ProseMirror: the configuration, the canonical
 * Markdown form, and the rules that decide whether a link is a reference. It owns the stored
 * form's escaping, which matches the form the chat composer writes for a mention.
 *
 * @module
 */

import type { EditorReference, ReferenceSchemes } from './selection-types.ts';

/**
 * Schemes that name a web resource or an executable payload. A link with one of these is always
 * an ordinary link, whatever the host configures, so a reference chip can never stand in for a
 * web link or a `javascript:` URL.
 */
const WEB_SCHEMES: ReadonlySet<string> = new Set([
  'about',
  'blob',
  'data',
  'file',
  'ftp',
  'ftps',
  'http',
  'https',
  'javascript',
  'mailto',
  'tel',
  'vbscript',
  'ws',
  'wss',
]);

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/u;
const DESTINATION_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):(.+)$/su;

/** The configured reference schemes, lower-cased, by scheme. */
export type ResolvedReferenceSchemes = ReadonlyMap<string, { kind: string | undefined }>;

/**
 * Normalize the host's configuration: schemes are case-insensitive, a scheme that is not a
 * valid URI scheme or that names a web resource is dropped, and `kind` is trimmed.
 */
export function resolveReferenceSchemes(
  schemes: ReferenceSchemes | undefined,
): ResolvedReferenceSchemes {
  const resolved = new Map<string, { kind: string | undefined }>();
  for (const [name, options] of Object.entries(schemes ?? {})) {
    const scheme = name.trim().toLowerCase();
    if (!SCHEME_PATTERN.test(scheme) || WEB_SCHEMES.has(scheme)) continue;
    const kind = options?.kind?.trim();
    resolved.set(scheme, { kind: kind ? kind : undefined });
  }
  return resolved;
}

/** Split a link destination into the reference it names, or `null` for any other link. */
export function readReferenceDestination(
  destination: string,
  schemes: ResolvedReferenceSchemes,
): { scheme: string; id: string } | null {
  const match = DESTINATION_PATTERN.exec(destination);
  if (!match) return null;
  const scheme = match[1]!.toLowerCase();
  const id = match[2]!;
  if (!schemes.has(scheme) || /\s/u.test(id)) return null;
  return { scheme, id };
}

/** Escape a label for `[label]`: every ASCII punctuation character, as CommonMark allows. */
function escapeLabel(value: string): string {
  return value.replace(/[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/gu, '\\$&');
}

/** Escape a destination: the backslash and the characters that end or nest a link destination. */
function escapeDestination(value: string): string {
  return value.replaceAll('\\', '\\\\').replace(/([&()[\]<>|])/gu, '\\$1');
}

/**
 * Whether the host can store this reference: it needs a label on one line and an id with no
 * whitespace, since the stored form has no way to carry either.
 */
export function isStorableReference(reference: EditorReference): boolean {
  return (
    reference.label.length > 0 &&
    !/[\r\n]/u.test(reference.label) &&
    reference.id.length > 0 &&
    !/\s/u.test(reference.id)
  );
}

/** The canonical stored form, `[label](scheme:id)`, of a reference. */
export function serializeReference({ label, scheme, id }: EditorReference): string {
  return `[${escapeLabel(label)}](${escapeDestination(`${scheme}:${id}`)})`;
}

/** The accessible name of a chip: its label, preceded by the kind the host gave the scheme. */
export function referenceAccessibleName(label: string, kind: string | undefined): string {
  return kind ? `${kind} ${label}` : label;
}
