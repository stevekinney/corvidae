/// <reference lib="dom" />
import { describe, expect, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createRawSnippet } from 'svelte';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: FormSection } =
  await import('../../../../form-section/src/components/form-section/form-section.svelte');

const formSectionStyles = readFileSync(
  new URL('../../../../form-section/src/components/form-section/form-section.css', import.meta.url),
  'utf8',
);

const emptySnippet = createRawSnippet(() => ({
  render: () => `<span></span>`,
  setup: () => {},
}));

describe('FormSection rendering — section (default)', () => {
  test('renders <section> element by default', () => {
    const { container } = render(FormSection, {
      props: { children: emptySnippet },
    });
    expect(container.querySelector('section')).not.toBeNull();
    expect(container.querySelector('fieldset')).toBeNull();
  });

  test('renders <h2> by default when heading is provided', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Personal Info', children: emptySnippet },
    });
    const heading = container.querySelector('h2');
    expect(heading).not.toBeNull();
    expect(heading?.textContent?.trim()).toBe('Personal Info');
  });

  test('renders <h3> when headingLevel=3', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Section', headingLevel: 3, children: emptySnippet },
    });
    expect(container.querySelector('h3')).not.toBeNull();
    expect(container.querySelector('h2')).toBeNull();
  });

  test('renders <h4> when headingLevel=4', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Section', headingLevel: 4, children: emptySnippet },
    });
    expect(container.querySelector('h4')).not.toBeNull();
  });

  test('renders <h5> when headingLevel=5', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Section', headingLevel: 5, children: emptySnippet },
    });
    expect(container.querySelector('h5')).not.toBeNull();
  });

  test('renders <h6> when headingLevel=6', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Section', headingLevel: 6, children: emptySnippet },
    });
    expect(container.querySelector('h6')).not.toBeNull();
  });

  test('does not render heading element when heading is omitted', () => {
    const { container } = render(FormSection, {
      props: { children: emptySnippet },
    });
    // no h2-h6 elements
    for (let i = 2; i <= 6; i++) {
      expect(container.querySelector(`h${i}`)).toBeNull();
    }
  });

  test('renders description <p> when description is provided', () => {
    const { container } = render(FormSection, {
      props: { description: 'Fill in your details.', children: emptySnippet },
    });
    const descEl = container.querySelector('.cinder-form-section__description');
    expect(descEl).not.toBeNull();
    expect(descEl?.textContent).toContain('Fill in your details.');
  });

  test('descriptionContent draws markup in the same description paragraph, in place of description', () => {
    const richDescription = createRawSnippet(() => ({
      render: () => '<span>Add this to an <code>.mcp.json</code> file.</span>',
    }));
    const { container } = render(FormSection, {
      props: {
        description: 'Plain words.',
        descriptionContent: richDescription,
        children: emptySnippet,
      },
    });
    const paragraphs = container.querySelectorAll('.cinder-form-section__description');
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]?.tagName).toBe('P');
    expect(paragraphs[0]?.querySelector('code')?.textContent).toBe('.mcp.json');
    expect(paragraphs[0]?.textContent).not.toContain('Plain words.');
    expect(formSectionStyles).toMatch(
      /\.cinder-form-section__description code \{[^}]*font-family: var\(--cinder-font-mono\);/,
    );
  });

  test('descriptionContent also draws inside a fieldset', () => {
    const richDescription = createRawSnippet(() => ({
      render: () => '<span>Use <code>--now</code>.</span>',
    }));
    const { container } = render(FormSection, {
      props: {
        as: 'fieldset',
        heading: 'Group',
        descriptionContent: richDescription,
        children: emptySnippet,
      },
    });
    expect(
      container.querySelector('fieldset .cinder-form-section__description code')?.textContent,
    ).toBe('--now');
  });

  test('does not render description element when description is omitted', () => {
    const { container } = render(FormSection, {
      props: { children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section__description')).toBeNull();
  });

  test('data-columns attribute matches columns prop (default 2)', () => {
    const { container } = render(FormSection, {
      props: { children: emptySnippet },
    });
    const section = container.querySelector('.cinder-form-section');
    expect(section?.getAttribute('data-columns')).toBe('2');
  });

  test('data-columns="1" when columns=1', () => {
    const { container } = render(FormSection, {
      props: { columns: 1, children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section')?.getAttribute('data-columns')).toBe('1');
  });

  test('marks a loose field gap on the section', () => {
    const { container } = render(FormSection, {
      props: { gap: 'loose', children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section')?.getAttribute('data-gap')).toBe('loose');
    expect(formSectionStyles).toContain(".cinder-form-section[data-gap='loose']");
  });

  test('data-columns="3" when columns=3', () => {
    const { container } = render(FormSection, {
      props: { columns: 3, children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section')?.getAttribute('data-columns')).toBe('3');
  });

  test('data-columns="4" when columns=4', () => {
    const { container } = render(FormSection, {
      props: { columns: 4, children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section')?.getAttribute('data-columns')).toBe('4');
  });

  test('grid wrapper element exists with class cinder-form-section__grid', () => {
    const { container } = render(FormSection, {
      props: { children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section__grid')).not.toBeNull();
  });

  test('applies additional class to root element', () => {
    const { container } = render(FormSection, {
      props: { class: 'custom-section', children: emptySnippet },
    });
    const root = container.querySelector('.cinder-form-section');
    expect(root?.classList.contains('custom-section')).toBe(true);
  });

  test('does not ship an undocumented span utility', () => {
    expect(formSectionStyles).not.toContain('.cinder-form-section__span-2');
  });
});

describe('FormSection rendering — fieldset', () => {
  test('renders <fieldset> when as="fieldset"', () => {
    const { container } = render(FormSection, {
      props: { as: 'fieldset', heading: 'Contact', children: emptySnippet },
    });
    expect(container.querySelector('fieldset')).not.toBeNull();
    expect(container.querySelector('section')).toBeNull();
  });

  test('renders <legend> with heading text when as="fieldset"', () => {
    const { container } = render(FormSection, {
      props: { as: 'fieldset', heading: 'Contact Details', children: emptySnippet },
    });
    const legend = container.querySelector('legend');
    expect(legend).not.toBeNull();
    expect(legend?.textContent?.trim()).toBe('Contact Details');
  });

  test('does not render h2-h6 elements in fieldset mode', () => {
    const { container } = render(FormSection, {
      props: { as: 'fieldset', heading: 'Group', children: emptySnippet },
    });
    for (let i = 2; i <= 6; i++) {
      expect(container.querySelector(`h${i}`)).toBeNull();
    }
  });

  test('grid wrapper exists inside fieldset', () => {
    const { container } = render(FormSection, {
      props: { as: 'fieldset', heading: 'Group', children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section__grid')).not.toBeNull();
  });

  test('renders description <p> inside fieldset when description is provided', () => {
    const { container } = render(FormSection, {
      props: {
        as: 'fieldset',
        heading: 'Group',
        description: 'Group description.',
        children: emptySnippet,
      },
    });
    const descEl = container.querySelector('.cinder-form-section__description');
    expect(descEl).not.toBeNull();
    expect(descEl?.textContent).toContain('Group description.');
  });

  test('data-columns default is "2" in fieldset mode', () => {
    const { container } = render(FormSection, {
      props: { as: 'fieldset', heading: 'Group', children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section')?.getAttribute('data-columns')).toBe('2');
  });
});

describe('FormSection dev warnings', () => {
  test('as="fieldset" without heading fires console.warn', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const props = {
        as: 'fieldset' as const,
        heading: 'Required heading',
        children: emptySnippet,
      };
      Reflect.deleteProperty(props, 'heading');
      render(FormSection, { props });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain('heading');
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('as="fieldset" with heading does not fire console.warn', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(FormSection, {
        props: { as: 'fieldset', heading: 'My Group', children: emptySnippet },
      });
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('as="section" without heading does not fire console.warn', () => {
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      render(FormSection, {
        props: { children: emptySnippet },
      });
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe('FormSection meta (rows 43b, 43c)', () => {
  test('a section heading carries its note on the same row, outside the heading', () => {
    const { container } = render(FormSection, {
      props: {
        heading: 'Reference documents',
        meta: 'Read with every chat',
        children: emptySnippet,
      },
    });
    const heading = container.querySelector('h2');
    const meta = container.querySelector('.cinder-form-section__meta');
    expect(heading?.textContent?.trim()).toBe('Reference documents');
    expect(meta?.textContent).toBe('Read with every chat');
    expect(heading?.parentElement).toBe(meta?.parentElement);
    expect(heading?.parentElement?.className).toBe('cinder-form-section__title');
    expect(container.querySelector('.cinder-form-section')?.hasAttribute('data-meta-align')).toBe(
      false,
    );
  });

  test('a fieldset puts the note inside its legend after the heading text', () => {
    const { container } = render(FormSection, {
      props: { as: 'fieldset', heading: 'Documents', meta: '3 of 9', children: emptySnippet },
    });
    const legend = container.querySelector('legend');
    expect(legend?.querySelector('.cinder-form-section__meta')?.textContent).toBe('3 of 9');
    expect(legend?.textContent).toBe('Documents3 of 9');
  });

  test('an end-aligned section note marks its title for the trailing layout', () => {
    const { container } = render(FormSection, {
      props: {
        heading: 'Instructions',
        meta: 'Markdown, 41 words',
        metaAlign: 'end',
        children: emptySnippet,
      },
    });
    expect(container.querySelector('.cinder-form-section')?.getAttribute('data-meta-align')).toBe(
      'end',
    );
    expect(formSectionStyles).toMatch(
      /\[data-meta-align='end'\][\s\S]*?\.cinder-form-section__meta[\s\S]*?margin-inline-start: auto;/,
    );
  });

  test('without meta the markup is unchanged', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Account', children: emptySnippet },
    });
    expect(container.querySelector('.cinder-form-section__title')).toBeNull();
    expect(container.querySelector('.cinder-form-section__meta')).toBeNull();
  });
});

const twoRows = createRawSnippet(() => ({
  render: () => `<div><p>One</p><p>Two</p></div>`,
  setup: () => {},
}));

describe('FormSection grouped', () => {
  test('draws the children as one bordered card in a single column', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Runs', grouped: true, children: twoRows },
    });
    const section = container.querySelector('.cinder-form-section');
    expect(section?.getAttribute('data-grouped')).toBe('true');
    expect(section?.getAttribute('data-columns')).toBe('1');
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('Runs');
    expect(container.querySelectorAll('.cinder-form-section__grid > *')).toHaveLength(1);
  });

  test('is not grouped unless asked', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Runs', children: twoRows },
    });
    const section = container.querySelector('.cinder-form-section');
    expect(section?.hasAttribute('data-grouped')).toBe(false);
    expect(section?.getAttribute('data-columns')).toBe('2');
  });

  test('exposes the opt-in muted structural border only for grouped cards', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Runs', grouped: true, borderTone: 'muted', children: twoRows },
    });
    expect(
      container.querySelector('.cinder-form-section')?.getAttribute('data-cinder-border-tone'),
    ).toBe('muted');
    expect(formSectionStyles).toMatch(
      /\[data-grouped='true'\]\[data-cinder-border-tone='muted'\][\s\S]*?border: var\(--cinder-border-width\) solid var\(--cinder-border-muted\);/,
    );
    expect(formSectionStyles).toMatch(
      /@media \(forced-colors: active\) \{[\s\S]*?\[data-grouped='true'\][\s\S]*?border: 1px solid CanvasText;/,
    );
    expect(formSectionStyles).toMatch(
      /@media \(forced-colors: active\) \{[\s\S]*?\[data-grouped='true'\]\[data-cinder-border-tone='muted'\][\s\S]*?border: 1px solid CanvasText;/,
    );
  });
});

describe('FormSection with no children', () => {
  test('draws its heading and description and no empty card', () => {
    const { container } = render(FormSection, {
      props: { heading: 'Models', description: 'Every model.', grouped: true },
    });
    expect(container.querySelector('h2')?.textContent?.trim()).toBe('Models');
    expect(container.querySelector('.cinder-form-section__description')?.textContent).toBe(
      'Every model.',
    );
    expect(container.querySelector('.cinder-form-section__grid')).toBeNull();
  });
});

describe('FormSection heading spacing', () => {
  test('a heading that leads straight into the fields gets the same gap a description does', () => {
    expect(formSectionStyles).toMatch(
      /\.cinder-form-section__heading:has\(\+ \.cinder-form-section__grid\)[^{]*\{\s*margin-block-end: var\(--cinder-space-3\);/,
    );
  });

  test('the responsive grid example no longer shows a resize grip or a dashed frame', () => {
    const example = readFileSync(
      new URL(
        '../../../../examples/src/components/form-section/examples/responsive-grid.example.svelte',
        import.meta.url,
      ),
      'utf8',
    );
    expect(example).not.toContain('resize:');
    expect(example).not.toContain('dashed');
  });
});

describe('FormSection orphan field', () => {
  test('a last field alone on its row spans the row in the two and three column states', () => {
    expect(formSectionStyles).toMatch(
      /\(min-width: 40rem\) \{[^@]*> :last-child:nth-child\(odd\) \{\s*grid-column: 1 \/ -1;/,
    );
    expect(formSectionStyles).toMatch(
      /> :last-child:nth-child\(3n \+ 1\) \{\s*grid-column: 1 \/ -1;/,
    );
    expect(formSectionStyles).toMatch(
      /> :last-child:nth-child\(3n \+ 2\) \{\s*grid-column: span 2;/,
    );
  });
});

describe('FormSection reading width', () => {
  test('a section is capped at a reading width with no specificity, so short fields never span a wide page', () => {
    expect(formSectionStyles).toMatch(
      /:where\(\.cinder-form-section\) \{\s*max-inline-size: 48rem;/,
    );
  });
});
