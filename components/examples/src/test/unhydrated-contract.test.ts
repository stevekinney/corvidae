/// <reference lib="dom" />
/**
 * The judging behind the unhydrated-page contract (COR-3480), on small sources and HTML: what it
 * expects of an example, what it reports, and that an exemption covers only what it names. The
 * contract itself runs on every example in `unhydrated-contract.integration.test.ts`.
 */

import { describe, expect, test } from 'bun:test';

import {
  compareExemptions,
  instrumentExample,
  judgeDocument,
  judgeServerRender,
  type ContractComponent,
  type RenderedExample,
} from '../../browser/fixture-support/scripts/unhydrated-contract.ts';

function component(
  id: string,
  facts: Partial<ContractComponent> = {},
): [string, ContractComponent] {
  return [
    id,
    {
      id,
      takesFieldName: false,
      takesFormAttributes: false,
      takesChildren: false,
      otherPackage: false,
      drawnClasses: [],
      exemptions: [],
      ...facts,
    },
  ];
}

const components = new Map([
  component('accordion'),
  component('accordion-item'),
  component('number-input', { takesFieldName: true }),
  component('newsletter-signup'),
  component('form', { takesFormAttributes: true }),
]);

const SOURCE = `<script lang="ts">
  import { Accordion, Form, NumberInput } from '@lostgradient/cinder';
  let open = $state(false);
</script>

<Accordion>
  <Accordion.Item id="a" title="One">First answer.</Accordion.Item>
  <Accordion.Item id="b" title="Two" lazy>Lazy answer.</Accordion.Item>
  {#if open}<Accordion.Item id="c" title="Three">Conditional answer.</Accordion.Item>{/if}
  {#snippet footer()}<span>Footer words</span>{/snippet}
</Accordion>
<Form><NumberInput id="n" label="Seats" /></Form>`;

const instrumented = instrumentExample(SOURCE, components);

/** Judges `html` as the server's render of the example, its field named `seats`. */
function judge(html: string) {
  const rendered: RenderedExample = {
    component: 'accordion',
    path: '/repository/accordion/examples/basic.example.svelte',
    sourcePath: '/repository/accordion/examples/basic.example.svelte',
    ...instrumented,
    html,
    records: instrumented.fields.map(({ nameKey }) => [nameKey, 'seats']),
    messages: [],
  };
  return judgeServerRender(rendered, components, (body) =>
    new DOMParser().parseFromString(`<!doctype html><body>${body}</body>`, 'text/html'),
  ).map(({ component: id, rule }) => `${id}: ${rule}`);
}

const passed = instrumented.texts[0]!.marker;
const CONTROL = '<input type="text" name="seats">';

describe('what an example passes', () => {
  test('is its literal default children, not what is lazy, conditional or in a named snippet', () => {
    expect(instrumented.texts.map(({ text, chain }) => [text, chain.join(' ')])).toEqual([
      ['First answer.', 'accordion accordion-item'],
    ]);
  });

  test('names a field the example leaves unnamed, and marks the form the caller owns', () => {
    expect(instrumented.fields).toHaveLength(1);
    expect(instrumented.source).toContain(
      "name={globalThis.__serverProbe(0, 'unhydrated-field-0')}",
    );
    expect(instrumented.source).toContain('<Form data-caller-form="">');
  });
});

describe('a SegmentedControl', () => {
  const segmented = new Map([component('segmented-control', { takesFieldName: true })]);
  const named = (attributes: string) =>
    instrumentExample(
      `<script lang="ts">
  import { SegmentedControl } from '@lostgradient/cinder';
</script>

<SegmentedControl id="view" label="View" ${attributes}></SegmentedControl>`,
      segmented,
    ).fields.length;

  test('is given no name as a single-choice navigation or tablist, which would ignore it', () => {
    expect(named('variant="navigation"')).toBe(0);
    expect(named('variant="tablist"')).toBe(0);
    expect(named('selectionMode="single" variant="tablist"')).toBe(0);
  });

  test('is given a name when it holds a choice, as a multiple selection always does', () => {
    expect(named('')).toBe(1);
    expect(named('variant="radiogroup"')).toBe(1);
    expect(named('selectionMode="multiple" variant="navigation"')).toBe(1);
    expect(named('selectionMode="multiple" variant="tablist"')).toBe(1);
  });
});

