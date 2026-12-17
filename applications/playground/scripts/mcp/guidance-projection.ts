/**
 * The guidance the Cinder MCP server serves, projected from the documents Cinder's authors
 * maintain: the brand book, the interface guide, the markup recipe and core's README. Each topic
 * names the sections of those documents it is made of; its text, its one-line summary, its
 * archetypes and the components it names all come from the documents, so a topic cannot say
 * anything the authored text does not. No sentence of guidance is written here.
 *
 * The projection is pure: it takes the documents' text and the component knowledge, and imports no
 * Node or Bun API. The build runs it (`write-knowledge-assets.ts`) and the Worker serves its result.
 *
 * A heading a topic names that a document no longer has, an archetype bullet the parser cannot
 * read, and a topic that comes out empty are build failures, so a renamed section never ships as
 * guidance that quietly lost its text.
 */

import type { ComponentKnowledge } from './component-knowledge.ts';
import type { GuidanceArchetype, GuidanceSummary, GuidanceTopic } from './guidance-asset.ts';

/** The authored documents the guidance is projected from. */
export type GuidanceDocumentName = 'brand-book' | 'interface-guide' | 'recipe' | 'readme';

export const GUIDANCE_DOCUMENT_NAMES: readonly GuidanceDocumentName[] = [
  'brand-book',
  'interface-guide',
  'recipe',
  'readme',
];

export type GuidanceDocuments = Readonly<Record<GuidanceDocumentName, string>>;

type SourceSection = { readonly document: GuidanceDocumentName; readonly heading: string };

export type TopicDefinition = {
  readonly topic: string;
  /** The sections the topic's text is made of, in order: the first one says what the topic is. */
  readonly sections: readonly SourceSection[];
  /** The section whose bullets are page archetypes, for the one topic that lists them. */
  readonly archetypes?: SourceSection;
};

const section = (document: GuidanceDocumentName, heading: string): SourceSection => ({
  document,
  heading,
});

/**
 * Which sections of which documents each topic is made of. This is the only hand-kept part of the
 * projection, and it holds no guidance: a topic's name and the headings it points at.
 */
export const GUIDANCE_TOPICS: readonly TopicDefinition[] = [
  {
    topic: 'composition',
    sections: [
      section('interface-guide', 'Composing a page'),
      section('brand-book', 'Composition'),
      section('readme', 'Composition'),
    ],
  },
  {
    topic: 'content',
    sections: [section('brand-book', 'Content'), section('readme', 'Content')],
  },
  {
    topic: 'forms',
    sections: [
      section('interface-guide', 'Forms, policy, and confirmation'),
      section('brand-book', 'Rows, controls and actions'),
    ],
  },
  {
    topic: 'overlays',
    sections: [
      section('interface-guide', 'Overlay lifecycle'),
      section('interface-guide', 'Forms, policy, and confirmation'),
    ],
  },
  {
    topic: 'states',
    sections: [
      section('interface-guide', 'Failure and recovery checklist'),
      section('brand-book', 'Focus and states'),
      section('interface-guide', 'Bounded output and previews'),
    ],
  },
  {
    topic: 'theming',
    sections: [
      section('interface-guide', 'Tokens, themes, and motion'),
      section('brand-book', 'Colour'),
      section('brand-book', 'Type'),
      section('brand-book', 'Space, size and shape'),
      section('brand-book', 'Density'),
      section('brand-book', 'Motion'),
    ],
  },
  {
    topic: 'imports',
    sections: [
      section('brand-book', 'Using it'),
      section('interface-guide', 'Installed shell example'),
    ],
  },
  {
    topic: 'page-archetypes',
    sections: [section('brand-book', 'Page archetypes')],
    archetypes: section('brand-book', 'Page archetypes'),
  },
  {
    topic: 'operational-surfaces',
    sections: [
      section('interface-guide', 'Operational surfaces'),
      section('interface-guide', 'Editing and review'),
    ],
  },
  {
    topic: 'markup',
    sections: [
      section('recipe', 'When to use the recipe, and when to mount'),
      section('recipe', 'Rules'),
    ],
  },
];

