import { expect, test } from 'bun:test';
import { profileFor, withEnvEffort, withEnvTemperature } from '../../src/llm/profiles';

test('gemma gets thinking disabled', () => {
  expect(profileFor('gemma-4-12b').chatTemplateKwargs).toEqual({ enable_thinking: false });
});

test('27b models get a long timeout', () => {
  expect(profileFor('qwen3.8-27b-ud-q6-k').timeoutMs).toBe(600_000);
});

test('default profile', () => {
  const p = profileFor('qwen3.5-9b-deepseek-v4-flash-q8-0');
  expect(p.model).toBe('qwen3.5-9b-deepseek-v4-flash-q8-0');
  expect(p.ctxTarget).toBe(8000);
  expect(p.toolMode).toBe('native');
  expect(p.chatTemplateKwargs).toBeUndefined();
});

test('models of 24b and up keep more history, so they do not re-read files the capsule trimmed', () => {
  for (const m of ['qwen3.8-27b-ud-q6-k', 'gemma-4-31b-it-ud-q6-k-xl', 'qwen3.6-35b-a3b-ud-q6-k', 'hearthfire-24b-q4-k-s']) expect(profileFor(m).ctxTarget).toBe(24000);
  expect(profileFor('qwen3.5-9b').ctxTarget).toBe(8000);
  expect(profileFor('gemma-4-12b').ctxTarget).toBe(8000);
});

test('ANU_TEMPERATURE pins the temperature; empty, invalid or out of range keeps the profile', () => {
  const p = profileFor('qwen3.5-9b');
  expect(withEnvTemperature(p, { ANU_TEMPERATURE: '1.0' }).temperature).toBe(1);
  expect(withEnvTemperature(p, { ANU_TEMPERATURE: '0' }).temperature).toBe(0);
  for (const v of [undefined, '', 'x', '3']) expect(withEnvTemperature(p, { ANU_TEMPERATURE: v }).temperature).toBeUndefined();
});

// Its template thinks at xhigh when no level is sent: one question took 11,304 tokens there and 2,543 at medium.
test('qwen3.8-27b is asked for medium thinking, other models keep their own', () => {
  expect(profileFor('qwen3.8-27b-iq4-dflash').chatTemplateKwargs).toEqual({ reasoning_effort: 'medium' });
  expect(profileFor('qwen4-35b-a3b-ud-q4-k-xl-mtp').chatTemplateKwargs).toBeUndefined();
});

test('ANU_EFFORT sets the level, "model" sends none, and anything else is ignored', () => {
  const p = profileFor('qwen3.8-27b-iq4-dflash');
  expect(withEnvEffort(p, { ANU_EFFORT: 'low' }).chatTemplateKwargs).toEqual({ reasoning_effort: 'low' });
  expect(withEnvEffort(p, { ANU_EFFORT: 'model' }).chatTemplateKwargs).toEqual({});
  expect(withEnvEffort(p, { ANU_EFFORT: 'lots' })).toBe(p);
  expect(withEnvEffort(p, {})).toBe(p);
  expect(withEnvEffort(profileFor('gemma-4-12b'), { ANU_EFFORT: 'low' }).chatTemplateKwargs).toEqual({ enable_thinking: false, reasoning_effort: 'low' });
});
