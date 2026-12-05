import { expect, test } from 'bun:test';
import { attemptDeadline, isFastPathFile, singleSourceFile } from '../../src/foreman/shared';

test('the first attempt at a step gets 60% of the time left, so a diagnosis and a retry still fit', () => {
  expect(attemptDeadline(1000, 2000, 1)).toBe(1600);
  expect(attemptDeadline(1000, 2000, 2)).toBe(2000);
});

test('one source file among the relevant files makes the fast path; tests and config files do not count', () => {
  expect(isFastPathFile('src/main/java/RestApiTest.java')).toBe(false);
  expect(isFastPathFile('book_store_test.py')).toBe(false);
  expect(isFastPathFile('package.json')).toBe(false);
  expect(singleSourceFile(['book-store.js', 'book-store.spec.js', 'package.json'])).toBe('book-store.js');
  expect(singleSourceFile(['a.py', 'b.py', 'a_test.py'])).toBeNull();
  expect(singleSourceFile(['README.md'])).toBeNull();
});
