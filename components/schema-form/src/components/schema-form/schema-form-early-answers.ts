/**
 * What a person answered in the server's HTML before the script arrived (COR-3672). A control that
 * takes early input and reports it says so in its markup, and is left to do that. Every other one
 * is read before hydration writes the seed over it, and entered again once the fields are
 * listening, so each field takes it the way it takes a person's own.
 */

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** Enters one answer again. */
type EarlyAnswer = () => void;

const CONTROLS =
  'input:not([type="hidden"], [type="submit"], [type="button"], [type="reset"], [type="file"]), textarea, select';

/** Marks a control that takes what was entered before hydration and reports it (TagInput). */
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
  const type = (entry: string): void => {
    control.value = entry;
    announce(control, 'input');
  };
  return () => {
    if (control.getAttribute('role') !== 'spinbutton') {
      type(text);
      announce(control, 'change');
      return;
    }
    // A number field takes the served text as its own value without reporting it, and reports only a
    // change, on leaving. So it is emptied and left, then typed and left again.
    for (const entry of ['', text]) {
      type(entry);
      control.dispatchEvent(new FocusEvent('blur'));
    }
    if (document.activeElement === control) control.dispatchEvent(new FocusEvent('focus'));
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
  return () =>
    focused.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
}

export type EarlyAnswers = {
  /** Enters the early answers again, for the fields to take. */
  enter(): void;
  /** Run once the fields have drawn what they took. */
  settle(): void;
};

/** Reads the answers in the server's form. A form that was never served has none. */
export function readEarlyAnswers(form: Element | null): EarlyAnswers {
  if (form === null) return { enter: () => {}, settle: () => {} };
  const left = Array.from(form.querySelectorAll<Control>(CONTROLS)).filter(
    (control) => !control.matches(TAKES_ITS_OWN),
  );
  const enter = read(form, left, (control) => held(control) !== served(control));
  const restoreCursor = cursorKeeper(form);
  return {
    enter,
    settle: () => {
      restoreCursor();
      watchRestore(form);
    },
  };
}
