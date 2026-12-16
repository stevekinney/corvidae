/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import { setupHappyDom } from '@lostgradient/testing';

setupHappyDom();

const { render } = await import('@testing-library/svelte');
const { within } = await import('@testing-library/dom');
const { default: StatusDot } = await import('./status-dot.svelte');

const ALL_STATUSES = [
  'online',
  'offline',
  'warning',
  'danger',
  'pending',
  'neutral',
  'success',
  'accent',
] as const;

describe('StatusDot rendering', () => {
  test('renders the root with cinder-status-dot class', () => {
    const { container } = render(StatusDot, { props: { status: 'online' } });
    expect(container.querySelector('.cinder-status-dot')).not.toBeNull();
  });

  test('renders an aria-hidden indicator dot', () => {
    const { container } = render(StatusDot, { props: { status: 'online' } });
    const indicator = container.querySelector('.cinder-status-dot__indicator');
    expect(indicator).not.toBeNull();
    expect(indicator?.getAttribute('aria-hidden')).toBe('true');
  });

  test('applies custom class alongside cinder-status-dot', () => {
    const { container } = render(StatusDot, {
      props: { status: 'online', class: 'my-custom-class' },
    });
    const root = container.querySelector('.cinder-status-dot');
    expect(root?.classList.contains('cinder-status-dot')).toBe(true);
    expect(root?.classList.contains('my-custom-class')).toBe(true);
  });

  test('rest props are spread onto the root element', () => {
    const { container } = render(StatusDot, {
      props: { status: 'online', id: 'my-status' },
    });
    expect(container.querySelector('#my-status')).not.toBeNull();
  });

  test('defaults data-cinder-size to "md" when size is omitted', () => {
    const { container } = render(StatusDot, { props: { status: 'online' } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-size')).toBe(
      'md',
    );
  });

  test.each(['sm', 'md'] as const)('applies data-cinder-size="%s"', (size) => {
    const { container } = render(StatusDot, { props: { status: 'online', size } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-size')).toBe(
      size,
    );
  });
});

describe('StatusDot status attribute (color via CSS)', () => {
  test.each(ALL_STATUSES.map((status) => [status]))('renders data-cinder-status="%s"', (status) => {
    const { container } = render(StatusDot, { props: { status } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-status')).toBe(
      status,
    );
  });

  test('renders data-cinder-status="success" without throwing', () => {
    const { container } = render(StatusDot, { props: { status: 'success' } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-status')).toBe(
      'success',
    );
  });

  test('renders data-cinder-status="accent" without throwing', () => {
    const { container } = render(StatusDot, { props: { status: 'accent' } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-status')).toBe(
      'accent',
    );
  });

  test('does not apply inline color styles — color is driven by CSS only', () => {
    const { container } = render(StatusDot, { props: { status: 'online' } });
    const root = container.querySelector<HTMLElement>('.cinder-status-dot');
    const indicator = container.querySelector<HTMLElement>('.cinder-status-dot__indicator');
    expect(root?.getAttribute('style')).toBeNull();
    expect(indicator?.getAttribute('style')).toBeNull();
  });
});

describe('StatusDot label rendering', () => {
  test('renders the visible label when label is provided and labelVisible defaults to true', () => {
    const { container } = render(StatusDot, {
      props: { status: 'online', label: 'Online' },
    });
    const label = container.querySelector('.cinder-status-dot__label');
    expect(label).not.toBeNull();
    expect(label?.textContent).toBe('Online');
  });

  test('omits the visible label when labelVisible is false', () => {
    const { container } = render(StatusDot, {
      props: { status: 'online', label: 'Online', labelVisible: false },
    });
    expect(container.querySelector('.cinder-status-dot__label')).toBeNull();
  });

  test('StatusDot with only status renders a word', () => {
    const { container } = render(StatusDot, { props: { status: 'online' } });
    const label = container.querySelector('.cinder-status-dot__label');
    expect(label?.textContent).toBe('Online');
  });

  test.each(ALL_STATUSES)('a bare status="%s" dot renders its own default word', (status) => {
    const { container } = render(StatusDot, { props: { status } });
    const word = container.querySelector('.cinder-status-dot__label')?.textContent;
    expect(word).toBe(`${status.charAt(0).toUpperCase()}${status.slice(1)}`);
  });

  test('a StatusDot with no props at all renders the neutral word', () => {
    const { container } = render(StatusDot, { props: {} });
    expect(container.querySelector('.cinder-status-dot__label')?.textContent).toBe('Neutral');
  });

  test('an explicit label replaces the default word', () => {
    const { container } = render(StatusDot, { props: { status: 'online', label: 'Healthy' } });
    expect(container.querySelector('.cinder-status-dot__label')?.textContent).toBe('Healthy');
  });

  test('labelVisible=false hides the default word but keeps it as the accessible name', () => {
    const { container } = render(StatusDot, { props: { status: 'warning', labelVisible: false } });
    const root = container.querySelector('.cinder-status-dot');
    expect(container.querySelector('.cinder-status-dot__label')).toBeNull();
    expect(root?.getAttribute('aria-label')).toBe('Warning');
  });

  test('omits the visible label when label is an empty string', () => {
    const { container } = render(StatusDot, { props: { status: 'online', label: '' } });
    expect(container.querySelector('.cinder-status-dot__label')).toBeNull();
  });

  test('omits the visible label when label is whitespace-only', () => {
    const { container } = render(StatusDot, { props: { status: 'online', label: '   ' } });
    expect(container.querySelector('.cinder-status-dot__label')).toBeNull();
  });
});

describe('StatusDot accessible name (WCAG 1.4.1)', () => {
  test('root has role="img" so the static indicator has a graphic semantic with a name', () => {
    const { container } = render(StatusDot, { props: { status: 'online' } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('role')).toBe('img');
  });

  test('names the dot with its default word when no label is provided', () => {
    const { container } = render(StatusDot, { props: { status: 'danger' } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Danger',
    );
  });

  test('uses label text as aria-label when labelVisible is false but label is provided', () => {
    const { container } = render(StatusDot, {
      props: { status: 'danger', label: 'Database unavailable', labelVisible: false },
    });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Database unavailable',
    );
  });

  test('falls back to aria-label={status} when labelVisible is false and label is empty', () => {
    const { container } = render(StatusDot, {
      props: { status: 'warning', label: '', labelVisible: false },
    });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'warning',
    );
  });

  test('uses label text as aria-label when a visible label is rendered', () => {
    const { container } = render(StatusDot, {
      props: { status: 'online', label: 'Online' },
    });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Online',
    );
    expect(within(container).getByRole('img', { name: 'Online' })).not.toBeNull();
  });

  test('consumer-supplied aria-label overrides the automatic fallback', () => {
    const { container } = render(StatusDot, {
      props: { status: 'pending', 'aria-label': 'Deployment in progress' },
    });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Deployment in progress',
    );
  });

  test('consumer-supplied aria-label is preserved even when a visible label is rendered', () => {
    const { container } = render(StatusDot, {
      props: {
        status: 'online',
        label: 'Online',
        'aria-label': 'Server is currently online and accepting connections',
      },
    });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Server is currently online and accepting connections',
    );
  });

  test('empty-string aria-label from consumer does not blank the accessible name', () => {
    const { container } = render(StatusDot, {
      props: { status: 'danger', 'aria-label': '' },
    });
    // An empty override would hide the element from AT — treat it as "no
    // override" and fall through to the automatic status fallback instead.
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Danger',
    );
  });

  test('whitespace-only aria-label from consumer does not blank the accessible name', () => {
    const { container } = render(StatusDot, {
      props: { status: 'danger', 'aria-label': '   ' },
    });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Danger',
    );
  });

  test('live=true exposes status text through a hidden live label without connection preset text', () => {
    const { container } = render(StatusDot, {
      props: { status: 'pending', live: true },
    });
    const root = container.querySelector('.cinder-status-dot');

    expect(root?.getAttribute('role')).toBe('status');
    expect(root?.getAttribute('aria-label')).toBeNull();
    expect(root?.getAttribute('data-cinder-status')).toBe('pending');
    expect(root?.hasAttribute('data-cinder-state')).toBe(false);
    // The default word is the visible label, and it is also the live region's name.
    expect(container.querySelector('.cinder-status-dot__label')?.textContent).toBe('Pending');
    expect(container.querySelector('.cinder-sr-only')).toBeNull();
  });
});

