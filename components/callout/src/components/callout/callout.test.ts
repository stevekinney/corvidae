/// <reference lib="dom" />
import { afterEach, describe, expect, test } from 'bun:test';
import { createRawSnippet } from 'svelte';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';
import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { cleanup, render } = await import('@testing-library/svelte');
const { default: Callout } = await import('./callout.svelte');

function textSnippet(text: string) {
  return createRawSnippet(() => ({
    render: () => `<span>${text}</span>`,
    setup: () => {},
  }));
}

afterEach(() => {
  cleanup();
});

const emptySnippet = createRawSnippet(() => ({
  render: () => `<span></span>`,
  setup: () => {},
}));

describe('Callout rendering', () => {
  test('renders without errors with required props', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout')).not.toBeNull();
  });

  test('root element is an <aside>', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.tagName).toBe('ASIDE');
  });

  test('semantic note mode renders a named static note without live-region attributes', () => {
    const { getByRole } = render(Callout, {
      props: {
        semantic: 'note',
        title: 'Temporal concept: Activity',
        children: textSnippet(
          'An Activity is durable work that runs outside the workflow isolate.',
        ),
        role: 'alert',
        'aria-live': 'assertive',
        'aria-atomic': 'true',
        'aria-relevant': 'additions',
        'aria-busy': 'true',
      } as never,
    });

    const note = getByRole('note', { name: 'Temporal concept: Activity' });
    expect(note.tagName).toBe('DIV');
    expect(note.classList.contains('cinder-callout')).toBe(true);
    expect(note.hasAttribute('aria-live')).toBe(false);
    expect(note.hasAttribute('aria-atomic')).toBe(false);
    expect(note.hasAttribute('aria-relevant')).toBe(false);
    expect(note.hasAttribute('aria-busy')).toBe(false);
  });

  test('uses the string title as the paragraph text and the accessible name', () => {
    const { getByRole } = render(Callout, {
      props: { title: 'Update pending', children: emptySnippet },
    });
    const callout = getByRole('complementary', { name: 'Update pending' });
    expect(callout.getAttribute('aria-label')).toBe('Update pending');
    expect(callout.querySelector('p.cinder-callout__title')?.innerHTML).toBe('Update pending');
  });

  test('renders a snippet title and uses the highest-priority accessible name', async () => {
    const title = createRawSnippet(() => ({
      render: () => '<span>Update <code>12</code></span>',
    }));
    const props = { title, titleText: 'Update 12', children: emptySnippet };
    const { getByRole, rerender, container } = render(Callout, { props });
    const callout = getByRole('complementary', { name: 'Update 12' });
    expect(callout.querySelector('p.cinder-callout__title code')?.textContent).toBe('12');
    expect(callout.getAttribute('aria-label')).toBe('Update 12');

    await rerender({ ...props, 'aria-label': 'Pending update' });
    expect(getByRole('complementary', { name: 'Pending update' })).toBe(callout);

    const label = document.createElement('p');
    label.id = 'update-heading';
    label.textContent = 'Current update';
    container.append(label);
    await rerender({
      ...props,
      'aria-label': 'Pending update',
      'aria-labelledby': label.id,
    });
    expect(getByRole('complementary', { name: 'Current update' })).toBe(callout);
    expect(callout.hasAttribute('aria-label')).toBe(false);
  });

  test('applies custom class prop while preserving cinder-callout', () => {
    const { container } = render(Callout, {
      props: { class: 'my-custom-class', children: emptySnippet },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.classList.contains('my-custom-class')).toBe(true);
    expect(root?.classList.contains('cinder-callout')).toBe(true);
  });

  test('rest props are spread onto the root element', () => {
    const { container } = render(Callout, {
      props: { id: 'my-callout', children: emptySnippet },
    });
    expect(container.querySelector('#my-callout')).not.toBeNull();
  });

  test('renders body children inside the content region', () => {
    const { container } = render(Callout, {
      props: { children: textSnippet('Body text') },
    });
    expect(container.querySelector('.cinder-callout__content')?.textContent).toContain('Body text');
  });
});

