import { describe, expect, it } from 'bun:test';
import { wrap } from 'comlink';
import type { Nodes } from 'hast';
import { fromHtmlIsomorphic as fromHtml } from 'hast-util-from-html-isomorphic';
import { visit } from 'unist-util-visit';
import { renderMarkdownAsync } from './render-async.js';
import { getBaseProcessor, parseMarkdown } from './render-parser.js';
import type { MarkdownWorkerApi } from './render-worker.ts';
import { renderMarkdown, renderMarkdownWithMath } from './render.js';

const keep = { rawHtml: 'words' } as const;
const shownAsSource = { rawHtml: 'source' } as const;

/** Everything a browser would build from `html` except paragraphs, with every attribute value. */
function built(html: string): string[] {
  const found: string[] = [];
  visit(fromHtml(html, { fragment: true }), 'element', (node) => {
    if (node.tagName !== 'p') found.push(`${node.tagName} ${JSON.stringify(node.properties)}`);
  });
  return found;
}

/** The text of `html` with its whitespace as it is. */
function exactText(html: string): string {
  let text = '';
  visit(fromHtml(html, { fragment: true }), 'text', (node) => {
    text += node.value;
  });
  return text;
}

/** The elements and attributes a browser would build from `html`. */
function markup(html: string): { elements: string[]; attributes: string[] } {
  const elements: string[] = [];
  const attributes: string[] = [];
  const tree: Nodes = fromHtml(html, { fragment: true });
  visit(tree, 'element', (node) => {
    elements.push(node.tagName);
    attributes.push(...Object.keys(node.properties));
  });
  return { elements, attributes };
}

/** The text a reader would see. */
function words(html: string): string {
  let text = '';
  visit(fromHtml(html, { fragment: true }), 'text', (node) => {
    text += node.value;
  });
  return text.replace(/\s+/g, ' ').trim();
}

// Each source, and the text it shows when raw HTML keeps its words.
const CASES: readonly (readonly [name: string, source: string, shown: string])[] = [
  ['a block', '<div>Buy milk</div>', 'Buy milk'],
  ['blocks on one line', '<div><p>one</p><p>two</p></div>', 'one two'],
  ['list items', '<ul><li>a</li><li>b</li></ul>', 'a b'],
  ['inline tags and a break', 'a <b>bold</b><br>next', 'a bold next'],
  ['comments', 'a <!-- hidden --> b\n\n<!-- hidden -->', 'a b'],
  ['a doctype, CDATA and an instruction', '<!DOCTYPE html>\n\n<![CDATA[ x ]]>\n\n<?php y ?>', ''],
  ['attributes', '<div title="a>b" onclick="alert(1)">text</div>', 'text'],
  ['entities', '<div>fish &amp; chips &#60;3</div>', 'fish & chips <3'],
  ['a script', '<script>alert(1)</script>', ''],
  ['a style', '<style>p { color: red }</style>after', 'after'],
  ['a script in a block', '<div>\n<script>\nalert(1)\n</script>\nkept\n</div>', 'kept'],
  ['an unclosed script', '<div>before<script>alert(1)', 'before'],
  ['an unclosed element', '<div>word', 'word'],
  ['a tag that never ends', '<div Buy milk', '<div Buy milk'],
  ['an attribute that never ends', '<div>a <b title="Buy milk', 'a <b title="Buy milk'],
  ['a comment that never ends', '<!-- Buy milk\n\nand eggs', '<!-- Buy milk and eggs'],
  ['a tag split across lines', '<div\nclass="a">split\nlines</div>', 'split lines'],
  ['a split inline tag', 'a <b\nclass="c">bold</b> d', 'a bold d'],
  ['a tag split in a quote', '> <div\n> class="a">quoted</div>', 'quoted'],
  ['a list item', '- <div>item</div>\n- two', 'item two'],
  [
    'an unfinished comment that holds a tag',
    '<!-- Buy milk <b>eggs</b>',
    '<!-- Buy milk <b>eggs</b>',
  ],
  ['an unfinished tag that holds a >', '<div title="Buy milk> eggs', '<div title="Buy milk> eggs'],
  ['an unfinished CDATA section', '<![CDATA[ a > b', '<![CDATA[ a > b'],
  ['an unfinished instruction', '<?php echo ">"', '<?php echo ">"'],
  ['an unfinished declaration', '<!X a', '<!X a'],
  ['an unfinished end tag', '<div>Buy</div a="x>"', 'Buy</div a="x>"'],
  ['comment forms', '<div>a<!-->b<!--->c<!-- -- --!>d</ x>e</>f</div>', 'abcdef'],
  ['the shortest instruction', '<div>a<?>b</div>', 'ab'],
  ['a less-than sign', '<div>I <3 you and a < b</div>', 'I <3 you and a < b'],
  [
    'references it does not know',
    '<div>&nope; &amp no &#x1F600;</div>',
    '&nope; &amp no \u{1F600}',
  ],
  [
    'markdown inside a block',
    '<div>**bold** [x](u) http://a.example</div>',
    '**bold** [x](u) http://a.example',
  ],
];

