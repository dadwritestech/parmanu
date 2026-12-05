import { describe, expect, test } from 'bun:test';
import { type StatusInput, StatusLine } from '../../src/tui/statusline';

const input = (over: Partial<StatusInput> = {}): StatusInput => ({
  version: '1',
  cwd: '/r',
  model: 'm1',
  session_id: 's1',
  tokens_in: 0,
  tokens_out: 0,
  cost_usd: 0,
  ...over,
});

describe('StatusLine', () => {
  test('runs the command with the state as JSON; the first line is shown; same state does not run again', async () => {
    const seen: string[] = [];
    let changes = 0;
    const sl = new StatusLine('my-cmd', () => changes++, async (cmd, stdin) => {
      seen.push(`${cmd} ${JSON.parse(stdin).model}`);
      return `[${JSON.parse(stdin).model}] ok\nsecond line\n`;
    });
    sl.update(input());
    await sl.idle();
    sl.update(input());
    await sl.idle();
    expect(seen).toEqual(['my-cmd m1']);
    expect(sl.text).toBe('[m1] ok');
    expect(changes).toBe(1);
    sl.update(input({ model: 'm2' }));
    await sl.idle();
    expect(sl.text).toBe('[m2] ok');
  });

  test('one run at a time: updates during a run collapse to the last; a failing run keeps the line', async () => {
    const seen: string[] = [];
    let fail = false;
    const sl = new StatusLine('c', () => {}, async (_c, stdin) => {
      const m = JSON.parse(stdin).model as string;
      seen.push(m);
      await Bun.sleep(10);
      if (fail) throw new Error('boom');
      return m;
    });
    sl.update(input({ model: 'a' }));
    sl.update(input({ model: 'b' }));
    sl.update(input({ model: 'c' }));
    await Bun.sleep(5);
    await sl.idle();
    expect(seen).toEqual(['a', 'c']);
    expect(sl.text).toBe('c');
    fail = true;
    sl.update(input({ model: 'd' }));
    await sl.idle();
    expect(sl.text).toBe('c');
  });
});