describe('the server rules', () => {
  test('pass when the text is there and an operable control submits the field', () => {
    expect(judge(`<p>${passed}First answer.</p>${CONTROL}`)).toEqual([]);
  });

  test('blame the closed container for text that is missing, though the same words appear', () => {
    expect(judge(`<p>First answer.</p>${CONTROL}`)).toEqual(['accordion: content-in-html']);
  });

  test('fail a field that only a hidden input submits', () => {
    expect(judge(`<p>${passed}</p><input type="hidden" name="seats">`)).toEqual([
      'number-input: field-submits',
    ]);
  });

  test('pass a field drawn disabled while it loads, and no other disabled or missing one', () => {
    const loading = instrumentExample(
      `<script lang="ts">
  import { NumberInput } from '@lostgradient/cinder';
</script>

<NumberInput id="n" label="Seats" loading={true} />`,
      components,
    );
    const { nameKey, loadingKeys } = loading.fields[0]!;
    const rules = (html: string, isLoading: boolean) =>
      judgeServerRender(
        {
          component: 'number-input',
          path: '/repository/number-input/examples/basic.example.svelte',
          sourcePath: '/repository/number-input/examples/basic.example.svelte',
          ...loading,
          html,
          records: [
            [nameKey, 'seats'],
            [loadingKeys[0]!, isLoading],
          ],
          messages: [],
        },
        components,
        (body) =>
          new DOMParser().parseFromString(`<!doctype html><body>${body}</body>`, 'text/html'),
      ).map(({ rule }) => rule);
    const disabled = '<input type="radio" name="seats" disabled>';
    expect(rules(disabled, true)).toEqual([]);
    expect(rules(disabled, false)).toEqual(['field-submits']);
    expect(rules('<button type="button" disabled></button>', true)).toEqual(['field-submits']);
    const hidden = '<input type="hidden" name="seats" disabled>';
    expect(rules(hidden, true)).toEqual(['field-submits']);
    expect(rules(`<div hidden>${disabled}</div>`, true)).toEqual(['field-submits']);
  });

  test("fail a component's own form that neither posts nor has an action", () => {
    const own = '<form class="cinder-newsletter-signup__form"></form>';
    expect(judge(`<p>${passed}</p>${CONTROL}${own}<form data-caller-form></form>`)).toEqual([
      'newsletter-signup: form-submits',
    ]);
    const native = '<form method="post"></form><form action="/subscribe"></form>';
    expect(judge(`<p>${passed}</p>${CONTROL}${native}`)).toEqual([]);
  });
});

describe('what an example passes through an expression', () => {
  const written = instrumentExample(
    `<script lang="ts">
  import { Accordion } from '@lostgradient/cinder';
  const answer = 'An answer.';
  const none: string[] = [];
</script>

<Accordion>
  <Accordion.Item id="a" title="One">{answer}</Accordion.Item>
  {#each none as entry}<Accordion.Item id={entry} title="Two">{entry}</Accordion.Item>{/each}
</Accordion>`,
    components,
  );
  const empty = written.texts[1]!.lists[0]!;

  function missing(html: string, length: number) {
    const rendered: RenderedExample = {
      component: 'accordion',
      path: '/repository/accordion/examples/basic.example.svelte',
      sourcePath: '/repository/accordion/examples/basic.example.svelte',
      ...written,
      html,
      records: [[empty, length]],
      messages: [],
    };
    return judgeServerRender(rendered, components, (body) =>
      new DOMParser().parseFromString(`<!doctype html><body>${body}</body>`, 'text/html'),
    ).map(({ detail }) => detail);
  }

  test('is reported when the component drops it, and not over an empty list', () => {
    expect(missing('', 0)).toEqual(['"{answer}" is not in the server HTML']);
    expect(missing(`${written.texts[0]!.marker}An answer.`, 0)).toEqual([]);
    expect(missing(written.texts[0]!.marker, 1)).toEqual(['"{entry}" is not in the server HTML']);
  });
});

describe('an example that fails to render', () => {
  const exempted = new Map([
    component('accordion', {
      exemptions: [{ rule: 'content-in-html', reason: 'Closed content is not drawn.' }],
    }),
  ]);

  test('fails though its component is exempted, and keeps no exemption needed', () => {
    const rendered: RenderedExample = {
      component: 'accordion',
      path: '/repository/accordion/examples/basic.example.svelte',
      sourcePath: '/repository/accordion/examples/basic.example.svelte',
      ...instrumented,
      error: 'TypeError: thrown',
      records: [],
      messages: [],
    };
    const violations = judgeServerRender(rendered, exempted, () => document);
    const { unexpected, stale } = compareExemptions(violations, exempted, ['content-in-html']);
    expect(unexpected.map(({ rule, detail }) => [rule, detail])).toEqual([
      ['server-render', 'did not server-render: TypeError: thrown'],
    ]);
    expect(stale).toEqual(['accordion: content-in-html is exempted but no example breaks it']);
  });
});

