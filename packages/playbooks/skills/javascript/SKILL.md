---
name: javascript
description: JavaScript and TypeScript tasks: node --check or tsc --noEmit first, read the first error, then npm test.
---

# JavaScript playbook

Check: `node --check <file>` for JavaScript, `npx tsc --noEmit` for TypeScript. Tests: `npm test`, or `npx jest path -t name` for one.

## The loop

1. Run the check command above before you edit anything. If it fails on the untouched code, the toolchain or the stub is the problem: fix that first, or say so.
2. Read the test file whole before writing code. The tests are the spec: names, signatures, error types and messages must match them exactly.
3. After each edit run the check, then the tests. Read the **first** error only; later errors are often caused by it. Fix it and run again.
4. If the same syntax error comes back twice, stop patching: read the whole file and write it again in full, keeping the names and signatures the tests use.
5. Do not change the tests. Do not report done until the test command passes; say what still fails if it does not.

## Watch for

- Keep the module style of the stub: ES modules (`export`, `import`) or CommonJS (`module.exports`, `require`). Mixing them fails at load time.
- Failures print "Expected" and "Received" with a diff; match the exact value, including types (`"1"` is not `1`).
- `xtest` and `test.skip` are skipped in exercises; follow the task command.
