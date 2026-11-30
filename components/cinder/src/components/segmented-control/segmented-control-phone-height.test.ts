import { describe, expect, test } from 'bun:test';

const read = async (name: string) => {
  const source = await Bun.file(new URL(name, import.meta.url)).text();
  return source.replace(/\/\*.*?\*\//gs, '').replace(/\s+/g, ' ');
};

describe('controls that share a row on a phone', () => {
  test('SegmentedControl is drawn at the touch target, the height Select and NumberInput read', async () => {
    const segmented = await read('./segmented-control.css');
    const block =
      /@media \(pointer: coarse\) and \(max-width: 480px\) \{(.*?)\} \} /.exec(segmented)?.[1] ??
      '';
    expect(block).toContain(
      '.cinder-segmented-control .cinder-segmented-control-option { min-block-size: calc(var(--cinder-touch-target-min) - 2px); }',
    );
    expect(block).toContain(
      '.cinder-segmented-control[data-cinder-detached] .cinder-segmented-control-option { min-block-size: var(--cinder-touch-target-min);',
    );
    // Select and NumberInput (through Input) read the md control step, which a coarse pointer
    // raises to the same 44px, so the three controls draw at one height.
    const select = await read('../select/select.css');
    const input = await read('../input/input.css');
    expect(select).toContain('min-height: var(--cinder-control-height-md);');
    expect(input).toContain('--_cinder-input-height: var(--cinder-control-height-md);');
    const foundation = await read('../../styles/foundation.css');
    expect(foundation).toMatch(
      /@media \(pointer: coarse\) \{ :root \{[^}]*--cinder-control-height-md: var\(--cinder-touch-target-min\);/,
    );
  });

  test('a fine pointer keeps the painted heights', async () => {
    const segmented = await read('./segmented-control.css');
    expect(segmented).toContain(
      '--_cinder-segmented-control-height: var(--_cinder-painted-height-md);',
    );
    const outside = segmented.replace(
      /@media \(pointer: coarse\) and \(max-width: 480px\) \{.*?\} \} /,
      '',
    );
    expect(outside).toContain(
      'min-block-size: calc(var(--_cinder-segmented-control-height) - 2px);',
    );
  });
});