describe('what the styles hide', () => {
  test("is a caller's words, not a component's own or a screen reader's", () => {
    const hidden = (content: string) =>
      judgeDocument(
        {
          texts: [],
          fields: [],
          records: [],
          ids: ['accordion'],
          others: [],
          owners: {},
          fallback: 'accordion',
          callerForm: 'data-caller-form',
          source: '<Accordion label="Seats left" empty=\'Nothing yet\' />',
          visibility: true,
        },
        new DOMParser().parseFromString(`<!doctype html><body>${content}</body>`, 'text/html'),
      ).map(({ detail }) => detail);
    expect(hidden('<p style="display: none">Seats left</p>')).toEqual([
      expect.stringContaining('the text "Seats left" is hidden by <p class="">'),
    ]);
    expect(hidden('<p style="display: none">Copied</p>')).toEqual([]);
    expect(
      hidden('<p style="overflow: hidden; white-space: nowrap; height: 0">Nothing yet</p>'),
    ).toEqual([]);
  });
});

describe("words in a closed <details>'s own summary", () => {
  // The DOM here lays nothing out, so every box says it clips nothing, or it would be the hider.
  const SWAP = `<style>
    * { overflow-x: visible; overflow-y: visible }
    .open { display: none }
    details[open] > summary .open { display: inline }
    details[open] > summary .closed { display: none }
    .never { display: none }
  </style>`;
  const page = (content: string) =>
    new DOMParser().parseFromString(
      `<!doctype html><head>${SWAP}</head><body>${content}</body>`,
      'text/html',
    );
  const hidden = (document: Document) =>
    judgeDocument(
      {
        texts: [],
        fields: [],
        records: [],
        ids: ['accordion'],
        others: [],
        owners: {},
        fallback: 'accordion',
        callerForm: 'data-caller-form',
        source: '<Accordion show="Show" hide="Hide" />',
        visibility: true,
      },
      document,
    ).map(({ detail }) => detail);
  const swapped = '<span class="closed">Show</span><span class="open">Hide</span>';

  test('pass when opening it shows them', () => {
    expect(hidden(page(`<details><summary>${swapped}</summary><p>Body</p></details>`))).toEqual([]);
  });

  test('are reported when they stay hidden in both states, inside another <details> too', () => {
    const never = '<details><summary><span class="never">Hide</span></summary></details>';
    const report = [expect.stringContaining('the text "Hide" is hidden by')];
    expect(hidden(page(never))).toEqual(report);
    expect(hidden(page(`<details><summary>Show</summary>${never}</details>`))).toEqual(report);
  });

  test('pass in a <details> nested in a closed one', () => {
    const inner = `<details><summary>${swapped}</summary></details>`;
    expect(hidden(page(`<details><summary>Show</summary>${inner}</details>`))).toEqual([]);
  });

  test('leave the page as it was, the group of a named <details> included', () => {
    const document = page(
      `<details name="group" open><summary>Show</summary></details>
       <details name="group"><summary>${swapped}</summary></details>`,
    );
    const before = document.body.innerHTML;
    expect(hidden(document)).toEqual([]);
    expect(document.body.innerHTML).toBe(before);
    expect([...document.querySelectorAll('details')].map((details) => details.open)).toEqual([
      true,
      false,
    ]);
  });
});

describe('words outside a closed <details>', () => {
  // The DOM here lays nothing out, so every box says it clips nothing, or it would be the hider.
  const judged = (content: string) => {
    const document = new DOMParser().parseFromString(
      `<!doctype html><head><style>
        * { overflow-x: visible; overflow-y: visible }
        .region { display: none }
        details[open] ~ .region { display: block }
      </style></head><body>${content}</body>`,
      'text/html',
    );
    const before = document.body.innerHTML;
    // happy-dom keeps an element's computed style until that element changes, so a sibling rule
    // would read stale after its `<details>` opens or closes. A browser needs none of this.
    for (const element of document.querySelectorAll('details')) {
      const restyle = () => {
        for (const region of document.querySelectorAll('.region')) {
          region.setAttribute('data-restyle', '');
          region.removeAttribute('data-restyle');
        }
      };
      const setAttribute = element.setAttribute.bind(element);
      const removeAttribute = element.removeAttribute.bind(element);
      element.setAttribute = (name, value) => {
        setAttribute(name, value);
        restyle();
      };
      element.removeAttribute = (name) => {
        removeAttribute(name);
        restyle();
      };
    }
    const details = judgeDocument(
      {
        texts: [],
        fields: [],
        records: [],
        ids: ['accordion'],
        others: [],
        owners: {},
        fallback: 'accordion',
        callerForm: 'data-caller-form',
        source: '<Accordion body="Body" />',
        visibility: true,
      },
      document,
    ).map(({ detail }) => detail);
    expect(document.body.innerHTML).toBe(before);
    return details;
  };
  const component = (content: string) => `<div class="cinder-accordion">${content}</div>`;
  const summary = '<details><summary>Show</summary></details>';
  const hidden = [expect.stringContaining('the text "Body" is hidden by')];

  test('pass when opening it shows them', () => {
    expect(judged(component(`${summary}<p>Line two</p><p class="region">Body</p>`))).toEqual([]);
  });

  test('are reported when they stay hidden as it opens', () => {
    // Wrapped, so the sibling rule does not match; and hidden by nothing a `<details>` changes.
    const wrapped = `${summary}<div><p class="region">Body</p></div>`;
    expect(judged(component(wrapped))).toEqual(hidden);
    expect(judged(component(`${summary}<p style="display: none">Body</p>`))).toEqual(hidden);
  });

  test('are reported inside a <details> whose opening leaves them hidden', () => {
    const inside = '<details><summary>Show</summary><p style="display: none">Body</p></details>';
    expect(judged(component(inside))).toEqual(hidden);
  });

  test('pass inside a <details> whose opening shows them', () => {
    const inside = '<details><summary>Show</summary><p>Body</p></details>';
    expect(judged(component(inside))).toEqual([]);
  });

  test('are reported when only another component holds a <details> that would show them', () => {
    expect(judged(`${summary}${component('<p class="region">Body</p>')}`)).toEqual(hidden);
  });
});