describe('StatusDot connection preset', () => {
  const states = [
    ['connected', 'online', 'Connected'],
    ['connecting', 'warning', 'Connecting'],
    ['disconnected', 'offline', 'Disconnected'],
    ['error', 'danger', 'Error'],
  ] as const;

  test.each(states)(
    'connectionState="%s" derives status, live role, and label',
    (state, status, label) => {
      const { container } = render(StatusDot, { props: { connectionState: state } });
      const root = container.querySelector('.cinder-status-dot');

      expect(root?.getAttribute('data-cinder-state')).toBe(state);
      expect(root?.getAttribute('data-cinder-status')).toBe(status);
      expect(root?.getAttribute('role')).toBe('status');
      expect(root?.getAttribute('aria-live')).toBe('polite');
      expect(root?.getAttribute('aria-atomic')).toBe('true');
      expect(root?.textContent).toContain(label);
    },
  );

  test('live=false keeps the static image semantics for a connection preset', () => {
    const { container } = render(StatusDot, {
      props: { connectionState: 'connected', live: false },
    });
    const root = container.querySelector('.cinder-status-dot');

    expect(root?.getAttribute('role')).toBe('img');
    expect(root?.getAttribute('aria-label')).toBe('Connected');
    expect(root?.hasAttribute('aria-live')).toBe(false);
  });

  test('labelVisible=false keeps hidden text and an accessible name for the live-region preset', () => {
    const { container } = render(StatusDot, {
      props: { connectionState: 'connected', labelVisible: false },
    });
    const root = container.querySelector('.cinder-status-dot');

    expect(root?.getAttribute('role')).toBe('status');
    expect(root?.getAttribute('aria-label')).toBe('Connected');
    expect(root?.textContent).toContain('Connected');
    expect(container.querySelector('.cinder-sr-only')?.textContent).toBe('Connected');
  });

  test('labelVisible=false exposes the provided label as the live-region accessible name', () => {
    const { container } = render(StatusDot, {
      props: { connectionState: 'connecting', label: 'streaming', labelVisible: false },
    });
    const root = container.querySelector('.cinder-status-dot');

    expect(root?.getAttribute('role')).toBe('status');
    expect(root?.getAttribute('aria-label')).toBe('streaming');
    expect(within(container).getByRole('status', { name: 'streaming' })).not.toBeNull();
  });

  test('labelVisible=false exposes a consumer aria-label as the live-region accessible name', () => {
    const { container } = render(StatusDot, {
      props: { connectionState: 'connected', 'aria-label': 'streaming', labelVisible: false },
    });
    expect(within(container).getByRole('status', { name: 'streaming' })).not.toBeNull();
  });

  test('consumer aria-label is preserved as live-region text', () => {
    const { container } = render(StatusDot, {
      props: { connectionState: 'connected', 'aria-label': 'WebSocket connected' },
    });
    const root = container.querySelector('.cinder-status-dot');
    const visibleLabel = container.querySelector('.cinder-status-dot__label');

    expect(root?.getAttribute('role')).toBe('status');
    expect(root?.getAttribute('aria-label')).toBeNull();
    expect(visibleLabel?.textContent).toBe('Connected');
    expect(visibleLabel?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.cinder-sr-only')?.textContent).toBe('WebSocket connected');
  });
});

describe('StatusDot wordTone (row 33h)', () => {
  test('the default leaves the word muted and stamps no word-tone attribute', () => {
    const { container } = render(StatusDot, {
      props: { status: 'success', label: 'Found 3 tools' },
    });
    expect(
      container.querySelector('.cinder-status-dot')?.hasAttribute('data-cinder-word-tone'),
    ).toBe(false);
  });

  test('status paints a success word in the success text colour and keeps the dot', async () => {
    const { container } = render(StatusDot, {
      props: { status: 'success', label: 'Found 3 tools', wordTone: 'status' },
    });
    const root = container.querySelector('.cinder-status-dot');
    expect(root?.getAttribute('data-cinder-word-tone')).toBe('status');
    expect(root?.getAttribute('data-cinder-status')).toBe('success');
    expect(root?.textContent).toContain('Found 3 tools');
    const css = await Bun.file(new URL('./status-dot.css', import.meta.url)).text();
    expect(css).toMatch(
      /\[data-cinder-word-tone='status'\]\[data-cinder-status='success'\][^{]*\{[^}]*--_cinder-status-dot-word-color:\s*var\(--cinder-status-success-text\)/s,
    );
  });

  test('a word from the table stays muted for success unless the caller asks for status', () => {
    const { container } = render(StatusDot, { props: { word: 'Connected' } });
    expect(
      container.querySelector('.cinder-status-dot')?.hasAttribute('data-cinder-word-tone'),
    ).toBe(false);
  });
});

describe('StatusDot qualifier (row 09q)', () => {
  test('draws the qualifier as its own piece after the word, with no separator in the visible text', () => {
    const { container } = render(StatusDot, { props: { word: 'Missed runs', qualifier: 4 } });
    const root = container.querySelector('.cinder-status-dot');
    const label = container.querySelector('.cinder-status-dot__label');
    const qualifier = label?.querySelector('.cinder-status-dot__qualifier');
    expect(qualifier?.textContent).toBe('4');
    // A count keeps tabular numerals.
    expect(qualifier?.hasAttribute('data-cinder-numeric')).toBe(true);
    // The word, a space, then the qualifier: no comma and no middle dot between them.
    const visible = label?.textContent?.replaceAll(/\s+/g, ' ').trim();
    expect(visible).toBe('Missed runs 4');
    expect(visible).not.toContain(',');
    expect(visible).not.toContain(String.fromCodePoint(0xb7));
    // The accessible name keeps a pause between the two.
    expect(root?.getAttribute('aria-label')).toBe('Missed runs, 4');
  });

  test('draws the qualifier a weight and a colour step lighter than the word', async () => {
    const css = await Bun.file(new URL('./status-dot.css', import.meta.url)).text();
    expect(css).toMatch(
      /\.cinder-status-dot__qualifier \{[^}]*color: var\(--cinder-text-muted\);[^}]*font-weight: var\(--cinder-font-normal\);/,
    );
    expect(css).toMatch(/__qualifier\[data-cinder-numeric\] \{[^}]*tabular-nums/);
    const phrase = render(StatusDot, { props: { word: 'Running', qualifier: 'checking' } });
    expect(
      phrase.container
        .querySelector('.cinder-status-dot__qualifier')
        ?.hasAttribute('data-cinder-numeric'),
    ).toBe(false);
  });

  test('the qualifier does not change the tone of its word', () => {
    const { container } = render(StatusDot, { props: { word: 'Missed runs', qualifier: 4 } });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-status')).toBe(
      'warning',
    );
  });

  test('a qualifier on Done is neutral, as the word table has it for a qualified Done', () => {
    const { container } = render(StatusDot, {
      props: { word: 'Done', qualifier: 'refund not issued' },
    });
    expect(container.querySelector('.cinder-status-dot')?.getAttribute('data-cinder-status')).toBe(
      'neutral',
    );
  });

  test('a qualifier of 0 is shown, and a blank one is not', () => {
    const zero = render(StatusDot, { props: { word: 'Missed runs', qualifier: 0 } });
    expect(zero.container.querySelector('.cinder-status-dot__qualifier')?.textContent).toBe('0');
    expect(zero.container.querySelector('.cinder-status-dot')?.getAttribute('aria-label')).toBe(
      'Missed runs, 0',
    );
    const blank = render(StatusDot, { props: { word: 'Missed runs', qualifier: '  ' } });
    expect(blank.container.querySelector('.cinder-status-dot__label')?.textContent).toBe(
      'Missed runs',
    );
  });

  test('an explicit label still wins over the word and its qualifier', () => {
    const { container } = render(StatusDot, {
      props: { word: 'Missed runs', qualifier: 4, label: 'Four missed' },
    });
    expect(container.querySelector('.cinder-status-dot__label')?.textContent).toBe('Four missed');
  });
});

