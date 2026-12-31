import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { waitUntil } from '@lostgradient/testing/wait-until';

import { createCredentialInput, InputFailure, startDeadline } from './credential-input.ts';

/** Restoring a terminal: unread text goes before echo comes back, and what came meanwhile after. */
const restoring = ['discard', 'restore', 'discard'];

/** A terminal that records each change of raw mode and everything written to it. */
function fakeTerminal(isTTY = true) {
  const events = new EventEmitter();
  const signalSource = new EventEmitter();
  const modes: boolean[] = [];
  /** What was done to the terminal once it was in raw mode. */
  const steps: string[] = [];
  const raised: string[] = [];
  let screen = '';
  const terminal = Object.assign(events, {
    isTTY,
    setRawMode: (raw: boolean) => {
      modes.push(raw);
      if (!raw) steps.push('restore');
    },
    resume: () => undefined,
    pause: () => undefined,
  });
  const source = (text: string) => new Blob([text]).stream();
  const input = createCredentialInput({
    terminal,
    signalSource,
    write: (text) => {
      // Raw mode must already be on when anything, the prompt included, appears.
      if (screen === '') expect(modes).toEqual([true]);
      screen += text;
    },
    openTyped: () => () => void steps.push('discard'),
    open: () => source(''),
    isTerminalDescriptor: () => false,
    raise: (signal) => {
      // The terminal is already restored when the signal is delivered again.
      raised.push(`${signal} ${modes.at(-1)}`);
    },
  });
  const type = (text: string) => events.emit('data', Buffer.from(text));
  /** Starts a read and returns once its prompt is on the screen. */
  async function prompt(text: string, echo = false, signal = new AbortController().signal) {
    const before = screen.length;
    const reading = input.readTerminal(text, echo, signal);
    // Kept from being an unhandled rejection when a test reads the reason later.
    reading.catch(() => undefined);
    await waitUntil(() => screen.slice(before).includes(text), { message: text });
    return { reading };
  }
  return {
    input,
    events,
    signalSource,
    modes,
    steps,
    raised,
    screen: () => screen,
    type,
    prompt,
    listeners: () =>
      events.listenerCount('data') + events.listenerCount('end') + signalSource.eventNames().length,
  };
}

const idle = () => new AbortController().signal;

async function reasonOf(promise: Promise<string>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error instanceof InputFailure ? error.reason : 'another error';
  }
}

describe('a terminal read', () => {
  test('returns the line without showing it, and restores the terminal at the end', async () => {
    const terminal = fakeTerminal();
    const { reading } = await terminal.prompt('Code: ');
    terminal.type('secretx\u007f\r');
    expect(await reading).toBe('secret');
    expect(terminal.screen()).toBe('Code: \n');
    expect(terminal.modes).toEqual([true]);
    expect(terminal.steps).toEqual([]);
    terminal.input.end();
    terminal.input.end();
    expect(terminal.modes).toEqual([true, false]);
    expect(terminal.steps).toEqual(restoring);
    expect(terminal.listeners()).toBe(0);
  });

  test('reads a character whose bytes arrive apart', async () => {
    const terminal = fakeTerminal();
    const { reading } = await terminal.prompt('Code: ');
    for (const byte of Buffer.from('pä🔑\r')) terminal.events.emit('data', Buffer.from([byte]));
    expect(await reading).toBe('pä🔑');
  });

  test('echoes when asked to, and ignores control characters', async () => {
    const terminal = fakeTerminal();
    const { reading } = await terminal.prompt('Yes? ', true);
    terminal.type('ye\u001bs\n');
    expect(await reading).toBe('yes');
    expect(terminal.screen()).toBe('Yes? yes\n');
  });

  test('discards what is typed before its prompt is shown, and shows none of it', async () => {
    const terminal = fakeTerminal();
    const first = await terminal.prompt('Code: ');
    terminal.type('code\rcode\r');
    expect(await first.reading).toBe('code');
    terminal.type('yes\r');
    const second = terminal.input.readTerminal('Yes? ', true, idle());
    terminal.type('yes\r');
    await waitUntil(() => terminal.screen().includes('Yes? '), { message: 'the second prompt' });
    terminal.type('no\r');
    expect(await second).toBe('no');
    expect(terminal.screen()).toBe('Code: \nYes? no\n');
    expect(terminal.modes).toEqual([true]);
  });

  test.each([
    ['Ctrl-C', (terminal: ReturnType<typeof fakeTerminal>) => terminal.type('se\u0003cret\r')],
    ['Ctrl-\\', (terminal) => terminal.type('se\u001ccret\r')],
    ['Ctrl-D', (terminal) => terminal.type('\u0004')],
    ['the end of input', (terminal) => terminal.events.emit('end')],
    ['SIGINT', (terminal) => terminal.signalSource.emit('SIGINT')],
    ['SIGTERM', (terminal) => terminal.signalSource.emit('SIGTERM')],
    ['SIGHUP', (terminal) => terminal.signalSource.emit('SIGHUP')],
    ['SIGQUIT', (terminal) => terminal.signalSource.emit('SIGQUIT')],
  ])('restores the terminal after %s', async (_name, interrupt) => {
    const terminal = fakeTerminal();
    const { reading } = await terminal.prompt('Code: ');
    interrupt(terminal);
    // Restored at once, so an unhandled signal fails here rather than at the hang guard.
    expect(terminal.modes).toEqual([true, false]);
    expect(terminal.steps).toEqual(restoring);
    // The command handles an interrupted prompt itself.
    expect(terminal.raised).toEqual([]);
    expect(await reasonOf(reading)).toBe('interrupted');
    expect(terminal.listeners()).toBe(0);
  });

  test('shows no prompt once the input has ended', async () => {
    const terminal = fakeTerminal();
    const reading = terminal.input.readTerminal('Code: ', false, idle());
    terminal.events.emit('end');
    expect(await reasonOf(reading)).toBe('interrupted');
    expect(terminal.screen()).toBe('');
    expect(terminal.modes).toEqual([true, false]);
  });

  test.each([
    ['Ctrl-C', 'SIGINT', (terminal: ReturnType<typeof fakeTerminal>) => terminal.type('\u0003')],
    ['Ctrl-\\', 'SIGQUIT', (terminal) => terminal.type('\u001c')],
    ['SIGTERM', 'SIGTERM', (terminal) => terminal.signalSource.emit('SIGTERM', 'SIGTERM')],
    ['SIGQUIT', 'SIGQUIT', (terminal) => terminal.signalSource.emit('SIGQUIT', 'SIGQUIT')],
  ])('%s between prompts restores the terminal and ends the process', async (_n, name, send) => {
    const terminal = fakeTerminal();
    const { reading } = await terminal.prompt('Code: ');
    terminal.type('x\r');
    await reading;
    send(terminal);
    expect(terminal.raised).toEqual([`${name} false`]);
    expect(terminal.steps).toEqual(restoring);
    expect(terminal.listeners()).toBe(0);
  });

  test('restores the terminal at the deadline, even one already passed', async () => {
    const passed = fakeTerminal();
    const abort = new AbortController();
    const { reading } = await passed.prompt('Code: ', false, abort.signal);
    abort.abort();
    expect(await reasonOf(reading)).toBe('timed_out');
    expect(passed.modes).toEqual([true, false]);
    expect(passed.steps).toEqual(restoring);

    const already = fakeTerminal();
    const late = already.input.readTerminal('Code: ', false, AbortSignal.abort());
    expect(await reasonOf(late)).toBe('timed_out');
    expect(already.modes).toEqual([true, false]);
  });

  test('refuses an absurdly long line at its end, with echo off until then', async () => {
    const terminal = fakeTerminal();
    const { reading } = await terminal.prompt('Yes? ', true);
    terminal.type('x'.repeat(5000));
    // The rest of a paste arrives in pieces, and erasing does not make the line short again.
    terminal.type(`rest of the paste${'\u007f'.repeat(5000)}`);
    expect(terminal.modes).toEqual([true]);
    expect(terminal.screen()).toBe(`Yes? ${'x'.repeat(4096)}`);
    terminal.type('\r');
    expect(terminal.modes).toEqual([true, false]);
    expect(terminal.steps).toEqual(restoring);
    expect(await reasonOf(reading)).toBe('too_long');
  });

  test('shows no prompt when unread input could not be thrown away', async () => {
    const terminal = fakeTerminal();
    let written = '';
    const input = createCredentialInput({
      terminal: terminal.events as never,
      signalSource: terminal.signalSource,
      write: (text) => {
        written += text;
      },
      openTyped: () => {
        throw new Error('no such library');
      },
      open: () => new Blob([]).stream(),
    });
    expect(await reasonOf(input.readTerminal('Code: ', false, idle()))).toBe('unreadable');
    expect(written).toBe('');
    expect(terminal.modes).toEqual([]);
    expect(terminal.listeners()).toBe(0);
  });
});

