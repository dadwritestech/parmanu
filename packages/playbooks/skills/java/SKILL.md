---
name: java
description: Java tasks: compile first with Gradle or Maven, read the first cannot-find-symbol error, then run the tests.
---

# Java playbook

Check: `gradle compileJava compileTestJava` (or `mvn -q test-compile`). Tests: `gradle test` (or `mvn test`).

## The loop

1. Run the check command above before you edit anything. If it fails on the untouched code, the toolchain or the stub is the problem: fix that first, or say so.
2. Read the test file whole before writing code. The tests are the spec: names, signatures, error types and messages must match them exactly.
3. After each edit run the check, then the tests. Read the **first** error only; later errors are often caused by it. Fix it and run again.
4. If the same syntax error comes back twice, stop patching: read the whole file and write it again in full, keeping the names and signatures the tests use.
5. Do not change the tests. Do not report done until the test command passes; say what still fails if it does not.

## Watch for

- Keep the class, method names, visibility and package exactly as the stub has them; a renamed method is "cannot find symbol" in the test.
- `assertThrows` checks the exception type and often `getMessage()`: both must match.
- Failures print "expected: <x> but was: <y>"; the top stack frame in your code is where to look.