describe('which component is blamed', () => {
  const blamed = (content: string, fallback = 'chat') =>
    judgeDocument(
      {
        texts: [],
        fields: [],
        records: [],
        ids: ['chat', 'chat-conversation-list', 'diff-viewer', 'popover', 'schema-form', 'tree'],
        others: ['chat', 'chat-conversation-list', 'diff-viewer'],
        owners: {},
        fallback,
        callerForm: 'data-caller-form',
        source: '<List title="Release notes" />',
        visibility: true,
      },
      new DOMParser().parseFromString(`<!doctype html><body>${content}</body>`, 'text/html'),
    ).map(({ component: id, rule }) => `${id}: ${rule}`);
  const unseen = (name: string) => `<span class="${name}" style="opacity: 0">Release notes</span>`;
  const UNCLIPPED = 'style="overflow-x: visible; overflow-y: visible"';

  test("is the nearest one a class names, whatever Chat's own exemptions cover", () => {
    // The DOM here lays nothing out, so a wrapper says it clips nothing, or it would be the hider.
    const list = (content: string) =>
      `<div class="cinder-chat-conversation-list" ${UNCLIPPED}>${content}</div>`;
    expect(blamed(list(unseen('cinder-chat-conversation-list__title')))).toEqual([
      'chat-conversation-list: content-visible',
    ]);
    expect(blamed(list('<form></form>'))).toEqual(['chat-conversation-list: form-submits']);
  });

  test('is Chat for what it classes as its own, in its own examples alone', () => {
    const folded = unseen('cinder-tree chat-tool-call-list');
    expect(blamed(folded)).toEqual(['chat: content-visible']);
    expect(blamed(folded, 'tree')).toEqual(['tree: content-visible']);
    const asked = '<div class="chat-question"><form class="cinder-schema-form"></form></div>';
    expect(blamed(asked)).toEqual(['chat: form-submits']);
  });

  test('is the longest name a bare class opens with, or the exact name of a Cinder class', () => {
    expect(blamed(unseen('cinder-popover chat-conversation-list-header'))).toEqual([
      'chat-conversation-list: content-visible',
    ]);
    expect(blamed(unseen('diff-viewer__line'), 'popover')).toEqual([
      'diff-viewer: content-visible',
    ]);
    expect(
      blamed(`<div class="cinder-popover" ${UNCLIPPED}>${unseen('cinder-tree-item')}</div>`),
    ).toEqual(['popover: content-visible']);
  });
});

describe('exemptions', () => {
  const exempted = new Map([
    component('accordion', {
      exemptions: [{ rule: 'content-in-html', reason: 'Closed content is not drawn.' }],
    }),
  ]);
  const violation = {
    component: 'accordion',
    rule: 'content-in-html',
    example: 'basic',
    detail: 'missing',
  } as const;

  test('cover the component and rule they name, and no other', () => {
    const other = { ...violation, rule: 'form-submits' } as const;
    expect(compareExemptions([violation, other], exempted, ['content-in-html'])).toEqual({
      unexpected: [other],
      stale: [],
    });
  });

  test('are stale once nothing breaks the rule, but only to the part that judges it', () => {
    expect(compareExemptions([], exempted, ['content-in-html']).stale).toEqual([
      'accordion: content-in-html is exempted but no example breaks it',
    ]);
    expect(compareExemptions([], exempted, ['content-visible']).stale).toEqual([]);
  });
});