describe('StatusDot CSS contract', () => {
  test('connection presets tint the root text with their semantic state colors', async () => {
    const css = await Bun.file(new URL('./status-dot.css', import.meta.url)).text();
    expect(css).toContain("data-cinder-state='connected']");
    expect(css).toContain('color: var(--cinder-status-success-text)');
    expect(css).toContain("data-cinder-state='connecting']");
    expect(css).toContain('color: var(--cinder-status-warning-text)');
    expect(css).toContain("data-cinder-state='disconnected']");
    expect(css).toContain('color: var(--cinder-text-muted)');
    expect(css).toContain("data-cinder-state='error']");
    expect(css).toContain('color: var(--cinder-status-danger-text)');
  });

  test('neutral status uses --cinder-border-strong not --cinder-text-muted', async () => {
    const css = await Bun.file(new URL('./status-dot.css', import.meta.url)).text();
    expect(css).toContain("data-cinder-status='neutral']");
    expect(css).toContain('--cinder-status-dot-color: var(--cinder-border-contrast)');
    // Ensure the neutral rule no longer points to text-muted (which offline also uses)
    const neutralBlock = css.match(/\[data-cinder-status='neutral'\]\s*\{[^}]*\}/)?.[0] ?? '';
    expect(neutralBlock).not.toContain('--cinder-text-muted');
  });
});

