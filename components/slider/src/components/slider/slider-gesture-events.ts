import { on } from 'svelte/events';
import type { SliderValue } from './slider.types.ts';

export interface SliderGesture {
  pointer?: number;
  key?: string;
  initial: SliderValue;
  last: SliderValue;
  changed: boolean;
}

/** Install global input listeners only for the lifetime of an active gesture. */
export function listenToGesture(handlers: {
  move: (event: PointerEvent) => void;
  end: (event: PointerEvent) => void;
  cancel: (event: PointerEvent) => void;
  keydown: (event: KeyboardEvent) => void;
  keyup: (event: KeyboardEvent) => void;
  blur: () => void;
}): () => void {
  const removeListeners = [
    on(document, 'pointermove', handlers.move),
    on(document, 'pointerup', handlers.end),
    on(document, 'pointercancel', handlers.cancel),
    on(document, 'lostpointercapture', handlers.cancel),
    on(document, 'keydown', handlers.keydown),
    on(document, 'keyup', handlers.keyup),
    on(window, 'blur', handlers.blur),
  ];
  return () => {
    for (const remove of removeListeners) remove();
  };
}
