import { describe, expect, test } from 'bun:test';
import { siblingNote, siblingSites } from '../../src/agent/siblings';

const FILE = [
  'class DecimalValidator:',
  '    def __call__(self, value):',
  "        raise ValidationError(self.messages['invalid'], code='invalid', params={'value': value})",
  '        if digits > self.max_digits:',
  '            raise ValidationError(',
  "                self.messages['max_digits'],",
  '            )',
  '        if decimals > self.decimal_places:',
  '            raise ValidationError(',
  "                self.messages['max_decimal_places'],",
  '            )',
  '',
].join('\n');

const DIFF = `diff --git a/django/core/validators.py b/django/core/validators.py
--- a/django/core/validators.py
+++ b/django/core/validators.py
@@ -3 +3 @@ class DecimalValidator:
-        raise ValidationError(self.messages['invalid'], code='invalid')
+        raise ValidationError(self.messages['invalid'], code='invalid', params={'value': value})
`;

const read = (f: string) => (f === 'django/core/validators.py' ? FILE : null);

describe('siblingSites', () => {
  test('a rewritten call with untouched siblings in the same file is reported with their lines', () => {
    const s = siblingSites(DIFF, read);
    expect(s).toEqual([{ file: 'django/core/validators.py', name: 'ValidationError', changed: 1, untouched: [5, 9] }]);
    expect(siblingNote(s)).toContain('2 more you did not change: lines 5, 9');
  });

  test('test files, new calls, and calls with no siblings are ignored', () => {
    expect(siblingSites(DIFF.replaceAll('django/core/validators.py', 'tests/test_validators.py'), read)).toEqual([]);
    const added = DIFF.replace("-        raise ValidationError(self.messages['invalid'], code='invalid')\n", '');
    expect(siblingSites(added, read)).toEqual([]);
    const alone = FILE.split('\n').slice(0, 3).join('\n');
    expect(siblingSites(DIFF, () => alone)).toEqual([]);
    expect(siblingNote([])).toBe('');
  });
});
