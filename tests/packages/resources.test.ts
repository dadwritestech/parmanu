import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanName, isEmpty, packageResources, summary } from '../../src/packages/resources';

const tmp = () => mkdtempSync(join(tmpdir(), 'parmanu-pkg-'));
const put = (p: string, text: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

describe('packageResources', () => {
  test('a Claude Code plugin: commands, skills, agents and hooks', () => {
    const d = tmp();
    put(join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'review-kit' }));
    put(join(d, 'commands', 'review.md'), 'Review $ARGUMENTS');
    put(join(d, 'skills', 'lint', 'SKILL.md'), '---\ndescription: x\n---\nbody');
    put(join(d, 'agents', 'critic.md'), 'critic');
    put(join(d, 'hooks', 'hooks.json'), '{"hooks":{}}');
    const r = packageResources(d);
    expect(r.kind).toBe('claude-plugin');
    expect(r.name).toBe('review-kit');
    expect(r.prompts).toEqual([join(d, 'commands')]);
    expect(r.skills).toEqual([join(d, 'skills')]);
    expect(r.agents).toEqual([join(d, 'agents')]);
    expect(r.hooks).toEqual([{ path: join(d, 'hooks', 'hooks.json'), pluginRoot: d }]);
    expect(summary(r)).toBe('skills 1, prompts 1, hooks 1, agents 1');
  });

  test('plugin.json paths replace the defaults', () => {
    const d = tmp();
    put(join(d, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'p', commands: ['./cmds'], hooks: './h.json' }));
    put(join(d, 'cmds', 'a.md'), 'a');
    put(join(d, 'commands', 'b.md'), 'b');
    put(join(d, 'h.json'), '{}');
    const r = packageResources(d);
    expect(r.prompts).toEqual([join(d, 'cmds')]);
    expect(r.hooks.map((h) => h.path)).toEqual([join(d, 'h.json')]);
  });

  test('a parmanu package with conventional folders', () => {
    const d = tmp();
    put(join(d, 'extensions', 'x.ts'), 'export default () => {}');
    put(join(d, 'prompts', 'p.md'), 'p');
    put(join(d, 'themes', 't.json'), '{}');
    const r = packageResources(d);
    expect(r.kind).toBe('parmanu');
    expect(r.extensions).toEqual([join(d, 'extensions')]);
    expect(r.prompts).toEqual([join(d, 'prompts')]);
    expect(r.themes).toEqual([join(d, 'themes')]);
    expect(r.skills).toEqual([]);
  });

  test('a pi package names its paths under "pi" in package.json', () => {
    const d = tmp();
    put(join(d, 'package.json'), JSON.stringify({ name: '@me/pi-tools', pi: { extensions: ['./src/ext.ts'], skills: ['./sk'] } }));
    put(join(d, 'src', 'ext.ts'), 'export default () => {}');
    put(join(d, 'sk', 'a', 'SKILL.md'), 'x');
    put(join(d, 'extensions', 'ignored.ts'), 'x');
    const r = packageResources(d);
    expect(r.name).toBe('pi-tools');
    expect(r.extensions).toEqual([join(d, 'src', 'ext.ts')]);
    expect(r.skills).toEqual([join(d, 'sk')]);
  });

  test('a parmanu package names its paths under "parmanu" in package.json (docs/packages.md)', () => {
    const d = tmp();
    put(join(d, 'package.json'), JSON.stringify({ name: '@me/kit', parmanu: { extensions: ['./src/ext.ts'] } }));
    put(join(d, 'src', 'ext.ts'), 'export default () => {}');
    put(join(d, 'extensions', 'ignored.ts'), 'x');
    expect(packageResources(d).extensions).toEqual([join(d, 'src', 'ext.ts')]);
  });

  test('a missing or empty directory', () => {
    const d = tmp();
    expect(isEmpty(packageResources(d))).toBe(true);
    const gone = packageResources(join(d, 'nope'));
    expect(gone.warnings[0]).toContain('missing');
  });

  test('cleanName', () => {
    expect(cleanName('@scope/my pkg')).toBe('my-pkg');
    expect(cleanName('repo.git')).toBe('repo.git');
    expect(cleanName('///')).toBe('package');
  });
});
