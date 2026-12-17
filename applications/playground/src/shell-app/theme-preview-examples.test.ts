import { describe, expect, it } from 'bun:test';

import { discoverExamples } from '../discover.ts';
import { exampleLoaderIn } from './theme-preview-examples.ts';
import { THEME_PREVIEW_SCENES } from './theme-preview-scenes.ts';
import { resolvePreviewSelection } from './theme-preview-selection.ts';

const load = async () => ({ default: null });
const TABLE = {
  button: { component: load, scenarios: { variants: load } },
};

describe('the examples the theme builder can load', () => {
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