describe('StatusDot legibility next to other things', () => {
  const css = Bun.file(new URL('./status-dot.css', import.meta.url)).text();

  test('the two sizes are four pixels apart, so the size prop is visible', async () => {
    const source = await css;
    expect(source).toMatch(/data-cinder-size='sm'\] \{\s*--cinder-status-dot-size: 0\.375rem/);
    expect(source).toMatch(/data-cinder-size='md'\] \{\s*--cinder-status-dot-size: 0\.625rem/);
  });

  test('the word sets the baseline, so the row sits on the line of the text beside it', async () => {
    const source = await css;
    const root = source.match(/\.cinder-status-dot \{([^}]*)\}/)?.[1] ?? '';
    expect(root).toContain('align-items: baseline');
    expect(root).toContain('vertical-align: baseline');
    expect(root).not.toContain('vertical-align: middle');
    const dot = source.match(/\.cinder-status-dot__indicator \{([^}]*)\}/)?.[1] ?? '';
    expect(dot).toContain('align-self: center');
  });

  test('an in-progress dot wears a halo, so Running is not the same dot as Canceled', async () => {
    const source = await css;
    expect(source).toMatch(
      /data-cinder-status='info'\] \.cinder-status-dot__indicator \{\s*box-shadow:/,
    );
  });
});
