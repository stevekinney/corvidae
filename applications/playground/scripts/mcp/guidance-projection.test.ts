import { describe, expect, test } from 'bun:test';

import { ComponentKnowledge } from './component-knowledge.ts';
import { componentKnowledge } from './component-packages.ts';
import {
  GUIDANCE_TOPICS,
  projectGuidance,
  projectTopic,
  type GuidanceDocuments,
  type TopicDefinition,
} from './guidance-projection.ts';

const component = (id: string, exportName: string) => ({
  id,
  name: exportName,
  exportName,
  import: '@example/one',
  category: 'action',
  status: 'stable',
  purpose: `The ${exportName}.`,
  tags: [],
  useWhen: [],
  avoidWhen: [],
  related: [],
  hasExamples: false,
  hasConstraints: false,
});

const knowledge = new ComponentKnowledge([
  {
    name: '@example/one',
    manifest: {
      overlapFamilies: {},
      components: [
        component('section', 'Section'),
        component('data-list', 'DataList'),
        component('spotlight', 'Spotlight'),
      ],
    },
  },
]);

const documents: GuidanceDocuments = {
  'brand-book': [
    '# Brand book',
    '',
    '## Composition',
    '',
    'Pick one focal element. See [the guide](./guide.md#top) and [the site](https://example.com/a).',
    '',
    '<!-- a note for the authors -->',
    '',
    '```svelte',
    '<Section>[kept](../kept.md)</Section>',
    '```',
    '',
    '### Surface',
    '',
    '- Use `Section` and `Cinder.DataList.Row`.',
    '',
    '## Page archetypes',
    '',
    'A page is one of these two.',
    '',
    '- **Focus list.** A short list of things. Components: `Section`, `DataList` with rows, and one `Spotlight`. Focal element: the first row.',
    '- **Browse.** Finding records. Components: `Section`. Focal element: the record being read.',
    '',
    '## Empty section',
    '',
    '## After',
    '',
    'Text.',
  ].join('\n'),
  'interface-guide': '# Guide\n\n## Only\n\nA sentence. Another.\n',
  recipe: '# Recipe\n',
  readme: '# Readme\n',
};

const composition: TopicDefinition = {
  topic: 'composition',
  sections: [{ document: 'brand-book', heading: 'Composition' }],
};

describe('projectTopic', () => {
  test('takes a section with its subsections, up to the next heading of its own level', () => {
    const topic = projectTopic(composition, documents, knowledge);
    expect(topic.sections).toEqual(['Composition']);
    expect(topic.text).toContain('### Surface');
    expect(topic.text).not.toContain('A page is one of these two');
  });

  test('reduces a link inside the repository to its label and keeps an absolute link', () => {
    const { text } = projectTopic(composition, documents, knowledge);
    expect(text).toContain('See the guide and [the site](https://example.com/a).');
    expect(text).not.toContain('./guide.md');
  });

  test('drops an HTML comment and copies a code fence as it is', () => {
    const { text } = projectTopic(composition, documents, knowledge);
    expect(text).not.toContain('a note for the authors');
    expect(text).toContain('<Section>[kept](../kept.md)</Section>');
  });

  test('summarizes with the first sentence of the first section', () => {
    expect(projectTopic(composition, documents, knowledge).summary).toBe('Pick one focal element.');
  });

  test('names the components its text mentions by identifier, in order of mention', () => {
    const { components } = projectTopic(composition, documents, knowledge);
    expect(components).toEqual(['section', 'data-list']);
  });

  test('reads each archetype’s name, purpose, components and focal element', () => {
    const { archetypes, components } = projectTopic(
      {
        topic: 'page-archetypes',
        sections: [{ document: 'brand-book', heading: 'Page archetypes' }],
        archetypes: { document: 'brand-book', heading: 'Page archetypes' },
      },
      documents,
      knowledge,
    );
    expect(archetypes).toEqual([
      {
        name: 'Focus list',
        purpose: 'A short list of things.',
        components: ['section', 'data-list', 'spotlight'],
        focalElement: 'the first row.',
      },
      {
        name: 'Browse',
        purpose: 'Finding records.',
        components: ['section'],
        focalElement: 'the record being read.',
      },
    ]);
    expect(components).toEqual(['section', 'data-list', 'spotlight']);
  });

  test('fails when a heading it names is gone, naming the heading', () => {
    expect(() =>
      projectTopic(
        { topic: 'x', sections: [{ document: 'brand-book', heading: 'Renamed' }] },
        documents,
        knowledge,
      ),
    ).toThrow('no "Renamed" heading');
  });

  test('fails on an empty section', () => {
    expect(() =>
      projectTopic(
        { topic: 'x', sections: [{ document: 'brand-book', heading: 'Empty section' }] },
        documents,
        knowledge,
      ),
    ).toThrow('"Empty section" section is empty');
  });

  test('fails on an archetype bullet it cannot read', () => {
    const broken = {
      ...documents,
      'brand-book': '## Page archetypes\n\n- **Flow.** One task. Components: `Section`.\n',
    };
    expect(() =>
      projectTopic(
        {
          topic: 'x',
          sections: [{ document: 'brand-book', heading: 'Page archetypes' }],
          archetypes: { document: 'brand-book', heading: 'Page archetypes' },
        },
        broken,
        knowledge,
      ),
    ).toThrow('does not give its Components and Focal element');
  });
});

describe('the shipped documents', () => {
  // The topics point at sections of the real documents, which the build reads by package export.
  test('every topic projects, and the text of each is the documents’ own', async () => {
    const { readGuidanceDocuments } = await import('./write-knowledge-assets.ts');
    const real = await readGuidanceDocuments();
    const { index, topics } = projectGuidance(real, componentKnowledge());
    expect(index.map((entry) => entry.topic)).toEqual(GUIDANCE_TOPICS.map((entry) => entry.topic));
    for (const topic of topics) {
      expect(topic.text).not.toMatch(/\]\((\.\.?\/|[a-z-]+\.md)/u);
      expect(topic.text).not.toContain('<!--');
      expect(topic.summary.length).toBeGreaterThan(0);
    }
    const archetypes = topics.find((entry) => entry.topic === 'page-archetypes')?.archetypes ?? [];
    expect(archetypes.length).toBeGreaterThanOrEqual(8);
    for (const archetype of archetypes) expect(archetype.components.length).toBeGreaterThan(0);
  });
});