// Sources whose text looks like markup once decoded, or carries something live.
const HOSTILE: readonly string[] = [
  '<div>&lt;script&gt;alert(1)&lt;/script&gt;</div>',
  '<div>&#x3C;img src=x onerror=alert(1)&#x3E;</div>',
  '<div>&amp;lt;b&amp;gt;</div>',
  '<div><scr<b>ipt>alert(1)</scr</b>ipt></div>',
  '<div><img src="x" onerror="alert(1)">t</div>',
  '<a href="javascript:alert(1)">click</a>',
  '<div>[x](javascript:alert(1))</div>',
  '<div><a href="&#106;avascript:alert(1)">x</a></div>',
  '<svg><style><img src=x onerror=alert(1)></style></svg>',
  '<textarea></textarea><img src=x onerror=alert(1)>',
  '<div><img src=x onerror=alert(1)',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<!--><img src=x onerror=alert(1)>-->',
];

describe("rawHtml: 'words'", () => {
  for (const [name, source, shown] of CASES) {
    it(`shows the words of ${name}`, () => {
      expect(words(renderMarkdown(source, keep).html)).toBe(shown);
    });
  }

  it('is not the default, which drops raw HTML', () => {
    for (const [, source] of CASES) {
      expect(renderMarkdown(source)).toEqual(renderMarkdown(source, { rawHtml: 'drop' }));
    }
    expect(renderMarkdown('<div>Buy milk</div>').html).toBe('');
    expect(renderMarkdown('a<br>b').html).toBe('<p>ab</p>');
  });

  it('still reports that markup was removed', () => {
    expect(renderMarkdown('<div>Buy milk</div>', keep).hadUnsafeContent).toBe(true);
    expect(renderMarkdown('Buy milk', keep).hadUnsafeContent).toBe(false);
  });

  it('makes nothing live', () => {
    for (const source of HOSTILE) {
      const { elements, attributes } = markup(renderMarkdown(source, keep).html);

      expect({ source, elements: elements.filter((tag) => tag !== 'p') }).toEqual({
        source,
        elements: [],
      });
      expect({ source, attributes }).toEqual({ source, attributes: [] });
    }
  });

  it('shows the same words with math and in the async renderer', async () => {
    for (const source of ['<div>Buy milk</div>\n\n$x$', '<div>Buy milk</div>']) {
      for (const render of [renderMarkdownWithMath, renderMarkdownAsync]) {
        const { html } = await render(source, keep);
        expect(html).toContain('<p>Buy milk</p>');
      }
    }
  });

  it('shows the same words when the document has math', async () => {
    const sources = [
      ...CASES.map(([, source]) => source),
      ...HOSTILE,
      '<div>Lunch cost $5</div>',
      '<div>\\$5 and $6</div>',
      '> <div>\n> $5 or \\$6\n> or $7</div>',
      'Costs <b title="$1">$5</b> <!-- $2',
      '- <div>$5</div>\n\n| a |\n| - |\n| <b>$5</b><br>$6 |',
    ];
    for (const source of sources) {
      const plain = renderMarkdown(source, keep).html;
      for (const render of [renderMarkdownWithMath, renderMarkdownAsync]) {
        // The formula comes first: unfinished markup swallows what follows it.
        const { html } = await render(`$x$\n\n${source}`, keep);
        // Everything but the added formula.
        const shown = words(html.slice(html.indexOf('</p>') + 4));
        expect({ source, shown }).toEqual({ source, shown: words(plain) });
      }
    }
  });

  it('works with suppressRemoteImages', () => {
    const source =
      '<div>keep <img src="https://remote.example/a.png" alt="x"></div>\n\n![alt](https://remote.example/b.png)';
    const { html } = renderMarkdown(source, { ...keep, suppressRemoteImages: true });

    expect(words(html)).toBe('keep alt');
    expect(html).not.toContain('remote.example');
  });

  it('keeps the words across the worker boundary', async () => {
    const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' });
    try {
      const renderer = wrap<MarkdownWorkerApi>(worker);
      const { html } = await renderer.renderMarkdown(
        '<div>Buy milk<script>alert(1)</script></div>\n\n![a](https://remote.example/a.png)',
        { ...keep, suppressRemoteImages: true },
      );
      expect(words(html)).toBe('Buy milk a');
      expect(markup(html).elements).toEqual(['p', 'p']);
      // The worker parses inside the nesting limit too (COR-3575).
      const nested = await renderer.renderMarkdown(`${'> '.repeat(64)}word`);
      expect(nested.html.split('<blockquote>')).toHaveLength(33);
    } finally {
      worker.terminate();
    }
  });
});

