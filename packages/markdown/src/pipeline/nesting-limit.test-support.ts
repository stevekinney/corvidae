/**
 * Counting what a parse does, so tests can bound it without timing it.
 *
 * @module
 */

import type { Root } from 'mdast';
import type { Construct, Event, TokenizeContext } from 'micromark-util-types';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { type Plugin, unified } from 'unified';
import { remarkNestingLimit } from './nesting-limit.js';

/** `[ ! ^ * _ ~ \` $ < > - . @`, space, `a`, and the three line endings. */
const CODES = [91, 33, 94, 42, 95, 126, 96, 36, 60, 62, 45, 46, 64, 32, 97, -5, -4, -3];

/**
 * How many times parsing `source` reads an event.
 *
 * Every walk back over what has been parsed reads events one at a time. Moving
 * events along in a splice is not counted: micromark splices its whole list as
 * it merges text, with or without the limit, and the engine does that in one
 * block.
 */
export function workToParse(source: string, limited: boolean): number {
  let work = 0;
  const counted = new WeakSet<Event[]>();
  const watched = new WeakSet<TokenizeContext>();
  const count = (events: Event[]): Event[] => {
    if (counted.has(events)) return events;
    const proxy = new Proxy(events, {
      get(target, key, receiver) {
        if (key === 'splice') return target.splice.bind(target);
        // An index; no other property name starts with a digit.
        if (typeof key === 'string' && key.charCodeAt(0) < 58) work += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    counted.add(proxy);
    return proxy;
  };
  const watch: Construct = {
    tokenize(_effects, _ok, nok) {
      if (!watched.has(this)) {
        watched.add(this);
        let events = count(this.events);
        Object.defineProperty(this, 'events', {
          get: () => events,
          set: (next: Event[]) => {
            events = count(next);
          },
        });
      }
      return nok;
    },
  };
  const codes = Object.fromEntries(CODES.map((code) => [code, watch]));
  const remarkWatch: Plugin<[], Root> = function () {
    (this.data().micromarkExtensions ??= []).push({ document: codes, flow: codes, text: codes });
  };

  const gfm = unified().use(remarkParse).use(remarkGfm);
  if (limited) gfm.use(remarkNestingLimit).use(remarkWatch).parse(source);
  else gfm.use(remarkWatch).parse(source);
  return work;
}
