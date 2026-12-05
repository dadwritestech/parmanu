import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redact, resolveApiKey } from '../../src/llm/key';

test('ANU_API_KEY wins', () => {
  expect(resolveApiKey({ ANU_API_KEY: 'k1', ANU_LLAMAFORGE_CONFIG: '/nope.json' })).toBe('k1');
});

test('reads router_api_key from a LlamaForge config', () => {
  const p = join(mkdtempSync(join(tmpdir(), 'parmanu-key-')), 'config.json');
  writeFileSync(p, JSON.stringify({ router_api_key: 'k2' }));
  expect(resolveApiKey({ ANU_LLAMAFORGE_CONFIG: p })).toBe('k2');
});

test('undefined when nothing is configured', () => {
  expect(resolveApiKey({})).toBeUndefined();
});

test('redact hides the secret', () => {
  expect(redact('Bearer abc123 failed', 'abc123')).toBe('Bearer [redacted] failed');
  expect(redact('text', undefined)).toBe('text');
});
