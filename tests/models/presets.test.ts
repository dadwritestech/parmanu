import { describe, expect, test } from 'bun:test';
import { PRESETS, presetFor } from '../../src/models/presets';

describe('presets', () => {
  test('every preset has an https base URL, an api and a key variable', () => {
    for (const [name, p] of Object.entries(PRESETS)) {
      expect(p.baseUrl.startsWith('https://')).toBe(true);
      expect(['openai-completions', 'anthropic-messages']).toContain(p.api);
      expect(p.keyEnv).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(presetFor(name)).toBe(p);
    }
    expect(PRESETS.anthropic!.api).toBe('anthropic-messages');
    expect(presetFor('local')).toBeUndefined();
  });
});
