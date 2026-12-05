import { describe, expect, test } from 'bun:test';
import { describeCall, type PermSettings, Permissions, suggestRule } from '../../src/perm/policy';

const root = process.platform === 'win32' ? 'C:\\proj' : '/proj';
const none = (): PermSettings => ({ allow: [], ask: [], deny: [], warnings: [] });
const browser = (args: Record<string, unknown>) => ({ name: 'browser', args, readOnly: true });

describe('browser permissions', () => {
  test('opening a page asks in the default mode; the other operations run', () => {
    const p = new Permissions(none(), root, 'default');
    expect(p.decide(browser({ op: 'open', url: 'https://example.com/a' })).kind).toBe('ask');
    for (const op of ['read', 'click', 'type', 'press', 'scroll', 'screenshot', 'back', 'close']) {
      expect(p.decide(browser({ op, ref: 1 })).kind).toBe('allow');
    }
    expect(new Permissions(none(), root, 'auto').decide(browser({ op: 'open', url: 'https://example.com/' })).kind).toBe('allow');
  });

  test('Browser(domain:x) allows a site and its subdomains; deny rules win', () => {
    const p = new Permissions(none(), root, 'default');
    p.add('allow', 'Browser(domain:example.com)');
    expect(p.decide(browser({ op: 'open', url: 'https://example.com/b' })).kind).toBe('allow');
    expect(p.decide(browser({ op: 'open', url: 'https://docs.example.com/' })).kind).toBe('allow');
    expect(p.decide(browser({ op: 'open', url: 'https://other.org/' })).kind).toBe('ask');
    p.add('deny', 'Browser(domain:docs.example.com)');
    expect(p.decide(browser({ op: 'open', url: 'https://docs.example.com/' })).kind).toBe('deny');
  });

  test('the question shows the URL; "don\'t ask again" allows the site', () => {
    expect(describeCall('browser', { op: 'open', url: 'https://x.dev/p' })).toEqual({ tool: 'Browser', detail: 'https://x.dev/p' });
    expect(suggestRule('browser', { op: 'open', url: 'https://docs.x.dev/p' })).toBe('Browser(domain:docs.x.dev)');
  });
});
