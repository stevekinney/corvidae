import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

/**
 * COR-2311: space first, then tone, then a border, with elevation for anything that floats. A
 * container root draws a structural-tier border (`--cinder-border`, `-muted`, `-strong`; never the
 * 3:1 `-control` tier) only when it is a panel, a floating surface, a status, or a small control
 * chip, and each one is named here. A component outside the list that adds one fails, so a new
 * card-like container has to choose a tone or a shadow, or be added here with a reason.
 */
describe('COR-2311: container roots draw no structural border unless allowlisted', () => {
  // Every component workspace's `src/components`: core's and each extracted family's.
  const WORKSPACES_ROOT = join(import.meta.dirname, '..', '..', '..');
  const COMPONENT_ROOTS = readdirSync(WORKSPACES_ROOT)
    .map((workspace) => join(WORKSPACES_ROOT, workspace, 'src', 'components'))
    .filter((root) => existsSync(root));

  const EXCEPTIONS: Record<string, string> = {
    accordion: 'a stack of panels, each a real outlined region',
    alert: 'a status role; the border carries the tone',
    'access-gate': 'a framed gate panel',
    banner: 'a full-width status strip; every tone paints the rule in its own fill',
    button: 'a control; the border is its boundary',
    'description-list': 'rules between rows are its structure',
    'docked-action-bar': 'docked chrome; the rule separates it from the page',
    'error-state': 'a framed status panel',
    'find-bar': 'docked chrome; the rule separates it from content',
    footer: 'page chrome; the rule separates it from content',
    'form-actions': 'a docked action row; the rule separates it from the form',
    'navigation-bar': 'page chrome; the rule separates it from content',
    'accordion-item': 'the rule between items is its structure',
    avatar: 'a small identity chip, not a container',
    badge: 'a small label chip, not a container',
    'badge-group': 'a small pill chip holding badges, not a container',
    'menu-bar': 'application chrome; the bar is what makes its menus read as one set',
    callout: 'a status role; the border carries the tone',
    'capability-gate': 'a status panel',
    collapsible: 'a real panel with a disclosure',
    'data-grid': 'a framed data surface with its own scroll box',
    'hover-card': 'floats; the border keeps it legible over content',
    kbd: 'a key cap, not a container',
    message: 'a message bubble',
    'payload-inspector': 'a framed code region',
    popover: 'floats; the border keeps it legible over content',
    'preview-panel': 'a framed preview region',
    'pricing-card': 'a marketing panel',
    'share-card': 'a marketing panel',
    'source-diff-viewer': 'a framed code region',
    'statistic-group': 'the `cards` and `shared-borders` variants are bordered panels',
    surface: 'the explicit bordered surface primitive',
    'terminal-frame': 'a framed code region',
    testimonial: 'a marketing panel; its `surface="card"` frame is a bordered quote card',
    'theme-switch': 'a control track',
    'tool-call-panel': 'a framed panel inside a conversation',
  };

  const BORDER_DECLARATION =
    /(?:^|[;\s])border(?:-(?:top|bottom|left|right|block|inline)(?:-(?:start|end))?)?(?:-color)?:\s*([^;]+);/g;

  // An explicit opt-in the component documents (`edge="border"`, `divider`) is not a default.
  const OPT_IN = /\[data-cinder-(?:edge='border'|divider='true')\]/;

  function rootSelector(name: string): RegExp {
    return new RegExp(`^\\.cinder-${name}(?:\\.[-\\w]+|\\[[^\\]]+\\])*$`);
  }

  function bordered(): string[] {
    const found: string[] = [];
    for (const [root, name] of COMPONENT_ROOTS.flatMap((directory) =>
      readdirSync(directory).map((entry) => [directory, entry] as const),
    )) {
      const path = join(root, name, `${name}.css`);
      if (!existsSync(path)) continue;
      const source = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) =>
        ' '.repeat(c.length),
      );
      const subject = rootSelector(name);
      for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = match[1]!.split(',').map((part) => part.replace(/\s+/g, ' ').trim());
        if (!selectors.some((selector) => subject.test(selector) && !OPT_IN.test(selector)))
          continue;
        const edges = match[2]!.match(BORDER_DECLARATION) ?? [];
        if (edges.some((edge) => /--cinder-border(-muted|-strong)?\)/.test(edge))) found.push(name);
      }
    }
    return found;
  }

  test('recognizes modifiers on a root while excluding its parts and descendants', () => {
    const subject = rootSelector('example');
    expect(subject.test(".cinder-example.example-variant-quiet[data-dense='true']")).toBe(true);
    expect(subject.test('.cinder-example .example-variant-quiet')).toBe(false);
    expect(subject.test('.cinder-example__label.example-variant-quiet')).toBe(false);
  });

  test('only the named components draw a structural border on their root', () => {
    const unexpected = bordered().filter((name) => !(name in EXCEPTIONS));
    expect(
      unexpected,
      'A component root draws a structural-tier border. Separate it with space or a surface tone, ' +
        'a floating one with a shadow token, or add it to EXCEPTIONS with the reason it is a panel.',
    ).toEqual([]);
  });

  test('the allowlist holds only components that still draw one', () => {
    const drawing = new Set(bordered());
    expect(Object.keys(EXCEPTIONS).filter((name) => !drawing.has(name))).toEqual([]);
  });

  test.each(['card', 'stacked-list-item', 'page-header', 'segmented-control'])(
    '%s is borderless by default',
    (name) => {
      expect(bordered()).not.toContain(name);
    },
  );
});
