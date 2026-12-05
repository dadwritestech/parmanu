import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readHooks } from '../../src/ext/hook-config';
import { discoverExtensions } from '../../src/ext/host';
import { installPackage } from '../../src/packages/store';
import { loadResources } from '../../src/resources/load';
import { loadTheme } from '../../src/tui/themes';

const tmp = () => mkdtempSync(join(tmpdir(), 'parmanu-wire-'));
const put = (p: string, text: string) => {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

describe('installed packages load in the chat', () => {
  test('skills and a plugin\'s commands join the chat\'s resources; parmanu\'s own win on a name clash', () => {
    const env = { ANU_HOME: tmp() };
    const plugin = tmp();
    put(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'kit' }));
    put(join(plugin, 'commands', 'review.md'), '---\ndescription: Review a file\n---\nReview $1');
    put(join(plugin, 'commands', 'mine.md'), 'from the plugin');
    put(join(plugin, 'skills', 'lint', 'SKILL.md'), '---\ndescription: Lint things\n---\nRun the linter');
    put(join(env.ANU_HOME, 'prompts', 'mine.md'), 'my own');
    installPackage(plugin, { env, root: tmp() });
    const r = loadResources({ env, root: tmp(), includeGlobal: true, home: tmp() });
    expect(r.skills.map((s) => s.name)).toEqual(['lint']);
    expect(r.prompts.find((p) => p.name === 'review')?.description).toBe('Review a file');
    expect(r.prompts.find((p) => p.name === 'mine')?.body).toBe('my own');
    expect(r.packages?.map((p) => p.name)).toEqual(['kit']);
    expect(loadResources({ env, root: tmp(), includeGlobal: false, home: tmp() }).packages).toBeUndefined();
  });

  test('a plugin hook command gets its root for ${CLAUDE_PLUGIN_ROOT}', () => {
    const d = tmp();
    const file = join(d, 'hooks', 'hooks.json');
    put(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node ${CLAUDE_PLUGIN_ROOT}/hooks/check.js' }] }] } }));
    const t = readHooks([{ path: file, pluginRoot: 'C:\\plugins\\kit' }], () => {});
    expect(t.PreToolUse?.[0]?.hooks[0]?.command).toBe('node C:/plugins/kit/hooks/check.js');
    expect(readHooks([file], () => {}).PreToolUse?.[0]?.hooks[0]?.command).toBe('node ${CLAUDE_PLUGIN_ROOT}/hooks/check.js');
  });

  test('package extension files and folders', () => {
    const d = tmp();
    put(join(d, 'exts', 'a.ts'), '');
    put(join(d, 'exts', 'b.d.ts'), '');
    put(join(d, 'one.js'), '');
    const found = discoverExtensions({ root: tmp(), parmanuHome: tmp(), trusted: false, includeGlobal: true, packages: [join(d, 'exts'), join(d, 'one.js'), join(d, 'gone')] });
    expect(found).toEqual([join(d, 'exts', 'a.ts'), join(d, 'one.js')]);
  });

  test('a theme from a package folder', () => {
    const d = tmp();
    put(join(d, 'ocean.json'), JSON.stringify({ base: 'dark', colors: { cite: '#4493f8' } }));
    const t = loadTheme({ ANU_HOME: tmp(), ANU_THEME: 'ocean' }, [d]);
    expect(t.warnings).toEqual([]);
    expect(t.palette.cite).toBe('#4493f8');
  });
});