const FENCE = /^\s*(```|~~~)/u;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/u;
/** A link whose label may hold backticks and one level of brackets. */
const LINK = /\[((?:[^[\]]|\[[^\]]*\])+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/gu;
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/** The text under `heading`: every line up to the next heading of the same or a higher level. */
function sectionLines(documentText: string, source: SourceSection): string[] {
  const lines = documentText.split('\n');
  let inFence = false;
  let start = -1;
  let level = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = HEADING.exec(line);
    if (match === null) continue;
    if (start === -1) {
      if (match[2] === source.heading) {
        start = index + 1;
        level = match[1]!.length;
      }
    } else if (match[1]!.length <= level) {
      return lines.slice(start, index);
    }
  }
  if (start === -1) {
    throw new Error(
      `The ${source.document} document has no "${source.heading}" heading, which a guidance topic is projected from.`,
    );
  }
  return lines.slice(start);
}

/**
 * A section as an agent reads it: the HTML comments gone, and every link that points inside the
 * repository reduced to its label, since a relative path names a file the agent cannot open. A
 * link to an absolute address stays a link. Code fences are copied as they are.
 */
function plainText(lines: readonly string[]): string {
  const output: string[] = [];
  let inFence = false;
  let inComment = false;
  for (const line of lines) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      output.push(line);
      continue;
    }
    if (inFence) {
      output.push(line);
      continue;
    }
    let text = line;
    if (inComment) {
      const end = text.indexOf('-->');
      if (end === -1) continue;
      text = text.slice(end + 3);
      inComment = false;
    }
    text = text.replaceAll(/<!--.*?-->/gu, '');
    const open = text.indexOf('<!--');
    if (open !== -1) {
      text = text.slice(0, open);
      inComment = true;
    }
    output.push(
      text.replaceAll(LINK, (whole, label: string, target: string) =>
        SCHEME.test(target) ? whole : label,
      ),
    );
  }
  return output
    .join('\n')
    .replaceAll(/\n{3,}/gu, '\n\n')
    .trim();
}

const SUMMARY_LIMIT = 240;

/** The first sentence of the first line of prose, which is what a topic says it is. */
function summarize(text: string): string {
  let inFence = false;
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    const trimmed = line.trim();
    if (inFence || trimmed === '' || /^(#|\||<|>|---)/u.test(trimmed)) continue;
    const prose = trimmed
      .replace(/^(?:[-*+]|\d+\.)\s+/u, '')
      .replaceAll(/\*\*|`/gu, '')
      .trim();
    const sentence = /^(.+?[.!?])(?:\s|$)/u.exec(prose)?.[1] ?? prose;
    if (sentence.length <= SUMMARY_LIMIT) return sentence;
    const cut = sentence.slice(0, SUMMARY_LIMIT - 1);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1))}…`;
  }
  throw new Error('A guidance topic has no prose to summarize.');
}

/** The component names a text writes in code: `Name`, `Cinder.Name`, `Name.Part` and `<Name`. */
function namedComponents(text: string): string[] {
  const names: string[] = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    const pattern = inFence
      ? /<([A-Z][A-Za-z0-9]*)[\s/>.]/gu
      : /`(?:Cinder\.)?([A-Z][A-Za-z0-9]*)[^`]*`/gu;
    for (const match of line.matchAll(pattern)) names.push(match[1]!);
  }
  return names;
}

/** The components a text names, by identifier, first mention first. A name two packages share names none. */
function componentIds(text: string, knowledge: ComponentKnowledge): string[] {
  const byExportName = new Map<string, string[]>();
  for (const component of knowledge.components) {
    byExportName.set(component.exportName, [
      ...(byExportName.get(component.exportName) ?? []),
      component.id,
    ]);
  }
  const ids = new Set<string>();
  for (const name of namedComponents(text)) {
    const candidates = byExportName.get(name);
    if (candidates?.length === 1) ids.add(candidates[0]!);
  }
  return [...ids];
}

const ARCHETYPE = /^[-*]\s+\*\*(.+?)\.\*\*\s+(.*)$/u;

/**
 * The archetypes a section lists as `- **Name.** Purpose. Components: ... Focal element: ...`.
 * A bullet that does not read that way fails the build, since the tool states each archetype's
 * parts and cannot state one it did not find.
 */
function archetypesOf(text: string, knowledge: ComponentKnowledge): GuidanceArchetype[] {
  const archetypes: GuidanceArchetype[] = [];
  for (const line of text.split('\n')) {
    const bullet = ARCHETYPE.exec(line);
    if (bullet === null) {
      if (/^[-*]\s/u.test(line)) throw new Error(`An archetype bullet cannot be read: ${line}`);
      continue;
    }
    const [, name, rest] = bullet as unknown as [string, string, string];
    const componentsAt = rest.indexOf('Components:');
    const focalAt = rest.indexOf('Focal element:');
    if (componentsAt === -1 || focalAt === -1 || focalAt < componentsAt) {
      throw new Error(`The archetype "${name}" does not give its Components and Focal element.`);
    }
    archetypes.push({
      name,
      purpose: rest.slice(0, componentsAt).trim(),
      components: componentIds(rest.slice(componentsAt, focalAt), knowledge),
      focalElement: rest.slice(focalAt + 'Focal element:'.length).trim(),
    });
  }
  if (archetypes.length === 0) throw new Error('The page archetypes section lists no archetype.');
  return archetypes;
}

/** One topic, projected from `documents` as `definition` says. */
export function projectTopic(
  definition: TopicDefinition,
  documents: GuidanceDocuments,
  knowledge: ComponentKnowledge,
): GuidanceTopic {
  const bodies = definition.sections.map((source) => ({
    heading: source.heading,
    body: plainText(sectionLines(documents[source.document], source)),
  }));
  for (const { heading, body } of bodies) {
    if (body === '') throw new Error(`The "${heading}" section is empty.`);
  }
  const text = bodies.map(({ heading, body }) => `## ${heading}\n\n${body}`).join('\n\n');
  const archetypes =
    definition.archetypes === undefined
      ? undefined
      : archetypesOf(
          plainText(sectionLines(documents[definition.archetypes.document], definition.archetypes)),
          knowledge,
        );
  const components = new Set([
    ...componentIds(text, knowledge),
    ...(archetypes ?? []).flatMap((archetype) => archetype.components),
  ]);
  return {
    topic: definition.topic,
    summary: summarize(bodies[0]!.body),
    sections: bodies.map(({ heading }) => heading),
    text,
    components: [...components],
    ...(archetypes === undefined ? {} : { archetypes }),
  };
}

/** Every topic, projected from `documents`, in the order `GUIDANCE_TOPICS` lists them. */
export function projectGuidance(
  documents: GuidanceDocuments,
  knowledge: ComponentKnowledge,
): { index: GuidanceSummary[]; topics: GuidanceTopic[] } {
  const topics = GUIDANCE_TOPICS.map((definition) =>
    projectTopic(definition, documents, knowledge),
  );
  return {
    index: topics.map(({ topic, summary }) => ({ topic, summary })),
    topics,
  };
}
