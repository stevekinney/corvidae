import { describe, expect, it } from 'bun:test';
import { findMissingStyleMarkers, type StyleMarker } from './style-markers.ts';

const markers: readonly StyleMarker[] = [
  { marker: '.cinder-chat', source: 'chat.css' },
  { marker: '.conversation-transcript-viewport', source: 'conversation-transcript.css' },
];

describe('findMissingStyleMarkers', () => {
  it('reports markers absent from every stylesheet', () => {
    expect(findMissingStyleMarkers(new Map([['chat.css', '.cinder-chat {}']]), markers)).toEqual([
      markers[1]!,
    ]);
  });

  it('accepts markers split across bundled stylesheets', () => {
    expect(
      findMissingStyleMarkers(
        new Map([
          ['chat.css', '.cinder-chat {}'],
          ['session.css', '.conversation-transcript-viewport {}'],
        ]),
        markers,
      ),
    ).toEqual([]);
  });
});
