---
name: cpp
description: C++ tasks: build first with CMake, read the first error (not the template noise after it), then run ctest.
---

# C++ playbook

Check: `cmake -S . -B build && cmake --build build`, or `g++ -std=c++17 -fsyntax-only <file>` for one file. Tests: `ctest --test-dir build --output-on-failure`.

## The loop

1. Run the check command above before you edit anything. If it fails on the untouched code, the toolchain or the stub is the problem: fix that first, or say so.
2. Read the test file whole before writing code. The tests are the spec: names, signatures, error types and messages must match them exactly.
3. After each edit run the check, then the tests. Read the **first** error only; later errors are often caused by it. Fix it and run again.
4. If the same syntax error comes back twice, stop patching: read the whole file and write it again in full, keeping the names and signatures the tests use.
5. Do not change the tests. Do not report done until the test command passes; say what still fails if it does not.

## Watch for

- Template errors are long: the useful line names your call near the top or bottom of the block.
- Keep the header and the source in agreement: the same signatures, `const` qualifiers and namespaces.
- A missing `#include` stops the compiler before it reports anything else; fix includes first.
