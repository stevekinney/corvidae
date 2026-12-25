/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { setupHappyDom } from '@lostgradient/testing';

// setupHappyDom() MUST run before any `@testing-library/svelte` import. testing-library
// reads `globalThis.document` / `window` at module-init (top-level, not inside test bodies),
// so we register happy-dom's globals first and then dynamic-import testing-library below.
setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { default: Spinner } = await import('./spinner.svelte');
const spinnerCssPath = join(import.meta.dir, './spinner.css');

describe('Spinner', () => {
  test('renders without errors', () => {
    const { container } = render(Spinner);
    expect(container.querySelector('.cinder-spinner')).not.toBeNull();
  });

  test('has role="status"', () => {
    const { container } = render(Spinner);
    const spinner = container.querySelector('.cinder-spinner');
    expect(spinner?.getAttribute('role')).toBe('status');
  });

  test('has aria-label attribute', () => {
    const { container } = render(Spinner);
    const spinner = container.querySelector('.cinder-spinner');
    expect(spinner?.hasAttribute('aria-label')).toBe(true);
  });

  test('every size renders data-cinder-size attribute', () => {
    for (const size of ['sm', 'md', 'lg'] as const) {
      const { container } = render(Spinner, { props: { size } });
      const spinner = container.querySelector('.cinder-spinner');
      expect(spinner?.getAttribute('data-cinder-size')).toBe(size);
    }
  });

  test('arc variant renders a growing and shrinking SVG stroke', async () => {
    const { container } = render(Spinner, { props: { variant: 'arc' } });
    const spinner = container.querySelector('.cinder-spinner');
    const css = await Bun.file(spinnerCssPath).text();

    expect(spinner?.getAttribute('data-cinder-variant')).toBe('arc');
    expect(spinner?.querySelector('.cinder-spinner__arc-indicator')).not.toBeNull();
    expect(css).toContain('@keyframes cinder-spinner-arc');
    expect(css).toContain('stroke-dashoffset: 32');
    expect(css).toContain('stroke-dashoffset: 42');
    expect(css).toContain('stroke-dashoffset: 14');
    expect(
      css.match(
        /\.cinder-spinner\[data-cinder-variant='arc'\]\s*\{[^}]*--cinder-spinner-indicator: currentColor/gs,
      ),
    ).toHaveLength(2);
  });

  test('the track is under a third of the indicator colour, so the arc always reads against it', async () => {
    const css = await Bun.file(spinnerCssPath).text();
    expect(css).not.toContain('--cinder-border-contrast');
    expect(css.match(/color-mix\(in oklch, currentColor 30%, transparent\)/g)).toHaveLength(2);
  });

  test('applies class prop alongside cinder-spinner', () => {
    const { container } = render(Spinner, { props: { class: 'my-extra-class' } });
    const classAttr = container.querySelector('.cinder-spinner')?.getAttribute('class') ?? '';
    expect(classAttr).toContain('cinder-spinner');
    expect(classAttr).toContain('my-extra-class');
  });

  test('custom label is reflected in aria-label', () => {
    const { container } = render(Spinner, { props: { label: 'Please wait' } });
    const spinner = container.querySelector('.cinder-spinner');
    expect(spinner?.getAttribute('aria-label')).toBe('Please wait');
  });

  test('default aria-label is "Loading"', () => {
    const { container } = render(Spinner);
    const spinner = container.querySelector('.cinder-spinner');
    expect(spinner?.getAttribute('aria-label')).toBe('Loading');
  });

  test('sr-only inner span contains the label text', () => {
    const { container } = render(Spinner, { props: { label: 'Fetching data' } });
    const srOnly = container.querySelector('.cinder-spinner__sr-only');
    expect(srOnly?.textContent).toBe('Fetching data');
  });

  test('spinner.css uses the dedicated spin duration token without a fallback literal', async () => {
    const css = await Bun.file(spinnerCssPath).text();

    expect(css).toContain(
      'animation: cinder-spinner-spin var(--cinder-duration-spin) linear infinite;',
    );
    expect(css).not.toContain('--cinder-duration-slow, 1s');
  });

  test('forwards native HTML attributes (id, data-testid) to the root span', () => {
    const { container } = render(Spinner, { props: { id: 'my-spinner', 'data-testid': 'spin' } });
    const spinner = container.querySelector('.cinder-spinner');
    expect(spinner?.getAttribute('id')).toBe('my-spinner');
    expect(spinner?.getAttribute('data-testid')).toBe('spin');
  });

  test('component-controlled role="status" cannot be clobbered by rest spread', () => {
    // Passing role via rest must NOT override the component's own role attr because
    // {...rest} is spread before role="status" in the template.
    const { container } = render(Spinner, { props: { role: 'img' } as never });
    const spinner = container.querySelector('.cinder-spinner');
    expect(spinner?.getAttribute('role')).toBe('status');
  });

  test('component-controlled aria-label cannot be clobbered by rest spread', () => {
    // When the consumer passes aria-label via rest, the component's own aria-label
    // (derived from the `label` prop) wins because it appears after {...rest}.
    const { container } = render(Spinner, {
      props: { label: 'Loading data', 'aria-label': 'should be ignored' } as never,
    });
    const spinner = container.querySelector('.cinder-spinner');
    expect(spinner?.getAttribute('aria-label')).toBe('Loading data');
  });

  test('reduced motion stops the turn but never paints the indicator as the track, so the ring is not closed', async () => {
    const source = await Bun.file(new URL('./spinner.css', import.meta.url)).text();
    const css = source.replace(/\s+/g, ' ');
    const still = /\.cinder-spinner::before \{ animation: none; \}/g;
    // Once for the media query, once for the explicit data attribute.
    expect(css.match(still)?.length).toBe(2);
    expect(css).not.toMatch(
      /--cinder-spinner-indicator: var\(--cinder-spinner-track, var\(--cinder-border-contrast\)\)/,
    );
  });

  test('the ring is never thinner than 2px, and thickens with size, so its arc reads in a still frame', async () => {
    const css = await Bun.file(new URL('./spinner.css', import.meta.url)).text();
    const width = (size: string) =>
      Number(
        new RegExp(
          `data-cinder-size='${size}'\\] \\{[^}]*--_cinder-spinner-stroke: ([\\d.]+)px`,
          'u',
        ).exec(css)?.[1],
      );
    expect(width('sm')).toBeGreaterThanOrEqual(2);
    expect(width('md')).toBeGreaterThan(width('sm'));
    expect(width('lg')).toBeGreaterThan(width('md'));
  });

  test('the arc never shrinks below a quarter turn', async () => {
    const css = await Bun.file(new URL('./spinner.css', import.meta.url)).text();
    const circumference = 56.55;
    const from = Number(
      /@keyframes cinder-spinner-arc \{[^}]*from \{\s*stroke-dashoffset: (\d+)/su.exec(css)?.[1],
    );
    expect((circumference - from) / circumference).toBeGreaterThanOrEqual(0.25);
  });
});

describe('Spinner size floor', () => {
  test('the ring never draws smaller than 1rem, whatever the size token says', async () => {
    const css = await Bun.file(spinnerCssPath).text();
    expect(css).toMatch(/\.cinder-spinner \{[^}]*min-inline-size: 1rem;[^}]*min-block-size: 1rem;/);
  });
});