describe('Callout variants', () => {
  for (const variant of ['neutral', 'info', 'success', 'warning', 'danger'] as const) {
    test(`applies data-cinder-variant for variant "${variant}"`, () => {
      const { container } = render(Callout, {
        props: { variant, children: emptySnippet },
      });
      expect(container.querySelector('.cinder-callout')?.getAttribute('data-cinder-variant')).toBe(
        variant,
      );
    });
  }

  test('defaults data-cinder-variant to "neutral" when variant is omitted', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.getAttribute('data-cinder-variant')).toBe('neutral');
    // The default is untinted: it takes no status-surface class.
    expect(root?.classList.contains('cinder-_status-surface')).toBe(false);
  });

  test('a caller that wants the tinted info look passes variant="info"', () => {
    const { container } = render(Callout, {
      props: { variant: 'info', children: emptySnippet },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.getAttribute('data-cinder-variant')).toBe('info');
    expect(root?.classList.contains('cinder-_status-surface')).toBe(true);
  });
});

describe('Callout neutral variant and action', () => {
  test('neutral does not take the status-surface classes, so it reads as a note, not a status', () => {
    const { container } = render(Callout, {
      props: { variant: 'neutral', children: emptySnippet },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.classList.contains('cinder-_status-surface')).toBe(false);
    expect(root?.classList.contains('cinder-_status-surface-border')).toBe(false);
    cleanup();
    const warning = render(Callout, { props: { variant: 'warning', children: emptySnippet } });
    expect(
      warning.container
        .querySelector('.cinder-callout')
        ?.classList.contains('cinder-_status-surface'),
    ).toBe(true);
  });

  test('renders the action after the content, in both semantics, and omits it when absent', () => {
    const action = createRawSnippet(() => ({
      render: () => `<a href="/goals/draft/attempts/5">Open attempt 5</a>`,
      setup: () => {},
    }));
    for (const semantic of ['aside', 'note'] as const) {
      const { container } = render(Callout, {
        props: {
          variant: 'neutral',
          semantic,
          actionLayout: 'stacked',
          action,
          icon: textSnippet('i'),
          children: textSnippet('Gave up after 5 attempts.'),
        },
      });
      const root = container.querySelector('.cinder-callout');
      const children = [...(root?.children ?? [])].map((child) => child.className);
      expect(children).toEqual([
        'cinder-callout__icon',
        'cinder-callout__content',
        'cinder-callout__action',
      ]);
      expect(root?.querySelector('.cinder-callout__action a')?.textContent).toBe('Open attempt 5');
      // The action is outside the content, so it never joins the callout's accessible text.
      expect(root?.querySelector('.cinder-callout__content a')).toBeNull();
      cleanup();
    }
    const bare = render(Callout, { props: { children: emptySnippet } });
    expect(bare.container.querySelector('.cinder-callout__action')).toBeNull();
  });

  test('the stylesheet draws neutral as the same card as every tone: a fill, a hairline and the inset', async () => {
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    const neutral = declarationsFor(css, ".cinder-callout[data-cinder-variant='neutral']");
    expect(neutral.get('align-items')).toBeUndefined();
    expect(neutral.get('background')).toBe('var(--cinder-surface-inset)');
    // The edge is painted in the fill, as every status tone's is.
    expect(neutral.get('border-color')).toBe('var(--cinder-surface-inset)');
    // Neutral never overrides the shared inset, so no tone is a bare row.
    expect(neutral.get('padding-inline')).toBeUndefined();
    expect(declarationsFor(css, '.cinder-callout').get('padding-inline')).toBe(
      'var(--cinder-space-3)',
    );
  });

  test('an action container with nothing in it takes no row, and a lone title leaves no space below', async () => {
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    expect(declarationsFor(css, '.cinder-callout__action:empty').get('display')).toBe('none');
    expect(declarationsFor(css, '.cinder-callout__title:last-child').get('margin-block-end')).toBe(
      '0',
    );
  });

  test('the title is heavier than the message under it, and sits 4px above it', async () => {
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    const title = declarationsFor(css, '.cinder-callout__title');
    expect(title.get('font-weight')).toBe(
      'var(--cinder-callout-title-font-weight, var(--cinder-font-semibold))',
    );
    expect(title.get('margin')).toBe('0 0 var(--cinder-space-1)');
  });

  test('on phones the icon sits beside the first line only and later lines start at the padding', async () => {
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    expect(css).toContain('@container (inline-size < 30rem)');
    expect(declarationsFor(css, '.cinder-callout').get('container-type')).toBe('inline-size');
    const spacer = declarationsFor(
      css,
      '.cinder-callout--with-icon .cinder-callout__content::before',
    );
    expect(spacer.get('float')).toBe('inline-start');
    expect(spacer.get('block-size')).toBe('1px');
    const icon = createRawSnippet(() => ({ render: () => '<svg aria-hidden="true"></svg>' }));
    const { container } = render(Callout, { props: { icon, children: textSnippet('Note.') } });
    expect(container.querySelector('.cinder-callout--with-icon')).not.toBeNull();
  });

  test('the stylesheet stacks the action under a message capped at 68ch, in a wrapping row', async () => {
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    const content = declarationsFor(css, '.cinder-callout__content');
    expect(content.get('max-inline-size')).toBe('68ch');
    expect(content.get('grid-row')).toBe('1');
    const action = declarationsFor(css, '.cinder-callout__action');
    expect(action.get('grid-row')).toBe('2');
    expect(action.get('grid-column')).toBe('2');
    expect(action.get('flex-wrap')).toBe('wrap');
    expect(action.get('margin-inline-start')).toBeUndefined();
    // A stacked action row ends at the trailing edge, with the primary (last) trailing-most.
    expect(action.get('justify-self')).toBe('end');
    expect(action.get('justify-content')).toBe('flex-end');
    for (const control of ['button', 'a']) {
      expect(declarationsFor(css, `.cinder-callout__action ${control}`).get('white-space')).toBe(
        'nowrap',
      );
    }
  });

  test('an inline action keeps the glyph in the message, so it follows the message wherever the row centres it', () => {
    const { container } = render(Callout, {
      props: {
        icon: createRawSnippet(() => ({ render: () => '<svg aria-hidden="true"></svg>' })),
        action: createRawSnippet(() => ({ render: () => '<button type="button">Act</button>' })),
        children: textSnippet('Note.'),
      },
    });
    const body = container.querySelector('.cinder-callout__body');
    expect([...(body?.children ?? [])].map((child) => child.className)).toEqual([
      'cinder-callout__message',
      'cinder-callout__action',
    ]);
    const message = body?.querySelector('.cinder-callout__message');
    expect([...(message?.children ?? [])].map((child) => child.className)).toEqual([
      'cinder-callout__icon',
      'cinder-callout__content',
    ]);
    // The glyph is rendered once, and not also as a child of the callout itself.
    expect(container.querySelectorAll('.cinder-callout__icon')).toHaveLength(1);
    expect(container.querySelector('.cinder-callout > .cinder-callout__icon')).toBeNull();
  });

  test('the action is inline by default and stacked only on request', () => {
    const action = createRawSnippet(() => ({ render: () => '<button>Retry</button>' }));
    const { container } = render(Callout, {
      props: { action, children: textSnippet('Connection paused.') },
    });
    expect(container.querySelector('.cinder-callout--inline-action')).not.toBeNull();
    cleanup();
    const stacked = render(Callout, {
      props: { actionLayout: 'stacked', action, children: textSnippet('Connection paused.') },
    });
    expect(stacked.container.querySelector('.cinder-callout--inline-action')).toBeNull();
  });

  test('a stacked-start action sits under the message like a stacked one, and starts at the leading edge', async () => {
    const action = createRawSnippet(() => ({ render: () => '<button>Retry</button>' }));
    const { container } = render(Callout, {
      props: { actionLayout: 'stacked-start', action, children: textSnippet('Upload failed.') },
    });
    const callout = container.querySelector('.cinder-callout');
    expect(callout?.classList.contains('cinder-callout--inline-action')).toBe(false);
    expect(callout?.classList.contains('cinder-callout--stacked-start-action')).toBe(true);
    // Under the message, not in the inline body row.
    expect(container.querySelector('.cinder-callout__body')).toBeNull();
    expect(
      container.querySelector('.cinder-callout > .cinder-callout__action button'),
    ).not.toBeNull();

    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    const start = declarationsFor(
      css,
      '.cinder-callout--stacked-start-action > .cinder-callout__action',
    );
    expect(start.get('justify-self')).toBe('start');
    expect(start.get('justify-content')).toBe('flex-start');
    // `stacked` keeps ending at the trailing edge for its other consumers.
    expect(declarationsFor(css, '.cinder-callout__action').get('justify-self')).toBe('end');
  });

  test('a beside action is an inline action that stays beside the message on a phone', async () => {
    const action = createRawSnippet(() => ({ render: () => '<button>Retry</button>' }));
    const icon = createRawSnippet(() => ({ render: () => '<svg aria-hidden="true"></svg>' }));
    const { container } = render(Callout, {
      props: {
        actionLayout: 'beside',
        action,
        icon,
        children: textSnippet('Upload failed.'),
      },
    });
    const root = container.querySelector('.cinder-callout')!;
    expect(root.classList.contains('cinder-callout--inline-action')).toBe(true);
    expect(root.classList.contains('cinder-callout--beside-action')).toBe(true);
    // The glyph and the text stand together in the body, and the action is the body's other child.
    expect(root.querySelector('.cinder-callout__body > .cinder-callout__message')).not.toBeNull();
    expect(root.querySelector('.cinder-callout__body > .cinder-callout__action')).not.toBeNull();
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    expect(css).toMatch(
      /@container \(inline-size < 30rem\) \{[\s\S]*?\.cinder-callout--beside-action > \.cinder-callout__body \{\s*flex-wrap: nowrap;/,
    );
    // The message gives up the width, never the action: a one-word button broke inside its word.
    expect(css).toMatch(
      /\.cinder-callout--beside-action > \.cinder-callout__body > \.cinder-callout__action \{\s*flex: none;/,
    );
  });

  test('a fit action is an inline action whose message starts at its words on a phone and grows into the row, so the action stays beside it while both fit', async () => {
    const action = createRawSnippet(() => ({ render: () => '<button>Retry all</button>' }));
    const { container } = render(Callout, {
      props: { actionLayout: 'fit', action, children: textSnippet('2 files didn’t upload.') },
    });
    const root = container.querySelector('.cinder-callout')!;
    expect(root.classList.contains('cinder-callout--inline-action')).toBe(true);
    expect(root.classList.contains('cinder-callout--fit-action')).toBe(true);
    expect(root.classList.contains('cinder-callout--beside-action')).toBe(false);
    expect(root.querySelector('.cinder-callout__body > .cinder-callout__action')).not.toBeNull();
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    expect(css).toMatch(
      /@container \(inline-size < 30rem\) \{[\s\S]*?\.cinder-callout--fit-action > \.cinder-callout__body > \.cinder-callout__message \{\s*flex: 1 1 auto;/,
    );
    cleanup();
    const plain = render(Callout, {
      props: { action, children: textSnippet('Connection paused.') },
    });
    expect(plain.container.querySelector('.cinder-callout--fit-action')).toBeNull();
  });

  test('the default inline action has no beside class, so it still wraps under the message on a phone', () => {
    const action = createRawSnippet(() => ({ render: () => '<button>Retry</button>' }));
    const { container } = render(Callout, {
      props: { action, children: textSnippet('Connection paused.') },
    });
    expect(container.querySelector('.cinder-callout--beside-action')).toBeNull();
  });

  test('an inline action shares one wrapping row with the message and wraps only when it cannot fit', async () => {
    const action = createRawSnippet(() => ({ render: () => '<button>Retry</button>' }));
    const icon = createRawSnippet(() => ({ render: () => '<svg aria-hidden="true"></svg>' }));
    const { container } = render(Callout, {
      props: {
        actionLayout: 'inline',
        action,
        icon,
        children: textSnippet('A long notice that must stay readable at a narrow width.'),
      },
    });
    const root = container.querySelector('.cinder-callout--inline-action')!;
    expect(root.querySelector('.cinder-callout__icon')).not.toBeNull();
    const body = root.querySelector('.cinder-callout__body')!;
    expect(body.querySelector('.cinder-callout__content')).not.toBeNull();
    expect(body.querySelector('.cinder-callout__action button')?.textContent).toBe('Retry');
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    const bodyRule = declarationsFor(css, '.cinder-callout__body');
    expect(bodyRule.get('display')).toBe('flex');
    expect(bodyRule.get('flex-wrap')).toBe('wrap');
    // The action carries a leading auto margin, so inline or wrapped onto its own row it ends at
    // the trailing content edge (and mirrors in right-to-left); the text holds no auto margin.
    const contentRule = declarationsFor(css, '.cinder-callout__body > .cinder-callout__content');
    expect(contentRule.get('margin-inline-end')).toBeUndefined();
    expect(
      declarationsFor(css, '.cinder-callout__body > .cinder-callout__action').get(
        'margin-inline-start',
      ),
    ).toBe('auto');
  });
});

describe('Callout progress and dismiss', () => {
  test('renders a progress line inside the content column', () => {
    const progress = createRawSnippet(() => ({ render: () => '<div role="progressbar"></div>' }));
    const { container } = render(Callout, {
      props: { progress, children: textSnippet('Reconnecting') },
    });
    expect(
      container.querySelector(
        '.cinder-callout__content .cinder-callout__progress [role=progressbar]',
      ),
    ).not.toBeNull();
  });

  test('renders no dismiss button without onDismiss', () => {
    const { container } = render(Callout, { props: { children: textSnippet('Note') } });
    expect(container.querySelector('.cinder-callout__dismiss')).toBeNull();
  });

  test('renders a labelled dismiss button that calls onDismiss', () => {
    let dismissed = 0;
    const { getByRole } = render(Callout, {
      props: {
        onDismiss: () => (dismissed += 1),
        dismissLabel: 'Dismiss notice',
        children: textSnippet('Note'),
      },
    });
    const button = getByRole('button', { name: 'Dismiss notice' });
    button.click();
    expect(dismissed).toBe(1);
  });

  test('the dismiss button keeps its 44px hit area off the layout box', async () => {
    const dismissCss = await Bun.file(
      new URL(import.meta.resolve('@lostgradient/foundation/components/_dismiss-button.css')),
    ).text();
    const hit = declarationsFor(dismissCss, '.cinder-_dismiss-button::after');
    expect(hit.get('position')).toBe('absolute');
    expect(hit.get('width')).toBe('44px');
  });
});

describe('Callout title', () => {
  test('renders title as a <p>, not a heading element', () => {
    const { container } = render(Callout, {
      props: { title: 'Heads up', children: emptySnippet },
    });
    const titleElement = container.querySelector('.cinder-callout__title');
    expect(titleElement).not.toBeNull();
    expect(titleElement?.tagName).toBe('P');
    expect(titleElement?.textContent).toBe('Heads up');
  });

  test('omits the title element when no title prop is supplied', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout__title')).toBeNull();
  });

  test('does not inject heading elements into the document outline', () => {
    const { container } = render(Callout, {
      props: { title: 'Heads up', children: textSnippet('Body') },
    });
    expect(container.querySelectorAll('h1, h2, h3, h4, h5, h6').length).toBe(0);
  });
});

describe('Callout icon', () => {
  test('renders icon snippet when provided', () => {
    const { container } = render(Callout, {
      props: { icon: textSnippet('icon-mark'), children: emptySnippet },
    });
    const iconWrapper = container.querySelector('.cinder-callout__icon');
    expect(iconWrapper).not.toBeNull();
    expect(iconWrapper?.textContent).toContain('icon-mark');
  });

  test('icon wrapper is aria-hidden', () => {
    const { container } = render(Callout, {
      props: { icon: textSnippet('x'), children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout__icon')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
  });

  test('a neutral callout draws no icon unless given one', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout__icon')).toBeNull();
  });

  test.each(['info', 'success', 'warning', 'danger'] as const)(
    'a %s callout draws its own glyph, so severity is not tint alone',
    (variant) => {
      const { container } = render(Callout, { props: { variant, children: emptySnippet } });
      expect(container.querySelector('.cinder-callout__icon svg')).not.toBeNull();
      expect(container.querySelector('.cinder-callout--with-icon')).not.toBeNull();
    },
  );

  test('icon={false} opts a status callout out of its glyph', () => {
    const { container } = render(Callout, {
      props: { variant: 'danger', icon: false, children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout__icon')).toBeNull();
    expect(container.querySelector('.cinder-callout--with-icon')).toBeNull();
  });

  test('the message wraps with `pretty`, which keeps full-width lines, not `balance`', async () => {
    // `balance` halved a message that only just overflowed the 68ch measure into two lines about
    // 275px wide in a wide container.
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    expect(declarationsFor(css, '.cinder-callout__content').get('text-wrap')).toBe('pretty');
    expect(
      declarationsFor(css, '.cinder-callout__message > .cinder-callout__content').get('text-wrap'),
    ).toBe('pretty');
  });

  test('inline code in the title keeps the title size', async () => {
    const css = await Bun.file(new URL('./callout.css', import.meta.url)).text();
    expect(declarationsFor(css, '.cinder-callout__title :where(code)').get('font-size')).toBe(
      '1em',
    );
  });
});

describe('Callout accessibility', () => {
  test('does not set an explicit role attribute on the root <aside>', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.hasAttribute('role')).toBe(false);
  });

  test('does not set aria-live on the root element', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.hasAttribute('aria-live')).toBe(false);
  });

  test('strips a consumer-supplied role from rest props', () => {
    // role is forbidden by the type, but a consumer can still escape it
    // via `as never`. The runtime must scrub it so consumers cannot
    // override the implicit <aside> role with role="alert" or similar.
    const { container } = render(Callout, {
      props: { role: 'alert', children: emptySnippet } as never,
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.hasAttribute('role')).toBe(false);
  });

  test('strips aria-live from consumer-supplied rest props', () => {
    const { container } = render(Callout, {
      // aria-live is intentionally forbidden by the type, but a runtime
      // consumer could still pass it through spread props. The component
      // must scrub it so callouts never accidentally become live regions.
      props: { 'aria-live': 'polite', children: emptySnippet } as never,
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.hasAttribute('aria-live')).toBe(false);
  });

  test('strips aria-atomic, aria-relevant, and aria-busy from consumer rest props', () => {
    const { container } = render(Callout, {
      props: {
        'aria-atomic': 'true',
        'aria-relevant': 'additions',
        'aria-busy': 'true',
        children: emptySnippet,
      } as never,
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.hasAttribute('aria-atomic')).toBe(false);
    expect(root?.hasAttribute('aria-relevant')).toBe(false);
    expect(root?.hasAttribute('aria-busy')).toBe(false);
  });

  test('forwards aria-label from consumer rest props', () => {
    const { container } = render(Callout, {
      props: { 'aria-label': 'Heads up', children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout')?.getAttribute('aria-label')).toBe('Heads up');
  });
});

describe('Callout landmark labeling', () => {
  test('derives aria-label from title when no consumer label is provided', () => {
    const { container } = render(Callout, {
      props: { title: 'Heads up', children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout')?.getAttribute('aria-label')).toBe('Heads up');
  });

  test('does not set aria-label when neither title nor consumer label is supplied', () => {
    const { container } = render(Callout, {
      props: { children: emptySnippet },
    });
    expect(container.querySelector('.cinder-callout')?.hasAttribute('aria-label')).toBe(false);
  });

  test('consumer-supplied aria-label overrides the title-derived label', () => {
    const { container } = render(Callout, {
      props: {
        title: 'Visual title',
        'aria-label': 'Accessible name',
        children: emptySnippet,
      },
    });
    expect(container.querySelector('.cinder-callout')?.getAttribute('aria-label')).toBe(
      'Accessible name',
    );
  });

  test('aria-labelledby suppresses the title-derived aria-label so the accessible name has a single source', () => {
    const { container } = render(Callout, {
      props: {
        title: 'Visual title',
        'aria-labelledby': 'external-heading',
        children: emptySnippet,
      },
    });
    const root = container.querySelector('.cinder-callout');
    expect(root?.hasAttribute('aria-label')).toBe(false);
    expect(root?.getAttribute('aria-labelledby')).toBe('external-heading');
  });
});