// Each source, and the exact HTML it renders to when raw HTML is shown as typed.
const AS_TYPED: readonly (readonly [name: string, source: string, html: string])[] = [
  ['a block', '<div>Buy milk</div>', '<p class="cinder-raw-html">&lt;div>Buy milk&lt;/div></p>'],
  ['inline tags', 'a <b>bold</b> c', '<p>a &lt;b>bold&lt;/b> c</p>'],
  ['Markdown between inline tags', '<b>**x**</b>', '<p>&lt;b><strong>x</strong>&lt;/b></p>'],
  ['a comment', '<!-- hidden -->', '<p class="cinder-raw-html">&lt;!-- hidden --></p>'],
  [
    'a script',
    '<script>alert(1)</script>',
    '<p class="cinder-raw-html">&lt;script>alert(1)&lt;/script></p>',
  ],
  [
    'a style',
    '<style>p { color: red }</style>',
    '<p class="cinder-raw-html">&lt;style>p { color: red }&lt;/style></p>',
  ],
  ['a doctype', '<!DOCTYPE html>', '<p class="cinder-raw-html">&lt;!DOCTYPE html></p>'],
  ['CDATA', '<![CDATA[ x ]]>', '<p class="cinder-raw-html">&lt;![CDATA[ x ]]></p>'],
  ['an instruction', '<?php y ?>', '<p class="cinder-raw-html">&lt;?php y ?></p>'],
  [
    'attributes and references',
    '<div title="a>b" onclick="alert(1)">&amp; &lt;</div>',
    '<p class="cinder-raw-html">&lt;div title="a>b" onclick="alert(1)">&amp;amp; &amp;lt;&lt;/div></p>',
  ],
  [
    'spaces and tabs at both ends of lines',
    '<div>  \n    four  \n\ttab\t\n</div>',
    '<p class="cinder-raw-html">&lt;div>  \n    four  \n\ttab\t\n&lt;/div></p>',
  ],
  [
    'Windows line endings',
    '<div>\r\n  a\r\n</div>',
    '<p class="cinder-raw-html">&lt;div>\n  a\n&lt;/div></p>',
  ],
  // A paragraph's continuation lines lose their indent before any node is made.
  ['a tag split across lines', 'a <b\n  class="c">d', '<p>a &lt;b\nclass="c">d</p>'],
  [
    'a block in a quote',
    '> <div>\n>   a\n> </div>',
    '<blockquote>\n<p class="cinder-raw-html">&lt;div>\n  a\n&lt;/div></p>\n</blockquote>',
  ],
  [
    'a block in a list',
    '- <div>\n    a\n  </div>',
    '<ul>\n<li>&lt;div>\n  a\n&lt;/div></li>\n</ul>',
  ],
  [
    'a dollar sign in a block',
    '<div>\\$5</div>',
    '<p class="cinder-raw-html">&lt;div>\\$5&lt;/div></p>',
  ],
];

