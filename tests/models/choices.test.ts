import { describe, expect, test } from 'bun:test';
import { choicesFrom, filterChoices } from '../../src/models/choices';
import type { Registry } from '../../src/models/registry';

const reg: Registry = {
  warnings: [],
  providers: {
    local: { baseUrl: 'http://x/v1', api: 'openai-completions', models: [{ id: 'tuned', name: 'My tune' }, { id: 'a' }] },
    openai: { baseUrl: 'u', api: 'openai-completions', models: [{ id: 'gpt-x' }] },
    anthropic: { baseUrl: 'u', api: 'anthropic-messages', models: [{ id: 'claude-y', name: 'Claude Y' }] },
  },
};

describe('model choices', () => {
  test('server models first with loaded marks, then local models.json entries, then providers by name', () => {
    const c = choicesFrom(reg, [
      { id: 'a', loaded: true },
      { id: 'b', loaded: false },
    ]);
    expect(c.map((x) => x.ref)).toEqual(['a', 'b', 'tuned', 'anthropic/claude-y', 'openai/gpt-x']);
    expect(c[0]!.label).toBe('a  ● loaded');
    expect(c[1]!.label).toBe('b');
    expect(c[2]!.label).toBe('tuned  My tune');
    expect(c[3]!.label).toBe('anthropic/claude-y  Claude Y');
  });

  test('the filter matches the label, case-insensitively; blank keeps all', () => {
    const c = choicesFrom(reg, []);
    expect(filterChoices(c, 'CLAUDE').map((x) => x.ref)).toEqual(['anthropic/claude-y']);
    expect(filterChoices(c, '  ')).toHaveLength(c.length);
  });
});
