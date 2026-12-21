import { expect, test } from 'bun:test';
import { LONG_GUIDE, systemPrompt } from '../../src/agent/prompt';

test('the long guide is added only when asked, before the project rules', () => {
  expect(systemPrompt('')).not.toContain('# How to work');
  const s = systemPrompt('RULES', { long: true });
  expect(s).toContain(LONG_GUIDE);
  expect(s.indexOf('# How to work')).toBeLessThan(s.indexOf('# Project rules'));
  expect(LONG_GUIDE).toContain('trace it by hand');
});

test('the full prompt replaces the long guide, and every agent tool gets a long description', async () => {
  const { FULL_GUIDE, FULL_TOOL_DOCS, fullSchemas } = await import('../../src/agent/fullprompt');
  const { promptModeFromEnv } = await import('../../src/agent/agent');
  const s = systemPrompt('', { long: true, full: true });
  expect(s).toContain(FULL_GUIDE);
  expect(s).not.toContain(LONG_GUIDE);
  const schemas = fullSchemas([{ name: 'edit', description: 'short', parameters: {} }, { name: 'other', description: 'keep', parameters: {} }]);
  expect(schemas[0].description).toBe(FULL_TOOL_DOCS.edit);
  expect(schemas[1].description).toBe('keep');
  for (const n of ['read', 'write', 'edit', 'glob', 'grep', 'bash', 'note', 'plan', 'lookup', 'set_check', 'baseline', 'finish']) expect(FULL_TOOL_DOCS[n].length).toBeGreaterThan(300);
  expect(promptModeFromEnv({ ANU_PROMPT: 'full' })).toBe('full');
  expect(promptModeFromEnv({ ANU_PROMPT: 'long' })).toBe('long');
  expect(promptModeFromEnv({})).toBe('short');
});