describe("rawHtml: 'source'", () => {
  for (const [name, source, html] of AS_TYPED) {
    it(`shows ${name} as typed`, () => {
      expect(renderMarkdown(source, shownAsSource).html).toBe(html);
    });
  }

  it('shows every piece of raw HTML in every fixture', () => {
    for (const source of [...CASES.map(([, written]) => written), ...HOSTILE]) {
      const shown = exactText(renderMarkdown(source, shownAsSource).html);
      const pieces: string[] = [];
      visit(parseMarkdown(getBaseProcessor(), source), 'html', (node) => {
        pieces.push(node.value);
      });
      for (const piece of pieces) expect(shown).toContain(piece);
    }
  });

  it('builds nothing from raw HTML', () => {
    for (const source of [...CASES.map(([, written]) => written), ...HOSTILE]) {
      const { html } = renderMarkdown(source, shownAsSource);
      expect({ source, built: built(html) }).toEqual({
        source,
        built: built(renderMarkdown(source).html),
      });
    }
  });

  it('reports no unsafe content for raw HTML alone', () => {
    for (const source of HOSTILE) {
      expect(renderMarkdown(source, shownAsSource).hadUnsafeContent).toBe(false);
    }
    const unsafe = '<div>a</div>\n\n[x](javascript:alert(1))';
    expect(renderMarkdown(unsafe, shownAsSource).hadUnsafeContent).toBe(true);
  });

  it('shows the same text with math and in the async renderer', async () => {
    const sources = [
      ...AS_TYPED.map(([, source]) => source),
      ...HOSTILE,
      '<div>Lunch cost $5</div>',
      '> <div>\n> $5 or \\$6\n> or $7</div>',
      'Costs <b title="$1">\\$5</b> <!-- $2 -->',
    ];
    for (const source of sources) {
      const plain = renderMarkdown(source, shownAsSource).html;
      for (const render of [renderMarkdownWithMath, renderMarkdownAsync]) {
        const { html } = await render(`$x$\n\n${source}`, shownAsSource);
        // Everything but the added formula.
        expect({ source, shown: html.slice(html.indexOf('</p>') + 5) }).toEqual({
          source,
          shown: plain,
        });
      }
    }
  });

  it('works with suppressRemoteImages', () => {
    const source =
      '<img src="https://remote.example/a.png">\n\n![alt](https://remote.example/b.png)';
    const { html } = renderMarkdown(source, { ...shownAsSource, suppressRemoteImages: true });

    // The one attribute is the renderer's own class.
    expect(markup(html)).toEqual({ elements: ['p', 'p'], attributes: ['className'] });
    expect(exactText(html)).toBe('<img src="https://remote.example/a.png">\nalt');
  });

  it('keeps the source across the worker boundary', async () => {
    const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' });
    try {
      const renderer = wrap<MarkdownWorkerApi>(worker);
      const { html } = await renderer.renderMarkdown('<div>Buy milk</div>', shownAsSource);
      expect(html).toBe('<p class="cinder-raw-html">&lt;div>Buy milk&lt;/div></p>');
    } finally {
      worker.terminate();
    }
  });
});
