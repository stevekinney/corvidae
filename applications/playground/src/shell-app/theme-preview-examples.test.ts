import { describe, expect, it, spyOn } from 'bun:test';

import { discoverExamples } from '../discover.ts';
import { DRAWS_NOTHING } from './theme-preview-draws-nothing.ts';
import {
  exampleComponentsIn,
  exampleLoaderIn,
  loadExampleDescriptions,
} from './theme-preview-examples.ts';
import { THEME_PREVIEW_SCENES } from './theme-preview-scenes.ts';
import { resolvePreviewSelection } from './theme-preview-selection.ts';

const load = async () => ({ default: null });
const TABLE = {
  button: { label: 'Button', component: load, scenarios: { variants: load } },
};

describe('the examples the theme builder can load', () => {
  it('reads example titles and order from the documentation data', async () => {
    const request = spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        examples: {
          examples: [
            { id: 'second', title: 'New title' },
            { id: 'first', title: 'First' },
          ],
        },
      }),
    );
    try {
      expect(await loadExampleDescriptions('metadata-probe')).toEqual([
        { scenario: 'second', title: 'New title' },
        { scenario: 'first', title: 'First' },
      ]);
      expect(request).toHaveBeenCalledWith('/api/documentation/metadata-probe');
    } finally {
      request.mockRestore();
    }
  });
  it('finds a registered example by its component and scenario', () => {
    expect(exampleLoaderIn(TABLE, 'button/variants')).toBe(load);
  });

  it('names nothing for an id the table does not hold, an inherited key among them', () => {
    for (const id of [
      'button/missing',
      'missing/variants',
      'constructor/x',
      '__proto__/y',
      'button/constructor',
      'button/__proto__',
      'button/variants/extra',
      'button',
      '',
    ]) {
      expect(exampleLoaderIn(TABLE, id), id).toBeUndefined();
    }
  });

  it('lists components that draw something and leaves out those that draw nothing', () => {
    const table = {
      ...TABLE,
      portal: { label: 'Portal', component: load, scenarios: { basic: load } },
    };
    expect(exampleComponentsIn(table).map((component) => component.name)).toEqual(['button']);
  });

  it('every component left out for drawing nothing still has examples, so a rename shows here', async () => {
    for (const name of DRAWS_NOTHING) {
      const examples = await discoverExamples(name);
      expect(examples.length, name).toBeGreaterThan(0);
    }
  });

  it('resolves no preview selection for a component id that names an inherited key', () => {
    for (const id of ['component:__proto__', 'component:constructor', 'component:toString']) {
      expect(resolvePreviewSelection(id), id).toBeUndefined();
    }
  });

  it('every scene the checks use names examples that exist', async () => {
    for (const scene of THEME_PREVIEW_SCENES) {
      for (const id of scene.examples) {
        const [component, scenario] = id.split('/');
        expect(await discoverExamples(component ?? ''), `${scene.id}: ${id}`).toContain(
          scenario ?? '',
        );
      }
    }
  });
});
