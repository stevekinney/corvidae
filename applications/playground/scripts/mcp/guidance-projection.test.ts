import {
  ARCHETYPES_DIRECTORY,
  GUIDANCE_DOCUMENT_PATHS,
} from '@lostgradient/component-tooling/scripts/generate-guidance.ts';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ComponentKnowledge } from './component-knowledge.ts';
import { componentKnowledge } from './component-packages.ts';
import {
  GUIDANCE_TOPICS,
  projectGuidance,
  projectTopic,
  type GuidanceDocuments,
  type TopicDefinition,
} from './guidance-projection.ts';
import { readArchetypeSources, readGuidanceDocuments } from './write-knowledge-assets.ts';

test('a fresh guidance consumer reads saved documents and archetypes without metadata generation', async () => {
  const scratch = join(import.meta.dir, '../../../../tmp/chef/cinder-g');
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, 'guidance-'));
  try {
    for (const path of Object.values(GUIDANCE_DOCUMENT_PATHS)) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'Before');
    }
    const page = join(root, ARCHETYPES_DIRECTORY, 'browse.html');
    mkdirSync(dirname(page), { recursive: true });
    writeFileSync(page, '<p>Before</p>');
    const first = await readGuidanceDocuments(root);
    writeFileSync(join(root, GUIDANCE_DOCUMENT_PATHS['brand-book']), 'After');
    writeFileSync(page, '<p>After</p>');
    expect(first['brand-book']).toBe('Before');
    const updatedGuidance = await readGuidanceDocuments(root);
    const updatedArchetypes = await readArchetypeSources(root);
    expect(updatedGuidance['brand-book']).toBe('After');
    expect(updatedArchetypes['browse.html']).toBe('<p>After</p>');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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

  describe('an archetype page the brand book has no bullet for', () => {
    const definition: TopicDefinition = {
      topic: 'page-archetypes',
      sections: [{ document: 'brand-book', heading: 'Page archetypes' }],
      archetypes: { document: 'brand-book', heading: 'Page archetypes' },
    };
    const withBullet = {
      ...documents,
      'brand-book':
        '## Page archetypes\n\n- **Focus list.** A short list. Components: `Section`. Focal element: the first row.\n',
    };
    const page = (title: string, subtitle: string, body: string): string =>
      `<!-- @dsCard group="Page archetypes" height=640 subtitle="${subtitle}" -->\n<title>${title} archetype</title>\n${body}`;

    test('is read from its own page: name, purpose and the components its classes name', () => {
      const { archetypes, components } = projectTopic(definition, withBullet, knowledge, {
        'form.html': page(
          'Form',
          'Form: one column of fields.',
          '<main class="arch"><section class="cinder-section cinder-section__title cinder-_private"></section><div class="cinder-data-list"></div><p class="cinder-not-a-component"></p></main>',
        ),
        'focus-list.html': page('Focus list', 'Focus list: covered by the bullet.', ''),
      });
      expect(archetypes).toEqual([
        {
          name: 'Focus list',
          purpose: 'A short list.',
          components: ['section'],
          focalElement: 'the first row.',
        },
        { name: 'Form', purpose: 'One column of fields.', components: ['section', 'data-list'] },
      ]);
      expect(components).toEqual(['section', 'data-list']);
    });

    test('is covered by a bullet whose name begins with its own', () => {
      const bullet = {
        ...documents,
        'brand-book':
          '## Page archetypes\n\n- **Detail with inspector.** One record. Components: `Section`. Focal element: the title.\n',
      };
      const { archetypes } = projectTopic(definition, bullet, knowledge, {
        'detail.html': page('Detail', 'Detail: one record.', ''),
      });
      expect(archetypes?.map((archetype) => archetype.name)).toEqual(['Detail with inspector']);
    });

    test('fails on a page with no title or no card subtitle', () => {
      expect(() =>
        projectTopic(definition, withBullet, knowledge, { 'map.html': '<p>No title.</p>' }),
      ).toThrow('map.html gives no title or no card subtitle');
    });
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
  // The topics point at sections of the real authored documents.
  test('every topic projects, and the text of each is the documents’ own', async () => {
    const real = await readGuidanceDocuments();
    const pages = await readArchetypeSources();
    const { index, topics } = projectGuidance(real, componentKnowledge(), pages);
    expect(index.map((entry) => entry.topic)).toEqual(GUIDANCE_TOPICS.map((entry) => entry.topic));
    for (const topic of topics) {
      expect(topic.text).not.toMatch(/\]\((\.\.?\/|[a-z-]+\.md)/u);
      expect(topic.text).not.toContain('<!--');
      expect(topic.summary.length).toBeGreaterThan(0);
    }
    const archetypes = topics.find((entry) => entry.topic === 'page-archetypes')?.archetypes ?? [];
    // Every page Cinder ships is an archetype: the brand book's bullets, and the pages it has none for.
    expect(Object.keys(pages)).toHaveLength(11);
    expect(archetypes).toHaveLength(Object.keys(pages).length);
    expect(archetypes.map((archetype) => archetype.name)).toEqual(
      expect.arrayContaining(['Form', 'Map', 'Record']),
    );
    for (const archetype of archetypes) expect(archetype.components.length).toBeGreaterThan(0);
    for (const name of ['Form', 'Map', 'Record']) {
      const archetype = archetypes.find((entry) => entry.name === name);
      expect(archetype?.purpose).not.toBe('');
      // The page holds no focal element, and none is made up.
      expect(archetype?.focalElement).toBeUndefined();
    }
  });
});