describe('a protected read', () => {
  const reading = (text: string, isTerminalDescriptor = () => false) =>
    createCredentialInput({
      terminal: fakeTerminal(false).events as never,
      signalSource: new EventEmitter(),
      write: () => undefined,
      openTyped: () => () => undefined,
      open: () => new Blob([text]).stream(),
      isTerminalDescriptor,
    });

  test('takes the first line', async () => {
    expect(await reading('code\nrest\n').readProtected('stdin', idle())).toBe('code');
    expect(await reading('code').readProtected(3, idle())).toBe('code');
  });

  test('refuses a terminal, which would show what is typed', async () => {
    const asked: number[] = [];
    const input = reading('code', ((descriptor: number) => {
      asked.push(descriptor);
      return true;
    }) as () => boolean);
    expect(await reasonOf(input.readProtected('stdin', idle()))).toBe('unreadable');
    expect(await reasonOf(input.readProtected(4, idle()))).toBe('unreadable');
    expect(asked).toEqual([0, 4]);
  });

  test('stops at the deadline and at an absurdly long line', async () => {
    const never = createCredentialInput({
      terminal: fakeTerminal(false).events as never,
      signalSource: new EventEmitter(),
      write: () => undefined,
      openTyped: () => () => undefined,
      open: () => new ReadableStream<Uint8Array>(),
      isTerminalDescriptor: () => false,
    });
    const abort = new AbortController();
    const waiting = never.readProtected('stdin', abort.signal);
    abort.abort();
    expect(await reasonOf(waiting)).toBe('timed_out');
    expect(await reasonOf(never.readProtected('stdin', AbortSignal.abort()))).toBe('timed_out');
    const long = reading('x'.repeat(5000));
    expect(await reasonOf(long.readProtected('stdin', idle()))).toBe('too_long');
  });

  test('says only that an unreadable descriptor could not be read', async () => {
    const broken = createCredentialInput({
      terminal: fakeTerminal(false).events as never,
      signalSource: new EventEmitter(),
      write: () => undefined,
      openTyped: () => () => undefined,
      open: () => {
        throw new Error('EBADF /private/path');
      },
      isTerminalDescriptor: () => false,
    });
    expect(await reasonOf(broken.readProtected(9, idle()))).toBe('unreadable');
  });
});

describe('a deadline', () => {
  test('cancelled, never aborts', () => {
    const deadline = startDeadline(60_000);
    deadline.cancel();
    expect(deadline.signal.aborted).toBe(false);
  });
});
