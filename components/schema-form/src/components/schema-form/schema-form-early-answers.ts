/**
 * What a person answered in the server's HTML before the script arrived (COR-3672). A field that
 * takes early input and reports it says so in its markup, and is left to do that. Every other one
 * is read before hydration writes the seed over it, and entered again once the fields are
 * listening. Nothing here makes up focus or blur: a field may still be being typed in.
 */

import { TAKE_TEXT_EVENT } from '@lostgradient/foundation/_internal/server-field.ts';

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Enters one answer again. */
type EarlyAnswer = () => void;

const CONTROLS =
  'input:not([type="hidden"], [type="submit"], [type="button"], [type="reset"], [type="file"]), textarea, select';

/** Marks a field, or its control, that takes what was entered before hydration and reports it. */
const TAKES_ITS_OWN = '[data-cinder-takes-early-input]';

/** The option a `<select>` shows before anyone touches it. */
function servedIndex(select: HTMLSelectElement): number {
  const marked = Array.from(select.options).findIndex((option) => option.defaultSelected);
  return marked === -1 ? 0 : marked;
}

/**
 * The text an untouched field shows for what the server wrote into it. A browser shows some values
 * differently, such as a one-line input dropping a line break, and nobody typed that.
 */
function servedText(control: HTMLInputElement | HTMLTextAreaElement): string {
  const probe = document.createElement(control instanceof HTMLInputElement ? 'input' : 'textarea');
  if (probe instanceof HTMLInputElement) probe.type = control.type;
  probe.value = control.defaultValue;
  return probe.value;
}

function announce(control: Control, type: 'input' | 'change'): void {
  control.dispatchEvent(new Event(type, { bubbles: true }));
}

function chosenAgain(select: HTMLSelectElement): EarlyAnswer {
  const chosen = Array.from(select.options, (option) => option.selected);
  return () => {
    chosen.forEach((selected, index) => {
      const option = select.options[index];
      if (option) option.selected = selected;
    });
    announce(select, 'input');
    announce(select, 'change');
  };
}

/** A click, from the other state, so every listener a click reaches hears it. */
function checkedAgain(box: HTMLInputElement): EarlyAnswer {
  const checked = box.checked;
  return () => {
    // An unchosen radio is left to the one that was chosen instead of it.
    if (box.type === 'radio' && !checked) return;
    box.checked = !checked;
    box.click();
    box.checked = checked;
  };
}

function typedAgain(control: HTMLInputElement | HTMLTextAreaElement): EarlyAnswer {
  const text = control.value;
  // A date still being typed has no value, only segments, and any write would clear them.
  const unfinished = control.validity.badInput;
  return () => {
    // Text already there is not written again, which would move the cursor of someone typing.
    if (control.value !== text && !(unfinished && control.value === '')) control.value = text;
    announce(control, 'input');
    // A number field keeps a draft and takes it on leaving. It is asked to take it, not left.
    if (control.getAttribute('role') === 'spinbutton') {
      control.dispatchEvent(new CustomEvent(TAKE_TEXT_EVENT));
    } else announce(control, 'change');
  };
}

function isChoice(control: Control): control is HTMLInputElement {
  return control instanceof HTMLInputElement && ['checkbox', 'radio'].includes(control.type);
}

/** What the control holds now. */
function held(control: Control): string {
  if (control instanceof HTMLSelectElement) return String(control.selectedIndex);
  return isChoice(control) ? String(control.checked) : control.value;
}

/** What it holds when nobody has touched the server's HTML. */
function served(control: Control): string {
  if (control instanceof HTMLSelectElement) return String(servedIndex(control));
  return isChoice(control) ? String(control.defaultChecked) : servedText(control);
}

function answerAgain(control: Control): EarlyAnswer {
  if (control instanceof HTMLSelectElement) return chosenAgain(control);
  return isChoice(control) ? checkedAgain(control) : typedAgain(control);
}

/**
 * The field a control is part of: the outermost root a component marked for itself, so a duration's
 * number and unit are one field. A control in no such root is its own.
 */
function fieldOf(control: Control, form: Element): Element {
  let field: Element = control;
  let root = control.closest('[data-cinder-adopt]');
  while (root && form.contains(root)) {
    field = root;
    root = root.parentElement?.closest('[data-cinder-adopt]') ?? null;
  }
  return field;
}

