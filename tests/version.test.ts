import { expect, test } from 'bun:test';
import { VERSION } from '../src/version';

test('version is semver', () => {
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});
