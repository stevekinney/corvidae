import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

import { waitUntil } from '@lostgradient/testing/wait-until';

import { createTerminalPrompt, InputFailure } from './terminal-prompt.ts';

/** Restoring a terminal: unread text goes before echo comes back, and what came meanwhile after. */
const restoring = ['discard', 'restore', 'discard'];

/** A terminal that records each change of raw mode and everything written to it. */
function fakeTerminal(maximumCharacters?: number) {
  const events = new EventEmitter();
  const signalSource = new EventEmitter();
  const modes: boolean[] = [];
  /** What was done to the terminal once it was in raw mode. */
  const steps: string[] = [];
  const raised: string[] = [];
  let screen = '';
  const terminal = Object.assign(events, {
    setRawMode: (raw: boolean) => {
      modes.push(raw);
      if (!raw) steps.push('restore');
    },
    resume: () => undefined,
    pause: () => undefined,
  });
  const input = createTerminalPrompt({
    terminal,
    signalSource,
    write: (text) => {
      // Raw mode must already be on when anything, the prompt included, appears.
      if (screen === '') expect(modes).toEqual([true]);
      screen += text;
    },
    openTyped: () => () => void steps.push('discard'),
    raise: (signal) => {
      // The terminal is already restored when the signal is delivered again.
      raised.push(`${signal} ${modes.at(-1)}`);
    },
    ...(maximumCharacters === undefined ? {} : { maximumCharacters }),
  });
  const type = (text: string) => events.emit('data', Buffer.from(text));
  /** Starts a read and returns once its prompt is on the screen. */
  async function prompt(text: string, echo = false, signal = new AbortController().signal) {
    const before = screen.length;
    const reading = input.readLine(text, echo, signal);
    // Kept from being an unhandled rejection when a test reads the reason later.
    reading.catch(() => undefined);
    await waitUntil(() => screen.slice(before).includes(text), { message: text });
    return { reading };
  }
  return {
    input,
    terminal,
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

/** Why a read failed, and the signal it names. */
async function failureOf(promise: Promise<string>): Promise<string> {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    if (!(error instanceof InputFailure)) return 'another error';
    return error.signal === undefined ? error.reason : `${error.reason} by ${error.signal}`;
  }
}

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

test.each([
  ['Backspace', '\u007f'],
  ['Ctrl-H', '\b'],
])('%s erases one whole character, and nothing from an empty line', async (_name, erase) => {
  const terminal = fakeTerminal();
  const { reading } = await terminal.prompt('Yes? ', true);
  terminal.type(`${erase}a🔑ä${erase}${erase}b\r`);
  expect(await reading).toBe('ab');
  expect(terminal.screen()).toBe('Yes? a🔑ä\b \b\b \bb\n');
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
  const second = terminal.input.readLine('Yes? ', true, idle());
  terminal.type('yes\r');
  await waitUntil(() => terminal.screen().includes('Yes? '), { message: 'the second prompt' });
  terminal.type('no\r');
  expect(await second).toBe('no');
  expect(terminal.screen()).toBe('Code: \nYes? no\n');
  expect(terminal.modes).toEqual([true]);
});

describe('restores the terminal and names the signal, if one arrived, after', () => {
  test.each([
    ['Ctrl-C', '', (terminal: ReturnType<typeof fakeTerminal>) => terminal.type('se\u0003cret\r')],
    ['Ctrl-\\', '', (terminal) => terminal.type('se\u001ccret\r')],
    ['Ctrl-D', '', (terminal) => terminal.type('\u0004')],
    ['the end of input', ' by SIGHUP', (terminal) => terminal.events.emit('end')],
    ['SIGINT', ' by SIGINT', (terminal) => terminal.signalSource.emit('SIGINT')],
    ['SIGTERM', ' by SIGTERM', (terminal) => terminal.signalSource.emit('SIGTERM')],
    ['SIGHUP', ' by SIGHUP', (terminal) => terminal.signalSource.emit('SIGHUP')],
    ['SIGQUIT', ' by SIGQUIT', (terminal) => terminal.signalSource.emit('SIGQUIT')],
  ])('%s', async (_name, signal, interrupt) => {
    const terminal = fakeTerminal();
    const { reading } = await terminal.prompt('Code: ');
    interrupt(terminal);
    // Restored at once, so an unhandled signal fails here rather than at the hang guard.
    expect(terminal.modes).toEqual([true, false]);
    expect(terminal.steps).toEqual(restoring);
    // The command handles an interrupted prompt itself.
    expect(terminal.raised).toEqual([]);
    expect(await failureOf(reading)).toBe(`interrupted${signal}`);
    expect(terminal.listeners()).toBe(0);
  });
});

test('a signal that already ended the prompt through its deadline is not raised again', async () => {
  const terminal = fakeTerminal();
  const abort = new AbortController();
  // Registered first, so it runs before the prompt's own listener of the same signal.
  terminal.signalSource.once('SIGINT', () => abort.abort());
  const { reading } = await terminal.prompt('Code: ', false, abort.signal);
  terminal.signalSource.emit('SIGINT');
  expect(await failureOf(reading)).toBe('timed_out');
  expect(terminal.raised).toEqual([]);
  expect(terminal.steps).toEqual(restoring);
});

test('a program continued after a stop hides the rest of the line again', async () => {
  const terminal = fakeTerminal();
  const { reading } = await terminal.prompt('Code: ');
  terminal.type('half');
  // The shell turned echo on meanwhile, and raw mode is set anew only once it has been left.
  terminal.signalSource.emit('SIGCONT');
  expect(terminal.modes).toEqual([true, false, true]);
  terminal.type('rest\r');
  expect(await reading).toBe('halfrest');
  expect(terminal.screen()).toBe('Code: \n');
  terminal.input.end();
  terminal.signalSource.emit('SIGCONT');
  expect(terminal.modes).toEqual([true, false, true, false]);
  expect(terminal.listeners()).toBe(0);
});

test('a continued program that cannot hide the line again asks no further', async () => {
  const terminal = fakeTerminal();
  const { reading } = await terminal.prompt('Code: ');
  terminal.terminal.setRawMode = () => {
    throw new Error('setRawMode failed with errno: 5');
  };
  terminal.signalSource.emit('SIGCONT');
  expect(terminal.listeners()).toBe(0);
  expect(await failureOf(reading)).toBe('interrupted by SIGHUP');
});

test('shows no prompt once the input has ended', async () => {
  const terminal = fakeTerminal();
  const reading = terminal.input.readLine('Code: ', false, idle());
  terminal.events.emit('end');
  // Checked before the wait, which would never end if the end of the input went unnoticed.
  expect(terminal.listeners()).toBe(0);
  expect(await failureOf(reading)).toBe('interrupted');
  expect(terminal.screen()).toBe('');
  expect(terminal.modes).toEqual([true, false]);
});

test('a terminal that has gone, and cannot be restored, interrupts the prompt', async () => {
  const terminal = fakeTerminal();
  const { reading } = await terminal.prompt('Code: ');
  terminal.terminal.setRawMode = () => {
    throw new Error('setRawMode failed with errno: 5');
  };
  terminal.events.emit('end');
  expect(terminal.listeners()).toBe(0);
  expect(await failureOf(reading)).toBe('interrupted by SIGHUP');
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
  expect(await failureOf(reading)).toBe('timed_out');
  expect(passed.modes).toEqual([true, false]);
  expect(passed.steps).toEqual(restoring);

  const already = fakeTerminal();
  const late = already.input.readLine('Code: ', false, AbortSignal.abort());
  expect(await failureOf(late)).toBe('timed_out');
  expect(already.modes).toEqual([true, false]);
});

test('refuses a line over the limit at its end, with echo off until then', async () => {
  const terminal = fakeTerminal(4096);
  const { reading } = await terminal.prompt('Yes? ', true);
  terminal.type('x'.repeat(5000));
  // The rest of a paste arrives in pieces, and erasing does not make the line short again.
  terminal.type(`rest of the paste${'\u007f'.repeat(5000)}`);
  expect(terminal.modes).toEqual([true]);
  expect(terminal.screen()).toBe(`Yes? ${'x'.repeat(4096)}`);
  terminal.type('\r');
  expect(terminal.modes).toEqual([true, false]);
  expect(terminal.steps).toEqual(restoring);
  expect(await failureOf(reading)).toBe('too_long');
});

test('accepts a line of any length without a limit', async () => {
  const terminal = fakeTerminal();
  const { reading } = await terminal.prompt('Key: ');
  terminal.type(`${'x'.repeat(100_000)}\r`);
  expect(await reading).toHaveLength(100_000);
});

test('shows no prompt when unread input could not be thrown away', async () => {
  const terminal = fakeTerminal();
  let written = '';
  const input = createTerminalPrompt({
    terminal: terminal.terminal,
    signalSource: terminal.signalSource,
    write: (text) => {
      written += text;
    },
    openTyped: () => {
      throw new Error('no such library');
    },
  });
  expect(await failureOf(input.readLine('Code: ', false, idle()))).toBe('unreadable');
  expect(written).toBe('');
  expect(terminal.modes).toEqual([]);
  expect(terminal.listeners()).toBe(0);
});