/**
 * Reads now, and answers with the step that enters again every field with a changed control in it:
 * all of that field's controls, since a number means nothing without its unit, and every menu
 * before any text, so a number is read in the unit that was chosen for it.
 */
function read(
  form: Element,
  controls: Control[],
  changed: (control: Control) => boolean,
): EarlyAnswer {
  const fields = new Set(controls.filter(changed).map((control) => fieldOf(control, form)));
  const whole = controls.filter((control) => fields.has(fieldOf(control, form)));
  const isMenu = (control: Control): number => (control instanceof HTMLSelectElement ? 0 : 1);
  const answers = whole.sort((first, second) => isMenu(first) - isMenu(second)).map(answerAgain);
  return () => {
    for (const answer of answers) answer();
  };
}

/**
 * Going back or reloading, a browser may write the old answers into the controls after the script
 * has started, and says nothing. No control hears of that, so once the page is shown, whatever
 * differs from what the form drew is entered: what it shows is what it sends.
 */
function watchRestore(form: Element): void {
  const [navigation] = performance.getEntriesByType('navigation');
  // Narrowed by its property: not every DOM has the entry's class.
  if (navigation === undefined || !('type' in navigation)) return;
  if (navigation.type !== 'back_forward' && navigation.type !== 'reload') return;
  const controls = Array.from(form.querySelectorAll<Control>(CONTROLS));
  const drawn = new Map(controls.map((control) => [control, held(control)]));
  window.addEventListener(
    'pageshow',
    () => {
      const present = controls.filter((control) => control.isConnected);
      read(form, present, (control) => held(control) !== drawn.get(control))();
    },
    { once: true },
  );
}

/** Puts the cursor back where it is in the field that has focus now. */
function cursorKeeper(form: Element): () => void {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement)) {
    return () => {};
  }
  const { selectionStart, selectionEnd, selectionDirection } = focused;
  if (!form.contains(focused) || selectionStart === null || selectionEnd === null) return () => {};
  return () => {
    // The served value may have decided the input's type, and a date has no selection.
    if (focused.selectionStart === null) return;
    focused.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  };
}

export type EarlyAnswers = {
  /**
   * The text changed in the field that has focus, until it is entered. The form draws it from the
   * start, so hydration never writes over a field someone is typing in.
   */
  typing(id: string): string | undefined;
  /** Enters the early answers again, for the fields to take. */
  enter(): void;
  /** Run once the fields have drawn what they took. */
  settle(): void;
};

/** Reads the answers in the server's form. A form that was never served has none. */
export function readEarlyAnswers(form: Element | null): EarlyAnswers {
  if (form === null) return { typing: () => undefined, enter: () => {}, settle: () => {} };
  const left = Array.from(form.querySelectorAll<Control>(CONTROLS)).filter(
    (control) => !control.closest(TAKES_ITS_OWN),
  );
  const changed = (control: Control): boolean => held(control) !== served(control);
  const enter = read(form, left, changed);
  const restoreCursor = cursorKeeper(form);
  // A date, time or date and time being typed has no value, only segments: `badInput` says so.
  let focused = left.find(
    (control): control is HTMLInputElement | HTMLTextAreaElement =>
      control === document.activeElement &&
      !(control instanceof HTMLSelectElement) &&
      !isChoice(control) &&
      (changed(control) || control.validity.badInput),
  );
  const text = focused?.value;
  const unfinished = focused?.validity.badInput ? focused : undefined;
  // Hydration drops a served `value` by writing the input's value back, which for a date with a
  // segment taken out is empty, and takes the other segments with it. Dropped here, while the edit
  // still holds the value apart from the attribute, there is nothing left for it to drop.
  const takenOut = unfinished && changed(unfinished) ? unfinished : undefined;
  takenOut?.removeAttribute('value');
  return {
    // Unfinished, it is drawn empty for as long as it stays so: drawing anything clears it.
    typing: (id) => {
      if (unfinished?.id === id && unfinished.validity.badInput) return '';
      return focused?.id === id ? text : undefined;
    },
    enter: () => {
      focused = undefined;
      enter();
      // A served date with a segment taken out: the form hears it is unfinished, as it would have,
      // and does not send the date it was served. An empty date stays unsaid, as typing leaves it.
      if (takenOut) announce(takenOut, 'input');
    },
    settle: () => {
      restoreCursor();
      watchRestore(form);
    },
  };
}
