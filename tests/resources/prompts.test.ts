import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverPrompts, expandTemplate, splitArgs } from '../../src/resources/prompts';

const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

describe('prompt templates', () => {
  test('splitArgs keeps quoted words together', () => {
    expect(splitArgs(`one "two words" 'three'  four`)).toEqual(['one', 'two words', 'three', 'four']);
    expect(splitArgs('   ')).toEqual([]);
  });

  test('expandTemplate fills positions, all arguments, defaults and slices', () => {
    expect(expandTemplate('Fix $1 in $2', ['a', 'b'])).toBe('Fix a in b');
    expect(expandTemplate('All: $@ / $ARGUMENTS', ['a', 'b', 'c'])).toBe('All: a b c / a b c');
    expect(expandTemplate('Branch ${1:-main}', [])).toBe('Branch main');
    expect(expandTemplate('Branch ${1:-main}', ['dev'])).toBe('Branch dev');
    expect(expandTemplate('Rest: ${@:2}', ['a', 'b', 'c'])).toBe('Rest: b c');
    expect(expandTemplate('One: ${@:2:1}', ['a', 'b', 'c'])).toBe('One: b');
    expect(expandTemplate('Missing: [$3]', ['a'])).toBe('Missing: []');
    expect(expandTemplate('$1 $2', ['$2', 'x'])).toBe('$2 x');
  });

  test('trusted .anu/prompts and parmanu home prompts; the project one wins; bad names warn', () => {
    const root = tmp('parmanu-prompts-root-');
    const nh = tmp('parmanu-prompts-nh-');
    mkdirSync(join(root, '.anu', 'prompts'), { recursive: true });
    mkdirSync(join(nh, 'prompts'), { recursive: true });
    writeFileSync(join(root, '.anu', 'prompts', 'review.md'), '---\ndescription: Review a file\nargument-hint: <file>\n---\nReview $1 carefully.\n');
    writeFileSync(join(nh, 'prompts', 'review.md'), 'Global review $1\n');
    writeFileSync(join(nh, 'prompts', 'plan.md'), '\nPlan the work for $@ step by step, then stop and wait for the user.\n');
    writeFileSync(join(nh, 'prompts', 'Bad.md'), 'x\n');
    const env = { ANU_HOME: nh };

    const a = discoverPrompts({ env, root, trusted: true, includeGlobal: true });
    expect(a.prompts.map((p) => p.name)).toEqual(['review', 'plan']);
    expect(a.prompts[0]).toMatchObject({ description: 'Review a file', argumentHint: '<file>', body: 'Review $1 carefully.' });
    expect(a.prompts[1]!.description).toBe('Plan the work for $@ step by step, then stop and wait for th');
    expect(a.prompts[1]!.argumentHint).toBe('');
    expect(a.warnings.some((w) => w.includes('"Bad" must be lowercase'))).toBe(true);

    const b = discoverPrompts({ env, root, trusted: false, includeGlobal: true });
    expect(b.prompts.find((p) => p.name === 'review')?.body).toBe('Global review $1');
    const c = discoverPrompts({ env, root, trusted: false, includeGlobal: false });
    expect(c.prompts).toEqual([]);
  });
});
