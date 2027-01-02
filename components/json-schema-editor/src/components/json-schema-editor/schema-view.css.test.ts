/**
 * Round two of the design audit: the fold control was 20px square, a long fact value pushed a row
 * past its box at phone width, and the table kept three columns in a container too narrow for them.
 * Asserted against the stylesheet, since layout is not computed.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

const stylesheet = new URL('./schema-view.css', import.meta.url);

describe('SchemaView stylesheet', () => {
  test('the fold control is at least 24px square', () => {
    const field = declarationsFor(stylesheet, '.cinder-schema-view__field');
    expect(field.get('--_cinder-schema-view-fold')).toBe('1.5rem');
    const fold = declarationsFor(stylesheet, '.cinder-schema-view__fold');
    expect(fold.get('inline-size')).toBe('var(--_cinder-schema-view-fold)');
    expect(fold.get('block-size')).toBe('var(--_cinder-schema-view-fold)');
  });

  test('a fact may shrink and break an unbroken value inside its row', () => {
    const fact = declarationsFor(stylesheet, '.cinder-schema-view__fact');
    expect(fact.get('min-inline-size')).toBe('0');
    expect(fact.get('overflow-wrap')).toBe('anywhere');
    expect(declarationsFor(stylesheet, '.cinder-schema-view__value').get('overflow-wrap')).toBe(
      'anywhere',
    );
  });

  test('the table frame is the container the columns restack by', () => {
    const frame = declarationsFor(stylesheet, '.cinder-schema-view__frame');
    expect(frame.get('container-type')).toBe('inline-size');
  });
});

describe('SchemaView raw-document trigger', () => {
  test('the flat Collapsible trigger stays inside the view instead of overhanging by 8px', () => {
    const trigger = declarationsFor(
      stylesheet,
      ".cinder-schema-view__raw.cinder-collapsible[data-cinder-variant='flat'] > .cinder-collapsible__trigger",
    );
    expect(trigger.get('margin-inline')).toBe('0');
    expect(trigger.get('inline-size')).toBe('100%');
  });
});
