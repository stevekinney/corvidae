import { Schema, type Node as ProseMirrorNode } from '@milkdown/kit/prose/model';
import { EditorState } from '@milkdown/kit/prose/state';
import { describe, expect, test } from 'bun:test';
import { takeListMarkers } from './list-markers.ts';

/** The list nodes as Milkdown 7.24.0 and newer has them; the older ones keep no marker. */
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    text: { group: 'inline' },
    paragraph: { content: 'inline*', group: 'block' },
    heading: { content: 'inline*', group: 'block', attrs: { id: { default: '' } } },
    list_item: { content: 'block+', attrs: { label: { default: '•' } } },
    bullet_list: { content: 'list_item+', group: 'block', attrs: { marker: { default: null } } },
    ordered_list: {
      content: 'list_item+',
      group: 'block',
      attrs: { delimiter: { default: null } },
    },
  },
  marks: { emphasis: { attrs: { marker: { default: '*' } } } },
});

const item = (text: string, label = '•', ...rest: ProseMirrorNode[]) =>
  schema.node('list_item', { label }, [schema.node('paragraph', null, schema.text(text)), ...rest]);
const bullets = (marker: string, ...items: ProseMirrorNode[]) =>
  schema.node('bullet_list', { marker }, items);
const numbers = (delimiter: string, text: string) =>
  schema.node('ordered_list', { delimiter }, item(text, `1${delimiter}`));
const emphasized = (marker: string) =>
  schema.node('paragraph', null, schema.text('a', [schema.mark('emphasis', { marker })]));
const heading = (id: string) => schema.node('heading', { id }, schema.text('Title'));
const transactionOn = (...blocks: ProseMirrorNode[]) =>
  EditorState.create({ doc: schema.node('doc', null, blocks) }).tr;

describe('takeListMarkers', () => {
  test('takes every marker, nested ones too, and leaves the rest as it is', () => {
    const transaction = transactionOn(
      heading('editor-heading-1'),
      bullets('-', item('a', '•', bullets('-', item('b')))),
      numbers('.', 'c'),
    );
    const before = transaction.selection.toJSON();
    const given = schema.node('doc', null, [
      heading(''),
      bullets('*', item('a', '•', bullets('+', item('b')))),
      numbers(')', 'c'),
    ]);
    expect(takeListMarkers(transaction, given)).toBe(true);
    const [title, list, numbered] = transaction.doc.children;
    expect(title?.attrs['id']).toBe('editor-heading-1');
    expect(list?.attrs['marker']).toBe('*');
    expect(list?.firstChild?.lastChild?.attrs['marker']).toBe('+');
    expect(numbered?.attrs['delimiter']).toBe(')');
    expect(transaction.selection.toJSON()).toEqual(before);
  });

  test('changes nothing when more than the markers differs', () => {
    for (const given of [
      [bullets('*', item('b'))],
      [bullets('*', item('a'), item('b'))],
      [numbers('.', 'a')],
      [bullets('*', item('a')), emphasized('*')],
    ]) {
      const transaction = transactionOn(bullets('-', item('a')));
      expect(takeListMarkers(transaction, schema.node('doc', null, given))).toBe(false);
      expect(transaction.docChanged).toBe(false);
    }
  });

  test('takes no other marker for a list marker', () => {
    const transaction = transactionOn(emphasized('_'));
    expect(takeListMarkers(transaction, schema.node('doc', null, [emphasized('*')]))).toBe(false);
  });
});
