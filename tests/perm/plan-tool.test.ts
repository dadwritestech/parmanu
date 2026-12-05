import { describe, expect, test } from 'bun:test';
import { exitPlanTool } from '../../src/perm/plan-tool';
import { Permissions } from '../../src/perm/policy';

const none = () => ({ allow: [], ask: [], deny: [], warnings: [] });
const ctx = {} as never;

describe('exit_plan_mode', () => {
  test('approval ends plan mode in the mode the user picks', async () => {
    const p = new Permissions(none(), '/r', 'acceptEdits');
    p.setMode('plan');
    let changed = 0;
    const seen: string[] = [];
    const t = exitPlanTool(p, async (plan) => (seen.push(plan), { go: p.previousMode() }), () => changed++);
    expect(t.readOnly).toBe(true);
    expect(await t.run({ plan: '' }, ctx)).toContain('"plan" argument');
    const out = await t.run({ plan: ' 1. edit a.ts ' }, ctx);
    expect(seen).toEqual(['1. edit a.ts']);
    expect(p.mode).toBe('acceptEdits');
    expect(changed).toBe(1);
    expect(out).toContain('approved');
    expect(await t.run({ plan: 'x' }, ctx)).toContain('not on');
  });

  test('keeping plan mode sends the feedback back', async () => {
    const p = new Permissions(none(), '/r', 'plan');
    const t = exitPlanTool(p, async () => ({ keep: 'test the parser first' }), () => {});
    const out = await t.run({ plan: 'x' }, ctx);
    expect(p.mode).toBe('plan');
    expect(out).toContain('test the parser first');
    expect(await exitPlanTool(p, undefined, () => {}).run({ plan: 'x' }, ctx)).toContain('Nobody can approve');
  });
});
